"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWsEvents } from "../hooks/useWsEvents";
import {
  HARMONIC_SETTING_SLOTS,
  type DeviceSettingsSnapshot,
  type HarmonicSettingRow,
  type ModuleType,
} from "../lib/deviceSettingsFields";
import {
  HARMONIC_FIELD_RULES,
  isValidHarmonicValue,
  parseHarmonicFieldKey,
  type HarmonicFieldKind,
} from "../lib/harmonicSettingFields";
import { StatusCard, type StatusBanner } from "./DeviceSettingsPanel";
import ModuleSlotGrid, { hasVisibleModuleSlots } from "./ModuleSlotGrid";
import { commandDeadlineMs, commandTtlText, useCommandWatch } from "../lib/commandExpiry";

type Props = {
  installationId: string;
  requestedBy?: string;
  numOfMods?: number;
  moduleStatus?: number[];
  moduleCapacity?: number[];
  capUnit?: string;
};

type LoadState =
  | { status: "loading" }
  /** 설정 스냅샷이 아직 없음 (moduleType 모름) */
  | { status: "empty" }
  | {
      status: "ready";
      moduleType: ModuleType;
      /** null = 한 번도 불러오지 않음 */
      harmonic: HarmonicSettingRow[] | null;
      harmonicUpdatedAt: string | null;
    };

type Fetched =
  | { harmonic: HarmonicSettingRow[] | null; harmonicUpdatedAt: string | null }
  | undefined;

/**
 * HMI 응답을 기다리는 명령. prevUpdatedAt = 보낼 때의 harmonicUpdatedAt:
 * ACK 뒤 이 값이 바뀐 스냅샷을 받아야 화면이 새 값을 보여 준다.
 */
type Pending = { id: string; prevUpdatedAt: string | null } & (
  | { kind: "load" }
  | { kind: "apply"; mod: number; sent: Record<string, number> }
  | { kind: "reset"; mod: number }
);

/** 서버가 알려 주는 펌웨어 업데이트 진행 상태 (backend otaStatusService.busy) */
type OtaBusy = { busy: false } | { busy: true; state: string; since: string };

const OTA_STATE_TEXT: Record<string, string> = {
  waiting: "HMI가 업데이트 명령을 가져가기 전",
  downloading: "다운로드 중",
  verified: "다운로드 검증 완료, 설치 준비 중",
  installing: "설치·재부팅·새 펌웨어 점검 중",
};

/** ACK 뒤 새 스냅샷을 다시 읽는 시점(ms). DeviceLteSettingsPanel 과 같음 */
const CONFIRM_DELAYS_MS = [0, 1000, 3000, 6000];

/** 숫자 칸 (사용 ON/OFF 는 토글) */
type NumKind = Exclude<HarmonicFieldKind, "en">;
const NUM_COLUMNS: { kind: NumKind; label: string }[] = [
  { kind: "ord", label: "차수" },
  { kind: "amp", label: "크기 (0~1.5)" },
  { kind: "deg", label: "위상 (°)" },
  { kind: "kcmp", label: "c_kcmp" },
];

/**
 * 적용 후 HMI 가 다시 읽어 보낸 값과 비교할 때의 허용 오차.
 * HMI 스냅샷은 크기·위상을 소수 둘째 자리로 보낸다 (장비 단위: 크기 1/4096, 위상 180/12868°).
 */
const READBACK_TOLERANCE: Record<HarmonicFieldKind, number> = {
  en: 0,
  ord: 0,
  amp: 0.006,
  deg: 0.02,
  kcmp: 0,
};

const SLOT_INDEXES = Array.from({ length: HARMONIC_SETTING_SLOTS }, (_, i) => i);

const fieldKey = (kind: HarmonicFieldKind, slot: number) => `${kind}${slot + 1}`;

