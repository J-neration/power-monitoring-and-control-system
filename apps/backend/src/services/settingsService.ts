import { type Prisma } from "../../prisma/generated/client/client.js";
import {
  ensureInstallationForIccid,
  getInstallationIdByIccid,
} from "./deviceService.js";
import {
  allowedKeysForModuleType,
  canonicalSettingsKey,
  canonicalizeSettingsValue,
} from "../lib/deviceSettingsKeys.js";
import { prisma } from "../lib/prisma.js";
import { mailSettingsAlarm, notifySettingsChanges } from "./adminAlertService.js";
import { raiseSettingsAlarm } from "./alarmService.js";
import { ALARM_SOURCES } from "../lib/settingsEvents.js";
import { displayNamesFor } from "../modules/auth/auth.service.js";
import {
  attributeChanges,
  diffSettings,
  type SettingChange,
  type SettingsSide,
} from "../lib/settingsChangeDiff.js";

export type ModuleType = "v1v2" | "v3v4" | "v5";

export type BasicSettingRow = Record<string, number | string | boolean | null>;

/** LTE telemetry POST period choices (minutes) the HMI firmware accepts. */
export const LTE_POST_PERIODS_MIN = [10, 30, 60] as const;

export type LteSettings = { postPeriodMin: number };

/** Slots per module on the HMI harm_setting_200 screen (200A). */
export const HARMONIC_SETTING_SLOTS = 13;

/**
 * One 200A module of the HMI harmonic setting screen. Arrays are in slot order (13).
 * on: slot enabled · ord: harmonic order 2..50 (0 = unset) · amp: 0..1.5 ·
 * deg: phase -180..180 · kcmp: c_kcmp raw 0..65535.
 */
export type HarmonicSettingRow = {
  mod: number;
  on: boolean[];
  ord: number[];
  amp: number[];
  deg: number[];
  kcmp: number[];
};

export type DeviceSettingsSnapshot = {
  installationId: string;
  moduleType: ModuleType;
  numOfMods: number;
  basic: BasicSettingRow[];
  /** LTE settings reported by the HMI; null when the firmware never sent them. */
  lte: LteSettings | null;
  /** HMI 화면 비밀번호 (숫자 4자리). 알려 주지 않는 펌웨어면 null. 관리자 API 에만 나간다 */
  hmiPassword: string | null;
  /** 200A harmonic settings; null until the HMI was asked for them once. */
  harmonic: HarmonicSettingRow[] | null;
  /** When harmonic was last received (ISO); null if never. */
  harmonicUpdatedAt: string | null;
  updatedAt: string;
};

export const isLtePostPeriod = (v: unknown): v is number =>
  typeof v === "number" &&
  (LTE_POST_PERIODS_MIN as readonly number[]).includes(v);

/** Stored Json -> LteSettings, or null when missing / malformed. */
export const readStoredLte = (raw: unknown): LteSettings | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const period = (raw as Record<string, unknown>).postPeriodMin;
  return isLtePostPeriod(period) ? { postPeriodMin: period } : null;
};

/** 13 finite numbers within [min, max] (integers when int), else null. */
const readSlotNumbers = (
  raw: unknown,
  min: number,
  max: number,
  int: boolean,
): number[] | null => {
  if (!Array.isArray(raw) || raw.length !== HARMONIC_SETTING_SLOTS) return null;
  const out: number[] = [];
  for (const v of raw) {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    if (v < min || v > max) return null;
    if (int && !Number.isInteger(v)) return null;
    out.push(v);
  }
  return out;
};

