import { memo, useId, useMemo, useState } from "react";
import { type GestureResponderEvent, StyleSheet, Text, View } from "react-native";
import Svg, {
  Circle,
  Defs,
  G,
  Line,
  LinearGradient,
  Path,
  Stop,
  Text as SvgText,
} from "react-native-svg";
import { AXIS, fmtChartDateTime, GRID, withChartUnit } from "./shared/lib/chartTheme";
import { colors, monoFont } from "./theme";

export type ChartSpec = {
  title: string;
  /** 제목 뒤에 붙는 구분 (예: 보상 전) */
  note?: string;
  unit: string;
  series: { name: string; color: string; dashed?: boolean; values: (number | null)[] }[];
  /** Y축 끝. 없으면 값에 맞춘다. 값이 이 범위를 벗어나면 벗어난 값까지 늘린다. */
  min?: number;
  max?: number;
  /** 주의·경보 기준선 */
  lines?: { value: number; label: string; color: string; dashed?: boolean }[];
};

const HEIGHT = 200;
const TOP = 8;
const BOTTOM = 24;
const RIGHT = 8;
const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM;
const FONT_SIZE = 10;
/** 고정폭 글꼴 한 글자의 너비 */
const CHAR_WIDTH = 6.1;

/** 약 4칸이 되는 보기 좋은 눈금 간격 (1·2·2.5·5 × 10ⁿ) */
function niceStep(span: number): number {
  const rough = span / 4;
  const base = 10 ** Math.floor(Math.log10(rough));
  return base * ([1, 2, 2.5, 5].find((n) => n * base >= rough * (1 - 1e-9)) ?? 10);
}

