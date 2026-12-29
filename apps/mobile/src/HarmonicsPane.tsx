import { useCallback, useMemo, useState } from "react";
import {
  type GestureResponderEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { G, Line, Rect, Text as SvgText } from "react-native-svg";
import { fetchHarmonics } from "./api";
import {
  formatValue,
  highest,
  niceTicks,
  SIDE_COLORS,
  SIDE_LABEL,
  type Side,
  spectrumOrders,
  type Triple,
  type Unit,
  valuesAt,
} from "./harmonicSpectrum";
import { Chips, LoadState, StaleNotice, usePullToRefresh } from "./parts";
import { AXIS, GRID } from "./shared/lib/chartTheme";
import { harmonicsSupported, harmonicsUnsupportedText } from "./shared/lib/harmonicsSupport";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import { formatLastSeen } from "./shared/lib/lteSignal";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors, monoFont } from "./theme";
import { usePolling } from "./usePolling";

type Quantity = "current" | "volt";
const QUANTITIES: { id: Quantity; label: string }[] = [
  { id: "current", label: "전류" },
  { id: "volt", label: "전압" },
];

/** 웹 장비 상세의 고조파 화면. 조회만 한다(장비에 명령을 보내는 "고조파 갱신"은 없다). */
export default function HarmonicsPane({ device }: { device: DeviceWithInstallation }) {
  const id = device.installationId;
  const load = useCallback((token: string) => fetchHarmonics(token, id), [id]);
  const { data, error, refresh } = usePolling(load);
  const refreshControl = usePullToRefresh(refresh);
  const [quantity, setQuantity] = useState<Quantity>("current");
  const [unit, setUnit] = useState<Unit>("A");
  const [pickedOrder, setPickedOrder] = useState<number | null>(null);

  const record = data?.latest ?? null;
  const sides: Side[] = quantity === "volt" ? ["volt"] : ["uncomp", "comp"];

  const spectrum = useMemo(() => {
    if (!record || (quantity === "volt" && !record.volt)) return null;
    const orders = spectrumOrders(record);
    const shown: Side[] = quantity === "volt" ? ["volt"] : ["uncomp", "comp"];
    const rows = shown.map((side) => orders.map((order) => valuesAt(record, side, order, unit)));
    return {
      orders,
      rows,
      // 보상 전·후가 같은 눈금을 써야 막대 높이로 줄어든 정도를 비교할 수 있다
      ticks: niceTicks(highest(rows.flat())),
    };
  }, [record, quantity, unit]);

  if (!data) return <LoadState error={error} onRetry={refresh} />;

  const empty = !record
    ? harmonicsSupported(device.fwVersion) === false
      ? harmonicsUnsupportedText(device.fwVersion)
      : "데이터 없음"
    : "전압 고조파 데이터 없음";
  const measuredAt = (quantity === "volt" ? record?.volt?.recordedAt : undefined) ?? record?.recordedAt;
  const unitLabel = unit === "%" ? "%" : quantity === "volt" ? "V" : "A";

  // 처음에는 값이 가장 큰 차수를 보여준다
  const orders = spectrum?.orders ?? [];
  const peaks = orders.map((_, i) => highest([spectrum?.rows[0][i] ?? []]));
  const pickedIndex = pickedOrder === null ? -1 : orders.indexOf(pickedOrder);
  const index = pickedIndex >= 0 ? pickedIndex : peaks.indexOf(Math.max(...peaks));

  return (
    <>
      <StaleNotice error={error} what="값" />
      <ScrollView contentContainerStyle={styles.content} refreshControl={refreshControl}>
        <View style={styles.controls}>
          <View style={styles.control}>
            <Chips items={QUANTITIES} value={quantity} onChange={setQuantity} label="전류 또는 전압" />
          </View>
          <View style={styles.control}>
            <Chips
              items={[
                { id: "A", label: quantity === "volt" ? "V" : "A" },
                { id: "%", label: "%" },
              ]}
              value={unit}
              onChange={setUnit}
              label="단위"
            />
          </View>
        </View>

        {measuredAt && (
          <Text style={styles.measured}>
            측정{" "}
            {[formatKstMonthDayTime(measuredAt), formatLastSeen(measuredAt)]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        )}

        {!record || !spectrum || orders.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>{empty}</Text>
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <View style={styles.orderHead}>
                <Text style={[styles.group, styles.grow]}>
                  <Text style={styles.orderNumber}>{orders[index]}차</Text> ({unitLabel})
                </Text>
                <Step
                  label="이전 차수"
                  text="◀"
                  disabled={index <= 0}
                  onPress={() => setPickedOrder(orders[index - 1])}
                />
                <Step
                  label="다음 차수"
                  text="▶"
                  disabled={index >= orders.length - 1}
                  onPress={() => setPickedOrder(orders[index + 1])}
                />
              </View>
              <PhaseHead />
              {sides.map((side, s) => (
                <PhaseRow key={side} side={side} unit={unit} values={spectrum.rows[s][index]} />
              ))}
            </View>

            {sides.map((side, s) => (
              <View key={side} style={styles.card}>
                <View style={styles.chartHead}>
                  <Text style={[styles.chartTitle, styles.grow]}>
                    {SIDE_LABEL[side]} <Text style={styles.chartUnit}>({unitLabel})</Text>
                  </Text>
                  {SIDE_COLORS[side].map((color, i) => (
                    <View key={color} style={styles.legend}>
                      <View style={[styles.swatch, { backgroundColor: color }]} />
                      <Text style={styles.legendText}>L{i + 1}</Text>
                    </View>
                  ))}
                </View>
                <Spectrum
                  orders={orders}
                  rows={spectrum.rows[s]}
                  ticks={spectrum.ticks}
                  barColors={SIDE_COLORS[side]}
                  selected={index}
                  onSelect={(i) => setPickedOrder(orders[i])}
                  label={`${SIDE_LABEL[side]} 차수별 막대그래프`}
                />
              </View>
            ))}

            <View style={styles.card}>
              <Text style={styles.group}>
                <Text style={styles.chartTitle}>기본파 1차</Text> ({quantity === "volt" ? "V" : "A"})
              </Text>
              <PhaseHead />
              {sides.map((side) => (
                <PhaseRow key={side} side={side} unit="A" values={valuesAt(record, side, 1, "A")} />
              ))}
            </View>

            <Text style={styles.note}>
              막대를 누르면 해당 차수의 값이 위에 표시됩니다.
              {quantity === "current" && " 보상 전과 후는 같은 눈금입니다."}
              {unit === "%" && ` %는 상별 기본파(1차)에 대한 비율입니다.`} 바닥의 흐린 막대는 0입니다.
            </Text>
          </>
        )}
      </ScrollView>
    </>
  );
}

