/**
 * setHarmonic command fields: HMI harm_setting_200 screen (200A, v3v4), one module.
 * Mirror of apps/backend/src/lib/harmonicSettingFields.ts — keep identical (backendParity.test.ts)
 * and the HMI (remote_basic_settings.c RemoteBasicSettings_ApplyHarmonicJson).
 *
 * Keys use 1-based slots N = 1..13, any non-empty subset:
 *   enN 0|1 · ordN 2..50 (integer) · ampN 0..1.5 · degN -180..180 · kcmpN 0..65535 (integer)
 * or { reset: 1 } alone = the screen's Set Default.
 */

export const HARMONIC_SLOT_COUNT = 13;

export type HarmonicFieldKind = "en" | "ord" | "amp" | "deg" | "kcmp";

/**
 * decimals: values are rounded to this before they go to the HMI (keeps the command
 * small). amp 2, deg 2: the HMI reports both back with 2 decimals, so finer input could not
 * be checked (device step: amp 1/4096 ≈ 0.00024, deg 180/12868 ≈ 0.014°).
 */
export const HARMONIC_FIELD_RULES: Record<
  HarmonicFieldKind,
  { min: number; max: number; integer: boolean; decimals: number }
> = {
  en: { min: 0, max: 1, integer: true, decimals: 0 },
  ord: { min: 2, max: 50, integer: true, decimals: 0 },
  amp: { min: 0, max: 1.5, integer: false, decimals: 2 },
  deg: { min: -180, max: 180, integer: false, decimals: 2 },
  kcmp: { min: 0, max: 65535, integer: true, decimals: 0 },
};

const roundTo = (value: number, decimals: number): number => {
  const f = 10 ** decimals;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

/** HMI JSON budget: every key of one module (65) fits; no more. */
export const HARMONIC_MAX_FIELDS = HARMONIC_SLOT_COUNT * 5;

const KEY_RE = /^(en|ord|amp|deg|kcmp)([1-9]|1[0-3])$/;

/** "amp3" → { kind: "amp", slot: 3 } (1-based), or null for any other key. */
export function parseHarmonicFieldKey(
  key: string,
): { kind: HarmonicFieldKind; slot: number } | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  return { kind: m[1] as HarmonicFieldKind, slot: Number(m[2]) };
}

/** Value check for one kind (number only, in range, integer where required). */
export function isValidHarmonicValue(kind: HarmonicFieldKind, value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const rule = HARMONIC_FIELD_RULES[kind];
  if (value < rule.min || value > rule.max) return false;
  return !rule.integer || Number.isInteger(value);
}

export type HarmonicFieldsResult =
  | { ok: true; fields: Record<string, number> }
  | { ok: false; error: string };

/**
 * Validate setHarmonic fields. Unknown keys and bad values are refused (not dropped):
 * a partial harmonic change is worse than none.
 */
export function sanitizeHarmonicFields(raw: unknown): HarmonicFieldsResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "setHarmonic requires a fields object" };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) {
    return { ok: false, error: "setHarmonic requires at least one field" };
  }

  if ("reset" in (raw as Record<string, unknown>)) {
    const value = (raw as Record<string, unknown>).reset;
    if (value !== 1 && value !== true) {
      return { ok: false, error: "reset must be 1" };
    }
    if (entries.length > 1) {
      return { ok: false, error: "reset must be sent alone" };
    }
    return { ok: true, fields: { reset: 1 } };
  }

  if (entries.length > HARMONIC_MAX_FIELDS) {
    return { ok: false, error: `at most ${HARMONIC_MAX_FIELDS} fields` };
  }
  const fields: Record<string, number> = {};
  for (const [key, value] of entries) {
    const parsed = parseHarmonicFieldKey(key);
    if (!parsed) {
      return { ok: false, error: `unknown field ${key}` };
    }
    // en accepts booleans from the form too.
    const v = parsed.kind === "en" && typeof value === "boolean" ? (value ? 1 : 0) : value;
    if (!isValidHarmonicValue(parsed.kind, v)) {
      const rule = HARMONIC_FIELD_RULES[parsed.kind];
      return {
        ok: false,
        error: `${key} must be ${rule.integer ? "an integer" : "a number"} ${rule.min}..${rule.max}`,
      };
    }
    fields[key] = roundTo(v, HARMONIC_FIELD_RULES[parsed.kind].decimals);
  }
  return { ok: true, fields };
}
