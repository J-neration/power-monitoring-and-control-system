/** Shared types for HMI basic settings (UI engineering units). */

export type ModuleType = "v1v2" | "v3v4" | "v5";

export type BasicSettingRow = Record<string, number | string | boolean | null>;

export type DeviceSettingsSnapshot = {
  installationId: string;
  moduleType: ModuleType;
  numOfMods: number;
  basic: BasicSettingRow[];
  /** LTE 설정 (HMI 펌웨어 2.5.2 이상이 보고). 보고하지 않는 펌웨어면 null */
  lte?: LteSettings | null;
  /** 200A 모듈 고조파 설정. 한 번도 불러오지 않았으면 null */
  harmonic?: HarmonicSettingRow[] | null;
  /** harmonic 을 마지막으로 받은 시각(ISO). 없으면 null */
  harmonicUpdatedAt?: string | null;
  /** HMI 화면 비밀번호 (숫자 4자리). 알려 주지 않는 펌웨어면 null */
  hmiPassword?: string | null;
  updatedAt: string;
};

/** HMI LTE 설정. postPeriodMin = 텔레메트리 전송 주기(분) */
export type LteSettings = { postPeriodMin: number };

/** HMI 고조파 설정 화면(harm_setting_200)의 모듈당 슬롯 수 */
export const HARMONIC_SETTING_SLOTS = 13;

/**
 * 200A 모듈 하나의 고조파 설정 (HMI harm_setting_200 화면). 배열은 슬롯 순서(13개).
 * on: 사용 여부 · ord: 차수 2~50 (0 = 미설정) · amp: 크기 0~1.5 ·
 * deg: 위상 -180~180° · kcmp: c_kcmp 원시값 0~65535
 */
export type HarmonicSettingRow = {
  mod: number;
  on: boolean[];
  ord: number[];
  amp: number[];
  deg: number[];
  kcmp: number[];
};

/** HMI 가 허용하는 텔레메트리 전송 주기(분) */
export const LTE_POST_PERIODS_MIN = [10, 30, 60] as const;

export type SettingFieldKind = "number" | "switch" | "select";

export type SettingOption = { value: number | string; label: string };

export type SettingFieldDef = {
  key: string;
  label: string;
  kind: SettingFieldKind;
  /** select options when kind=select */
  options?: SettingOption[];
  step?: number;
  min?: number;
  max?: number;
  hint?: string;
  /**
   * String-enum fields: map integer snapshot/index → option order.
   * Default true. wiring must stay false (do not reinterpret 0/1).
   */
  mapIndex?: boolean;
  /** Snapshot-only. Shown in the form, never sent on setBasic. */
  readOnly?: boolean;
  /**
   * "comp": 보상 기능 묶음(스위치 아래). "advanced": 보호·고급 설정 탭.
   * 없으면 운전 설정 묶음.
   */
  group?: "comp" | "advanced";
};

const MODULE_CAPACITY_FIELD: SettingFieldDef = {
  key: "moduleCapacity",
  label: "모듈 용량",
  kind: "number",
  step: 0.1,
  min: 0,
  readOnly: true,
  hint: "슬롯 정격용량. HMI 설정 스냅샷에서만 수신",
};

