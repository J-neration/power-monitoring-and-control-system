import type { HarmonicHistory, HistoryPoint, HistoryResolution } from "./api";
import type { ChartSpec } from "./HistoryChart";
import { areaTempOrNull, CHART_COLORS, TEMP_THRESHOLDS } from "./shared/lib/chartTheme";
import { VOLT_PHASE_COLORS } from "./shared/lib/harmonicColors";
import {
  formatKstClock,
  formatKstMonthDay,
  formatKstMonthDayHour,
  formatKstShortDate,
} from "./shared/lib/kstTime";

/** 웹 DeviceHistoryCharts·HarmonicHistoryCharts 와 같은 그래프 구성·색 */

export type Agg = "min" | "avg" | "max";
export type SubTab = "pf" | "power" | "thd" | "harmonics" | "capacity" | "temp";

type Metric = keyof HistoryPoint;
type Values = (number | null)[];

const SENSOR_COLORS = [
  CHART_COLORS.load,
  CHART_COLORS.pink,
  CHART_COLORS.purple,
  CHART_COLORS.blue,
  CHART_COLORS.accent,
  CHART_COLORS.warn,
];

const PHASES = [
  { key: "a", label: "L1", color: "#3987e5" },
  { key: "b", label: "L2", color: "#c98500" },
  { key: "c", label: "L3", color: "#d55181" },
] as const;

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** 구간의 최소·최대는 요약 자료에만 있다. 원본은 늘 avg(값 그대로)로 부른다. */
const pick = (point: HistoryPoint, metric: Metric, agg: Agg): unknown => {
  if (agg === "min") return point.metricMin?.[metric];
  if (agg === "max") return point.metricMax?.[metric];
  return point[metric];
};

/** 가로축 글자. clockOnly = 하루치라 날짜 없이 시각만 */
export function axisLabels(times: string[], resolution: HistoryResolution, clockOnly: boolean) {
  if (resolution === "daily") {
    const years = new Set(times.map((time) => formatKstShortDate(time).slice(0, 2)));
    return times.map(years.size > 1 ? formatKstShortDate : formatKstMonthDay);
  }
  return times.map(clockOnly ? formatKstClock : formatKstMonthDayHour);
}