function formatKst(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/** 저장된(HMI 가 보낸) 값 */
function baseNumber(row: HarmonicSettingRow, kind: NumKind, slot: number): number {
  return row[kind][slot];
}

/** 입력칸에 처음 보이는 글자 */
function formatBase(kind: NumKind, value: number): string {
  return kind === "amp" || kind === "deg" ? value.toFixed(2) : String(value);
}

function rangeText(kind: HarmonicFieldKind): string {
  const r = HARMONIC_FIELD_RULES[kind];
  return `${r.min}~${r.max}${r.integer ? " 정수" : ""}`;
}

/** 입력 글자 → 숫자. 비었거나 숫자가 아니면 NaN */
function parseInput(text: string): number {
  const t = text.trim();
  return t === "" ? Number.NaN : Number(t);
}

/** 크기·위상은 소수 둘째 자리까지 (HMI 가 다시 읽어 보내는 자릿수와 같게) */
const MAX_DECIMALS: Partial<Record<NumKind, number>> = { amp: 2, deg: 2 };

function tooManyDecimals(kind: NumKind, text: string): boolean {
  const max = MAX_DECIMALS[kind];
  if (max === undefined) return false;
  const m = /\.(\d+)$/.exec(text.trim());
  return m !== null && m[1].length > max;
}

/** 차수가 정해진 슬롯인지 (2~50) */
const hasOrder = (ord: number) => Number.isInteger(ord) && ord >= 2 && ord <= 50;

/**
 * 설정 탭 > 모듈 고조파 설정: HMI 고조파 설정 화면(harm_setting_200, 200A 전용).
 * - 불러오기 = refreshHarmonicSettings(module 0). HMI 가 모든 모듈 값을 읽어 스냅샷(settings.harmonic)을 올린다.
 * - 적용 = setHarmonic(module = 선택 모듈), 바뀐 값만. HMI 는 적용 뒤 다시 읽은 값을 올리고 ACK 한다.
 * - 기본값 복원 = setHarmonic { reset: 1 } (HMI 화면의 기본값 복원과 같음).
 * 평소 스냅샷(갱신·기본 설정 적용)에는 고조파 값이 없으므로, 화면은 마지막으로 받은 값을 보여 준다.
 */
export default function DeviceHarmonicSettingsPanel({
  installationId,
  requestedBy,
  numOfMods,
  moduleStatus,
  moduleCapacity,
  capUnit,
}: Props) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [selectedMod, setSelectedMod] = useState(0);
  /** 선택 모듈의 고친 칸: "amp3" → 입력 글자, "en3" → 켬/끔 */
  const [edits, setEdits] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [pendingExpiry, setPendingExpiry] = useState<{ deadline: number; ttl: string } | null>(null);
  const [status, setStatus] = useState<StatusBanner | null>(null);
  /** 펌웨어 업데이트 진행 중이면 불러오기·적용·복원을 막는다 */
  const [ota, setOta] = useState<OtaBusy>({ busy: false });
  /**
   * 고조파 설정 쓰기(적용·초기값 복원) 확인 창. 잘못된 값은 현장 공진·모듈 파손으로 이어질 수 있어
   * 관리자 허가·입회 하에서만 하도록 세 단계를 거친다:
   * 1 위험 경고 → 2 관리자 허가 확인 → 3 비밀번호(서버가 확인). send 는 실패 코드를 돌려준다(성공이면 undefined).
   */
  const [pwAsk, setPwAsk] = useState<{
    step: 1 | 2 | 3;
    summary: string;
    /** 1단계에 덧붙일 설명 (초기값 복원 내용 등) */
    extra?: string[];
    send: (password: string) => Promise<string | undefined>;
  } | null>(null);
  const [pwText, setPwText] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const fetchSettings = useCallback(async (): Promise<Fetched> => {
    try {
      const res = await fetch(
        `/api/devices/${encodeURIComponent(installationId)}/settings?t=${Date.now()}`,
        {
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Cache-Control": "no-cache" },
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        settings?: DeviceSettingsSnapshot | null;
        otaBusy?: OtaBusy;
        message?: string;
      };
      if (res.ok) setOta(data.otaBusy?.busy ? data.otaBusy : { busy: false });
      if (!res.ok) {
        setLoad({ status: "empty" });
        setStatus({
          tone: "err",
          title: "설정 조회 실패",
          detail: data.message ?? `HTTP ${res.status}`,
        });
        return undefined;
      }
      if (!data.settings) {
        setLoad({ status: "empty" });
        return undefined;
      }
      const harmonic = data.settings.harmonic ?? null;
      const harmonicUpdatedAt = data.settings.harmonicUpdatedAt ?? null;
      setLoad({
        status: "ready",
        moduleType: data.settings.moduleType,
        harmonic,
        harmonicUpdatedAt,
      });
      return { harmonic, harmonicUpdatedAt };
    } catch {
      setLoad({ status: "empty" });
      setStatus({
        tone: "err",
        title: "네트워크 오류",
        detail: "설정 스냅샷을 불러오지 못했습니다.",
      });
      return undefined;
    }
  }, [installationId]);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  useWsEvents((msg) => {
    // device_updated: 텔레메트리·업데이트 진행 보고마다 온다 → 업데이트 상태도 다시 확인
    if (
      (msg.type === "settings_updated" || msg.type === "device_updated") &&
      msg.installationId === installationId
    ) {
      void fetchSettings();
      return;
    }
    if (
      msg.type === "command_acked" &&
      msg.installationId === installationId &&
      pendingRef.current &&
      msg.commandId === pendingRef.current.id
    ) {
      onCommandDone(msg.commandId, msg.status, null);
    }
  });

  /**
   * HMI 는 스냅샷(settings.harmonic)을 올린 뒤 ACK 하지만, ACK 직후 한 번 읽은 응답에 새 값이
   * 없을 수 있다(조회 실패·순서 어긋남). harmonicUpdatedAt 이 보낼 때와 달라질 때까지 몇 번 다시 읽는다.
   * 끝내 못 받으면 undefined.
   */
  const waitForNewSnapshot = async (prevUpdatedAt: string | null): Promise<Fetched> => {
    let elapsed = 0;
    for (const at of CONFIRM_DELAYS_MS) {
      if (at > elapsed) {
        await new Promise((r) => window.setTimeout(r, at - elapsed));
        elapsed = at;
      }
      const fetched = await fetchSettings();
      if (fetched?.harmonic && fetched.harmonicUpdatedAt && fetched.harmonicUpdatedAt !== prevUpdatedAt) {
        return fetched;
      }
    }
    return undefined;
  };

  /** 적용한 값과 HMI 가 다시 읽어 보낸 값이 다른 칸 */
  const readbackMismatches = (row: HarmonicSettingRow | undefined, sent: Record<string, number>) => {
    const out: string[] = [];
    for (const [key, want] of Object.entries(sent)) {
      const parsed = parseHarmonicFieldKey(key);
      if (!parsed) continue;
      const slot = parsed.slot - 1;
      if (!row) {
        out.push(key);
        continue;
      }
      const got = parsed.kind === "en" ? (row.on[slot] ? 1 : 0) : row[parsed.kind][slot];
      if (Math.abs(got - want) > READBACK_TOLERANCE[parsed.kind] + 1e-9) {
        out.push(`${key}(요청 ${want}, HMI ${got})`);
      }
    }
    return out;
  };

  /** 대기 중 명령이 끝남: 실시간 알림(command_acked) 또는 직접 확인(useCommandWatch) */
  const onCommandDone = (cmdId: string, done: string, ackMessage: string | null) => {
    const cur = pendingRef.current;
    if (!cur || cur.id !== cmdId) return;
    pendingRef.current = null;
    setPending(null);

    const what =
      cur.kind === "load" ? "설정값 불러오기" : cur.kind === "reset" ? "제조사 초기값 복원" : "변경사항 적용";
    if (done !== "acked") {
      setStatus(
        done === "expired"
          ? {
              tone: "err",
              title: "명령 만료",
              detail: `HMI가 ${pendingExpiry?.ttl ?? "유효시간"} 안에 명령을 가져가지 않았습니다. HMI 통신 상태를 확인한 뒤 다시 시도하세요.`,
            }
          : done === "cancelled"
            ? { tone: "err", title: "명령 취소됨" }
            : {
                tone: "err",
                title: `${what} 실패`,
                detail: `${ackMessage ? `HMI 응답: ${ackMessage}. ` : "HMI가 명령을 거절했거나 실행에 실패했습니다. "}${
                  cur.kind === "load"
                    ? "모듈이 오프라인이면 값을 읽지 못합니다."
                    : "값이 일부 적용됐을 수 있으니 「설정값 불러오기」로 현재 값을 확인하세요."
                } 이 기능을 지원하지 않는 HMI 펌웨어일 수도 있습니다.`,
              },
      );
      return;
    }

    setStatus({ tone: "pending", title: `HMI ${what} 완료`, detail: "새 값을 받는 중…" });
    void waitForNewSnapshot(cur.prevUpdatedAt).then((fetched) => {
      if (!fetched) {
        setStatus({
          tone: "err",
          title: "새 값 미수신",
          detail: `HMI는 ${what}을(를) 마쳤지만 화면이 새 고조파 값을 받지 못했습니다. 페이지를 새로고침하거나 「설정값 불러오기」로 다시 받으세요.`,
        });
        return;
      }
      if (cur.kind === "load") {
        setStatus({ tone: "ok", title: "설정값 불러오기 완료", detail: "HMI 고조파 설정 값을 받았습니다." });
        return;
      }
      setEdits({});
      if (cur.kind === "reset") {
        setStatus({
          tone: "ok",
          title: "제조사 초기값 복원 완료",
          detail: `M${cur.mod + 1} · HMI가 다시 읽은 값을 표시합니다.`,
        });
        return;
      }
      const row = fetched.harmonic?.find((r) => r.mod === cur.mod);
      const bad = readbackMismatches(row, cur.sent);
      setStatus(
        bad.length === 0
          ? {
              tone: "ok",
              title: "변경사항 적용 완료",
              detail: `M${cur.mod + 1} · ${Object.keys(cur.sent).length}개 값 · HMI가 다시 읽은 값으로 확인했습니다.`,
            }
          : {
              tone: "err",
              title: "일부 값이 요청과 다릅니다",
              detail: `M${cur.mod + 1} · ${bad.join(", ")}. 모듈이 값을 받아들이지 않았을 수 있습니다.`,
            },
      );
    });
  };

  useCommandWatch(pending?.id ?? null, pendingExpiry?.deadline ?? null, (done, ackMessage) => {
    if (pending) onCommandDone(pending.id, done, ackMessage);
  });

  const harmonic = load.status === "ready" ? load.harmonic : null;
  const row = harmonic?.find((r) => r.mod === selectedMod) ?? null;
  const supported = load.status !== "ready" || load.moduleType === "v3v4";
  const locked = busy || pending !== null;
  /** 장비로 명령을 보내는 버튼(불러오기·적용·복원)만 막는다. 표 입력은 그대로 둔다 */
  const otaLocked = ota.busy;

  // ---- 고친 칸 상태 -------------------------------------------------------

  /** 숫자 칸: 바뀐 값(유효), 오류 문구 */
  const numCell = (kind: NumKind, slot: number) => {
    if (!row) return { text: "", changed: false, error: null as string | null, value: Number.NaN };
    const key = fieldKey(kind, slot);
    const base = baseNumber(row, kind, slot);
    const edit = edits[key];
    if (typeof edit !== "string") {
      return { text: formatBase(kind, base), changed: false, error: null, value: base };
    }
    const v = parseInput(edit);
    if (!isValidHarmonicValue(kind, v)) {
      return { text: edit, changed: true, error: `${rangeText(kind)} 범위로 입력하세요`, value: v };
    }
    if (tooManyDecimals(kind, edit)) {
      return { text: edit, changed: true, error: "소수 둘째 자리까지 입력하세요", value: v };
    }
    return { text: edit, changed: Math.abs(v - base) > 1e-9, error: null, value: v };
  };

  const onCell = (slot: number) => {
    if (!row) return false;
    const edit = edits[fieldKey("en", slot)];
    return typeof edit === "boolean" ? edit : row.on[slot];
  };

  /**
   * 차수가 없는 슬롯은 크기를 바꾸거나 새로 켤 수 없다 (차수 0 = 미설정).
   * 차수 칸 자체가 틀렸으면 그 칸에서 이미 오류로 세므로 여기서는 세지 않는다.
   */
  const needsOrder = (slot: number, what: "amp" | "on") => {
    if (what === "amp") {
      const amp = numCell("amp", slot);
      if (!amp.changed || amp.error) return false;
    } else if (!onCell(slot) || row?.on[slot]) {
      return false; // 켜는 경우만 (원래 켜져 있던 슬롯은 그대로 둔다)
    }
    const ord = numCell("ord", slot);
    return ord.error === null && !hasOrder(ord.value);
  };
  const ampNeedsOrder = (slot: number) => needsOrder(slot, "amp");
  const onNeedsOrder = (slot: number) => needsOrder(slot, "on");

  /** 보낼 값 (유효한 변경만), 오류 칸 수 */
  const collectChanges = () => {
    const fields: Record<string, number> = {};
    let errors = 0;
    if (!row) return { fields, errors };
    for (const slot of SLOT_INDEXES) {
      const on = onCell(slot);
      if (on !== row.on[slot]) fields[fieldKey("en", slot)] = on ? 1 : 0;
      for (const { kind } of NUM_COLUMNS) {
        const cell = numCell(kind, slot);
        if (cell.error) errors++;
        else if (cell.changed) fields[fieldKey(kind, slot)] = cell.value;
      }
      if (ampNeedsOrder(slot)) errors++;
      if (onNeedsOrder(slot)) errors++;
    }
    return { fields, errors };
  };

  const { fields: changes, errors: errorCount } = collectChanges();
  const changeCount = Object.keys(changes).length;
  const dirty = changeCount > 0 || errorCount > 0;

  const setNumEdit = (kind: NumKind, slot: number, text: string) => {
    setEdits((prev) => ({ ...prev, [fieldKey(kind, slot)]: text }));
  };

  const toggleOn = (slot: number) => {
    if (!row) return;
    const key = fieldKey("en", slot);
    setEdits((prev) => {
      const next = { ...prev };
      const cur = typeof prev[key] === "boolean" ? (prev[key] as boolean) : row.on[slot];
      if (!cur === row.on[slot]) delete next[key];
      else next[key] = !cur;
      return next;
    });
  };

  const selectMod = (mod: number) => {
    if (mod === selectedMod) return;
    if (dirty && !window.confirm(`M${selectedMod + 1}에서 적용하지 않은 변경이 있습니다. 버리고 이동할까요?`)) {
      return;
    }
    setEdits({});
    setSelectedMod(mod);
  };

  // ---- 명령 -----------------------------------------------------------------

  const sendCommand = async (
    body: Record<string, unknown>,
    makePending: (id: string, prevUpdatedAt: string | null) => Pending,
    waitingTitle: string,
    waitingDetail: (ttl: string) => string,
  ): Promise<string | undefined> => {
    // 보내기 전의 마지막 수신 시각. ACK 뒤 이 값이 바뀐 스냅샷을 기다린다.
    const prevUpdatedAt = load.status === "ready" ? load.harmonicUpdatedAt : null;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/receiver/commands/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          installationId,
          ...body,
          ...(requestedBy ? { requestedBy } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        code?: string;
        command?: { id: string; createdAt?: string; expiresAt?: string | null };
      };
      if (!res.ok) {
        // 비밀번호가 틀리면 비밀번호 창에서 알려 준다
        if (data.code === "INVALID_PASSWORD") return data.code;
        setStatus({
          tone: "err",
          title: "명령 등록 실패",
          detail:
            data.code === "ACTIVE_COMMAND_EXISTS"
              ? "HMI가 처리 중인 다른 명령이 있습니다. 해당 명령의 응답을 받은 뒤 다시 시도하세요."
              : data.code === "OTA_IN_PROGRESS"
                ? "펌웨어 업데이트가 진행 중입니다. 업데이트가 끝난 뒤 다시 시도하세요."
              : data.code === "NOT_SUPPORTED"
                ? "200A 모델만 고조파 설정을 지원합니다."
                : (data.message ?? data.code ?? `HTTP ${res.status}`),
        });
        return data.code ?? `HTTP_${res.status}`;
      }
      const id = data.command?.id ?? "";
      const ttl = commandTtlText(data.command?.createdAt, data.command?.expiresAt);
      setPendingExpiry({ deadline: commandDeadlineMs(data.command?.expiresAt), ttl });
      if (id) setPending(makePending(id, prevUpdatedAt));
      setStatus({
        tone: "pending",
        title: waitingTitle,
        detail: waitingDetail(ttl),
        commandId: id || undefined,
      });
      return undefined;
    } catch {
      setStatus({ tone: "err", title: "네트워크 오류" });
      return "NETWORK";
    } finally {
      setBusy(false);
    }
  };

  const requestLoad = () => {
    if (locked || otaLocked) return;
    if (dirty && !window.confirm("적용하지 않은 변경이 있습니다. 불러온 값으로 덮어쓸까요?")) return;
    setEdits({});
    void sendCommand(
      { module: 0, power: "refreshHarmonicSettings" },
      (id, prevUpdatedAt) => ({ kind: "load", id, prevUpdatedAt }),
      "설정값 불러오기 대기 중",
      (ttl) =>
        `HMI가 다음 명령 조회(폴링) 때 모든 모듈의 고조파 설정을 읽어 올립니다(명령 유효 ${ttl}).`,
    );
  };

  const apply = () => {
    if (locked || otaLocked || !row) return;
    if (errorCount > 0) {
      setStatus({
        tone: "err",
        title: "입력값을 확인하세요",
        detail:
          "빨간 칸의 값이 범위를 벗어났거나 소수 셋째 자리 이상이거나, 차수가 없는 슬롯의 크기를 바꾸거나 켰습니다.",
      });
      return;
    }
    if (changeCount === 0) {
      setStatus({ tone: "info", title: "바뀐 값이 없습니다." });
      return;
    }
    const mod = selectedMod;
    const sent = { ...changes };
    const summary = `대상: M${mod + 1} 모듈 · 바뀐 값 ${Object.keys(sent).length}개 적용`;
    openPasswordAsk(summary, undefined, (password) =>
      sendCommand(
        { module: mod, power: "setHarmonic", fields: sent, password },
        (id, prevUpdatedAt) => ({ kind: "apply", id, prevUpdatedAt, mod, sent }),
        "변경사항 적용 대기 중",
        (ttl) =>
          `M${mod + 1} · ${Object.keys(sent).length}개 값 · HMI가 다음 명령 조회(폴링) 때 적용하고 다시 읽은 값을 올립니다(명령 유효 ${ttl}).`,
      ),
    );
  };

  /** 확인 창(1 위험 경고)을 띄운다. 비밀번호가 맞아야(서버 확인) 명령이 등록된다 */
  const openPasswordAsk = (
    summary: string,
    extra: string[] | undefined,
    send: (password: string) => Promise<string | undefined>,
  ) => {
    setPwText("");
    setPwError(null);
    setPwAsk({ step: 1, summary, extra, send });
  };

  const nextAskStep = () => {
    setPwAsk((cur) => (cur && cur.step < 3 ? { ...cur, step: (cur.step + 1) as 2 | 3 } : cur));
  };

  const closePasswordAsk = () => {
    if (pwBusy) return;
    setPwAsk(null);
    setPwText("");
    setPwError(null);
  };

  const submitPassword = async () => {
    if (!pwAsk || pwBusy) return;
    if (!pwText) {
      setPwError("비밀번호를 입력하세요.");
      return;
    }
    setPwBusy(true);
    const code = await pwAsk.send(pwText);
    setPwBusy(false);
    if (code === "INVALID_PASSWORD") {
      setPwText("");
      setPwError("비밀번호가 맞지 않습니다. 관리자에게 확인하세요.");
      return;
    }
    setPwAsk(null);
    setPwText("");
    setPwError(null);
  };

  const requestReset = () => {
    if (locked || otaLocked || !row) return;
    const mod = selectedMod;
    const extra = [
      "제조사가 정해 둔 고정값으로 모두 바뀝니다: 차수 3, 5, 7 … 27 · 슬롯 1~5만 사용 · 크기·위상은 제조사 기본 표 값 · c_kcmp 5120",
      "HMI 고조파 설정 화면의 Set Default와 같습니다. 지금 바꾼 값은 모두 사라집니다.",
    ];
    openPasswordAsk(`대상: M${mod + 1} 모듈 · 제조사 초기값으로 복원`, extra, async (password) => {
      const code = await sendCommand(
        { module: mod, power: "setHarmonic", fields: { reset: 1 }, password },
        (id, prevUpdatedAt) => ({ kind: "reset", id, prevUpdatedAt, mod }),
        "제조사 초기값 복원 대기 중",
        (ttl) =>
          `M${mod + 1} · HMI가 다음 명령 조회(폴링) 때 제조사 초기값으로 복원하고 다시 읽은 값을 올립니다(명령 유효 ${ttl}).`,
      );
      if (!code) setEdits({});
      return code;
    });
  };

  // ---- 화면 -------------------------------------------------------------------

  const useSlotPicker = hasVisibleModuleSlots(moduleStatus, numOfMods);
  const loadLabel =
    busy && !pending ? "등록 중…" : pending?.kind === "load" ? "HMI 응답 대기 중…" : "설정값 불러오기";
  const applyLabel =
    pending?.kind === "apply"
      ? "HMI 응답 대기 중…"
      : changeCount > 0
        ? `변경사항 적용 (${changeCount})`
        : "변경사항 적용";

  return (
    <section className="device-settings-section device-settings-section--fill">
      <div className="chart-card chart-card-wide device-settings-panel">
        <div className="device-settings-panel-head">
          <h3 className="chart-title">모듈 고조파 설정</h3>
          {supported && harmonic ? (
            useSlotPicker ? (
              <ModuleSlotGrid
                compact
                className="module-slot-grid--settings"
                moduleStatus={moduleStatus}
                numOfMods={numOfMods}
                moduleCapacity={moduleCapacity}
                capUnit={capUnit}
                selectedIndex={selectedMod}
                onSelect={selectMod}
              />
            ) : (
              <div className="device-settings-mod-tabs" role="tablist">
                {harmonic.map((r) => (
                  <button
                    key={r.mod}
                    type="button"
                    role="tab"
                    aria-selected={r.mod === selectedMod}
                    className={`device-settings-mod-tab${r.mod === selectedMod ? " active" : ""}`}
                    onClick={() => selectMod(r.mod)}
                  >
                    M{r.mod + 1}
                  </button>
                ))}
              </div>
            )
          ) : null}
        </div>

        {supported && ota.busy ? (
          <StatusCard
            status={{
              tone: "err",
              title: "펌웨어 업데이트 진행 중 — 고조파 설정 사용 불가",
              detail:
                `${OTA_STATE_TEXT[ota.state] ?? ota.state} (시작 ${formatKst(ota.since)}). ` +
                "업데이트 중에는 HMI가 명령을 받지 않고, 재부팅 뒤 새 펌웨어가 늦게 실행할 수 있어 " +
                "「설정값 불러오기」·「변경사항 적용」·「제조사 초기값 복원」을 막았습니다. 업데이트가 끝나면 자동으로 풀립니다.",
            }}
          />
        ) : null}
        {status ? <StatusCard status={status} /> : null}

        {!supported ? (
          <p className="device-settings-empty">고조파 설정은 200A 모델에서만 지원합니다.</p>
        ) : (
          <div className="device-harm-settings">
            <div className="device-harm-toolbar">
              <button
                type="button"
                className="device-harm-load"
                disabled={locked || otaLocked}
                aria-busy={pending?.kind === "load"}
                title="HMI에 저장된 모든 모듈의 고조파 설정을 읽어 옵니다 (장비 값은 바뀌지 않음)"
                onClick={requestLoad}
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
                  <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
                  <path d="M21 3v5h-5" />
                  <path d="M3 21v-5h5" />
                </svg>
                {loadLabel}
              </button>
              <span className="device-harm-loaded-at">
                {load.status === "loading" ? (
                  "불러오는 중…"
                ) : load.status === "ready" && load.harmonicUpdatedAt ? (
                  <>
                    마지막 불러온 시각{" "}
                    <time dateTime={load.harmonicUpdatedAt}>{formatKst(load.harmonicUpdatedAt)}</time>
                  </>
                ) : (
                  "아직 불러온 값이 없습니다. 「설정값 불러오기」를 누르세요."
                )}
              </span>
            </div>

            {harmonic ? (
              row ? (
                <>
                  {/* 표 위에 두어 표가 길어도(상태 문구가 떠도) 항상 보이게 한다 */}
                  <div className="device-harm-actions">
                    <button
                      type="button"
                      className="device-settings-save device-harm-apply"
                      disabled={locked || otaLocked || !dirty}
                      aria-busy={pending?.kind === "apply"}
                      title="노란 테두리로 바뀐 값만 선택한 모듈에 보냅니다"
                      onClick={apply}
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                      {applyLabel}
                    </button>
                    <button
                      type="button"
                      className="device-harm-secondary"
                      disabled={locked || !dirty}
                      title="표에서 고친 값을 버리고 마지막으로 불러온 값으로 되돌립니다 (HMI에는 보내지 않음)"
                      onClick={() => {
                        setEdits({});
                        setStatus(null);
                      }}
                    >
                      입력 취소
                    </button>
                    {errorCount > 0 ? (
                      <span className="device-harm-error-count" role="alert">
                        입력 오류 {errorCount}칸
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="device-harm-secondary device-harm-reset"
                      disabled={locked || otaLocked}
                      aria-busy={pending?.kind === "reset"}
                      title="선택한 모듈을 제조사가 정해 둔 고정 초기값으로 바꿉니다"
                      onClick={requestReset}
                    >
                      {pending?.kind === "reset" ? "HMI 응답 대기 중…" : "제조사 초기값 복원"}
                    </button>
                  </div>

                  <div className="device-harm-table-wrap">
                    <table className="device-harm-table">
                      <thead>
                        <tr>
                          <th scope="col">슬롯</th>
                          <th scope="col">사용</th>
                          {NUM_COLUMNS.map((c) => (
                            <th key={c.kind} scope="col">
                              {c.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {SLOT_INDEXES.map((slot) => {
                          const on = onCell(slot);
                          const onChanged = on !== row.on[slot];
                          const onError = onNeedsOrder(slot);
                          return (
                            <tr key={slot} className={on ? undefined : "device-harm-row--off"}>
                              <th scope="row">{slot + 1}</th>
                              <td>
                                <button
                                  type="button"
                                  className={`device-harm-onoff${on ? " on" : ""}${onChanged ? " changed" : ""}${onError ? " invalid" : ""}`}
                                  aria-pressed={on}
                                  aria-invalid={onError ? true : undefined}
                                  title={onError ? "차수가 없는 슬롯은 켤 수 없습니다. 차수를 먼저 설정하세요" : undefined}
                                  aria-label={`슬롯 ${slot + 1} 사용`}
                                  disabled={locked}
                                  onClick={() => toggleOn(slot)}
                                >
                                  {on ? "ON" : "OFF"}
                                </button>
                              </td>
                              {NUM_COLUMNS.map(({ kind, label }) => {
                                const cell = numCell(kind, slot);
                                const needOrder = kind === "amp" && ampNeedsOrder(slot);
                                const error = cell.error ?? (needOrder ? "이 슬롯에 차수를 먼저 설정하세요" : null);
                                return (
                                  <td key={kind}>
                                    <input
                                      type="text"
                                      inputMode={kind === "deg" ? "text" : "decimal"}
                                      className={`device-harm-input${cell.changed ? " changed" : ""}${error ? " invalid" : ""}`}
                                      value={cell.text}
                                      aria-label={`슬롯 ${slot + 1} ${label}`}
                                      aria-invalid={error ? true : undefined}
                                      title={error ?? rangeText(kind)}
                                      disabled={locked}
                                      onChange={(e) => setNumEdit(kind, slot, e.target.value)}
                                    />
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="device-settings-empty">
                  M{selectedMod + 1} 모듈의 고조파 설정 값이 없습니다. 모듈이 오프라인이었을 수
                  있습니다. 「설정값 불러오기」로 다시 받으세요.
                </p>
              )
            ) : null}

            <ul className="device-lte-help">
              <li>
                <strong>⚠️ 고조파 설정을 잘못 바꾸면 현장 공진·모듈 파손 등 심각한 사고가 날 수 있습니다. 반드시
                관리자의 허가를 받고 관리자의 관리 하에서만 변경하세요.</strong> 적용·복원 전에 경고 창이 두 번 뜨고, 고조파 설정 비밀번호가 맞아야 전송됩니다.
              </li>
              <li>
                HMI의 고조파 파라미터 설정 화면과 같은 값입니다. 모듈마다 13개 슬롯의 사용 여부·차수·크기·위상·c_kcmp를
                바꿀 수 있습니다.
              </li>
              <li>
                칸을 고치면 노란 테두리로 표시되고, 「변경사항 적용」을 누르면 선택한 모듈에 <strong>바뀐 값만</strong>{" "}
                보냅니다. HMI가 적용한 뒤 다시 읽은 값으로 표가 바뀝니다. 「입력 취소」는 고친 칸을 버리고 마지막으로
                불러온 값으로 되돌립니다(HMI에는 보내지 않음).
              </li>
              <li>
                차수가 없는 슬롯은 크기를 바꾸거나 새로 켤 수 없습니다. 크기·위상은 소수 둘째 자리까지 입력합니다(HMI가
                다시 읽어 보내는 자릿수와 같음).
              </li>
              <li>
                「제조사 초기값 복원」은 선택한 모듈을 제조사가 정해 둔 고정 초기값으로 바꿉니다(HMI 화면의 Set Default).
              </li>
              <li>
                「설정값 불러오기」를 누르면 HMI가 모든 모듈의 값을 읽어 올립니다. 설정 탭의 「갱신」으로는 고조파 값이
                갱신되지 않습니다.
              </li>
            </ul>
          </div>
        )}
      </div>

      {pwAsk ? (
        <div
          className="module-power-confirm-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePasswordAsk();
          }}
        >
          <form
            key={pwAsk.step}
            className="module-power-confirm device-harm-ask"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="harm-pw-title"
            aria-describedby="harm-pw-desc"
            onSubmit={(e) => {
              e.preventDefault();
              if (pwAsk.step < 3) nextAskStep();
              else void submitPassword();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") closePasswordAsk();
            }}
          >
            <div className="device-harm-ask-steps" aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <span key={n} className={n <= pwAsk.step ? "on" : undefined} />
              ))}
            </div>
            {pwAsk.step === 1 ? (
              <>
                <p className="module-power-confirm-kicker device-harm-ask-kicker--warn">⚠️ 위험 경고 · 1/3</p>
                <h4 id="harm-pw-title" className="module-power-confirm-title">
                  모듈 고조파 설정을 변경합니다
                </h4>
                <div id="harm-pw-desc" className="module-power-confirm-desc">
                  <p className="device-harm-ask-target">{pwAsk.summary}</p>
                  {pwAsk.extra?.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                  <p className="device-harm-ask-danger">
                    고조파 설정 값을 잘못 바꾸면 현장에서 <strong>공진이 발생하거나 모듈이 파손</strong>되는 등 심각한
                    설비 사고로 이어질 수 있습니다.
                  </p>
                  <p>
                    반드시 <strong>관리자의 허가</strong>를 받고, 관리자의 관리·입회 하에서만 진행하세요.
                  </p>
                </div>
              </>
            ) : pwAsk.step === 2 ? (
              <>
                <p className="module-power-confirm-kicker device-harm-ask-kicker--warn">⚠️ 최종 확인 · 2/3</p>
                <h4 id="harm-pw-title" className="module-power-confirm-title">
                  관리자의 허가를 받았습니까?
                </h4>
                <div id="harm-pw-desc" className="module-power-confirm-desc">
                  <p className="device-harm-ask-target">{pwAsk.summary}</p>
                  <p>관리자의 허가를 받았고, 관리자의 관리 하에 이 변경을 진행하는 것이 맞습니까?</p>
                  <p className="device-harm-ask-danger">
                    다음 단계에서 비밀번호가 맞으면 명령이 HMI로 전송되어 실제 장비 값이 바뀝니다. 허가를 받지
                    않았다면 「취소」를 누르세요.
                  </p>
                </div>
              </>
            ) : (
              <>
                <p className="module-power-confirm-kicker">관리자 비밀번호 확인 · 3/3</p>
                <h4 id="harm-pw-title" className="module-power-confirm-title">
                  고조파 설정 비밀번호를 입력하세요
                </h4>
                <p id="harm-pw-desc" className="module-power-confirm-desc">
                  {pwAsk.summary}
                  <br />
                  비밀번호가 맞을 때만 명령이 HMI로 전송됩니다.
                </p>
                <input
                  type="password"
                  className="device-harm-pw-input"
                  autoFocus
                  autoComplete="off"
                  inputMode="numeric"
                  aria-label="고조파 설정 비밀번호"
                  aria-invalid={pwError ? true : undefined}
                  value={pwText}
                  disabled={pwBusy}
                  onChange={(e) => {
                    setPwText(e.target.value);
                    setPwError(null);
                  }}
                />
                {pwError ? (
                  <p className="device-harm-pw-error" role="alert">
                    {pwError}
                  </p>
                ) : null}
              </>
            )}
            <div className="module-power-confirm-actions">
              <button
                type="button"
                className="module-power-confirm-cancel"
                disabled={pwBusy}
                autoFocus={pwAsk.step < 3}
                onClick={closePasswordAsk}
              >
                취소
              </button>
              <button
                type="submit"
                className="module-power-confirm-submit module-power-confirm-submit--off"
                disabled={pwBusy}
              >
                {pwAsk.step === 1
                  ? "위험을 이해했습니다"
                  : pwAsk.step === 2
                    ? "허가를 받았습니다"
                    : pwBusy
                      ? "확인 중…"
                      : "확인 후 전송"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}