/** v3v4 (200A) HMI basic keys. ectp: 0 = Load side, 1 = Grid side. moduleCapacity is snapshot-only. */
const V3V4_FIELDS: SettingFieldDef[] = [
  { key: "reactiveSwitch", label: "무효전력 보상", kind: "switch" },
  { key: "harmSwitch", label: "고조파 보상", kind: "switch" },
  { key: "imbSwitch", label: "불평형 보상", kind: "switch" },
  {
    key: "ectp",
    label: "외부 CT 위치",
    kind: "select",
    options: [
      { value: 0, label: "Load Side" },
      { value: 1, label: "Grid Side" },
    ],
  },
  { key: "ectrs", label: "외부 CT비", kind: "number", step: 1, min: 0 },
  { key: "k0", label: "K0", kind: "number", step: 1 },
  {
    key: "ccr",
    label: "용량 보상 비",
    kind: "number",
    step: 0.01,
  },
  {
    key: "tpf",
    label: "목표 역률",
    kind: "number",
    step: 0.01,
  },
  {
    key: "cm",
    label: "보상 모드",
    kind: "select",
    group: "comp",
    options: [
      { value: 0, label: "PF Mode" },
      { value: 1, label: "Imbalance Mode" },
      { value: 2, label: "Harmonic Mode" },
      { value: 3, label: "Vrate Mode" },
      { value: 4, label: "Irate Mode" },
    ],
  },
  { key: "numOfMods", label: "모듈 수", kind: "number", step: 1, min: 1, max: 6, group: "comp" },
  {
    key: "phaseOrder",
    label: "상순",
    kind: "select",
    options: [
      { value: 1, label: "P" },
      { value: 0, label: "N" },
    ],
  },
  // 보호·고급 설정 (HMI 기본 설정 2~3페이지, 라벨은 HMI 화면 그대로)
  { key: "resonpSwitch", label: "ResonP", kind: "switch", group: "advanced" },
  { key: "thdupSwitch", label: "THDuP", kind: "switch", group: "advanced" },
  { key: "vbuslowSwitch", label: "Vbus low", kind: "switch", group: "advanced" },
  { key: "vnetphighSwitch", label: "Vnetp high", kind: "switch", group: "advanced" },
  { key: "dynamicBusSwitch", label: "Dynamic Bus", kind: "switch", group: "advanced" },
  { key: "softStartSwitch", label: "Soft Start", kind: "switch", group: "advanced" },
  { key: "closedLoop", label: "Closed Loop", kind: "switch", group: "advanced" },
  { key: "phase", label: "3 phase 4 wire", kind: "switch", group: "advanced" },
  { key: "thdup", label: "THDuP 값", kind: "number", step: 0.1, group: "advanced" },
  { key: "thermp", label: "ThermP 값", kind: "number", step: 0.1, group: "advanced" },
  { key: "qoffset", label: "Q offset", kind: "number", step: 1, group: "advanced" },
  { key: "iratemode", label: "Irate Mode", kind: "number", step: 1, group: "advanced" },
  { key: "filterWave", label: "Filter Wave", kind: "number", step: 1, group: "advanced" },
  MODULE_CAPACITY_FIELD,
];

const V1V2_FIELDS: SettingFieldDef[] = [
  {
    key: "ectp",
    label: "외부 CT 위치",
    kind: "select",
    options: [
      { value: 0, label: "Load Side" },
      { value: 1, label: "Grid Side" },
    ],
  },
  { key: "ectrs", label: "ECTRS", kind: "number", step: 1 },
  { key: "ictrs", label: "ICTRS", kind: "number", step: 1 },
  { key: "pcs", label: "PCS", kind: "number", step: 0.1 },
  {
    key: "ccr",
    label: "용량 보상 비",
    kind: "number",
    step: 0.1,
  },
  {
    key: "tpf",
    label: "목표 역률",
    kind: "number",
    step: 0.1,
  },
  { key: "cm", label: "CM", kind: "number", step: 1 },
  { key: "apro", label: "A PRO", kind: "number", step: 1 },
  { key: "bpro", label: "B PRO", kind: "number", step: 1 },
  { key: "cpro", label: "C PRO", kind: "number", step: 1 },
  { key: "reactiveSwitch", label: "무효전력 보상", kind: "switch" },
  { key: "harmSwitch", label: "고조파 보상", kind: "switch" },
  { key: "imbSwitch", label: "불평형 보상", kind: "switch" },
  { key: "reactiveCapacity", label: "무효전력 용량", kind: "number", step: 1 },
  { key: "numOfMods", label: "모듈 수", kind: "number", step: 1 },
  MODULE_CAPACITY_FIELD,
];