/** One module as the HMI sends it (on as 0/1) or as stored (on as boolean); null when malformed. */
export const normalizeHarmonicRow = (raw: unknown): HarmonicSettingRow | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const mod = src.mod;
  if (typeof mod !== "number" || !Number.isInteger(mod) || mod < 0 || mod >= 6) {
    return null;
  }
  if (!Array.isArray(src.on) || src.on.length !== HARMONIC_SETTING_SLOTS) return null;
  const on: boolean[] = [];
  for (const v of src.on) {
    if (v === true || v === 1) on.push(true);
    else if (v === false || v === 0) on.push(false);
    else return null;
  }
  const ord = readSlotNumbers(src.ord, 0, 50, true);
  const amp = readSlotNumbers(src.amp, 0, 1.5, false);
  const deg = readSlotNumbers(src.deg, -180, 180, false);
  const kcmp = readSlotNumbers(src.kcmp, 0, 65535, true);
  if (!ord || !amp || !deg || !kcmp) return null;
  return { mod, on, ord, amp, deg, kcmp };
};

/** Valid rows only, one per mod (last wins), sorted by mod. */
export const normalizeHarmonicRows = (raw: unknown): HarmonicSettingRow[] => {
  if (!Array.isArray(raw)) return [];
  const byMod = new Map<number, HarmonicSettingRow>();
  for (const entry of raw) {
    const row = normalizeHarmonicRow(entry);
    if (row) byMod.set(row.mod, row);
  }
  return [...byMod.values()].sort((a, b) => a.mod - b.mod);
};

const MODULE_TYPES = new Set<string>(["v1v2", "v3v4", "v5"]);

export class SettingsError extends Error {
  httpStatus: number;
  code: string;
  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

const asFiniteNumber = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const normalizeBasicRow = (
  raw: unknown,
  moduleType?: string | null,
): BasicSettingRow | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const allowed = moduleType ? allowedKeysForModuleType(moduleType) : null;
  const out: BasicSettingRow = {};
  for (const [rawKey, value] of Object.entries(src)) {
    const key = canonicalSettingsKey(rawKey);
    // Prefer explicit tpf over legacy tc if both present
    if (rawKey === "tc" && ("tpf" in src || "tpf" in out)) continue;
    if (key !== "mod" && allowed && !allowed.has(key)) continue;
    let stored: number | string | boolean | null;
    if (value === null) {
      stored = null;
    } else if (typeof value === "boolean") {
      stored = value;
    } else if (typeof value === "string") {
      const n = asFiniteNumber(value);
      stored = n !== null ? n : value;
    } else {
      const n = asFiniteNumber(value);
      if (n === null) continue;
      stored = n;
    }
    const canonical = canonicalizeSettingsValue(moduleType, key, stored);
    if (
      canonical === null ||
      typeof canonical === "number" ||
      typeof canonical === "string" ||
      typeof canonical === "boolean"
    ) {
      out[key] = canonical;
    }
  }
  if (typeof out.mod !== "number") {
    const mod = asFiniteNumber(src.mod);
    if (mod === null || !Number.isInteger(mod) || mod < 0) return null;
    out.mod = mod;
  }
  return out;
};

const MODULE_SLOT_MAX = 6;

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
      if (typeof entry === "number")
        return Number.isFinite(entry) ? entry : undefined;
      if (typeof entry === "string") {
        const n = Number.parseFloat(entry);
        return Number.isFinite(n) ? n : undefined;
      }
      return undefined;
    })
    .filter((e): e is number => e !== undefined);
  return parsed.length > 0 ? parsed : undefined;
};

const clipByModuleCount = (
  values: number[] | undefined,
  numOfMods: number,
): number[] | undefined => {
  if (!values) return undefined;
  const n =
    numOfMods > 0
      ? Math.min(numOfMods, MODULE_SLOT_MAX)
      : Math.min(values.length, MODULE_SLOT_MAX);
  const clipped = values.slice(0, n);
  return clipped.length > 0 ? clipped : undefined;
};

const rowCapacity = (row: BasicSettingRow): number | null => {
  const n = asFiniteNumber(row.moduleCapacity);
  return n !== null && n >= 0 ? n : null;
};

