/**
 * HMI 설정 변경 이벤트 (POST /receiver/settings-events).
 * HMI 는 설정 레지스터를 주기적으로 다시 읽어 바뀐 값을 찾고, 누가 썼는지(경로)를 붙여 보낸다.
 * 이벤트마다 HMI 가 매긴 번호(seq, 재부팅해도 이어짐)가 있어 서버는 중복·누락을 알 수 있다.
 */
import {
  allowedKeysForModuleType,
  canonicalSettingsKey,
  canonicalizeSettingsValue,
  SETTINGS_READONLY_KEYS,
} from "./deviceSettingsKeys.js";
import { isValidHarmonicValue, parseHarmonicFieldKey } from "./harmonicSettingFields.js";
import type { SettingChange, SettingValue } from "./settingsChangeDiff.js";
import type { AlertLine } from "./moduleAlerts.js";

/** HMI 가 보내는 변경 경로 */
export const SETTINGS_EVENT_SOURCES = ["screen", "module", "boot", "remote", "algo"] as const;
export type SettingsEventSource = (typeof SETTINGS_EVENT_SOURCES)[number];

/**
 * 알람·메일을 보내는 경로. 관제 명령(remote)도 넣는다: 관리자 본인이 아닌 다른 계정이 바꿨을 수 있다.
 * outside 는 변경 경로를 보내지 않는 옛 펌웨어에서 스냅샷 비교로 찾은 변경.
 * algo(HMI 알고리즘)는 장비가 스스로 맞추는 값이라 뺀다.
 */
export const ALARM_SOURCES: ReadonlySet<string> = new Set(["screen", "module", "boot", "remote", "outside"]);

/** 알람·메일에 쓰는 경로 이름 */
export const SOURCE_TEXT: Record<string, string> = {
  screen: "HMI 화면에서 변경",
  module: "HMI 외부 변경 (모듈 자체 또는 다른 장비로 직접 변경)",
  boot: "HMI 외부 변경 (HMI가 꺼져 있던 동안, 켜진 뒤 확인)",
  remote: "관제 명령",
  algo: "HMI 알고리즘",
  outside: "HMI 외부 변경 (옛 펌웨어: 경로 알 수 없음)",
};

export type SettingsEvent = SettingChange & {
  seq: number;
  /** 몇 초 전에 바뀌었는지 (HMI 시계는 믿지 않는다) */
  agoSec: number;
  source: SettingsEventSource;
  /** remote 일 때 그 명령 */
  commandId?: string | null;
};

export type EventSeqPlan = {
  /** 처음 받는 이벤트, seq 순 */
  fresh: SettingsEvent[];
  /** 받지 못한 번호 범위 */
  missed: { from: number; to: number } | null;
  /** 저장할 마지막 번호 */
  lastSeq: number;
};

/**
 * 이미 받은 번호(lastSeq) 이하는 재전송이라 버린다. 새 이벤트의 첫 번호가 lastSeq + 1 보다
 * 크면 그 사이를 놓친 것이다 (lastSeq 0 = 아직 아무것도 받지 않음: 누락으로 보지 않는다).
 */
export function planEventSeq(lastSeq: number | null, events: SettingsEvent[]): EventSeqPlan {
  const last = lastSeq ?? 0;
  const bySeq = new Map<number, SettingsEvent>();
  for (const e of events) if (e.seq > last && !bySeq.has(e.seq)) bySeq.set(e.seq, e);
  const fresh = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  if (fresh.length === 0) return { fresh, missed: null, lastSeq: last };
  const first = fresh[0].seq;
  const missed = last > 0 && first > last + 1 ? { from: last + 1, to: first - 1 } : null;
  return { fresh, missed, lastSeq: fresh[fresh.length - 1].seq };
}

/**
 * 텔레메트리의 setSeq (HMI 가 마지막으로 매긴 번호).
 * - 처음 보면 이벤트를 보내는 펌웨어로 표시한다 (0 부터 받는다)
 * - 저장된 번호보다 작으면 HMI 번호가 처음부터 다시 시작된 것 (EEPROM 초기화 등): 0 으로 돌린다
 * 바꿀 것이 없으면 null.
 */
export function planTelemetrySeq(
  stored: number | null,
  setSeq: number,
): { next: number; reset: boolean } | null {
  if (stored === null) return { next: 0, reset: false };
  if (setSeq < stored) return { next: 0, reset: true };
  return null;
}

export type EventGroup = {
  source: SettingsEventSource;
  commandId: string | null;
  agoSec: number;
  events: SettingsEvent[];
};

/** 같은 경로·같은 명령으로 거의 같은 때(5초 안) 바뀐 이어진 이벤트를 한 줄로 묶는다. */
export function groupEvents(fresh: SettingsEvent[]): EventGroup[] {
  const out: EventGroup[] = [];
  for (const e of fresh) {
    const commandId = e.commandId ?? null;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.source === e.source &&
      prev.commandId === commandId &&
      Math.abs(prev.agoSec - e.agoSec) <= 5
    ) {
      prev.events.push(e);
    } else {
      out.push({ source: e.source, commandId, agoSec: e.agoSec, events: [e] });
    }
  }
  return out;
}

