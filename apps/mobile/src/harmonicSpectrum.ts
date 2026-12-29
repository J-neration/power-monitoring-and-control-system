import type { HarmonicRecord } from "./api";
import { VOLT_PHASE_COLORS } from "./shared/lib/harmonicColors";

/*
 * 차수별 고조파 계산. 웹 DeviceHarmonicsPanel 과 같은 규칙·색이다. 웹을 고치면 여기도 맞춘다.
 */

/** A = 크기 그대로(전압은 V), % = 상별 기본파에 대한 함유율. 전류는 보상 전·후 각각의 기본파 기준 */
export type Unit = "A" | "%";
export type Side = "uncomp" | "comp" | "volt";
/** [L1, L2, L3] */
export type Triple = (number | null)[];

const PHASES = ["a", "b", "c"] as const;

export const SIDE_LABEL: Record<Side, string> = {
  uncomp: "보상 전",
  comp: "보상 후",
  volt: "계통 전압",
};

/** L1·L2·L3 막대 색. 보상 전 빨강, 보상 후 초록, 전압 보라 계열 */
export const SIDE_COLORS: Record<Side, readonly string[]> = {
  uncomp: ["#fca5a5", "#ef4444", "#b91c1c"],
  comp: ["#86efac", "#22c55e", "#15803d"],
  volt: [VOLT_PHASE_COLORS.a, VOLT_PHASE_COLORS.b, VOLT_PHASE_COLORS.c],
};

/** 서버 값은 정수다: 전류 0.01 A, 전압 0.1 V */
const DIVISOR: Record<Side, number> = { uncomp: 100, comp: 100, volt: 10 };

/** 한 차수의 L1~L3 크기(A 또는 V). 없는 값은 null */
function magnitude(record: HarmonicRecord, side: Side, order: number): Triple {
  const i = record.orders.indexOf(order);
  return PHASES.map((phase) => {
    const raw = i < 0 ? undefined : record[side]?.[phase][i];
    return typeof raw === "number" && Number.isFinite(raw) ? raw / DIVISOR[side] : null;
  });
}

export function valuesAt(record: HarmonicRecord, side: Side, order: number, unit: Unit): Triple {
  const values = magnitude(record, side, order);
  if (unit === "A") return values;
  const fundamental = magnitude(record, side, 1);
  return values.map((value, i) => {
    const base = fundamental[i];
    return value === null || base === null || base <= 0 ? null : (value / base) * 100;
  });
}

/** 막대로 그릴 차수. 기본파(1차)는 너무 커서 따로 숫자로 보여준다. */
export const spectrumOrders = (record: HarmonicRecord) => record.orders.filter((o) => o !== 1);

export const highest = (rows: Triple[]) => Math.max(0, ...rows.flat().map((value) => value ?? 0));

/** 0부터 1·2·5×10ⁿ 간격으로 4칸 안팎 */
export function niceTicks(max: number): number[] {
  if (!(max > 0)) return [0, 0.5, 1];
  const rough = max / 4;
  const base = 10 ** Math.floor(Math.log10(rough));
  const step = base * ([1, 2, 5].find((n) => n * base >= rough) ?? 10);
  const count = Math.ceil(max / step);
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toFixed(6)));
}

/** 소수 자리: 전류는 A 둘째·% 첫째, 전압은 V 첫째·% 둘째 (전압 고조파는 몇 % 아래라서) */
export function formatValue(value: number | null, side: Side, unit: Unit): string {
  if (value === null) return "-";
  return value.toFixed((side === "volt") === (unit === "A") ? 1 : 2);
}
