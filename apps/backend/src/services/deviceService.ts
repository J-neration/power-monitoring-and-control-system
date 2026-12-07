import { siteRegistry } from "../data/deviceRegistry.js";
import { type Device } from "../../prisma/generated/client/client.js";
import { canSeeIccid, type UserContext } from "../modules/auth/auth.types.js";
import {
  iccidConflictWhere,
  iccidLookupCandidates,
  normalizeIccid,
  pickPreferredIccidMatch,
} from "../lib/iccid.js";
import { isCommLost } from "../lib/commStatus.js";
import { prisma } from "../lib/prisma.js";
import { postPeriodMinFromLte } from "../lib/remoteReach.js";

export { normalizeIccid, iccidLookupCandidates } from "../lib/iccid.js";

export type DeviceStatus =
  | "standby"
  | "start"
  | "running"
  | "fault"
  | "offline";

/* =========================================================
 * Registry lookup: device_id -> {site, installation}
 * ========================================================= */

type RegistryHit = {
  site: {
    siteId: string;
    name: string;
    client: string;
    region: string;
    address: string;
  };
  installation: {
    id: string;
    label: string;
    model?: string;
    deviceCapacity?: number;
  };
};

const findRegistryByDeviceId = (deviceId: string): RegistryHit | undefined => {
  for (const site of siteRegistry) {
    const inst = site.installations.find((x) => x.id === deviceId);
    if (inst) {
      return {
        site: {
          siteId: site.siteId,
          name: site.name,
          client: site.client,
          region: site.region,
          address: site.address,
        },
        installation: {
          id: inst.id,
          label: inst.label,
          model: inst.device?.model,
          deviceCapacity: inst.device?.capacity,
        },
      };
    }
  }
  return undefined;
};

/** HMI 가 미등록 ICCID 로 접속하면 자동으로 만드는 현장 */
const UNKNOWN_SITE_ID = "unknown";

/** 이 설치지점이 HMI 로부터 받은 데이터가 하나라도 있는지 (ICCID 등록 시 Unknown 인계 판단용) */
const installationHasData = async (installationId: string) => {
  const [device, telemetry, harmonics, faultLogs, faultStates, commands, settings] = await Promise.all([
    prisma.device.findUnique({ where: { installationId }, select: { lastSeenAt: true } }),
    prisma.telemetryRecord.count({ where: { installationId }, take: 1 }),
    prisma.harmonicRecord.count({ where: { installationId }, take: 1 }),
    prisma.moduleFaultLog.count({ where: { installationId }, take: 1 }),
    prisma.moduleFaultState.count({ where: { installationId }, take: 1 }),
    prisma.deviceCommand.count({ where: { installationId }, take: 1 }),
    prisma.installationDeviceSettings.count({ where: { installationId }, take: 1 }),
  ]);
  return (
    device?.lastSeenAt != null ||
    telemetry + harmonics + faultLogs + faultStates + commands + settings > 0
  );
};

const ensureUnknownSiteAndInstallation = async (deviceId: string) => {
  await prisma.site.upsert({
    where: { id: "unknown" },
    update: { name: "Unknown", client: "unknown", region: "기타", address: "Unknown" },
    create: { id: "unknown", name: "Unknown", client: "unknown", region: "기타", address: "Unknown" },
  });

  await prisma.installation.upsert({
    where: { id: deviceId },
    update: { siteId: "unknown", label: "UNKNOWN" },
    create: { id: deviceId, siteId: "unknown", label: "UNKNOWN" },
  });
};

/* =========================================================
 * Parsing helpers
 * ========================================================= */

const KNOWN_DEVICE_MODELS = new Set(["psta", "paf", "psvg"]);

/** HMI가 보낸 model 문자열 정규화. 알려진 값만 허용, 나머지는 undefined (레지스트리/기본값 사용) */
const modelFromPayload = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const s = value.trim().toLowerCase();
  return KNOWN_DEVICE_MODELS.has(s) ? s : undefined;
};