/** Dense M1..Mn array from basic rows (mod index). Stops at first gap. */
const capacityFromBasicRows = (
  basic: BasicSettingRow[],
  numOfMods: number,
): number[] | undefined => {
  const byMod = new Map<number, number>();
  for (const row of basic) {
    const mod = asFiniteNumber(row.mod);
    const cap = rowCapacity(row);
    if (mod === null || !Number.isInteger(mod) || mod < 0 || cap === null) {
      continue;
    }
    byMod.set(Math.trunc(mod), cap);
  }
  if (byMod.size === 0) return undefined;
  const n = Math.min(
    numOfMods > 0 ? numOfMods : Math.max(...byMod.keys()) + 1,
    MODULE_SLOT_MAX,
  );
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = byMod.get(i);
    if (v == null) break;
    out.push(v);
  }
  return out.length > 0 ? out : undefined;
};

const injectCapacityIntoRows = (
  basic: BasicSettingRow[],
  caps: number[],
): BasicSettingRow[] =>
  basic.map((row) => {
    const mod = asFiniteNumber(row.mod);
    if (mod === null || !Number.isInteger(mod)) return row;
    const i = Math.trunc(mod);
    if (i < 0 || i >= caps.length || rowCapacity(row) !== null) return row;
    return { ...row, moduleCapacity: caps[i] };
  });

/** Migrate legacy `tc` → `tpf` when reading stored snapshots. */
export const migrateStoredBasic = (
  basic: BasicSettingRow[],
  moduleType?: string | null,
): BasicSettingRow[] =>
  basic
    .map((row) => normalizeBasicRow(row, moduleType))
    .filter((row): row is BasicSettingRow => row !== null);

/** 설정을 바꾸는 명령. HMI 가 가져간 것(sentAt)만 변경 원인 후보가 된다. */
const SET_COMMAND_POWERS = ["setBasic", "setLte", "setHarmonic"] as const;

export type SettingsChangeEntry = {
  id: number;
  detectedAt: string;
  /** HMI 가 알려 준 실제 변경 시각. 스냅샷 비교로 찾은 변경은 null */
  changedAt: string | null;
  /** remote · screen · module · boot · algo · outside · missed · seq_reset (SettingsChangeLog.source) */
  source: string;
  actor: string | null;
  /** actor 계정의 표시 이름 (없으면 null) */
  actorName: string | null;
  commandId: string | null;
  changes: SettingChange[];
  note: string | null;
};

/**
 * 이전 스냅샷과 비교해 바뀐 항목을 이력 행으로 만든다. 이전 스냅샷 이후 HMI 가 가져간
 * 설정 명령으로 설명되는 변경은 그 명령의 관리자로, 나머지는 outside 로 남긴다.
 */
const buildChangeLogs = async (
  installationId: string,
  prev: {
    moduleType: string;
    numOfMods: number;
    basic: unknown;
    lte: unknown;
    harmonic: unknown;
    updatedAt: Date;
  },
  next: SettingsSide,
): Promise<Prisma.SettingsChangeLogCreateManyInput[]> => {
  const before: SettingsSide = {
    moduleType: prev.moduleType,
    numOfMods: prev.numOfMods,
    basic: migrateStoredBasic(Array.isArray(prev.basic) ? (prev.basic as BasicSettingRow[]) : [], prev.moduleType),
    lte: readStoredLte(prev.lte),
    harmonic: prev.harmonic == null ? null : normalizeHarmonicRows(prev.harmonic),
  };
  const changes = diffSettings(before, next);
  if (changes.length === 0) return [];
  const commands = await prisma.deviceCommand.findMany({
    where: {
      installationId,
      power: { in: [...SET_COMMAND_POWERS] },
      sentAt: { gte: prev.updatedAt },
    },
    select: { id: true, power: true, module: true, requestedBy: true, fields: true, sentAt: true },
  });
  return attributeChanges(
    changes,
    commands.flatMap((c) => (c.sentAt ? [{ ...c, sentAt: c.sentAt }] : [])),
  ).map((g) => ({
    installationId,
    source: g.commandId ? "remote" : "outside",
    actor: g.actor,
    commandId: g.commandId,
    changes: g.changes as unknown as Prisma.InputJsonValue,
  }));
};

