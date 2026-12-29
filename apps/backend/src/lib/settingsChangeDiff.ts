/**
 * 설정 변경 이력: 이전 스냅샷과 새 스냅샷을 비교해 바뀐 항목을 뽑고,
 * 관제에서 보낸 명령(setBasic / setLte / setHarmonic)으로 설명되는지 가른다.
 * 설명되지 않는 변경은 현장(관제 외)에서 바뀐 것이다.
 */
import { SETTINGS_READONLY_KEYS } from "./deviceSettingsKeys.js";
import { HARMONIC_SLOT_COUNT } from "./harmonicSettingFields.js";

export type SettingValue = number | string | boolean | null;

export type SettingChange = {
  /** basic: 모듈 기본 설정 · lte: LTE 통신 설정 · harmonic: 200A 모듈 고조파 설정 */
  group: "basic" | "lte" | "harmonic" | "hmi";
  /** 0-based 모듈 번호. 장치 전체 항목(numOfMods, moduleType, postPeriodMin)은 null */
  mod: number | null;
  /** basic: 설정 키 · lte: postPeriodMin · harmonic: enN/ordN/ampN/degN/kcmpN (N 1..13, setHarmonic 필드 이름과 같다) */
  key: string;
  from: SettingValue;
  to: SettingValue;
};

type BasicRow = Record<string, SettingValue>;

type HarmonicRow = {
  mod: number;
  on: boolean[];
  ord: number[];
  amp: number[];
  deg: number[];
  kcmp: number[];
};

export type SettingsSide = {
  moduleType: string;
  numOfMods: number;
  basic: BasicRow[];
  lte: { postPeriodMin: number } | null;
  harmonic: HarmonicRow[] | null;
};

const sameValue = (a: SettingValue | undefined, b: SettingValue | undefined): boolean => {
  const x = a ?? null;
  const y = b ?? null;
  if (typeof x === "number" && typeof y === "number") {
    // 저장·표시 단위 변환에서 생기는 아주 작은 오차는 변경으로 보지 않는다
    return Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
  }
  return x === y;
};

const rowsByMod = <T extends { mod?: unknown }>(rows: T[]): Map<number, T> => {
  const out = new Map<number, T>();
  for (const row of rows) {
    if (typeof row.mod === "number" && Number.isInteger(row.mod)) out.set(row.mod, row);
  }
  return out;
};

/** 두 스냅샷 모두에 있는 모듈만 비교한다 (모듈 수 변화는 numOfMods 한 줄로 남는다). */
const diffBasic = (prev: BasicRow[], next: BasicRow[]): SettingChange[] => {
  const before = rowsByMod(prev);
  const after = rowsByMod(next);
  const out: SettingChange[] = [];
  for (const mod of [...after.keys()].sort((a, b) => a - b)) {
    const a = before.get(mod);
    const b = after.get(mod);
    if (!a || !b) continue;
    for (const key of Object.keys(b)) {
      // mod 는 행 번호, numOfMods 는 장치 전체 한 줄로, 정격용량은 설정이 아니다
      if (key === "mod" || key === "numOfMods" || SETTINGS_READONLY_KEYS.has(key)) continue;
      // 한쪽 스냅샷에만 있는 키(그 키를 보내지 않는 펌웨어)는 비교하지 않는다
      if (!(key in a)) continue;
      if (!sameValue(a[key], b[key])) {
        out.push({ group: "basic", mod, key, from: a[key] ?? null, to: b[key] ?? null });
      }
    }
  }
  return out;
};

const HARMONIC_KINDS = [
  ["en", "on"],
  ["ord", "ord"],
  ["amp", "amp"],
  ["deg", "deg"],
  ["kcmp", "kcmp"],
] as const;

const diffHarmonic = (prev: HarmonicRow[] | null, next: HarmonicRow[] | null): SettingChange[] => {
  if (!prev || !next) return [];
  const before = rowsByMod(prev);
  const out: SettingChange[] = [];
  for (const b of [...next].sort((x, y) => x.mod - y.mod)) {
    const a = before.get(b.mod);
    if (!a) continue;
    for (let i = 0; i < HARMONIC_SLOT_COUNT; i++) {
      for (const [key, field] of HARMONIC_KINDS) {
        const raw = (row: HarmonicRow): SettingValue => {
          const v = row[field][i];
          if (v === undefined) return null;
          return typeof v === "boolean" ? (v ? 1 : 0) : v;
        };
        const from = raw(a);
        const to = raw(b);
        if (!sameValue(from, to)) {
          out.push({ group: "harmonic", mod: b.mod, key: `${key}${i + 1}`, from, to });
        }
      }
    }
  }
  return out;
};