const toNumber = (value?: number | string) => {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const toInteger = (value?: number | string) => {
  const n = toNumber(value);
  return n === undefined ? undefined : Math.trunc(n);
};

/** HMI Unix 시각(초 또는 ms). 없거나 비정상이면 서버 수신 시각 */
const eventTimeFromPayload = (payload: {
  timestamp?: number | string;
  ts?: number | string;
}): Date => {
  const n = toNumber(payload.timestamp ?? payload.ts);
  if (n === undefined) return new Date();
  const sec = n > 10_000_000_000 ? n / 1000 : n;
  if (!Number.isFinite(sec) || sec < 1_000_000_000 || sec > 4_000_000_000) {
    return new Date();
  }
  return new Date(sec * 1000);
};

const toStatus = (value?: number | string): DeviceStatus | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }
  const parsed =
    typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  switch (parsed) {
    case 0:
      return "standby";
    case 1:
      return "start";
    case 2:
      return "running";
    case 3:
      return "fault";
    case 4:
      return "offline";
    default:
      return undefined;
  }
};

const toFloatArray = (value?: unknown): number[] | undefined => {
  let arr: unknown = value;
  if (typeof arr === "string") {
    try {
      arr = JSON.parse(arr);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(arr)) return undefined;
  const parsed = (arr as unknown[])
    .map((entry) => {
      if (typeof entry === "number") return Number.isFinite(entry) ? entry : undefined;
      if (typeof entry === "string") {
        const n = Number.parseFloat(entry);
        return Number.isFinite(n) ? n : undefined;
      }
      return undefined;
    })
    .filter((e): e is number => e !== undefined);
  return parsed.length > 0 ? parsed : undefined;
};

const toStatusList = (value?: unknown): number[] | undefined => {
  let arr: unknown = value;

  // HMI가 "[2,2,2,0]" 처럼 문자열로 보내는 경우 파싱
  if (typeof arr === "string") {
    try {
      arr = JSON.parse(arr);
    } catch {
      return undefined;
    }
  }

  if (!Array.isArray(arr)) {
    return undefined;
  }

  const parsed = (arr as unknown[])
    .map((entry) => {
      if (typeof entry === "number") {
        return Number.isFinite(entry) ? entry : undefined;
      }
      if (typeof entry === "string") {
        const numberValue = Number.parseInt(entry, 10);
        return Number.isFinite(numberValue) ? numberValue : undefined;
      }
      return undefined;
    })
    .filter((entry): entry is number => entry !== undefined);
  return parsed.length > 0 ? parsed : undefined;
};

/* =========================================================
 * Status logic — 설치된 모듈(≠ MOD_OFFLINE:4) 중 최악 상태
 *   fault(3) > start(1) > standby(0) > running(2) > offline(설치 없음)
 * ========================================================= */
const MODULE_STATUS_PRIORITY: Record<number, number> = {
  3: 4, // fault    — 최악
  1: 3, // start
  0: 2, // standby
  2: 1, // running  — 최선
};

export const deriveDeviceStatus = (moduleStatus?: number[]): DeviceStatus | undefined => {
  if (!moduleStatus || moduleStatus.length === 0) return undefined;

  const installed = moduleStatus.filter((m) => m !== 4);
  if (installed.length === 0) return "offline";

  const worst = installed.reduce((prev, cur) => {
    const p = MODULE_STATUS_PRIORITY[prev] ?? 0;
    const c = MODULE_STATUS_PRIORITY[cur] ?? 0;
    return c > p ? cur : prev;
  });

  return toStatus(worst) ?? "offline";
};

export const withLiveDeviceFields = <
  T extends { moduleStatus: number[] | null; lastSeenAt: Date | null },
>(
  device: T,
  moduleType?: string | null,
  /** InstallationDeviceSettings.lte (Json). 화면이 통신 끊김 기준을 장비 전송 주기로 잡는 데 쓴다 */
  lte?: unknown,
) => {
  const postPeriodMin = postPeriodMinFromLte(lte);
  return {
    ...device,
    moduleType: moduleType ?? null,
    /** 장비가 보고한 텔레메트리 전송 주기(분). 보고 전이면 null (= 10분으로 본다) */
    postPeriodMin,
    status: deriveDeviceStatus(device.moduleStatus ?? undefined) ?? "offline",
    commLost: isCommLost(device.lastSeenAt, Date.now(), postPeriodMin),
  };
};

const withLiveFields = <T extends { moduleStatus: number[] | null; lastSeenAt: Date | null }>(
  d: T,
) => withLiveDeviceFields(d);

const deviceWithSiteInclude = {
  installation: {
    include: {
      site: true,
      deviceSettings: { select: { moduleType: true, lte: true } },
    },
  },
} as const;

function withModuleType<
  T extends {
    moduleStatus: number[] | null;
    lastSeenAt: Date | null;
    installation: {
      deviceSettings?: { moduleType: string; lte?: unknown } | null;
      iccid: string | null;
      siteId: string;
    };
  },
>(d: T, ctx: UserContext) {
  // SIM ICCID 는 관리자·출고검사에게만 보인다 (siteService 와 같은 규칙).
  const { deviceSettings, iccid, ...rest } = d.installation;
  const installation = canSeeIccid(ctx, rest.siteId) ? { ...rest, iccid } : rest;
  return withLiveDeviceFields(
    { ...d, installation },
    deviceSettings?.moduleType ?? null,
    deviceSettings?.lte,
  );
}

/* ─── 권한별 Device WHERE 필터 (site 경로로) ─────── */
const deviceWhereFilter = (ctx: UserContext) => {
  if (ctx.role === "ADMIN" || ctx.role === "VIEWER" || ctx.role === "INSPECTOR") return {};
  if (ctx.role === "CLIENT")
    return { installation: { site: { client: ctx.clientKey } } };
  return { installation: { site: { id: ctx.siteId } } }; // SITE
};

const canAccessDevice = (
  ctx: UserContext,
  siteClient: string,
  siteId: string
) => {
  if (ctx.role === "ADMIN" || ctx.role === "VIEWER" || ctx.role === "INSPECTOR") return true;
  if (ctx.role === "CLIENT") return siteClient === ctx.clientKey;
  return siteId === ctx.siteId;
};

const findInstallationIdByIccidCandidates = async (
  iccidNorm: string,
): Promise<string | null> => {
  const exact = iccidLookupCandidates(iccidNorm);
  if (exact.length === 0) return null;

  const orFilters: Array<{ iccid: { in: string[] } | { startsWith: string } }> =
    [{ iccid: { in: exact } }];

  // DB에 20자리(또는 …F), 조회키가 19자리인 경우
  if (/^\d{19}$/.test(iccidNorm)) {
    orFilters.push({ iccid: { startsWith: iccidNorm } });
  }

  const rows = await prisma.installation.findMany({
    where: { OR: orFilters },
    select: { id: true, iccid: true, siteId: true },
  });

  const filtered = rows.filter((r) => {
    if (!r.iccid) return false;
    if (exact.includes(r.iccid)) return true;
    if (!/^\d{19}$/.test(iccidNorm)) return false;
    if (r.iccid.length > 20) return false;
    return (
      r.iccid === iccidNorm ||
      r.iccid.startsWith(iccidNorm) ||
      (/^\d{19}F$/i.test(r.iccid) && r.iccid.slice(0, 19) === iccidNorm)
    );
  });

  return pickPreferredIccidMatch(filtered)?.id ?? null;
};

export type ReceiverIdentityResolution = {
  installationId: string | null;
  resolvedVia: "iccid" | "explicit" | null;
};

/**
 * /receiver 텔레메트리·명령 폴링용: 최종 Installation.id 결정.
 * 1) iccid → DB Installation.iccid 매핑
 * 2) 없으면 device_id / installationId (기존 HMI 호환)
 */
/**
 * ICCID로 Installation·Device 보장 (미등록 시 unknown 사이트에 자동 생성).
 * POST /receiver/faults* — 미등록 ICCID 자동 프로비저닝용 (수신 라우트는 x-api-key 필수).
 */
export const getInstallationIdByIccid = async (
  iccidRaw: string,
): Promise<string | null> => {
  const iccid = normalizeIccid(iccidRaw);
  if (!iccid) return null;
  return findInstallationIdByIccidCandidates(iccid);
};

export const ensureInstallationForIccid = async (
  iccidRaw: string,
): Promise<
  | { ok: true; installationId: string; created: boolean }
  | { ok: false; error: "INVALID_ICCID" }
> => {
  const iccid = normalizeIccid(iccidRaw);
  if (!iccid) return { ok: false, error: "INVALID_ICCID" };

  const existingId = await findInstallationIdByIccidCandidates(iccid);
  if (existingId) {
    await prisma.device.upsert({
      where: { installationId: existingId },
      update: {},
      create: {
        installationId: existingId,
        lastIp: "unknown",
        lastSeenAt: null,
      },
    });
    return { ok: true, installationId: existingId, created: false };
  }

  await prisma.site.upsert({
    where: { id: "unknown" },
    update: { name: "Unknown", client: "unknown", region: "기타", address: "Unknown" },
    create: { id: "unknown", name: "Unknown", client: "unknown", region: "기타", address: "Unknown" },
  });

  const inst = await prisma.installation.create({
    data: {
      id: `lte-${iccid}`,
      siteId: "unknown",
      label: `Auto (ICCID …${iccid.slice(-4)})`,
      iccid,
    },
    select: { id: true },
  });

  await prisma.device.upsert({
    where: { installationId: inst.id },
    update: {},
    create: {
      installationId: inst.id,
      lastIp: "unknown",
      lastSeenAt: null,
    },
  });

  return {
    ok: true,
    installationId: inst.id,
    created: true,
  };
};

export const resolveInstallationIdForReceiver = async (input: {
  iccid?: string | null;
  device_id?: string | null;
  installationId?: string | null;
}): Promise<ReceiverIdentityResolution> => {
  const iccidNorm = normalizeIccid(input.iccid);
  if (iccidNorm) {
    const id = await findInstallationIdByIccidCandidates(iccidNorm);
    if (id) return { installationId: id, resolvedVia: "iccid" };
  }
  const explicit =
    (typeof input.device_id === "string" ? input.device_id.trim() : "") ||
    (typeof input.installationId === "string" ? input.installationId.trim() : "") ||
    "";
  if (explicit) return { installationId: explicit, resolvedVia: "explicit" };
  return { installationId: null, resolvedVia: null };
};

export const deviceService = {
  /* =====================================================
   * Device(telemetry) list/get
   * - installation/site info는 include로 붙여서 반환
   * ===================================================== */
  list: async (ctx: UserContext) => {
    const rows = await prisma.device.findMany({
      where: deviceWhereFilter(ctx),
      orderBy: { installationId: "asc" },
      include: deviceWithSiteInclude,
    });
    return rows.map((d) => withModuleType(d, ctx));
  },

  get: async ({ id }: { id: string }, ctx: UserContext) => {
    const d = await prisma.device.findUnique({
      where: { installationId: id },
      include: deviceWithSiteInclude,
    });
    if (!d) return null;
    if (!canAccessDevice(ctx, d.installation.site.client, d.installation.siteId))
      return null;
    return withModuleType(d, ctx);
  },

  /** 수신 직전 모듈 상태. 행이 없으면 null (첫 수신은 알림하지 않음). */
  getStoredModuleStatus: async (installationId: string): Promise<number[] | null> => {
    const row = await prisma.device.findUnique({
      where: { installationId },
      select: { moduleStatus: true },
    });
    return row?.moduleStatus ?? null;
  },

  /** 수신 직전 온도. 행이 없으면 둘 다 null. */
  getStoredTemperatures: async (
    installationId: string,
  ): Promise<{ areaTemp: number[] | null; moduleTemp: number[] | null }> => {
    const row = await prisma.device.findUnique({
      where: { installationId },
      select: { areaTemp: true, moduleTemp: true },
    });
    return {
      areaTemp: row?.areaTemp ?? null,
      moduleTemp: row?.moduleTemp ?? null,
    };
  },

  /* =====================================================
   * Main entry: upsert telemetry from HMI payload
   * - Ensures Site/Installation exist (from registry)
   * - Upserts Device telemetry row by installationId
   * ===================================================== */
  upsertFromPayload: async (payload: {
    device_id?: string;
    value?: number | string;
    moduleStatus?: unknown;         // HMI: JSON array
    numOfMods?: number | string;
    ip?: string;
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
    /** HMI 펌웨어가 보내는 장치 유형 (psta | paf | psvg). 있으면 레지스트리보다 우선 */
    model?: string;
    /** OTA 지원 펌웨어만 보낸다: 실행 버전, OTA 가능 여부, OTA 레코드 상태 */
    fw?: unknown;
    otaCapable?: unknown;
    otaState?: unknown;
    /** 화면 데이터 번호와 화면 데이터 OTA 지원 여부 (HMI 2.4.1~) */
    assetVersion?: unknown;
    assetOta?: unknown;
    /** Unix 초(또는 ms). 있으면 lastSeenAt·TelemetryRecord.recordedAt에 사용 */
    timestamp?: number | string;
    ts?: number | string;
  }) => {
    const installationId = payload.device_id?.trim();
    if (!installationId) {
      return null;
    }

    const eventAt = eventTimeFromPayload(payload);

    const reg = findRegistryByDeviceId(installationId);

    const lastValue = toNumber(payload.value);
    const moduleStatus = toStatusList(payload.moduleStatus);
    const numOfMods = toNumber(payload.numOfMods);

    const vL1 = toNumber(payload.vL1);
    const vL2 = toNumber(payload.vL2);
    const vL3 = toNumber(payload.vL3);

    const gridCurrentL1 = toNumber(payload.gridCurrentL1);
    const gridCurrentL2 = toNumber(payload.gridCurrentL2);
    const gridCurrentL3 = toNumber(payload.gridCurrentL3);

    const loadCurrentL1 = toNumber(payload.loadCurrentL1);
    const loadCurrentL2 = toNumber(payload.loadCurrentL2);
    const loadCurrentL3 = toNumber(payload.loadCurrentL3);

    const gridCurrentN = toNumber(payload.gridCurrentN);
    const loadCurrentN = toNumber(payload.loadCurrentN);

    const loadCurrentTHDL1 = toNumber(payload.loadCurrentTHDL1);
    const loadCurrentTHDL2 = toNumber(payload.loadCurrentTHDL2);
    const loadCurrentTHDL3 = toNumber(payload.loadCurrentTHDL3);

    const uncompS = toNumber(payload.uncompS);
    const uncompP = toNumber(payload.uncompP);
    const uncompQ = toNumber(payload.uncompQ);
    const uncompH = toNumber(payload.uncompH);

    const compS = toNumber(payload.compS);
    const compP = toNumber(payload.compP);
    const compQ = toNumber(payload.compQ);
    const compH = toNumber(payload.compH);

    const tpf1 = toNumber(payload.tpf1);
    const tpf2 = toNumber(payload.tpf2);
    const dpf1 = toNumber(payload.dpf1);
    const dpf2 = toNumber(payload.dpf2);

    const gridCurrentTHDL1 = toNumber(payload.gridCurrentTHDL1);
    const gridCurrentTHDL2 = toNumber(payload.gridCurrentTHDL2);
    const gridCurrentTHDL3 = toNumber(payload.gridCurrentTHDL3);

    const areaTemp = toFloatArray(payload.areaTemp);
    const moduleTemp = toFloatArray(payload.moduleTemp);
    const fanSpeed = toFloatArray(payload.fanSpeed);
    const totalCapacity = toNumber(payload.totalCapacity);
    const operatingCapacity = toNumber(payload.operatingCapacity);
    const reactivePowerCapacity = toNumber(payload.reactivePowerCapacity);
    const availableMargin = toNumber(payload.availableMargin);
    const csq = toInteger(payload.csq);
    const rsrp = toNumber(payload.rsrp);
    // OTA fields go to the Device snapshot only (not to TelemetryRecord).
    const shortStr = (v: unknown, max: number) =>
      typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
    const fwVersion = shortStr(payload.fw, 32);
    const otaState = shortStr(payload.otaState, 32);
    const assetVersion =
      typeof payload.assetVersion === "number" &&
      Number.isInteger(payload.assetVersion) &&
      payload.assetVersion >= 0 &&
      payload.assetVersion <= 0xffff
        ? payload.assetVersion
        : undefined;
    const otaFields = {
      ...(fwVersion !== undefined ? { fwVersion } : {}),
      ...(typeof payload.otaCapable === "boolean" ? { otaCapable: payload.otaCapable } : {}),
      ...(otaState !== undefined ? { otaState } : {}),
      ...(assetVersion !== undefined ? { assetVersion } : {}),
      ...(typeof payload.assetOta === "boolean" ? { assetOta: payload.assetOta } : {}),
    };

    return prisma.$transaction(async (tx) => {
      // 1) Ensure Site + Installation exist
      if (reg) {
        await tx.site.upsert({
          where: { id: reg.site.siteId },
          update: {
            name: reg.site.name,
            client: reg.site.client,
            region: reg.site.region,
            address: reg.site.address,
          },
          create: {
            id: reg.site.siteId,
            name: reg.site.name,
            client: reg.site.client,
            region: reg.site.region,
            address: reg.site.address,
          },
        });

        await tx.installation.upsert({
          where: { id: installationId },
          update: {
            siteId: reg.site.siteId,
            label: reg.installation.label,
          },
          create: {
            id: installationId,
            siteId: reg.site.siteId,
            label: reg.installation.label,
          },
        });
      } else {
        // siteRegistry에 없더라도 DB에 이미 등록된 설치지점이면 그대로 사용
        const existingInst = await tx.installation.findUnique({
          where: { id: installationId },
          select: { id: true },
        });
        if (!existingInst) {
          // 완전히 미등록 장치 → "unknown" 사이트로 자동 생성
          await ensureUnknownSiteAndInstallation(installationId);
        }
      }

      // 2) Upsert Device telemetry by installationId
      const model =
        modelFromPayload(payload.model) ??
        reg?.installation.model ??
        "psvg";
      const deviceCapacity = reg?.installation.deviceCapacity ?? 200;

      // 공통 측정값 객체 (Device upsert + TelemetryRecord insert 양쪽에서 사용)
      const telemetryFields = {
        ...(moduleStatus !== undefined ? { moduleStatus } : {}),
        ...(numOfMods !== undefined ? { numOfMods: Math.trunc(numOfMods) } : {}),
        ...(vL1 !== undefined ? { vL1 } : {}),
        ...(vL2 !== undefined ? { vL2 } : {}),
        ...(vL3 !== undefined ? { vL3 } : {}),
        ...(gridCurrentL1 !== undefined ? { gridCurrentL1 } : {}),
        ...(gridCurrentL2 !== undefined ? { gridCurrentL2 } : {}),
        ...(gridCurrentL3 !== undefined ? { gridCurrentL3 } : {}),
        ...(loadCurrentL1 !== undefined ? { loadCurrentL1 } : {}),
        ...(loadCurrentL2 !== undefined ? { loadCurrentL2 } : {}),
        ...(loadCurrentL3 !== undefined ? { loadCurrentL3 } : {}),
        ...(gridCurrentN !== undefined ? { gridCurrentN } : {}),
        ...(loadCurrentN !== undefined ? { loadCurrentN } : {}),
        ...(loadCurrentTHDL1 !== undefined ? { loadCurrentTHDL1 } : {}),
        ...(loadCurrentTHDL2 !== undefined ? { loadCurrentTHDL2 } : {}),
        ...(loadCurrentTHDL3 !== undefined ? { loadCurrentTHDL3 } : {}),
        ...(gridCurrentTHDL1 !== undefined ? { gridCurrentTHDL1 } : {}),
        ...(gridCurrentTHDL2 !== undefined ? { gridCurrentTHDL2 } : {}),
        ...(gridCurrentTHDL3 !== undefined ? { gridCurrentTHDL3 } : {}),
        ...(uncompS !== undefined ? { uncompS } : {}),
        ...(uncompP !== undefined ? { uncompP } : {}),
        ...(uncompQ !== undefined ? { uncompQ } : {}),
        ...(uncompH !== undefined ? { uncompH } : {}),
        ...(compS !== undefined ? { compS } : {}),
        ...(compP !== undefined ? { compP } : {}),
        ...(compQ !== undefined ? { compQ } : {}),
        ...(compH !== undefined ? { compH } : {}),
        ...(tpf1 !== undefined ? { tpf1 } : {}),
        ...(tpf2 !== undefined ? { tpf2 } : {}),
        ...(dpf1 !== undefined ? { dpf1 } : {}),
        ...(dpf2 !== undefined ? { dpf2 } : {}),
        ...(areaTemp !== undefined ? { areaTemp } : {}),
        ...(moduleTemp !== undefined ? { moduleTemp } : {}),
        ...(fanSpeed !== undefined ? { fanSpeed } : {}),
        ...(totalCapacity !== undefined ? { totalCapacity } : {}),
        ...(operatingCapacity !== undefined ? { operatingCapacity } : {}),
        ...(reactivePowerCapacity !== undefined ? { reactivePowerCapacity } : {}),
        ...(availableMargin !== undefined ? { availableMargin } : {}),
        ...(csq !== undefined ? { csq } : {}),
        ...(rsrp !== undefined ? { rsrp } : {}),
      };

      // 2) Device 최신 스냅샷 upsert
      const device = await tx.device.upsert({
        where: { installationId },
        update: {
          model,
          capacity: deviceCapacity,
          lastSeenAt: eventAt,
          ...(payload.ip ? { lastIp: payload.ip } : {}),
          ...(lastValue !== undefined ? { lastValue } : {}),
          ...telemetryFields,
          ...otaFields,
        },
        create: {
          installationId,
          model,
          capacity: deviceCapacity,
          lastSeenAt: eventAt,
          ...(payload.ip ? { lastIp: payload.ip } : {}),
          ...(lastValue !== undefined ? { lastValue } : {}),
          ...telemetryFields,
          ...otaFields,
        },
      });

      // 3) TelemetryRecord 이력 INSERT
      await tx.telemetryRecord.create({
        data: {
          installationId,
          recordedAt: eventAt,
          ...telemetryFields,
        },
      });

      return device;
    });
  },

  /** 관리자: Installation에 USIM ICCID 등록·해제 (HMI는 iccid만내도 됨) */
  setInstallationIccid: async (
    installationId: string,
    iccid: string | null,
  ): Promise<
    | {
        ok: true;
        /** Unknown 자동 생성분을 정리한 방법: moved = 그 데이터를 이 설치지점으로 가져옴, discarded = 지움 */
        unknownTakeover?: "moved" | "discarded";
      }
    | { ok: false; error: "NOT_FOUND" | "ICCID_IN_USE" }
  > => {
    const inst = await prisma.installation.findUnique({
      where: { id: installationId },
    });
    if (!inst) return { ok: false, error: "NOT_FOUND" };

    const norm =
      iccid === null || iccid === undefined || String(iccid).trim() === ""
        ? null
        : normalizeIccid(iccid);
    if (!norm) {
      await prisma.installation.update({
        where: { id: installationId },
        data: { iccid: null },
      });
      return { ok: true };
    }

    const conflicts = await prisma.installation.findMany({
      where: {
        NOT: { id: installationId },
        ...iccidConflictWhere(norm),
      },
      select: { id: true, siteId: true },
    });
    // 실제 현장(Unknown 아님)에 등록된 ICCID 는 지금처럼 거절한다.
    if (conflicts.some((c) => c.siteId !== UNKNOWN_SITE_ID)) {
      return { ok: false, error: "ICCID_IN_USE" };
    }

    if (conflicts.length === 0) {
      await prisma.installation.update({
        where: { id: installationId },
        data: { iccid: norm },
      });
      return { ok: true };
    }

    /*
     * 같은 ICCID 가 Unknown 자동 생성분(lte-…)에만 있다 = 등록 전에 HMI 가 먼저 통신한 경우.
     * - 이 설치지점이 아직 빈 껍데기(받은 데이터 없음)면: Unknown 쪽 설치지점을 이 자리로 옮긴다.
     *   (이 설치지점을 지우고, Unknown 행의 id·현장·이름 등을 이 설치지점 값으로 바꾼다.
     *    이력·고장·고조파 등은 FK ON UPDATE CASCADE 로 함께 따라온다.)
     * - 이 설치지점에 이미 데이터가 있으면: 그 이력을 지키고 Unknown 자동 생성분은 지운다.
     */
    const [auto, ...extra] = conflicts;
    const hasData = await installationHasData(installationId);
    await prisma.$transaction(async (tx) => {
      if (hasData) {
        await tx.installation.deleteMany({ where: { id: { in: conflicts.map((c) => c.id) } } });
        await tx.installation.update({ where: { id: installationId }, data: { iccid: norm } });
        return;
      }
      if (extra.length > 0) {
        await tx.installation.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } });
      }
      await tx.installation.delete({ where: { id: installationId } });
      await tx.installation.update({
        where: { id: auto.id },
        data: {
          id: inst.id,
          siteId: inst.siteId,
          label: inst.label,
          moduleName: inst.moduleName,
          historyVisible: inst.historyVisible,
          maintenanceSince: inst.maintenanceSince,
          maintenanceUntil: inst.maintenanceUntil,
          maintenanceBy: inst.maintenanceBy,
          maintenanceNote: inst.maintenanceNote,
          iccid: norm,
        },
      });
    });
    return { ok: true, unknownTakeover: hasData ? "discarded" : "moved" };
  },

  /* =====================================================
   * 시계열 이력 조회: 최근 N시간 readings
   * ===================================================== */
  getReadings: async (
    { id, hours = 24 }: { id: string; hours?: number },
    ctx: UserContext
  ) => {
    // 장비에 대한 접근 권한 먼저 확인
    const d = await prisma.device.findUnique({
      where: { installationId: id },
      include: { installation: { include: { site: true } } },
    });
    if (!d) return null;
    if (!canAccessDevice(ctx, d.installation.site.client, d.installation.siteId))
      return null;

    const clampedHours = Math.min(Math.max(hours, 1), 336); // 1h ~ 14일
    const since = new Date(Date.now() - clampedHours * 60 * 60 * 1000);
    return prisma.telemetryRecord.findMany({
      // receivedAt 은 집계 전용. 이 조회는 마이그레이션 전에도 기존 컬럼만 읽는다.
      omit: { receivedAt: true },
      where: {
        installationId: id,
        recordedAt: { gte: since },
      },
      orderBy: { recordedAt: "asc" },
    });
  },
};