export const settingsService = {
  async upsertFromReceiver(input: {
    iccid: string;
    moduleType: string;
    numOfMods?: number;
    /** Top-level array (preferred). Also accepted per-row in basic[]. */
    moduleCapacity?: unknown;
    basic: unknown[];
    /** Validated LTE settings; omitted keeps the stored value (older firmware). */
    lte?: LteSettings;
    /** HMI screen password (4 digits); omitted keeps the stored value. */
    hmiPassword?: string;
    /**
     * settings.harmonic[] (200A, only after refreshHarmonicSettings / setHarmonic).
     * Omitted, or no valid module in it, keeps the stored value.
     */
    harmonic?: unknown[];
  }): Promise<{ installationId: string; changes: { outside: number; remote: number } }> {
    const moduleType = input.moduleType.trim().toLowerCase();
    if (!MODULE_TYPES.has(moduleType)) {
      throw new SettingsError(
        400,
        "INVALID_MODULE_TYPE",
        "moduleType must be v1v2, v3v4, or v5",
      );
    }

    const identity = await ensureInstallationForIccid(input.iccid);
    if (!identity.ok) {
      throw new SettingsError(400, "INVALID_ICCID", "Invalid iccid");
    }

    const basic = input.basic
      .map((row) => normalizeBasicRow(row, moduleType))
      .filter((row): row is BasicSettingRow => row !== null);

    const numOfMods =
      typeof input.numOfMods === "number" && Number.isFinite(input.numOfMods)
        ? Math.trunc(input.numOfMods)
        : basic.length;

    const fromTop = clipByModuleCount(
      toFloatArray(input.moduleCapacity),
      numOfMods,
    );
    const fromRows = capacityFromBasicRows(basic, numOfMods);
    const moduleCapacity = fromTop ?? fromRows;
    const storedBasic = moduleCapacity
      ? injectCapacityIntoRows(basic, moduleCapacity)
      : basic;

    const lte = input.lte
      ? ({ postPeriodMin: input.lte.postPeriodMin } as Prisma.InputJsonValue)
      : undefined;

    // 200A only. Plain refresh / setBasic snapshots carry no harmonic and keep the stored one.
    const harmonicRows =
      moduleType === "v3v4" && input.harmonic
        ? normalizeHarmonicRows(input.harmonic)
        : [];
    const harmonicData =
      harmonicRows.length > 0
        ? {
            harmonic: harmonicRows as unknown as Prisma.InputJsonValue,
            harmonicUpdatedAt: new Date(),
          }
        : {};

    const [prev, inst] = await Promise.all([
      prisma.installationDeviceSettings.findUnique({
        where: { installationId: identity.installationId },
      }),
      prisma.installation.findUnique({
        where: { id: identity.installationId },
        select: { settingsEventSeq: true },
      }),
    ]);
    // 이벤트를 보내는 펌웨어면 HMI 가 경로와 함께 알려 준 이벤트가 이력이다.
    // 스냅샷 비교까지 남기면 같은 변경이 두 번 기록된다.
    const eventsFirmware = inst?.settingsEventSeq != null;
    const logs = prev && !eventsFirmware
      ? await buildChangeLogs(identity.installationId, prev, {
          moduleType,
          numOfMods,
          basic: storedBasic,
          lte: input.lte ?? null,
          harmonic: harmonicRows.length > 0 ? harmonicRows : null,
        })
      : [];

    const upsertArgs = {
      where: { installationId: identity.installationId },
      create: {
        installationId: identity.installationId,
        moduleType,
        numOfMods,
        basic: storedBasic as Prisma.InputJsonValue,
        ...(lte !== undefined ? { lte } : {}),
        ...(input.hmiPassword !== undefined ? { hmiPassword: input.hmiPassword } : {}),
        ...harmonicData,
      },
      update: {
        moduleType,
        numOfMods,
        basic: storedBasic as Prisma.InputJsonValue,
        // Absent lte (older firmware) leaves the stored value as is.
        ...(lte !== undefined ? { lte } : {}),
        ...(input.hmiPassword !== undefined ? { hmiPassword: input.hmiPassword } : {}),
        ...harmonicData,
      },
    } satisfies Prisma.InstallationDeviceSettingsUpsertArgs;
    if (logs.length > 0) {
      // 설정 변경 이벤트를 보내지 않는 옛 펌웨어: 스냅샷 비교로 찾은 변경도 알람·메일·푸시
      const groups = logs.map((l) => ({
        source: l.source,
        actor: l.actor ?? null,
        changes: l.changes as unknown as SettingChange[],
      }));
      const alarmed = groups.filter((g) => ALARM_SOURCES.has(g.source));
      const raised = await prisma.$transaction(async (tx) => {
        await tx.installationDeviceSettings.upsert(upsertArgs);
        await tx.settingsChangeLog.createMany({ data: logs });
        return alarmed.length > 0 && (await raiseSettingsAlarm(tx, identity.installationId, new Date()));
      });
      if (raised) {
        void mailSettingsAlarm({ installationId: identity.installationId, groups: alarmed }).catch(
          (err: unknown) => console.warn("settings alarm mail failed", err),
        );
      }
      void notifySettingsChanges({ installationId: identity.installationId, groups }).catch((err: unknown) =>
        console.warn("settings change push failed", err),
      );
    } else {
      await prisma.installationDeviceSettings.upsert(upsertArgs);
    }

    if (moduleCapacity) {
      await prisma.device.updateMany({
        where: { installationId: identity.installationId },
        data: { moduleCapacity },
      });
    }

    return {
      installationId: identity.installationId,
      changes: {
        outside: logs.filter((l) => l.source === "outside").length,
        remote: logs.filter((l) => l.source === "remote").length,
      },
    };
  },

  /** 설정 변경 이력, 최근 것부터 */
  async listChanges(installationId: string, limit = 100): Promise<SettingsChangeEntry[]> {
    const rows = await prisma.settingsChangeLog.findMany({
      where: { installationId },
      orderBy: [{ detectedAt: "desc" }, { id: "desc" }],
      take: Math.min(Math.max(Math.trunc(limit) || 100, 1), 500),
    });
    const names = await displayNamesFor(rows.flatMap((r) => (r.actor ? [r.actor] : [])));
    return rows.map((r) => ({
      id: r.id,
      detectedAt: r.detectedAt.toISOString(),
      changedAt: r.changedAt?.toISOString() ?? null,
      source: r.source,
      actor: r.actor,
      actorName: r.actor ? (names.get(r.actor) ?? null) : null,
      commandId: r.commandId,
      changes: Array.isArray(r.changes) ? (r.changes as unknown as SettingChange[]) : [],
      note: r.note,
    }));
  },

  async getByInstallationId(
    installationId: string,
  ): Promise<DeviceSettingsSnapshot | null> {
    const row = await prisma.installationDeviceSettings.findUnique({
      where: { installationId },
    });
    if (!row) return null;
    const rawBasic = Array.isArray(row.basic)
      ? (row.basic as BasicSettingRow[])
      : [];
    return {
      installationId: row.installationId,
      moduleType: row.moduleType as ModuleType,
      numOfMods: row.numOfMods,
      basic: migrateStoredBasic(rawBasic, row.moduleType),
      lte: readStoredLte(row.lte),
      hmiPassword: row.hmiPassword ?? null,
      harmonic: row.harmonic == null ? null : normalizeHarmonicRows(row.harmonic),
      harmonicUpdatedAt: row.harmonicUpdatedAt?.toISOString() ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  },

  async getByIccid(iccid: string): Promise<DeviceSettingsSnapshot | null> {
    const installationId = await getInstallationIdByIccid(iccid);
    if (!installationId) return null;
    return this.getByInstallationId(installationId);
  },
};
