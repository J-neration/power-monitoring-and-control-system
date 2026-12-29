import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import {
  deviceService,
  ensureInstallationForIccid,
  getInstallationIdByIccid,
  resolveInstallationIdForReceiver,
  type ReceiverIdentityResolution,
} from "../services/deviceService.js";
import { z } from "zod";
import { requireAdmin } from "../middleware/authenticate.js";
import { commandService, CommandError } from "../services/commandService.js";
import { faultService, oneShotEventKind } from "../services/faultService.js";
import { notifyAdminAlerts, notifySettingsChanges } from "../services/adminAlertService.js";
import {
  isLtePostPeriod,
  settingsService,
  SettingsError,
} from "../services/settingsService.js";
import { OTA_STATUS_STAGES, OTA_STATUS_STATES, otaStatusService } from "../services/otaStatusService.js";
import {
  HARMONIC_SOURCES,
  harmonicRecordedAt,
  harmonicService,
  harmonicVoltRecordedAt,
} from "../services/harmonicService.js";
import { getInstallationInfo } from "../services/installationInfoService.js";
import { settingsEventService, SOURCE_TEXT } from "../services/settingsEventService.js";
import { changeText, SETTINGS_EVENT_SOURCES } from "../lib/settingsEvents.js";
import { wsHub } from "../lib/wsHub.js";
import { retentionConfig } from "../lib/retentionConfig.js";
import { bodyToText, pickIccid, receiverLogService } from "../services/receiverLogService.js";
import { matchReceiverApiKey } from "../lib/receiverApiKey.js";
import * as viewingState from "../lib/viewingState.js";
import {
  detectModuleStatusAlerts,
  detectTemperatureAlerts,
  faultAlertLine,
  faultCodeAlertLine,
  statusAlertLine,
  temperatureAlertLine,
  type AlertLine,
} from "../lib/moduleAlerts.js";

/** Fastify 기본 bodyLimit 과 같다 (1MB). 통신 로그용으로 원문을 읽을 때 상한. */
const RECEIVER_BODY_LIMIT = 1024 * 1024;

type ReceiverOptions = { receiverApiKey: string; previousReceiverApiKey?: string };

type ReceiverBody = {
  device_id?: string;
  /** HMI/LTE 펌웨어가 설치 ID 로 보내는 경우 (`device_id`와 동일 의미) */
  installationId?: string;
  /** USIM ICCID — DB `Installation.iccid`와 매칭되면 해당 설치지점으로 처리 */
  iccid?: string;
  /** 설정 변경 이벤트를 보내는 펌웨어: 마지막으로 매긴 이벤트 번호 (POST /receiver/settings-events) */
  setSeq?: unknown;
  value?: number | string;
  moduleStatus?: number[];
  numOfMods?: number | string;
  vL1?: number | string;
  vL2?: number | string;
  vL3?: number | string;
  gridCurrentL1?: number | string;
  gridCurrentL2?: number | string;
  gridCurrentL3?: number | string;
  loadCurrentL1?: number | string;
  loadCurrentL2?: number | string;
  loadCurrentL3?: number | string;
  /** N상 전류 (A). 200A(v3v4) HMI만 보낸다 */
  gridCurrentN?: number | string;
  loadCurrentN?: number | string;
  loadCurrentTHDL1?: number | string;
  loadCurrentTHDL2?: number | string;
  loadCurrentTHDL3?: number | string;
  uncompS?: number | string;
  uncompP?: number | string;
  uncompQ?: number | string;
  uncompH?: number | string;
  compS?: number | string;
  compP?: number | string;
  compQ?: number | string;
  compH?: number | string;
  tpf1?: number | string;
  tpf2?: number | string;
  dpf1?: number | string;
  dpf2?: number | string;
  gridCurrentTHDL1?: number | string;
  gridCurrentTHDL2?: number | string;
  gridCurrentTHDL3?: number | string;
  areaTemp?: unknown;
  moduleTemp?: unknown;
  fanSpeed?: unknown;
  totalCapacity?: number | string;
  operatingCapacity?: number | string;
  reactivePowerCapacity?: number | string;
  availableMargin?: number | string;
  /** LTE 신호 강도 (AT+CSQ RSSI, 0–31) */
  csq?: number | string;
  /** LTE RSRP (dBm, e.g. -84) */
  rsrp?: number | string;
  /** 장치 모델: psta | paf | psvg (소문자 권장) */
  model?: string;
  /** 모듈 fault 배열. fault 없으면 [] — desc 생략 가능 */
  faults?: Array<{ module: number; desc?: string }>;
  /** Unix 초(또는 ms) — 장비 측정 시각; 없으면 서버 수신 시각 사용 */
  timestamp?: number | string;
  ts?: number | string;
  [key: string]: unknown;
};

const createCommandSchema = z.object({
  installationId: z.string().min(1),
  module: z.number().int(),
  power: z.string().min(1),
  requestedBy: z.string().trim().optional().nullable(),
  moduleType: z.string().trim().optional().nullable(),
  /** setHarmonic 비밀번호. 명령에 저장하지 않고 로그에도 남기지 않는다 */
  password: z.string().max(64).optional().nullable(),
  fields: z
    .record(
      z.string(),
      z.union([z.number(), z.string(), z.boolean(), z.null()]),
    )
    .optional()
    .nullable(),
});

const otaStatusSchema = z.object({
  iccid: z.string().min(1),
  id: z.string().max(64).optional(),
  state: z.enum(OTA_STATUS_STATES),
  percent: z.number().int().min(0).max(100).optional(),
  fw: z.string().max(32).optional(),
  target: z.string().max(32).optional(),
  stage: z.enum(OTA_STATUS_STAGES).optional(),
  error: z.string().max(200).optional(),
});