type BasicRow = Record<string, SettingValue>;
type HarmonicRow = {
  mod: number;
  on: boolean[];
  ord: number[];
  amp: number[];
  deg: number[];
  kcmp: number[];
};

export type StoredSettings = {
  moduleType: string;
  basic: BasicRow[];
  lte: { postPeriodMin: number } | null;
  harmonic: HarmonicRow[] | null;
  /** HMI 화면 비밀번호 (숫자 4자리) */
  hmiPassword: string | null;
};

/** HMI 화면 비밀번호 규칙: 숫자 4자리 */
export const isHmiPasswordValue = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9]{4}$/.test(v);

const LTE_PERIODS = new Set([10, 30, 60]);

/**
 * 이벤트의 새 값(to)을 저장된 설정에 반영한 사본. 웹 설정 화면이 다음 스냅샷을 기다리지 않고
 * 최신 값을 보이게 한다. 저장된 행이 없거나 키·값이 맞지 않는 이벤트는 건너뛴다.
 */
export function applyEvents(
  stored: StoredSettings,
  events: SettingChange[],
): {
  next: StoredSettings;
  changed: { basic: boolean; lte: boolean; harmonic: boolean; hmi: boolean };
} {
  const basic = stored.basic.map((r) => ({ ...r }));
  let lte = stored.lte ? { ...stored.lte } : null;
  const harmonic = stored.harmonic
    ? stored.harmonic.map((r) => ({
        ...r,
        on: [...r.on],
        ord: [...r.ord],
        amp: [...r.amp],
        deg: [...r.deg],
        kcmp: [...r.kcmp],
      }))
    : null;
  let hmiPassword = stored.hmiPassword;
  const changed = { basic: false, lte: false, harmonic: false, hmi: false };
  const allowed = allowedKeysForModuleType(stored.moduleType);

  for (const e of events) {
    if (e.group === "basic") {
      const key = canonicalSettingsKey(e.key);
      if (e.mod === null || !allowed.has(key) || SETTINGS_READONLY_KEYS.has(key)) continue;
      const row = basic.find((r) => r.mod === e.mod);
      if (!row) continue;
      const value = canonicalizeSettingsValue(stored.moduleType, key, e.to);
      if (
        value !== null &&
        typeof value !== "number" &&
        typeof value !== "string" &&
        typeof value !== "boolean"
      ) {
        continue;
      }
      row[key] = value;
      changed.basic = true;
    } else if (e.group === "lte") {
      if (e.key !== "postPeriodMin" || typeof e.to !== "number" || !LTE_PERIODS.has(e.to)) continue;
      lte = { postPeriodMin: e.to };
      changed.lte = true;
    } else if (e.group === "hmi") {
      if (e.key !== "password" || !isHmiPasswordValue(e.to)) continue;
      hmiPassword = e.to;
      changed.hmi = true;
    } else {
      const parsed = parseHarmonicFieldKey(e.key);
      const row = harmonic?.find((r) => r.mod === e.mod);
      if (!parsed || !row || !isValidHarmonicValue(parsed.kind, e.to)) continue;
      const i = parsed.slot - 1;
      if (parsed.kind === "en") row.on[i] = e.to === 1;
      else row[parsed.kind][i] = e.to;
      changed.harmonic = true;
    }
  }
  return { next: { moduleType: stored.moduleType, basic, lte, harmonic, hmiPassword }, changed };
}

/** 메일·알람용 한 줄: "M2 ccr 0.95 → 0.8" */
export function changeText(c: SettingChange): string {
  // 메일·알람에는 비밀번호 값을 싣지 않는다 (관리자 화면에서만 본다)
  if (c.group === "hmi" && c.key === "password") return "HMI 비밀번호 변경";
  const where = c.mod === null ? "" : `M${c.mod + 1} `;
  const v = (x: SettingValue) => (x === null ? "—" : String(x));
  return `${where}${c.key} ${v(c.from)} → ${v(c.to)}`;
}

/**
 * 설정 변경 알람 메일 한 줄 (경로 묶음 하나).
 * 관제 명령이면 누가 바꿨는지 "실명 (아이디)" 로 붙인다 (실명이 없으면 아이디만).
 */
export function settingsAlarmLine(
  g: { source: string; actor?: string | null; changes: SettingChange[] },
  names: ReadonlyMap<string, string> = new Map(),
): AlertLine {
  const src = SOURCE_TEXT[g.source] ?? g.source;
  const name = g.actor ? names.get(g.actor) : undefined;
  const who = g.actor ? (name ? `${name} (${g.actor})` : g.actor) : null;
  const text = who ? `${src} · ${who}` : src;
  const shown = g.changes.slice(0, 3).map(changeText).join(", ");
  const more = g.changes.length > 3 ? ` 외 ${g.changes.length - 3}건` : "";
  return { summary: `설정 변경 (${text})`, headline: `설정 변경 (${text})`, change: `${shown}${more}` };
}