function PhaseHead() {
  return (
    <View style={styles.row}>
      <Text style={styles.rowName} />
      {["L1", "L2", "L3"].map((phase) => (
        <Text key={phase} style={styles.phase}>
          {phase}
        </Text>
      ))}
    </View>
  );
}

function PhaseRow({ side, unit, values }: { side: Side; unit: Unit; values: Triple }) {
  return (
    <View style={styles.row} accessible>
      <Text style={[styles.rowName, { color: SIDE_COLORS[side][0] }]}>{SIDE_LABEL[side]}</Text>
      {values.map((value, i) => (
        <Text key={i} style={styles.value} numberOfLines={1}>
          {formatValue(value, side, unit)}
        </Text>
      ))}
    </View>
  );
}

function Step({
  label,
  text,
  disabled,
  onPress,
}: {
  label: string;
  text: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={[styles.step, disabled && styles.disabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text style={styles.stepText}>{text}</Text>
    </Pressable>
  );
}

/** 휴대폰에서 보상 전·후 그래프가 한 화면에 들어오는 높이 */
const HEIGHT = 150;
/** 눈금 끝까지 찬 막대 위로도 선택 테두리가 보이게 남기는 자리 */
const TOP = 12;
const BOTTOM = 22;
const RIGHT = 4;
const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM;
const FONT_SIZE = 10;
const CHAR_WIDTH = 6.1;
const MAX_BAR = 9;
const PILL_WIDTH = 22;
/** 0 으로 온 상도 자리가 보이게 바닥에 낮고 흐리게 그린다 */
const ZERO_BAR = { height: 4, opacity: 0.6 };

/** 차수마다 L1·L2·L3 막대 세 개. 막대가 가늘어서 누른 자리의 차수를 고른다. */
function Spectrum({
  orders,
  rows,
  ticks,
  barColors,
  selected,
  onSelect,
  label,
}: {
  orders: number[];
  rows: Triple[];
  ticks: number[];
  barColors: readonly string[];
  selected: number;
  onSelect: (index: number) => void;
  label: string;
}) {
  const [width, setWidth] = useState(0);
  const left = Math.max(...ticks.map((tick) => String(tick).length)) * CHAR_WIDTH + 8;
  const slot = Math.max(1, width - left - RIGHT) / orders.length;
  const bar = Math.min(MAX_BAR, (slot * 0.84 - 1) / 3);
  const top = ticks[ticks.length - 1];
  const bottom = TOP + PLOT_HEIGHT;
  const y = (value: number) => bottom - (value / top) * PLOT_HEIGHT;
  const column = {
    x: left + selected * slot,
    y: 2,
    width: slot,
    height: bottom - 2,
  };
  // 맨 끝 차수에서도 그래프 밖으로 잘리지 않게 한다
  const pillCenter = Math.min(width - PILL_WIDTH / 2, left + (selected + 0.5) * slot);
  const labelEvery = Math.ceil((CHAR_WIDTH * 2 + 4) / slot);

  const pick = (event: GestureResponderEvent) => {
    const i = Math.floor((event.nativeEvent.locationX - left) / slot);
    const next = Math.min(orders.length - 1, Math.max(0, i));
    if (next !== selected) onSelect(next);
  };

  return (
    <View
      style={styles.plot}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      // 위아래로 밀면 화면 스크롤이 가져간다
      onStartShouldSetResponder={() => true}
      onResponderGrant={pick}
      onResponderMove={pick}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
    >
      {width > 0 && (
        <View style={styles.untouchable}>
          <Svg width={width} height={HEIGHT}>
            <Rect {...column} fill={colors.accent} fillOpacity={0.16} />
            {ticks.map((tick) => (
              <G key={tick}>
                <Line x1={left} x2={width - RIGHT} y1={y(tick)} y2={y(tick)} {...GRID} />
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
            <Line x1={left} x2={width - RIGHT} y1={bottom} y2={bottom} stroke={AXIS.stroke} />
            {rows.map((values, i) => {
              const center = left + (i + 0.5) * slot;
              return (
                <G key={orders[i]}>
                  {values.map((value, phase) => {
                    if (value === null) return null;
                    const height =
                      value === 0 ? ZERO_BAR.height : Math.max(1, bottom - y(Math.abs(value)));
                    return (
                      <Rect
                        key={phase}
                        x={center + (phase - 1.5) * (bar + 0.5)}
                        y={bottom - height}
                        width={bar}
                        height={height}
                        fill={barColors[phase]}
                        fillOpacity={value === 0 ? ZERO_BAR.opacity : 1}
                      />
                    );
                  })}
                  {i % labelEvery === 0 && Math.abs(i - selected) * slot > PILL_WIDTH && (
                    <SvgText
                      x={center}
                      y={HEIGHT - 7}
                      textAnchor="middle"
                      fill={AXIS.tick.fill}
                      fontSize={FONT_SIZE}
                      fontFamily={monoFont}
                    >
                      {String(orders[i])}
                    </SvgText>
                  )}
                </G>
              );
            })}
            {/* 고른 차수: 막대 앞에 테두리, 가로축에 차수를 칠해서 막대 높이와 상관없이 보인다 */}
            <Rect {...column} fill="none" stroke={colors.accentBright} strokeWidth={1.5} rx={2} />
            <Rect
              x={pillCenter - PILL_WIDTH / 2}
              y={bottom + 3}
              width={PILL_WIDTH}
              height={17}
              rx={4}
              fill={colors.accentBright}
            />
            <SvgText
              x={pillCenter}
              y={bottom + 16}
              textAnchor="middle"
              fill={colors.bg}
              fontSize={12}
              fontWeight="700"
              fontFamily={monoFont}
            >
              {String(orders[selected])}
            </SvgText>
          </Svg>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: 10, paddingTop: 10, paddingHorizontal: 12, paddingBottom: 24 },
  controls: { flexDirection: "row", gap: 8 },
  control: { flex: 1 },
  measured: { color: colors.textMuted, fontSize: 13 },
  empty: {
    minHeight: 120,
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 8,
    backgroundColor: colors.inset,
  },
  emptyText: { color: colors.textMuted, fontSize: 15, textAlign: "center" },

  card: {
    gap: 6,
    padding: 10,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderTopColor: "rgba(45,212,191,0.32)",
    borderRadius: 8,
    backgroundColor: colors.inset,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 20 },
  rowName: { width: 66, fontSize: 14, fontWeight: "600" },
  phase: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
  },
  value: {
    flex: 1,
    color: "#e2e8f0",
    fontFamily: monoFont,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "right",
  },
  group: { color: colors.textMuted, fontSize: 13, fontWeight: "600" },
  orderHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  grow: { flex: 1 },
  orderNumber: { color: colors.textStrong, fontSize: 18, fontWeight: "700" },
  step: {
    width: 52,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 6,
    backgroundColor: colors.accentDim,
  },
  stepText: { color: colors.accentBright, fontSize: 14 },
  disabled: { opacity: 0.25 },

  chartHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  chartTitle: { color: "#e2e8f0", fontSize: 15, fontWeight: "700" },
  chartUnit: { color: colors.textMuted, fontSize: 13, fontWeight: "400" },
  legend: { flexDirection: "row", alignItems: "center", gap: 5 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  legendText: { color: colors.textMuted, fontSize: 13, fontWeight: "600" },
  plot: { height: HEIGHT },
  untouchable: { pointerEvents: "none" },
  note: { color: colors.textMuted, fontSize: 13, lineHeight: 19 },
});