/** v5 SIC — sic_mod_setting. Enum labels are HMI source of truth. */
const V5_FIELDS: SettingFieldDef[] = [
  {
    key: "ectp",
    label: "외부 CT 위치",
    kind: "select",
    options: [
      { value: 0, label: "Load Side" },
      { value: 1, label: "Grid Side" },
    ],
  },
  { key: "ectrs", label: "CT비", kind: "number", step: 1 },
  {
    key: "ccr",
    label: "용량 보상 비",
    kind: "number",
    step: 0.01,
    min: 0,
    max: 1,
  },
  {
    key: "tpf",
    label: "목표 역률",
    kind: "number",
    step: 0.01,
  },
  {
    key: "numOfMods",
    label: "장비 대수",
    kind: "number",
    step: 1,
    min: 1,
    max: 6,
    hint: "HMI EEPROM (모듈 슬롯이 아님)",
  },
  {
    key: "compMode",
    label: "보상 모드",
    kind: "select",
    options: [
      { value: "Flat", label: "Flat" },
      { value: "Harmonic", label: "Harmonic" },
      { value: "Reactive", label: "Reactive" },
      { value: "Harm+Reactive", label: "Harm+Reactive" },
      { value: "Unbalance", label: "Unbalance" },
      { value: "Harm+Unbalance", label: "Harm+Unbalance" },
      { value: "React+Unbalance", label: "React+Unbalance" },
      { value: "All", label: "All" },
    ],
  },
  {
    key: "startupMethod",
    label: "startup Method",
    kind: "select",
    options: [
      { value: "Manual", label: "Manual" },
      { value: "Auto", label: "Auto" },
    ],
  },
  {
    key: "harmonicMode",
    label: "harmonic Mode",
    kind: "select",
    options: [
      { value: "Auto", label: "Auto" },
      { value: "Selective", label: "Selective" },
    ],
  },
  { key: "reactiveRatio", label: "reactive Ratio", kind: "number", step: 1 },
  { key: "imbalanceRatio", label: "imbalance Ratio", kind: "number", step: 1 },
  {
    key: "phaseAdaption",
    label: "phase Adaption",
    kind: "select",
    options: [
      { value: "Close", label: "Close" },
      { value: "On", label: "On" },
    ],
  },
  {
    key: "wiring",
    label: "wiring",
    kind: "select",
    mapIndex: false,
    options: [
      { value: "3P4L", label: "3P4L" },
      { value: "3P3L", label: "3P3L" },
    ],
  },
  {
    key: "priorityMode",
    label: "우선 순위",
    kind: "select",
    options: [
      { value: "None", label: "None" },
      { value: "Harm", label: "Harm" },
      { value: "React", label: "React" },
      { value: "Unb", label: "Unb" },
    ],
  },
  MODULE_CAPACITY_FIELD,
];

export const ALLOWED_KEYS_V3V4: ReadonlySet<string> = new Set(
  V3V4_FIELDS.map((f) => f.key),
);

export const ALLOWED_KEYS_V1V2: ReadonlySet<string> = new Set(
  V1V2_FIELDS.map((f) => f.key),
);

export const ALLOWED_KEYS_V5: ReadonlySet<string> = new Set(
  V5_FIELDS.map((f) => f.key),
);

export function allowedKeysForModuleType(
  moduleType: ModuleType,
): ReadonlySet<string> {
  if (moduleType === "v3v4") return ALLOWED_KEYS_V3V4;
  if (moduleType === "v5") return ALLOWED_KEYS_V5;
  return ALLOWED_KEYS_V1V2;
}

export function moduleTypeLabel(moduleType: ModuleType): string {
  switch (moduleType) {
    case "v1v2":
      return "V1/V2";
    case "v3v4":
      return "V3/V4";
    case "v5":
      return "v5 · SIC";
    default:
      return moduleType;
  }
}