/** 0.01 A (전압은 0.1 V) 정수, uint16 범위 */
const harmonicValuesSchema = z.array(z.number().int().min(0).max(65535)).min(1).max(50);
const harmonicPhasesSchema = z.object({
  a: harmonicValuesSchema,
  b: harmonicValuesSchema,
  c: harmonicValuesSchema,
});

const receiverHarmonicsSchema = z
  .object({
    iccid: z.string().min(1),
    /** Unix 초 (HMI 측정 시각) */
    ts: z.coerce.number().optional(),
    unit: z.literal("0.01A").optional(),
    source: z.enum(HARMONIC_SOURCES).optional(),
    orders: z.array(z.number().int().min(1).max(99)).min(1).max(50),
    uncomp: harmonicPhasesSchema,
    comp: harmonicPhasesSchema,
    /** 계통 전압 고조파 (HMI 3-1장). 예전 펌웨어는 보내지 않는다 */
    volt: harmonicPhasesSchema
      .extend({
        /** Unix 초 (전압을 읽은 HMI 시각) */
        ts: z.coerce.number().optional(),
        unit: z.literal("0.1V").optional(),
      })
      .optional(),
  })
  .refine(
    (b) =>
      [
        b.uncomp.a,
        b.uncomp.b,
        b.uncomp.c,
        b.comp.a,
        b.comp.b,
        b.comp.c,
        ...(b.volt ? [b.volt.a, b.volt.b, b.volt.c] : []),
      ].every((arr) => arr.length === b.orders.length),
    { message: "every phase array must have the same length as orders" },
  );

const ackSchema = z.object({
  id: z.string().min(1),
  ok: z.boolean(),
  message: z.string().optional(),
});

const receiverSettingsSchema = z.object({
  iccid: z.string().min(1),
  moduleType: z.string().min(1),
  numOfMods: z.coerce.number().int().optional(),
  /** Per-module rated capacity. Settings snapshot only — not telemetry. */
  moduleCapacity: z.unknown().optional(),
  settings: z.object({
    basic: z.array(z.record(z.string(), z.unknown())),
    /**
     * 200A harmonic settings, only after refreshHarmonicSettings / setHarmonic:
     * [{ mod, on[13], ord[13], amp[13], deg[13], kcmp[13] }]. Rows are checked in
     * settingsService; a non-array is dropped instead of rejecting the snapshot.
     */
    harmonic: z.array(z.unknown()).optional().catch(undefined),
  }),
  /**
   * LTE settings (firmware 2.5.2+): { postPeriodMin: 10 | 30 | 60 }.
   * Invalid content is dropped (catch) instead of rejecting the whole snapshot.
   */
  lte: z
    .object({
      postPeriodMin: z
        .number()
        .int()
        .refine((v) => isLtePostPeriod(v), "postPeriodMin must be 10, 30 or 60"),
    })
    .optional()
    .catch(undefined),
  /** HMI 자체 설정: { password: 숫자 4자리 } (관리자 화면에만 보인다). 잘못된 값은 버린다 */
  hmi: z
    .object({ password: z.string().regex(/^[0-9]{4}$/) })
    .optional()
    .catch(undefined),
});

const settingValueSchema = z.union([z.number().finite(), z.string().max(32), z.boolean(), z.null()]);

/**
 * POST /receiver/settings-events — HMI 가 찾은 설정 변경 (값이 바뀔 때만).
 * seq: HMI 가 매긴 번호 (재부팅해도 이어짐) · agoSec: 몇 초 전에 바뀌었는지 ·
 * source: screen | module | boot | remote | algo · commandId: remote 일 때 그 명령.
 * key 는 설정 스냅샷과 같은 이름 (basic: ccr·tpf …, harmonic: enN·ordN·ampN·degN·kcmpN, lte: postPeriodMin).
 */
const receiverSettingsEventsSchema = z.object({
  iccid: z.string().min(1),
  events: z
    .array(
      z.object({
        seq: z.number().int().min(1),
        agoSec: z.number().int().min(0).max(30 * 24 * 3600),
        source: z.enum(SETTINGS_EVENT_SOURCES),
        commandId: z.string().max(64).optional().nullable(),
        group: z.enum(["basic", "lte", "harmonic", "hmi"]),
        mod: z.number().int().min(0).max(5).nullable(),
        key: z.string().min(1).max(32),
        from: settingValueSchema,
        to: settingValueSchema,
      }),
    )
    .max(100),
});

/**
 * 펌웨어 alias 통일. **firstSeen / lastSeen / count 는 스키마에 없음** — 레거시 키는 무시.
 * 출력은 faultCode·event·(eventName) 만 넘겨 Zod 가 unknown 키로 실패하지 않게 함.
 */
const normalizeReceiverFaultEntry = (raw: unknown): unknown => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const o = raw as Record<string, unknown>;
  let faultCode: unknown = o.faultCode ?? o.fault_code ?? o.code;
  if (faultCode === undefined && o.module !== undefined) {
    const m = typeof o.module === "number" ? o.module : Number(o.module);
    if (Number.isInteger(m) && m >= 0 && m <= 5) faultCode = m + 1;
  }
  const eventRaw = o.event ?? o.evt;
  const event =
    typeof eventRaw === "string" ? eventRaw.toUpperCase() : eventRaw;
  const eventName = o.eventName ?? o.event_name ?? o.name;
  const out: Record<string, unknown> = { faultCode, event };
  if (eventName !== undefined) out.eventName = eventName;
  return out;
};

/** 필수: faultCode(1–6), event. eventName 선택. firstSeen·lastSeen·count 불필요 */
const receiverFaultEntrySchema = z.preprocess(
  normalizeReceiverFaultEntry,
  z.object({
    faultCode: z.coerce.number().int().min(1).max(6),
    event: z.enum(["RAISE", "CLEAR"]),
    eventName: z.string().max(64).optional(),
  }),
);

const receiverFaultBatchSchema = z.object({
  iccid: z.string().min(1),
  faults: z.array(receiverFaultEntrySchema),
});