export function buildCharts(
  tab: Exclude<SubTab, "harmonics">,
  points: HistoryPoint[],
  agg: Agg,
  capacity: { unit: "A" | "kvar"; facilityTotal: number | null },
): ChartSpec[] {
  const scalar = (metric: Metric): Values => points.map((p) => finite(pick(p, metric, agg)));
  const percent = (metric: Metric): Values =>
    scalar(metric).map((v) => (v === null ? null : Math.round(v * 10) / 10));
  const beforeAfter = (before: Values, after: Values, color: string) => [
    { name: "보상 전", color: CHART_COLORS.gridMuted, dashed: true, values: before },
    { name: "보상 후", color, values: after },
  ];
  const sensors = (
    metric: "areaTemp" | "moduleTemp" | "fanSpeed",
    name: string,
    accept: (value: number) => number | null = (value) => value,
  ) => {
    const bags = points.map((p) => pick(p, metric, agg));
    const count = Math.max(0, ...points.map((p) => p[metric]?.length ?? 0));
    return Array.from({ length: count }, (_, i) => ({
      name: `${name} ${i + 1}`,
      color: SENSOR_COLORS[i % SENSOR_COLORS.length],
      values: bags.map((bag) => {
        const value = Array.isArray(bag) ? finite(bag[i]) : null;
        return value === null ? null : accept(value);
      }),
    }));
  };

  switch (tab) {
    case "pf":
      return [
        {
          title: "TPF (%)",
          unit: "%",
          max: 100,
          series: beforeAfter(percent("tpf1"), percent("tpf2"), CHART_COLORS.accent),
        },
        {
          title: "DPF (%)",
          unit: "%",
          max: 100,
          series: beforeAfter(percent("dpf1"), percent("dpf2"), CHART_COLORS.purple),
        },
      ];
    case "power":
      return [
        {
          title: "S (kVA)",
          unit: "kVA",
          series: beforeAfter(scalar("uncompS"), scalar("compS"), CHART_COLORS.purple),
        },
        {
          title: "P (kW)",
          unit: "kW",
          series: beforeAfter(scalar("uncompP"), scalar("compP"), CHART_COLORS.blue),
        },
        {
          title: "Q (kvar)",
          unit: "kvar",
          series: beforeAfter(scalar("uncompQ"), scalar("compQ"), CHART_COLORS.accent),
        },
        {
          title: "H (kvar)",
          unit: "kvar",
          series: beforeAfter(scalar("uncompH"), scalar("compH"), CHART_COLORS.load),
        },
      ];
    case "thd":
      return (
        [
          ["L1", "loadCurrentTHDL1", "gridCurrentTHDL1", CHART_COLORS.blue],
          ["L2", "loadCurrentTHDL2", "gridCurrentTHDL2", CHART_COLORS.load],
          ["L3", "loadCurrentTHDL3", "gridCurrentTHDL3", CHART_COLORS.pink],
        ] as const
      ).map(([phase, before, after, color]) => ({
        title: `${phase} 전류 THD (%)`,
        unit: "%",
        min: 0,
        series: beforeAfter(scalar(before), scalar(after), color),
      }));
    case "capacity": {
      const { facilityTotal, unit } = capacity;
      const operating = scalar("operatingCapacity");
      const margin = scalar("totalCapacity").map((reported, i) => {
        const total = reported !== null && reported > 0 ? reported : facilityTotal;
        const used = operating[i];
        return total !== null && used !== null ? total - used : null;
      });
      return [
        {
          title: `용량 추이 (${unit})`,
          unit,
          series: [
            {
              name: "무효 전력",
              color: CHART_COLORS.accent,
              values: scalar("reactivePowerCapacity"),
            },
            { name: "운전 용량", color: CHART_COLORS.blue, values: operating },
            { name: "가용 여유", color: CHART_COLORS.gridMuted, values: margin },
          ],
        },
      ];
    }
    case "temp":
      return [
        {
          title: "주위 온도 (°C)",
          unit: "°C",
          min: 0,
          max: 50,
          series: sensors("areaTemp", "주위", areaTempOrNull),
          lines: [
            {
              value: TEMP_THRESHOLDS.areaWarn,
              label: `주의 ${TEMP_THRESHOLDS.areaWarn}°C`,
              color: CHART_COLORS.load,
              dashed: true,
            },
            {
              value: TEMP_THRESHOLDS.areaAlarm,
              label: `경보 ${TEMP_THRESHOLDS.areaAlarm}°C`,
              color: CHART_COLORS.danger,
            },
          ],
        },
        {
          title: "모듈 온도 (°C)",
          unit: "°C",
          min: 0,
          max: 150,
          series: sensors("moduleTemp", "모듈", (value) => (value >= 0 ? value : null)),
          lines: [
            {
              value: TEMP_THRESHOLDS.moduleAlarm,
              label: `경보 ${TEMP_THRESHOLDS.moduleAlarm}°C`,
              color: CHART_COLORS.danger,
            },
          ],
        },
        { title: "팬 속도 (m/s)", unit: "m/s", series: sensors("fanSpeed", "팬") },
      ];
  }
}

export function buildHarmonicCharts(
  { points, order }: HarmonicHistory,
  quantity: "current" | "volt",
): ChartSpec[] {
  const series = (side: "uncomp" | "comp" | "volt") =>
    PHASES.map(({ key, label, color }) => ({
      name: label,
      color: side === "volt" ? VOLT_PHASE_COLORS[key] : color,
      values: points.map((p) => finite(p[side]?.[key])),
    }));
  if (quantity === "volt") {
    const title = `${order}차 고조파 전압 (V)`;
    return [{ title, note: "계통 전압", unit: "V", min: 0, series: series("volt") }];
  }
  const title = `${order}차 고조파 전류 (A)`;
  return [
    { title, note: "보상 전", unit: "A", min: 0, series: series("uncomp") },
    { title, note: "보상 후", unit: "A", min: 0, series: series("comp") },
  ];
}

export const hasValues = (chart: ChartSpec) =>
  chart.series.some(({ values }) => values.some((value) => value !== null));