/** Compact identity label: V3V4, V5 */
export function moduleTypeCompactLabel(moduleType: string): string {
  switch (moduleType) {
    case "v1v2":
      return "V1/V2";
    case "v3v4":
      return "V3/V4";
    case "v5":
      return "V5";
    default:
      return moduleType.toUpperCase();
  }
}

export function deviceModelVersionSpec(device: {
  model?: string | null;
  moduleType?: string | null;
} | null | undefined): string {
  if (!device) return "";
  return [
    device.model ? device.model.toUpperCase() : null,
    device.moduleType ? moduleTypeCompactLabel(device.moduleType) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Allowed field catalog for the moduleType (not yet filtered by payload). */
export function fieldsForModuleType(moduleType: ModuleType): SettingFieldDef[] {
  if (moduleType === "v3v4") return [...V3V4_FIELDS];
  if (moduleType === "v5") return [...V5_FIELDS];
  return [...V1V2_FIELDS];
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Normalize a snapshot value for display / setBasic.
 * String enums: case-insensitive match to HMI labels; integer index → label
 * (except wiring, which is never remapped from 0/1).
 */
export function canonicalizeFieldValue(
  field: SettingFieldDef,
  raw: unknown,
): number | string {
  if (field.kind === "switch") {
    if (typeof raw === "boolean") return raw ? 1 : 0;
    const n = asFiniteNumber(raw);
    return n !== null && n !== 0 ? 1 : 0;
  }
  if (field.kind === "number") {
    const n = asFiniteNumber(raw);
    return n !== null ? n : 0;
  }
  const options = field.options ?? [];
  if (typeof raw === "string") {
    const hit = options.find(
      (o) => String(o.value).toLowerCase() === raw.trim().toLowerCase(),
    );
    if (hit) return hit.value;
    const n = asFiniteNumber(raw);
    if (n !== null && Number.isInteger(n)) {
      const byNum = options.find((o) => o.value === n);
      if (byNum) return byNum.value;
      if (field.mapIndex !== false && n >= 0 && n < options.length) {
        const byIndex = options[n];
        if (byIndex && typeof byIndex.value === "string") return byIndex.value;
      }
    }
    return raw;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const byNum = options.find((o) => o.value === raw);
    if (byNum) return byNum.value;
    if (
      field.mapIndex !== false &&
      Number.isInteger(raw) &&
      raw >= 0 &&
      raw < options.length
    ) {
      const byIndex = options[raw];
      if (byIndex && typeof byIndex.value === "string") return byIndex.value;
    }
    return raw;
  }
  return options[0]?.value ?? 0;
}

export function matchSelectOption(
  field: SettingFieldDef,
  raw: unknown,
): SettingOption | undefined {
  const canonical = canonicalizeFieldValue(field, raw);
  return field.options?.find((o) => o.value === canonical);
}

/**
 * Catalog ∩ keys present in snapshot rows.
 * Do not render fields HMI did not send.
 */
export function fieldsFromPayload(
  moduleType: ModuleType,
  basic: BasicSettingRow[],
): SettingFieldDef[] {
  const catalog = fieldsForModuleType(moduleType);
  const present = new Set<string>();
  for (const row of basic) {
    for (const key of Object.keys(row)) {
      if (key === "mod") continue;
      // Legacy alias — treat as tpf for display filtering
      if (key === "tc") present.add("tpf");
      else present.add(key);
    }
  }
  return catalog.filter((f) => present.has(f.key));
}

/** Migrate legacy `tc` → `tpf` on a single basic row (in place copy). */
export function migrateBasicRowKeys(row: BasicSettingRow): BasicSettingRow {
  const next: BasicSettingRow = { ...row };
  if ("tc" in next) {
    if (next.tpf === undefined || next.tpf === null) {
      next.tpf = next.tc;
    }
    delete next.tc;
  }
  return next;
}

export function isModuleType(value: unknown): value is ModuleType {
  return value === "v1v2" || value === "v3v4" || value === "v5";
}