function yScale({ series, min, max }: ChartSpec) {
  let low = min ?? Infinity;
  let high = max ?? -Infinity;
  for (const { values } of series) {
    for (const value of values) {
      if (value === null) continue;
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  if (!Number.isFinite(low)) low = Number.isFinite(high) ? high - 10 : 0;
  if (!Number.isFinite(high)) high = low + 10;
  // 값이 모두 같으면 조금 벌린다 (고정된 위쪽 끝은 그대로)
  if (high - low < 1e-6) {
    if (max === undefined) high += 1;
    else low -= 1;
  }
  const step = niceStep(high - low);
  if (low !== min) low = Math.floor(low / step + 1e-9) * step;
  if (high !== max) high = Math.ceil(high / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let i = Math.ceil(low / step - 1e-9); i * step <= high + step * 1e-6; i++) {
    ticks.push(Number((i * step).toFixed(4)));
  }
  return { low, high, ticks };
}

function layout(spec: ChartSpec, count: number, width: number) {
  const { low, high, ticks } = yScale(spec);
  const left = Math.max(...ticks.map((tick) => String(tick).length)) * CHAR_WIDTH + 8;
  const plotWidth = Math.max(1, width - left - RIGHT);
  return {
    low,
    high,
    ticks,
    left,
    plotWidth,
    x: (i: number) => left + (count > 1 ? (i / (count - 1)) * plotWidth : plotWidth / 2),
    y: (value: number) => TOP + (1 - (value - low) / (high - low)) * PLOT_HEIGHT,
  };
}

type Point = [x: number, y: number];

/** 값이 이어지는 구간들. 비어 있는 곳에서 끊는다. */
function segments(values: (number | null)[], x: (i: number) => number, y: (v: number) => number) {
  const result: Point[][] = [];
  let connected = false;
  values.forEach((value, i) => {
    if (value !== null) {
      if (!connected) result.push([]);
      result[result.length - 1].push([x(i), y(value)]);
    }
    connected = value !== null;
  });
  return result;
}

const linePath = (points: Point[]) =>
  points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

/** 누르고 움직일 때마다 다시 그리지 않도록 그래프 본체는 따로 둔다 */
const Plot = memo(function Plot({
  spec,
  labels,
  layout: { low, high, ticks, left, plotWidth, x, y },
}: {
  spec: ChartSpec;
  labels: string[];
  layout: ReturnType<typeof layout>;
}) {
  // 브라우저에서는 그라데이션 이름이 문서 전체에서 겹치지 않아야 한다
  const id = useId().replace(/\W/g, "");
  const right = left + plotWidth;
  const bottom = TOP + PLOT_HEIGHT;
  const baseline = y(Math.min(Math.max(0, low), high)).toFixed(1);
  const last = labels.length - 1;
  const labelWidth = Math.max(0, ...labels.map((label) => label.length)) * CHAR_WIDTH + 10;
  const tickCount = Math.min(5, labels.length, Math.max(2, Math.floor(plotWidth / labelWidth)));
  const xTicks = new Set(
    Array.from({ length: tickCount }, (_, i) =>
      Math.round((i * last) / Math.max(1, tickCount - 1)),
    ),
  );
  const xAnchor = (index: number) => {
    if (last === 0) return "middle";
    if (index === 0) return "start";
    return index === last ? "end" : "middle";
  };

  return (
    <>
      <Defs>
        {spec.series.map(({ color }, i) => (
          <LinearGradient key={i} id={`${id}${i}`} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="5%" stopColor={color} stopOpacity={0.25} />
            <Stop offset="95%" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        ))}
      </Defs>
      {ticks.map((tick) => (
        <G key={tick}>
          <Line x1={left} x2={right} y1={y(tick)} y2={y(tick)} {...GRID} />
          <SvgText
            x={left - 5}
            y={y(tick) + 3.5}
            textAnchor="end"
            fill={AXIS.tick.fill}
            fontSize={FONT_SIZE}
            fontFamily={monoFont}
          >
            {String(tick)}
          </SvgText>
        </G>
      ))}
      <Line x1={left} x2={right} y1={bottom} y2={bottom} stroke={AXIS.stroke} />
      {[...xTicks].map((index) => (
        <SvgText
          key={index}
          x={x(index)}
          y={HEIGHT - 8}
          textAnchor={xAnchor(index)}
          fill={AXIS.tick.fill}
          fontSize={FONT_SIZE}
          fontFamily={monoFont}
        >
          {labels[index]}
        </SvgText>
      ))}
      {spec.series.map(({ name, color, dashed, values }, s) =>
        segments(values, x, y).map((points) => {
          const [startX, startY] = points[0];
          const key = `${name}${startX}`;
          // 앞뒤가 모두 빈 값은 선이 되지 않으므로 점으로 표시한다
          if (points.length === 1) {
            return <Circle key={key} cx={startX} cy={startY} r={2.5} fill={color} />;
          }
          const line = linePath(points);
          const endX = points[points.length - 1][0].toFixed(1);
          return (
            <G key={key}>
              <Path
                d={`${line}L${endX} ${baseline}L${startX.toFixed(1)} ${baseline}Z`}
                fill={`url(#${id}${s})`}
              />
              <Path
                d={line}
                fill="none"
                stroke={color}
                strokeWidth={1.2}
                strokeDasharray={dashed ? "4 3" : undefined}
              />
            </G>
          );
        }),
      )}
      {spec.lines?.map(({ value, label, color, dashed }) => (
        <G key={label}>
          <Line
            x1={left}
            x2={right}
            y1={y(value)}
            y2={y(value)}
            stroke={color}
            strokeWidth={dashed ? 1 : 2}
            strokeOpacity={dashed ? 0.55 : 1}
            strokeDasharray={dashed ? "6 4" : undefined}
          />
          <SvgText
            x={right - 2}
            y={y(value) - 4}
            textAnchor="end"
            fill={color}
            fontSize={FONT_SIZE}
            fontFamily={monoFont}
          >
            {label}
          </SvgText>
        </G>
      ))}
    </>
  );
});

/** 웹 HistoryAreaChart 를 휴대폰 폭으로 그린 것. 누르면 그 시각의 값을 보여준다. */
export default function HistoryChart({
  spec,
  times,
  labels,
  subtitle,
}: {
  spec: ChartSpec;
  /** 점마다의 시각(ISO)과 가로축 글자. series 의 values 와 순서가 같다. */
  times: string[];
  labels: string[];
  subtitle: string;
}) {
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<{ index: number; times: string[] } | null>(null);
  const box = useMemo(() => layout(spec, times.length, width), [spec, times, width]);
  // 새로 받은 자료에서는 이전에 고른 위치를 버린다
  const index = picked?.times === times ? picked.index : null;

  const pick = (event: GestureResponderEvent) => {
    const ratio = (event.nativeEvent.locationX - box.left) / box.plotWidth;
    const next = Math.round(Math.min(1, Math.max(0, ratio)) * (times.length - 1));
    if (next !== index) setPicked({ index: next, times });
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>
        {spec.title}
        <Text style={styles.subtitle}> — {[spec.note, subtitle].filter(Boolean).join(" · ")}</Text>
      </Text>
      <View
        style={styles.plot}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        // 위아래로 밀면 화면 스크롤이 가져간다
        onStartShouldSetResponder={() => true}
        onResponderGrant={pick}
        onResponderMove={pick}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${spec.title} 그래프`}
      >
        {width > 0 && (
          <View style={styles.untouchable}>
            <Svg width={width} height={HEIGHT}>
              <Plot spec={spec} labels={labels} layout={box} />
              {index !== null && (
                <>
                  <Line
                    x1={box.x(index)}
                    x2={box.x(index)}
                    y1={TOP}
                    y2={TOP + PLOT_HEIGHT}
                    stroke="rgba(226,232,240,0.45)"
                  />
                  {spec.series.map(({ name, color, values }) => {
                    const value = values[index];
                    return value === null ? null : (
                      <Circle
                        key={name}
                        cx={box.x(index)}
                        cy={box.y(value)}
                        r={3}
                        fill={color}
                        stroke={colors.inset}
                      />
                    );
                  })}
                </>
              )}
            </Svg>
            {index !== null && (
              <Tooltip
                spec={spec}
                index={index}
                time={times[index]}
                // 손가락에 가리지 않게 반대쪽에 띄운다
                side={
                  box.x(index) > box.left + box.plotWidth / 2
                    ? { left: box.left + 4 }
                    : { right: RIGHT + 4 }
                }
              />
            )}
          </View>
        )}
      </View>
      <View style={styles.legend}>
        {spec.series.map(({ name, color }) => (
          <View key={name} style={styles.legendItem}>
            <View style={[styles.swatch, { backgroundColor: color }]} />
            <Text style={styles.legendText}>{name}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Tooltip({
  spec,
  index,
  time,
  side,
}: {
  spec: ChartSpec;
  index: number;
  time: string;
  side: { left: number } | { right: number };
}) {
  const rows = spec.series.flatMap(({ name, color, values }) => {
    const value = values[index];
    return value === null ? [] : [{ name, color, value }];
  });
  return (
    <View style={[styles.tooltip, side]}>
      <Text style={styles.tooltipTime}>{fmtChartDateTime(time)}</Text>
      {rows.length === 0 && <Text style={styles.tooltipMissing}>데이터 없음</Text>}
      {rows.map(({ name, color, value }) => (
        <View key={name} style={styles.tooltipRow}>
          <Text style={[styles.tooltipText, { color }]}>{name}</Text>
          <Text style={[styles.tooltipText, styles.tooltipValue, { color }]}>
            {withChartUnit(value.toFixed(2), spec.unit)}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 8,
    paddingTop: 12,
    paddingHorizontal: 10,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderTopColor: "rgba(45,212,191,0.32)",
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  title: { color: "#e2e8f0", fontSize: 15, fontWeight: "700" },
  subtitle: { color: "rgba(255,255,255,0.4)", fontSize: 13, fontWeight: "400" },
  plot: { height: HEIGHT },
  untouchable: { pointerEvents: "none" },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: 16,
    rowGap: 6,
  },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 5 },
  legendText: { color: "rgba(226,232,240,0.68)", fontSize: 14, fontWeight: "600" },
  tooltip: {
    position: "absolute",
    top: TOP,
    gap: 3,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "rgba(0,212,170,0.22)",
    borderRadius: 8,
    backgroundColor: "rgba(11,15,22,0.94)",
  },
  tooltipTime: {
    marginBottom: 3,
    color: colors.accentBright,
    fontFamily: monoFont,
    fontSize: 13,
    fontWeight: "600",
  },
  tooltipMissing: { color: "rgba(251,191,36,0.9)", fontSize: 14 },
  tooltipRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  tooltipText: { fontFamily: monoFont, fontSize: 13 },
  tooltipValue: { fontWeight: "600" },
});