const receiverFaultCriticalSchema = z.object({
  iccid: z.string().min(1),
  faultCode: z.coerce.number().int().min(1).max(6),
  event: z.enum(["RAISE", "CLEAR"]),
  eventName: z.string().max(64).optional(),
  channel: z.literal("critical"),
});

const parseJsonObject = (rawBody: unknown): Record<string, unknown> | null => {
  if (typeof rawBody === "string") {
    try {
      return JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (Buffer.isBuffer(rawBody)) {
    try {
      return JSON.parse(rawBody.toString("utf-8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)) {
    return rawBody as Record<string, unknown>;
  }
  return null;
};

/** HMI는 iccid만 보내고, DB에 등록된 매핑으로만 식별 (설치 전환 시 배포 환경 변수에 1 로 설정) */
const receiverRequireIccidOnly = () =>
  process.env.RECEIVER_REQUIRE_ICCID === "1" ||
  process.env.RECEIVER_REQUIRE_ICCID === "true";

/** false 이면 미등록 ICCID 를 자동 생성하지 않는다 — POST /receiver/faults* 는 404,
 *  텔레메트리·고조파는 저장 안 함 (기본: Unknown 현장에 lte-{ICCID} 자동 생성) */
const receiverFaultsAutoProvision = () => {
  const v = process.env.RECEIVER_FAULTS_AUTO_PROVISION;
  if (v === "0" || v === "false") return false;
  return true;
};

const resolveIccidToInstallationId = async (iccid: string) => {
  if (receiverFaultsAutoProvision()) {
    return ensureInstallationForIccid(iccid);
  }
  const id = await getInstallationIdByIccid(iccid);
  if (!id) {
    return { ok: false as const, error: "UNKNOWN_ICCID" as const };
  }
  return { ok: true as const, installationId: id, created: false };
};

/**
 * 텔레메트리·고조파용 식별. 등록된 ICCID(또는 예전 device_id)로 못 찾으면
 * 설정값·고장 수신과 같이 Unknown 현장에 lte-{ICCID} 를 만들어 거기에 저장한다.
 * (예전에는 측정 데이터만 버려져, 출고검사 등록 전 Unknown 장비에 값이 비어 있었다.)
 * 검사원이 ICCID 를 등록하면 이 설치지점이 데이터째 검사 현장으로 옮겨진다 (routes/inspection.ts).
 */
const resolveReceiverIdentity = async (input: {
  iccid?: string | null;
  device_id?: string | null;
  installationId?: string | null;
}): Promise<ReceiverIdentityResolution> => {
  const identity = await resolveInstallationIdForReceiver(input);
  if (identity.installationId || !input.iccid || !receiverFaultsAutoProvision()) {
    return identity;
  }
  const created = await ensureInstallationForIccid(input.iccid);
  return created.ok
    ? { installationId: created.installationId, resolvedVia: "iccid" }
    : identity;
};

export const receiverRoutes: FastifyPluginAsync<ReceiverOptions> = async (
  server,
  opts,
) => {
  /** 응답은 호출자가 보낸다 — 여기서도 보내면 이중 send 로 ERR_HTTP_HEADERS_SENT 가 터져
   *  프로세스가 죽는다(잘못된 키 요청 한 번으로 서버 다운).
   *  예전 키로 들어온 요청은 로그에 남긴다 — 아직 다시 굽지 않은 HMI 를 찾는 데 쓴다. */
  const receiverKeyVersion = (request: FastifyRequest) => {
    const version = matchReceiverApiKey(
      request.headers["x-api-key"],
      opts.receiverApiKey,
      opts.previousReceiverApiKey,
    );
    if (version === "previous") {
      request.log.info({ keyVersion: version }, "receiver previous api key used");
    }
    return version;
  };
  const hasValidApiKey = (request: FastifyRequest) => receiverKeyVersion(request) !== null;

  /* HMI 통신 로그 (어드민 "통신 로그" 창). x-api-key 를 단 요청(=HMI)만 남긴다 —
   * 관제 웹의 명령 생성·이력 조회는 JWT 라 빠진다. 키가 틀린 401 도 남겨 오류 찾기에 쓴다.
   * 저장은 응답을 보낸 뒤에 하고, 실패해도 HMI 응답에는 영향이 없다. */
  if (retentionConfig().receiverLogEnabled) {
    const requestText = new WeakMap<FastifyRequest, string>();
    const responseText = new WeakMap<FastifyRequest, string>();
    // JSON 해석 전 원문을 잡아 둔다 — 깨진 JSON(400)도 HMI 가 보낸 그대로 보이게.
    server.addHook("preParsing", async (request, _reply, payload) => {
      if (request.headers["x-api-key"] === undefined) return payload;
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of payload) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buf.length;
        if (size > RECEIVER_BODY_LIMIT) {
          throw Object.assign(new Error("Request body is too large"), { statusCode: 413 });
        }
        chunks.push(buf);
      }
      const raw = Buffer.concat(chunks);
      requestText.set(request, raw.toString("utf-8"));
      const replay = Readable.from([raw]) as Readable & { receivedEncodedLength?: number };
      replay.receivedEncodedLength = raw.length;
      return replay;
    });
    server.addHook("onSend", async (request, _reply, payload) => {
      if (request.headers["x-api-key"] !== undefined && typeof payload === "string") {
        responseText.set(request, payload);
      }
      return payload;
    });
    server.addHook("onResponse", async (request, reply) => {
      if (request.headers["x-api-key"] === undefined) return;
      const response = responseText.get(request);
      const raw = requestText.get(request) ?? request.body;
      void receiverLogService.record(
        {
          method: request.method,
          path: request.url,
          statusCode: reply.statusCode,
          durationMs: reply.elapsedTime,
          iccid: pickIccid(raw, request.query),
          ip: request.ip,
          requestBody: bodyToText(raw),
          responseBody: response ? bodyToText(response) : null,
        },
        request.log,
      );
    });
  }

  const notifyCriticalFault = (payload: {
    installationId: string;
    iccid: string;
    faultCode: number;
    event: "RAISE" | "CLEAR";
    ts: number;
  }) => {
    wsHub.broadcast({
      type: "critical_fault",
      installationId: payload.installationId,
      iccid: payload.iccid,
      faultCode: payload.faultCode,
      event: payload.event,
      ts: payload.ts,
    });
    if (payload.event !== "RAISE") return;
    const url = process.env.CRITICAL_FAULT_WEBHOOK_URL?.trim();
    if (!url) return;
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...payload,
        source: "pmcs-receiver",
        channel: "critical",
      }),
    }).catch((err: unknown) => {
      server.log.warn({ err }, "CRITICAL_FAULT_WEBHOOK_URL request failed");
    });
  };

  /** push: false 면 메일만 (설정 변경 푸시는 notifySettingsChanges 가 따로 보낸다) */
  const mailAdminAlerts = (installationId: string, lines: AlertLine[], push = true) => {
    if (lines.length === 0) return;
    void notifyAdminAlerts({ installationId, lines, push }).catch((err: unknown) => {
      server.log.warn({ err }, "admin alert mail failed");
    });
  };

  /* 더 구체적인 경로를 먼저 등록 (POST /faults 가 /faults/critical 을 가리지 않도록) */
  server.post("/faults/critical", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const obj = parseJsonObject(request.body);
    if (!obj) {
      return reply.status(400).send({ message: "Invalid JSON body" });
    }
    const parsed = receiverFaultCriticalSchema.safeParse(obj);
    if (!parsed.success) {
      return reply.status(400).send({
        message: "Invalid request body",
        errors: parsed.error.flatten(),
      });
    }
    const { iccid, faultCode, event, eventName } = parsed.data;
    const identity = await resolveIccidToInstallationId(iccid);
    if (!identity.ok) {
      if (identity.error === "UNKNOWN_ICCID") {
        return reply.status(404).send({
          message:
            "No installation is registered for this iccid. Register the SIM in the admin UI or set RECEIVER_FAULTS_AUTO_PROVISION.",
        });
      }
      return reply.status(400).send({ message: "Invalid iccid" });
    }
    // 1회성 이벤트(H·S)는 고장이 아니므로 고장 알림 메일을 보내지 않는다
    const isNewRaise =
      event === "RAISE" &&
      oneShotEventKind(eventName) == null &&
      (await faultService.isNewFaultRaise(identity.installationId, faultCode));
    await faultService.upsertReceiverFaultState({
      installationId: identity.installationId,
      fault: {
        faultCode,
        event,
        ...(eventName !== undefined ? { eventName } : {}),
      },
      criticalChannel: true,
    });
    if (isNewRaise) {
      mailAdminAlerts(identity.installationId, [
        faultCodeAlertLine(faultCode, eventName),
      ]);
    }
    notifyCriticalFault({
      installationId: identity.installationId,
      iccid: iccid.trim().replace(/[\s-]/g, ""),
      faultCode,
      event,
      ts: Math.floor(Date.now() / 1000),
    });
    // 열린 장비·현장 화면이 바로 고장 이력을 다시 읽게 한다 (화면은 이 신호로만 새로고침).
    wsHub.broadcast({ type: "device_updated", installationId: identity.installationId });
    return reply.status(201).send({ ok: true });
  });

  server.post("/faults", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const obj = parseJsonObject(request.body);
    if (!obj) {
      return reply.status(400).send({ message: "Invalid JSON body" });
    }
    if (typeof obj.iccid !== "string" || !Array.isArray(obj.faults)) {
      return reply.status(400).send({
        message: "Missing required fields: iccid and faults (array)",
      });
    }
    const parsed = receiverFaultBatchSchema.safeParse(obj);
    if (!parsed.success) {
      return reply.status(400).send({
        message: "Invalid request body",
        errors: parsed.error.flatten(),
      });
    }
    const identity = await resolveIccidToInstallationId(parsed.data.iccid);
    if (!identity.ok) {
      if (identity.error === "UNKNOWN_ICCID") {
        return reply.status(404).send({
          message:
            "No installation is registered for this iccid. Register the SIM in the admin UI or set RECEIVER_FAULTS_AUTO_PROVISION.",
        });
      }
      return reply.status(400).send({ message: "Invalid iccid" });
    }
    const newRaises = [];
    for (const fault of parsed.data.faults) {
      if (fault.event !== "RAISE" || oneShotEventKind(fault.eventName) != null) continue;
      if (await faultService.isNewFaultRaise(identity.installationId, fault.faultCode)) {
        newRaises.push(fault);
      }
    }
    await faultService.upsertReceiverFaultStates({
      installationId: identity.installationId,
      faults: parsed.data.faults,
      criticalChannel: false,
    });
    mailAdminAlerts(
      identity.installationId,
      newRaises.map((fault) => faultCodeAlertLine(fault.faultCode, fault.eventName)),
    );
    wsHub.broadcast({ type: "device_updated", installationId: identity.installationId });
    return reply.status(201).send({ ok: true });
  });

  server.post("/", async (request, reply) => {
    // API Key 검증
    const keyVersion = receiverKeyVersion(request);
    if (!keyVersion) {
      return reply.status(401).send({ message: "Unauthorized" });
    }

    const rawBody = request.body;
    let body: ReceiverBody = {};

    if (typeof rawBody === "string") {
      try {
        body = JSON.parse(rawBody) as ReceiverBody;
      } catch (error) {
        server.log.warn({ error }, "Failed to parse LTE payload as JSON");
        body = {};
      }
    } else if (Buffer.isBuffer(rawBody)) {
      try {
        body = JSON.parse(rawBody.toString("utf-8")) as ReceiverBody;
      } catch (error) {
        server.log.warn(
          { error },
          "Failed to parse LTE payload buffer as JSON",
        );
        body = {};
      }
    } else if (rawBody && typeof rawBody === "object") {
      body = rawBody as ReceiverBody;
    }

    server.log.info({ body }, "Received LTE payload");
    const identity = await resolveReceiverIdentity({
      iccid: body.iccid,
      device_id: body.device_id,
      installationId: body.installationId,
    });
    if (body.csq != null || body.rsrp != null) {
      server.log.info(
        {
          csq: body.csq,
          rsrp: body.rsrp,
          installationId: identity.installationId,
        },
        "LTE signal fields in payload",
      );
    }
    if (identity.installationId) {
      server.log.info(
        {
          installationId: identity.installationId,
          resolvedVia: identity.resolvedVia,
          keyVersion,
        },
        "Receiver identity resolved",
      );
    }

    if (receiverRequireIccidOnly()) {
      if (identity.resolvedVia !== "iccid" || !identity.installationId) {
        return reply.status(422).send({
          ok: false,
          message:
            "ICCID가 미등록이거나, 이 환경에서는 등록된 ICCID로만 수신할 수 있습니다(RECEIVER_REQUIRE_ICCID).",
          identity: {
            installationId: identity.installationId,
            resolvedVia: identity.resolvedVia,
          },
        });
      }
    }

    const [previousModuleStatus, previousTemps] = identity.installationId
      ? await Promise.all([
          deviceService.getStoredModuleStatus(identity.installationId),
          deviceService.getStoredTemperatures(identity.installationId),
        ])
      : [null, null];

    const device = await deviceService.upsertFromPayload({
      device_id: identity.installationId ?? undefined,
      value: body.value,
      moduleStatus: body.moduleStatus,
      numOfMods: body.numOfMods,
      vL1: body.vL1,
      vL2: body.vL2,
      vL3: body.vL3,
      ip: request.ip,
      gridCurrentL1: body.gridCurrentL1,
      gridCurrentL2: body.gridCurrentL2,
      gridCurrentL3: body.gridCurrentL3,
      loadCurrentL1: body.loadCurrentL1,
      loadCurrentL2: body.loadCurrentL2,
      loadCurrentL3: body.loadCurrentL3,
      gridCurrentN: body.gridCurrentN,
      loadCurrentN: body.loadCurrentN,
      loadCurrentTHDL1: body.loadCurrentTHDL1,
      loadCurrentTHDL2: body.loadCurrentTHDL2,
      loadCurrentTHDL3: body.loadCurrentTHDL3,
      uncompS: body.uncompS,
      uncompP: body.uncompP,
      uncompQ: body.uncompQ,
      uncompH: body.uncompH,
      compS: body.compS,
      compP: body.compP,
      compQ: body.compQ,
      compH: body.compH,
      tpf1: body.tpf1,
      tpf2: body.tpf2,
      dpf1: body.dpf1,
      dpf2: body.dpf2,
      gridCurrentTHDL1: body.gridCurrentTHDL1,
      gridCurrentTHDL2: body.gridCurrentTHDL2,
      gridCurrentTHDL3: body.gridCurrentTHDL3,
      areaTemp: body.areaTemp,
      moduleTemp: body.moduleTemp,
      fanSpeed: body.fanSpeed,
      totalCapacity: body.totalCapacity,
      operatingCapacity: body.operatingCapacity,
      reactivePowerCapacity: body.reactivePowerCapacity,
      availableMargin: body.availableMargin,
      csq: body.csq,
      rsrp: body.rsrp,
      model: typeof body.model === "string" ? body.model : undefined,
      fw: body.fw,
      otaCapable: body.otaCapable,
      otaState: body.otaState,
      assetVersion: body.assetVersion,
      assetOta: body.assetOta,
      timestamp: body.timestamp,
      ts: body.ts,
    });

    // setSeq: 설정 변경 이벤트를 보내는 펌웨어가 마지막으로 매긴 번호 (없으면 옛 펌웨어)
    if (identity.installationId) {
      const setSeq =
        typeof body.setSeq === "number" && Number.isInteger(body.setSeq) && body.setSeq >= 0
          ? body.setSeq
          : null;
      await settingsEventService.noteTelemetrySeq(identity.installationId, setSeq);
    }

    // fault 이벤트 저장 (faults 배열이 있고 비어있지 않은 경우)
    const rawFaults = Array.isArray(body.faults) ? body.faults : [];
    const validFaults = rawFaults
      .filter(
        (f): f is { module: number; desc?: string } =>
          f !== null && typeof f === "object" && typeof f.module === "number",
      )
      .map((f) => ({
        module: f.module,
        desc: typeof f.desc === "string" ? f.desc : "",
      }));
    const freshFaults: { module: number; desc: string }[] = [];
    if (validFaults.length > 0 && identity.installationId) {
      for (const fault of validFaults) {
        const seen = await faultService.hasRecentIdenticalFault({
          installationId: identity.installationId,
          module: fault.module,
          desc: fault.desc,
        });
        if (!seen) freshFaults.push(fault);
      }
      await faultService.saveFaults({
        installationId: identity.installationId,
        iccid: typeof body.iccid === "string" ? body.iccid : null,
        faults: validFaults,
      });
    }

    if (identity.installationId) {
      const faultByModule = new Map(freshFaults.map((fault) => [fault.module, fault.desc]));
      const statusAlerts = detectModuleStatusAlerts(
        previousModuleStatus,
        device?.moduleStatus,
      );
      const covered = new Set<number>();
      const lines = statusAlerts.map((alert) => {
        const note = faultByModule.get(alert.moduleIndex);
        if (note !== undefined) covered.add(alert.moduleIndex);
        return statusAlertLine(alert, note);
      });
      for (const fault of freshFaults) {
        if (!covered.has(fault.module)) lines.push(faultAlertLine(fault.module, fault.desc));
      }
      for (const alert of detectTemperatureAlerts({
        previousArea: previousTemps?.areaTemp,
        nextArea: device?.areaTemp,
        previousModule: previousTemps?.moduleTemp,
        nextModule: device?.moduleTemp,
      })) {
        lines.push(temperatureAlertLine(alert));
      }
      mailAdminAlerts(identity.installationId, lines);
    }

    if (identity.installationId) {
      wsHub.broadcast({
        type: "device_updated",
        installationId: identity.installationId,
      });
    }

    // Compact ACK for HMI modem buffer (~2KB). Do NOT echo the request body —
    // echoing ~900B telemetry roughly doubles the response and truncates the read.
    // Also true while a command is pending, so a command outliving the remote
    // window (e.g. REMOTE_WINDOW_SECONDS < COMMAND_TTL_SECONDS) still gets polled.
    const adminSessionActive = identity.installationId
      ? (await viewingState.isAdminSessionActive(identity.installationId)) ||
        (await commandService.hasPending(identity.installationId))
      : false;

    // HMI just received adminSessionActive in this ACK (session signaled).
    if (adminSessionActive && identity.installationId) {
      wsHub.broadcast({
        type: "admin_session_signaled",
        installationId: identity.installationId,
      });
    }

    // HMI 메인화면 표시 정보(현장/지점/품목)의 버전만 싣는다. 내용은 HMI 가 저장값과 다를 때
    // GET /receiver/info 로 받아간다. 설치지점 미매칭이면 "" (HMI 는 "미등록" 표시)
    const info = identity.installationId
      ? await getInstallationInfo(identity.installationId)
      : null;

    return reply.send({
      ok: true,
      adminSessionActive,
      infoVer: info?.infoVer ?? "",
      // Legacy — HMI must ignore. Never gate settings upload on this.
      webSettingsActive: false,
      received_at: new Date().toISOString(),
      identity: {
        installationId: identity.installationId,
        resolvedVia: identity.resolvedVia,
      },
      device: device
        ? {
            installationId: device.installationId,
            model: device.model,
            capacity: device.capacity,
            moduleStatus: device.moduleStatus,
            numOfMods: device.numOfMods,
            lastSeenAt: device.lastSeenAt,
            csq: device.csq,
            rsrp: device.rsrp,
          }
        : null,
    });
  });

  /**
   * POST /receiver/settings-events — HMI 가 찾은 설정 변경 이벤트.
   * 응답 lastSeq: 서버가 받은 마지막 번호. HMI 는 그 번호까지 지운다 (재전송은 서버가 걸러 낸다).
   */
  server.post("/settings-events", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const obj = parseJsonObject(request.body);
    if (!obj) {
      return reply.status(400).send({ message: "Invalid JSON body" });
    }
    const parsed = receiverSettingsEventsSchema.safeParse(obj);
    if (!parsed.success) {
      return reply.status(400).send({
        message: "Invalid request body",
        errors: parsed.error.flatten(),
      });
    }
    try {
      const result = await settingsEventService.receive(parsed.data);
      if (result.logged > 0) {
        wsHub.broadcast({ type: "settings_updated", installationId: result.installationId });
      }
      mailAdminAlerts(
        result.installationId,
        result.alarmed.map((g) => {
          const text = SOURCE_TEXT[g.source] ?? g.source;
          const shown = g.changes.slice(0, 3).map(changeText).join(", ");
          const more = g.changes.length > 3 ? ` 외 ${g.changes.length - 3}건` : "";
          return {
            summary: `설정 변경 (${text})`,
            headline: `설정 변경 (${text})`,
            change: `${shown}${more}`,
          };
        }),
        false,
      );
      // 관리자 폰: 관제 명령으로 바뀐 것까지 모든 설정 변경
      void notifySettingsChanges({
        installationId: result.installationId,
        groups: result.changed,
      }).catch((err: unknown) => {
        server.log.warn({ err }, "settings change push failed");
      });
      return reply.send({ ok: true, lastSeq: result.lastSeq });
    } catch (error) {
      if (error instanceof SettingsError) {
        return reply
          .status(error.httpStatus)
          .send({ code: error.code, message: error.message });
      }
      server.log.error({ error }, "Failed to save settings events");
      return reply.status(500).send({ message: "Failed to save settings events" });
    }
  });

  /**
   * POST /receiver/settings — HMI basic-settings snapshot (on-demand).
   * Expected after `refreshSettings` / `setBasic` (not after monitor `refresh`).
   * 200A adds settings.harmonic after `refreshHarmonicSettings`.
   * Auth: x-api-key (same as telemetry).
   */
  server.post("/settings", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const obj = parseJsonObject(request.body);
    if (!obj) {
      return reply.status(400).send({ message: "Invalid JSON body" });
    }
    const parsed = receiverSettingsSchema.safeParse(obj);
    if (!parsed.success) {
      return reply.status(400).send({
        message: "Invalid request body",
        errors: parsed.error.flatten(),
      });
    }
    try {
      const { installationId } = await settingsService.upsertFromReceiver({
        iccid: parsed.data.iccid,
        moduleType: parsed.data.moduleType,
        numOfMods: parsed.data.numOfMods,
        moduleCapacity: parsed.data.moduleCapacity,
        basic: parsed.data.settings.basic,
        lte: parsed.data.lte,
        hmiPassword: parsed.data.hmi?.password,
        harmonic: parsed.data.settings.harmonic,
      });
      wsHub.broadcast({
        type: "settings_updated",
        installationId,
      });
      wsHub.broadcast({
        type: "device_updated",
        installationId,
      });
      // On-demand settings upload usually follows command poll — treat as linked.
      if (await viewingState.isAdminSessionActive(installationId)) {
        wsHub.broadcast({
          type: "admin_session_linked",
          installationId,
        });
      }
      return reply.send({ ok: true });
    } catch (error) {
      if (error instanceof SettingsError) {
        return reply
          .status(error.httpStatus)
          .send({ code: error.code, message: error.message });
      }
      server.log.error({ error }, "Failed to upsert device settings");
      return reply.status(500).send({ message: "Failed to save settings" });
    }
  });

  // Fault 이력 조회 (Admin 전용)
  server.get(
    "/faults",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const q = request.query as {
        iccid?: string;
        installationId?: string;
        limit?: string;
      };
      const limit = q.limit ? Number.parseInt(q.limit, 10) : 50;
      const faults = await faultService.getFaults({
        iccid: q.iccid,
        installationId: q.installationId,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return reply.send({ faults });
    },
  );

  // Web/Admin -> create command
  server.post(
    "/commands/create",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const parsed = createCommandSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          message: "Invalid request body",
          errors: parsed.error.flatten(),
        });
      }
      try {
        const cmd = await commandService.create({
          installationId: parsed.data.installationId,
          module: parsed.data.module,
          power: parsed.data.power,
          requestedBy: parsed.data.requestedBy ?? request.user.username,
          fields: parsed.data.fields ?? null,
          moduleType: parsed.data.moduleType ?? null,
          password: parsed.data.password ?? null,
        });
        server.log.info(
          {
            commandId: cmd.id,
            installationId: cmd.installationId,
            module: cmd.module,
            power: cmd.power,
            moduleType: parsed.data.moduleType ?? null,
            incomingKeys: parsed.data.fields
              ? Object.keys(parsed.data.fields)
              : [],
            storedKeys:
              cmd.fields && typeof cmd.fields === "object" && !Array.isArray(cmd.fields)
                ? Object.keys(cmd.fields as object)
                : [],
          },
          "Command created",
        );
        const until = await viewingState.openRemoteWindow(
          cmd.installationId,
          request.user.userId,
        );
        wsHub.broadcast({
          type: "admin_session_opened",
          installationId: cmd.installationId,
          until: until.toISOString(),
        });
        return reply
          .status(201)
          .send({ command: cmd, remoteWindowUntil: until.toISOString() });
      } catch (error) {
        if (error instanceof CommandError) {
          return reply
            .status(error.httpStatus)
            .send({ code: error.code, message: error.message });
        }
        server.log.error({ error }, "Failed to create command");
        return reply.status(500).send({ message: "Failed to create command" });
      }
    },
  );

  // Web/Admin -> cancel a command the HMI has not answered yet (pending or sent)
  server.post(
    "/commands/:id/cancel",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params as { id?: string };
      try {
        const cmd = await commandService.cancel({ id: id ?? "", by: request.user.username });
        server.log.info(
          { commandId: cmd.id, installationId: cmd.installationId, power: cmd.power, wasSent: cmd.wasSent },
          "Command cancelled",
        );
        wsHub.broadcast({ type: "device_updated", installationId: cmd.installationId });
        return reply.send({ command: cmd });
      } catch (error) {
        if (error instanceof CommandError) {
          return reply.status(error.httpStatus).send({ code: error.code, message: error.message });
        }
        server.log.error({ error, id }, "Failed to cancel command");
        return reply.status(500).send({ message: "Failed to cancel command" });
      }
    },
  );

  // Web/Admin -> one command's state (screens waiting on an ACK, see commandService.get)
  server.get(
    "/commands/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { id } = request.params as { id?: string };
      try {
        return reply.send({ command: await commandService.get(id ?? "") });
      } catch (error) {
        if (error instanceof CommandError) {
          return reply.status(error.httpStatus).send({ code: error.code, message: error.message });
        }
        server.log.error({ error, id }, "Failed to read command");
        return reply.status(500).send({ message: "Failed to read command" });
      }
    },
  );

  /**
   * GET /receiver/info?iccid= — HMI 메인화면 표시 정보 (현장명 / 설치지점명 / 품목명).
   * HMI 는 텔레메트리 ACK 의 infoVer 가 저장값과 다를 때만 호출한다.
   * 미등록 ICCID 면 404 (HMI 는 "미등록" 유지).
   */
  server.get("/info", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const q = request.query as { installationId?: string; iccid?: string };
    const identity = await resolveInstallationIdForReceiver({
      iccid: q.iccid,
      installationId: q.installationId,
    });
    if (receiverRequireIccidOnly() && identity.resolvedVia !== "iccid") {
      return reply.status(422).send({ ok: false, message: "?iccid= 사용 (RECEIVER_REQUIRE_ICCID)" });
    }
    const info = identity.installationId
      ? await getInstallationInfo(identity.installationId)
      : null;
    if (!info) {
      return reply.status(404).send({ ok: false, infoVer: "" });
    }
    return reply.send({ ok: true, ...info });
  });

  // Device polling -> oldest pending command
  server.get("/commands", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const q = request.query as { installationId?: string; iccid?: string };
    const identity = await resolveInstallationIdForReceiver({
      iccid: q.iccid,
      installationId: q.installationId,
    });
    if (receiverRequireIccidOnly()) {
      if (identity.resolvedVia !== "iccid" || !identity.installationId) {
        return reply.status(422).send({
          ok: false,
          message:
            "명령 폴링은 등록된 ICCID 쿼리만 허용됩니다(RECEIVER_REQUIRE_ICCID). ?iccid= 사용.",
          identity: {
            installationId: identity.installationId,
            resolvedVia: identity.resolvedVia,
          },
        });
      }
    }
    const installationId = identity.installationId ?? "";
    try {
      // HMI is polling commands → admin remote session is live on the device.
      if (
        installationId &&
        (await viewingState.isAdminSessionActive(installationId))
      ) {
        wsHub.broadcast({
          type: "admin_session_linked",
          installationId,
        });
        // The HMI knows now: a long window (30/60-min device) can shrink to 15 min.
        await viewingState.shortenRemoteWindowAfterPoll(installationId);
      }

      // OTA download URL uses the host the HMI called (api-dev / api), always https.
      const command = await commandService.poll(installationId, {
        otaBaseUrl: request.headers.host ? `https://${request.headers.host}` : undefined,
      });
      if (command.id) {
        server.log.info(
          {
            commandId: command.id,
            installationId,
            resolvedVia: identity.resolvedVia,
            module: command.module,
          },
          "Command polled by device",
        );
      }
      // Same flag as the telemetry ACK. HMI 2.5.2+ also reads it here, so it stops
      // polling as soon as the window closes instead of at the next telemetry ACK
      // (up to 60 min of 1-min polls on a 60-min device).
      const adminSessionActive = installationId
        ? (await viewingState.isAdminSessionActive(installationId)) ||
          (await commandService.hasPending(installationId))
        : false;
      return reply.send({ ...command, adminSessionActive });
    } catch (error) {
      if (error instanceof CommandError) {
        return reply
          .status(error.httpStatus)
          .send({ code: error.code, message: error.message });
      }
      server.log.error(
        { error, installationId, iccid: q.iccid },
        "Failed to poll command",
      );
      return reply.status(500).send({ message: "Failed to poll command" });
    }
  });

  // Device ACK
  server.post("/commands/ack", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const parsed = ackSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        message: "Invalid ACK body",
        errors: parsed.error.flatten(),
      });
    }
    try {
      const updated = await commandService.ack(parsed.data);
      server.log.info(
        {
          commandId: updated.id,
          installationId: updated.installationId,
          status: updated.status,
          idempotent: updated.idempotent,
        },
        "ACK processed",
      );
      wsHub.broadcast({
        type: "command_acked",
        commandId: updated.id,
        status: updated.status,
        installationId: updated.installationId,
      });
      return reply.send({ command: updated });
    } catch (error) {
      if (error instanceof CommandError) {
        return reply
          .status(error.httpStatus)
          .send({ code: error.code, message: error.message });
      }
      server.log.error({ error }, "Failed to ack command");
      return reply.status(500).send({ message: "Failed to ack command" });
    }
  });

  // Device -> OTA progress / result (HMI ota_manager.c). Same auth and ICCID
  // rules as the command poll.
  server.post("/ota/status", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const parsed = otaStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "Invalid OTA status body", errors: parsed.error.flatten() });
    }
    const body = parsed.data;
    const identity = await resolveInstallationIdForReceiver({ iccid: body.iccid });
    if (!identity.installationId || (receiverRequireIccidOnly() && identity.resolvedVia !== "iccid")) {
      return reply.status(422).send({ ok: false, message: "unknown iccid" });
    }
    const event = await otaStatusService.record(identity.installationId, {
      commandId: body.id,
      state: body.state,
      percent: body.percent,
      fw: body.fw,
      target: body.target,
      stage: body.stage,
      error: body.error,
    });
    // A report proves the HMI has the command even if its ACK was lost.
    await commandService.noteOtaReport(body.id, body.state);
    server.log.info(
      {
        installationId: identity.installationId,
        commandId: event.commandId,
        state: event.state,
        fw: event.fw,
        target: event.target,
        stage: event.stage,
        error: event.error,
      },
      "OTA status",
    );
    wsHub.broadcast({ type: "device_updated", installationId: identity.installationId });
    return reply.send({ ok: true });
  });

  // Device -> per-order harmonic currents (+ voltages, optional) (200A, hourly + refreshHarmonics).
  // Same auth and ICCID rules as the OTA status.
  server.post("/harmonics", async (request, reply) => {
    if (!hasValidApiKey(request)) {
      return reply.status(401).send({ message: "Unauthorized" });
    }
    const obj = parseJsonObject(request.body);
    if (!obj) {
      return reply.status(400).send({ message: "Invalid JSON body" });
    }
    const parsed = receiverHarmonicsSchema.safeParse(obj);
    if (!parsed.success) {
      return reply.status(400).send({ message: "Invalid harmonics body", errors: parsed.error.flatten() });
    }
    const body = parsed.data;
    const identity = await resolveReceiverIdentity({ iccid: body.iccid });
    if (!identity.installationId || (receiverRequireIccidOnly() && identity.resolvedVia !== "iccid")) {
      return reply.status(422).send({ ok: false, message: "unknown iccid" });
    }
    const recordedAt = harmonicRecordedAt(body.ts, new Date());
    const record = await harmonicService.record(identity.installationId, {
      recordedAt,
      source: body.source ?? "hourly",
      orders: body.orders,
      uncomp: body.uncomp,
      comp: body.comp,
      ...(body.volt
        ? {
            volt: {
              a: body.volt.a,
              b: body.volt.b,
              c: body.volt.c,
              recordedAt: harmonicVoltRecordedAt(recordedAt, body.ts, body.volt.ts),
            },
          }
        : {}),
    });
    server.log.info(
      {
        installationId: identity.installationId,
        source: record.source,
        orders: record.orders.length,
        volt: record.volt != null,
      },
      "Harmonics received",
    );
    wsHub.broadcast({ type: "harmonics_updated", installationId: identity.installationId });
    return reply.send({ ok: true });
  });

  // UI history
  server.get(
    "/commands/history",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { installationId, limit, power } = request.query as {
        installationId?: string;
        limit?: string;
        power?: string;
      };
      const parsedLimit = limit ? Number.parseInt(limit, 10) : 50;
      try {
        const commands = await commandService.history({
          installationId: installationId ?? "",
          limit: Number.isFinite(parsedLimit) ? parsedLimit : 50,
          power: power ?? null,
        });
        return reply.send({ commands, policy: commandService.policy });
      } catch (error) {
        if (error instanceof CommandError) {
          return reply
            .status(error.httpStatus)
            .send({ code: error.code, message: error.message });
        }
        server.log.error(
          { error, installationId },
          "Failed to load command history",
        );
        return reply
          .status(500)
          .send({ message: "Failed to load command history" });
      }
    },
  );
};
