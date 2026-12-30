/**
 * 장비 고장(Fault) 이력의 글자 규칙. 웹 장비 상세 Fault 탭과 앱 「고장」 탭이 같이 쓴다.
 * 앱은 apps/mobile/src/shared/lib/faultCodes.ts 로 복사해 쓰므로, 고친 뒤 앱에서 `npm run sync:shared`.
 */

/** 고장 이력 한 건에서 글자 규칙이 보는 값 (웹·앱 FaultEvent 와 같은 이름) */
export type FaultLike = {
  module: number;
  desc: string;
  eventName?: string | null;
  active?: boolean;
  resolvedAt?: string | null;
  endReason?: "cleared" | "updated" | null;
  acknowledgedAt?: string | null;
  kind?: "event";
};

/** -1 = HMI 자체 이벤트 (H…) */
export function moduleLabel(module: number): string {
  return module < 0 ? "HMI" : `M${module + 1}`;
}

export function faultLabel(f: { eventName?: string | null; desc: string }): string {
  const name = f.eventName?.trim();
  if (name) return name;
  const d = f.desc.trim();
  return d.length > 0 ? d : "—";
}

export type EventCode = {
  raw: string;
  label: string;
  kind: "fault" | "status";
  value?: string;
};

/** 이벤트 코드와 맞춰 보는 기준표. 문구는 자료 원문 그대로 둔다. */
export const FAULT_CODE_GUIDE: { code: string; detail: string }[] = [
  { code: "F0", detail: "Fault(no info)" },
  { code: "S0", detail: "START (COMP ON) state (1: comp on; 0: comp off)" },
  { code: "S1", detail: "bit7: Commissioning authorization status (1: authorized; 0: unauthorized)" },
  { code: "S3", detail: "bit5: Authorization status (1: authorized; 0: unauthorized)" },
  { code: "S4", detail: "bit4: Trial operation status (1: trial operation; 0: long-term operation)" },
  { code: "S5", detail: "bit2: User on/off input status (1: user on; 0: user power off)" },
  { code: "F2", detail: "bit1: Short run fault" },
  { code: "F3", detail: "bit0: Emergency stop" },
  { code: "F4", detail: "bit15: Bus undervoltage A0" },
  { code: "F5", detail: "bit14: Bus undervoltage A1" },
  { code: "F6", detail: "bit13: Bus undervoltage B0" },
  { code: "F7", detail: "bit12: Bus undervoltage B1" },
  { code: "F8", detail: "bit11: Bus undervoltage C0" },
  { code: "F9", detail: "bit10: Bus undervoltage C1" },
  { code: "F10", detail: "bit9: MCU fault" },
  { code: "F11", detail: "bit8: IGBT overheating" },
  { code: "F12", detail: "bit7: Auxiliary power supply loss" },
  { code: "—", detail: "bit6: Reserved" },
  { code: "F13", detail: "bit5: Bus overvoltage A0" },
  { code: "F14", detail: "bit4: Bus overvoltage A1" },
  { code: "F15", detail: "bit3: Bus overvoltage B0" },
  { code: "F16", detail: "bit2: Bus overvoltage B1" },
  { code: "F17", detail: "bit1: Bus overvoltage C0" },
  { code: "F18", detail: "bit0: Bus overvoltage C1" },
  { code: "F19", detail: "bit15: Peak overvoltage A" },
  { code: "F20", detail: "bit14: Peak overvoltage B" },
  { code: "F21", detail: "bit13: Peak overvoltage C" },
  { code: "F22", detail: "bit12: Mains undervoltage A" },
  { code: "F23", detail: "bit11: Mains undervoltage B" },
  { code: "F24", detail: "bit10: Mains undervoltage C" },
  { code: "F25", detail: "bit9: Mains overvoltage A" },
  { code: "F26", detail: "bit8: Mains overvoltage B" },
  { code: "F27", detail: "bit7: Mains overvoltage C" },
  { code: "F28", detail: "bit6: Phase sequence abnormality" },
  { code: "F29", detail: "bit5: Bridge arm overcurrent 0" },
  { code: "F30", detail: "bit4: Bridge arm overcurrent 1" },
  { code: "F31", detail: "bit3: Bridge arm overcurrent 2" },
  { code: "F32", detail: "bit2: Bridge arm overcurrent 3" },
  { code: "F33", detail: "bit1: Bridge arm overcurrent 4" },
  { code: "F34", detail: "bit0: Bridge arm overcurrent 5" },
  // 자료에 없는 HMI 자체 코드 — HMI 가 재시작한 뒤 첫 서버 연결 때 리셋 원인과 함께 올린다
  { code: "H1", detail: "HMI restart (1: power-on reset; 2: watchdog reset; 3: software reset; 4: reset pin)" },
];