/**
 * prev → next 에서 바뀐 항목. 새 스냅샷에 lte / harmonic 이 없으면(보내지 않은 펌웨어,
 * 고조파 설정을 요청하지 않은 스냅샷) 그 부분은 비교하지 않는다.
 * moduleType 이 바뀌면(장비 교체) 항목별 비교는 의미가 없어 그 한 줄만 남긴다.
 */
export function diffSettings(prev: SettingsSide, next: SettingsSide): SettingChange[] {
  if (prev.moduleType !== next.moduleType) {
    return [
      { group: "basic", mod: null, key: "moduleType", from: prev.moduleType, to: next.moduleType },
    ];
  }
  const out: SettingChange[] = [];
  if (prev.numOfMods !== next.numOfMods) {
    out.push({ group: "basic", mod: null, key: "numOfMods", from: prev.numOfMods, to: next.numOfMods });
  }
  out.push(...diffBasic(prev.basic, next.basic));
  if (prev.lte && next.lte && prev.lte.postPeriodMin !== next.lte.postPeriodMin) {
    out.push({
      group: "lte",
      mod: null,
      key: "postPeriodMin",
      from: prev.lte.postPeriodMin,
      to: next.lte.postPeriodMin,
    });
  }
  out.push(...diffHarmonic(prev.harmonic, next.harmonic));
  return out;
}

/** HMI 가 이전 스냅샷 이후 가져간 설정 변경 명령 */
export type SentSetCommand = {
  id: string;
  power: string;
  module: number;
  requestedBy: string | null;
  fields: unknown;
  sentAt: Date;
};

export type AttributedChanges = {
  /** 이 변경을 일으킨 관제 명령. null 이면 관제 명령으로 설명되지 않는 변경 */
  commandId: string | null;
  actor: string | null;
  changes: SettingChange[];
};

const fieldKeys = (fields: unknown): Set<string> =>
  fields && typeof fields === "object" && !Array.isArray(fields)
    ? new Set(Object.keys(fields))
    : new Set();

const explains = (cmd: SentSetCommand, change: SettingChange): boolean => {
  const keys = fieldKeys(cmd.fields);
  switch (change.group) {
    case "basic":
      if (cmd.power !== "setBasic") return false;
      if (change.mod === null) return keys.has(change.key);
      return cmd.module === change.mod && keys.has(change.key);
    case "lte":
      return cmd.power === "setLte" && keys.has(change.key);
    case "harmonic":
      return (
        cmd.power === "setHarmonic" &&
        cmd.module === change.mod &&
        (keys.has("reset") || keys.has(change.key))
      );
    case "hmi":
      return cmd.power === "setPassword" && change.key === "password";
  }
};

/**
 * 변경마다 그것을 설명하는 가장 최근 명령을 찾아 명령별로 묶는다.
 * 어느 명령에도 해당하지 않는 변경은 commandId null 한 묶음이 된다(맨 뒤).
 */
export function attributeChanges(
  changes: SettingChange[],
  commands: SentSetCommand[],
): AttributedChanges[] {
  const latestFirst = [...commands].sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  const byCommand = new Map<string, AttributedChanges>();
  const outside: SettingChange[] = [];
  for (const change of changes) {
    const cmd = latestFirst.find((c) => explains(c, change));
    if (!cmd) {
      outside.push(change);
      continue;
    }
    let group = byCommand.get(cmd.id);
    if (!group) {
      group = { commandId: cmd.id, actor: cmd.requestedBy, changes: [] };
      byCommand.set(cmd.id, group);
    }
    group.changes.push(change);
  }
  const out = [...byCommand.values()];
  if (outside.length > 0) out.push({ commandId: null, actor: null, changes: outside });
  return out;
}
