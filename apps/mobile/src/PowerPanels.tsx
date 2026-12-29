import { StyleSheet, Text, View } from "react-native";
import { CHART_COLORS } from "./shared/lib/chartTheme";
import { formatMetric } from "./shared/lib/metricThreshold";
import { phaseDeviationPcts, phaseUnbalancePct, QUALITY_REFS } from "./shared/lib/opsSavings";
import type { Device } from "./shared/types/site";
import { colors, monoFont } from "./theme";

/** 계측 탭의 전력과 부하불평형. 계산과 기준은 웹 데이터·부하불평형 화면과 같다. */

type Value = number | null | undefined;

const finite = (v: Value): number | null => (v != null && Number.isFinite(v) ? v : null);
const signed = (v: number, digits: number) => {
  const text = v.toFixed(digits);
  return v > 0 && Number(text) !== 0 ? `+${text}` : text.replace(/^-(0\.?0*)$/, "$1");
};

const BEFORE = "#fbbf24";
const AFTER = colors.accentBright;

/** 3상 합계 전력: 보상 전 · 보상 후 · 줄어든 양 */
export function PowerPanel({ device: d }: { device: Device }) {
  const rows = [
    { tag: "S", name: "피상전력", unit: "kVA", color: "#93c5fd", before: d.uncompS, after: d.compS },
    { tag: "P", name: "유효전력", unit: "kW", color: "#6ee7b7", before: d.uncompP, after: d.compP },
    { tag: "Q", name: "무효전력", unit: "kvar", color: "#fcd34d", before: d.uncompQ, after: d.compQ },
    { tag: "H", name: "고조파", unit: "kvar", color: "#d8b4fe", before: d.uncompH, after: d.compH },
  ];
  return (
    <View style={styles.panel}>
      <Text style={styles.title}>
        전력 <Text style={styles.titleNote}>3상 합계</Text>
      </Text>
      <View style={[styles.row, styles.head]}>
        <View style={styles.nameCell} />
        <Text style={[styles.headText, { color: BEFORE }]}>보상 전</Text>
        <Text style={[styles.headText, { color: AFTER }]}>보상 후</Text>
        <Text style={styles.headText}>차이</Text>
      </View>
      {rows.map(({ tag, name, unit, color, before, after }) => {
        const from = finite(before);
        const to = finite(after);
        const change = from === null || to === null ? null : to - from;
        return (
          <View key={tag} style={styles.row} accessible>
            <View style={styles.nameCell}>
              <Text style={[styles.tag, { color }]}>
                {tag} <Text style={styles.unit}>{unit}</Text>
              </Text>
              <Text style={styles.name}>{name}</Text>
            </View>
            <Text style={styles.value}>{formatMetric(from)}</Text>
            <Text style={styles.value}>{formatMetric(to)}</Text>
            <Text
              style={[
                styles.value,
                { color: change !== null && change < -0.05 ? colors.accentBright : colors.textMuted },
              ]}
            >
              {change === null ? "-" : signed(change, 1)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const {
  voltageUnbalanceMotorPct: MOTOR,
  voltageUnbalanceLimitPct: LIMIT,
  voltageUnbalanceDangerPct: FULL,
} = QUALITY_REFS;

const barWidth = (pct: number) => `${Math.min(100, (Math.abs(pct) / FULL) * 100)}%` as const;

function limitTone(pct: number) {
  if (Math.abs(pct) >= LIMIT) return { text: "#fca5a5", bar: "#f87171" };
  if (Math.abs(pct) >= MOTOR) return { text: "#fcd34d", bar: "#eab308" };
  return { text: "#5eead4", bar: "#14b8a6" };
}

/** 세 상의 크기가 얼마나 다른지 */
export function UnbalancePanel({ device: d }: { device: Device }) {
  const volts = [d.vL1, d.vL2, d.vL3] as const;
  const load = [d.loadCurrentL1, d.loadCurrentL2, d.loadCurrentL3] as const;
  const grid = [d.gridCurrentL1, d.gridCurrentL2, d.gridCurrentL3] as const;
  const voltDeviation = phaseDeviationPcts(...volts);
  const loadDeviation = phaseDeviationPcts(...load);
  const gridDeviation = phaseDeviationPcts(...grid);

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>부하불평형</Text>
      <LimitBar label="전압 불평형" after={phaseUnbalancePct(...volts)} />
      <LimitBar
        label="전류 불평형"
        before={phaseUnbalancePct(...load)}
        after={phaseUnbalancePct(...grid)}
      />

      <Text style={styles.subtitle}>상편차 (%) — 세 상 평균과의 차이</Text>
      <View style={[styles.row, styles.head]}>
        <View style={styles.phaseCell} />
        <Text style={styles.headText}>전압</Text>
        <Text style={[styles.headText, { color: BEFORE }]}>전류 전</Text>
        <Text style={[styles.headText, { color: AFTER }]}>전류 후</Text>
      </View>
      {voltDeviation.map(({ phase, pct }, i) => (
        <View key={phase} style={styles.row} accessible>
          <Text style={[styles.phaseCell, styles.phase]}>{phase}</Text>
          <Text style={[styles.value, pct !== null && { color: deviationColor(pct) }]}>
            {pct === null ? "-" : signed(pct, 2)}
          </Text>
          {[loadDeviation[i].pct, gridDeviation[i].pct].map((value, side) => (
            <Text key={side} style={styles.value}>
              {value === null ? "-" : signed(value, 2)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

const deviationColor = (pct: number) => {
  if (Math.abs(pct) >= LIMIT) return CHART_COLORS.danger;
  return Math.abs(pct) >= MOTOR ? CHART_COLORS.warn : "#e2e8f0";
};

function LimitBar({
  label,
  before = null,
  after,
}: {
  label: string;
  before?: number | null;
  after: number | null;
}) {
  const shown = after ?? before;
  if (shown === null) {
    return (
      <View style={styles.limitHead}>
        <Text style={styles.limitLabel}>{label}</Text>
        <Text style={styles.name}>데이터 없음</Text>
      </View>
    );
  }
  const tone = limitTone(shown);
  return (
    <View style={styles.limit} accessible>
      <View style={styles.limitHead}>
        <Text style={styles.limitLabel}>{label}</Text>
        {before !== null && after !== null && (
          <Text style={styles.limitBefore}>{before.toFixed(2)}% →</Text>
        )}
        <Text style={[styles.limitAfter, { color: tone.text }]}>{shown.toFixed(2)}%</Text>
      </View>
      <View style={styles.track}>
        {before !== null && <View style={[styles.barBefore, { width: barWidth(before) }]} />}
        <View style={[styles.barAfter, { width: barWidth(shown), backgroundColor: tone.bar }]} />
        {[MOTOR, LIMIT].map((pct) => (
          <View key={pct} style={[styles.tick, { left: barWidth(pct) }]} />
        ))}
      </View>
      <View style={styles.scale}>
        {[
          { text: `전동기 ${MOTOR}%`, at: MOTOR },
          { text: `계통 ${LIMIT}%`, at: LIMIT },
        ].map(({ text, at }) => (
          <View key={text} style={[styles.mark, { left: barWidth(at) }]}>
            <Text style={styles.scaleText}>{text}</Text>
          </View>
        ))}
        <Text style={[styles.scaleText, styles.scaleEnd]}>위험 {FULL}%</Text>
      </View>
    </View>
  );
}

const MARK_WIDTH = 72;

const styles = StyleSheet.create({
  panel: {
    gap: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  title: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },
  titleNote: { color: colors.textMuted, fontSize: 13, fontWeight: "400" },
  subtitle: { marginTop: 4, color: colors.textMuted, fontSize: 13, fontWeight: "600" },

  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(148,163,184,0.08)",
  },
  head: { paddingVertical: 2, borderBottomColor: colors.panelBorder },
  headText: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
  },
  nameCell: { width: 66 },
  tag: { fontSize: 15, fontWeight: "800" },
  unit: { color: colors.textMuted, fontSize: 12, fontWeight: "600" },
  name: { color: colors.textMuted, fontSize: 13 },
  value: {
    flex: 1,
    color: "#e2e8f0",
    fontFamily: monoFont,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "right",
  },
  phaseCell: { width: 36 },
  phase: { color: "rgba(226,232,240,0.78)", fontSize: 14, fontWeight: "700" },

  limit: { gap: 5 },
  limitHead: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  limitLabel: { flex: 1, color: "rgba(226,232,240,0.78)", fontSize: 14, fontWeight: "700" },
  limitBefore: { color: "rgba(148,163,184,0.85)", fontSize: 14, fontVariant: ["tabular-nums"] },
  limitAfter: { fontSize: 20, fontWeight: "800", fontVariant: ["tabular-nums"] },
  track: {
    height: 18,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  barBefore: {
    position: "absolute",
    top: 1,
    bottom: 1,
    left: 0,
    backgroundColor: "rgba(148,163,184,0.35)",
  },
  barAfter: { position: "absolute", top: 5, bottom: 5, left: 0, borderRadius: 1 },
  tick: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: "rgba(255,255,255,0.45)",
  },
  scale: { height: 17 },
  mark: { position: "absolute", width: MARK_WIDTH, marginLeft: -MARK_WIDTH / 2, alignItems: "center" },
  scaleText: { color: colors.textMuted, fontSize: 12 },
  scaleEnd: { textAlign: "right" },
});