const GUIDE_BY_CODE = new Map(
  FAULT_CODE_GUIDE.filter((row) => row.code !== "—").map((row) => [row.code, row.detail]),
);

/**
 * S·H 코드는 `S5-1`, `H1-2`처럼 값까지 온다.
 * S 의 1/0 은 자료의 상태 설명, S0 은 보상 운전 시작/정지, H1 의 값은 HMI 리셋 원인(RCC CSR)이다.
 */
const STATUS_VALUE_LABEL: Record<string, Record<string, string>> = {
  S0: { "1": "comp on", "0": "comp off" },
  S1: { "1": "commissioning authorized", "0": "commissioning unauthorized" },
  S3: { "1": "authorized", "0": "unauthorized" },
  S4: { "1": "trial operation", "0": "long-term operation" },
  S5: { "1": "user on", "0": "user power off" },
  H1: { "1": "power-on reset", "2": "watchdog reset", "3": "software reset", "4": "reset pin" },
};

function shortDetail(detail: string): string {
  return detail
    .replace(/^bit\d+:\s*/, "")
    .replace(/\s*\((?=[^)]*\b[01]:)[^)]*\)\s*$/, "")
    .trim();
}

/** "F11, S0-1" 같은 글을 고장 코드와 상태 코드로 나눈다. 코드 모양이 아니면 null */
export function parseEventCodes(text: string): { faults: EventCode[]; statuses: EventCode[] } | null {
  const parts = text.split(/[,;/]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const codes: EventCode[] = [];
  for (const raw of parts) {
    const match = /^([FSH])(\d+)(?:-(\d+))?$/i.exec(raw);
    if (!match) return null;
    const code = `${match[1].toUpperCase()}${match[2]}`;
    const value = match[3];
    const detail = GUIDE_BY_CODE.get(code);
    // S(상태)·H(HMI 자체 이벤트)는 고장이 아니므로 상태 칩으로 표시
    const kind = code.startsWith("F") ? "fault" : "status";
    const valueLabel = value ? STATUS_VALUE_LABEL[code]?.[value] : undefined;
    const label = valueLabel ?? (detail ? shortDetail(detail) : "");
    codes.push({ raw: value ? `${code}-${value}` : code, label, kind, value });
  }
  return {
    faults: codes.filter((code) => code.kind === "fault"),
    statuses: codes.filter((code) => code.kind === "status"),
  };
}

/** S 코드 값 0 (꺼짐) 은 흐리게 보인다 */
export function isOffStatus(code: EventCode): boolean {
  return code.value === "0" && code.raw.startsWith("S");
}

/**
 * 상대 시각 — 분·시간·일 단위.
 * occurredAt 이 지금보다 미래로 잡히면(시각 동기·타임존·Unix 해석 차이) "N시간 후"는 의미가 없으므로
 * fault 는 항상 과거 이벤트로 두고 "방금"만 표시한다.
 */
export function relativeTime(iso: string): string {
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  const diffMin = Math.floor(diffSec / 60);

  if (diffSec < 0) {
    return "방금";
  }
  if (diffSec < 60) return "1분 미만";
  if (diffMin < 60) return `${diffMin}분 전`;
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)}시간 전`;
  return `${Math.floor(diffMin / 1440)}일 전`;
}

/** 발생 → 해제까지 걸린 시간 */
export function durationLabel(fromIso: string, toIso: string): string {
  const sec = Math.max(0, Math.floor((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 1000));
  if (sec < 60) return `${sec}초`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}분`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}시간 ${min % 60}분`;
  return `${Math.floor(hour / 24)}일 ${hour % 24}시간`;
}

export type FaultStatus = "active" | "acknowledged" | "updated" | "resolved" | "history" | "event";

export function faultStatus(f: FaultLike): FaultStatus {
  if (f.kind === "event") return "event";
  if (f.active) return "active";
  if (f.acknowledgedAt) return "acknowledged";
  if (f.resolvedAt && f.endReason === "updated") return "updated";
  if (f.resolvedAt) return "resolved";
  return "history";
}

export const FAULT_STATUS_LABEL: Record<FaultStatus, string> = {
  active: "활성",
  acknowledged: "확인됨",
  updated: "갱신됨",
  resolved: "해제됨",
  history: "이력",
  event: "기록",
};
