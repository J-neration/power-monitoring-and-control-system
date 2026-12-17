import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { fetchHarmonicHistory, fetchHistory, type HistoryResolution } from "./api";
import HistoryChart, { type ChartSpec } from "./HistoryChart";
import {
  type Agg,
  axisLabels,
  buildCharts,
  buildHarmonicCharts,
  hasValues,
  type SubTab,
} from "./historyCharts";
import { historyRange, type Period } from "./historyRange";
import { Chips, LoadState, StaleNotice, usePullToRefresh } from "./parts";
import { harmonicsSupported, harmonicsUnsupportedText } from "./shared/lib/harmonicsSupport";
import { formatKstDate } from "./shared/lib/kstTime";
import { facilityCapacity, sumModuleCapacity } from "./shared/lib/ratedKvar";
import { intervalLabel, observedIntervalMinutes } from "./shared/lib/reportInterval";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors } from "./theme";
import { useLoad } from "./useLoad";
import { useSignedIn } from "./useSession";

const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: "pf", label: "역률" },
  { id: "power", label: "전력" },
  { id: "thd", label: "THD" },
  { id: "harmonics", label: "고조파" },
  { id: "capacity", label: "용량" },
  { id: "temp", label: "온도" },
];
const PERIODS: { id: Period; label: string }[] = [
  { id: "day", label: "일간" },
  { id: "week", label: "주간" },
  { id: "month", label: "월간" },
  { id: "year", label: "연간" },
];
const AGGS: { id: Agg; label: string }[] = [
  { id: "min", label: "최소" },
  { id: "avg", label: "평균" },
  { id: "max", label: "최대" },
];
type Quantity = "current" | "volt";
const QUANTITIES: { id: Quantity; label: string }[] = [
  { id: "current", label: "전류" },
  { id: "volt", label: "전압" },
];
/** 장비가 보낸 차수를 아직 모를 때: 1~49 홀수 */
const DEFAULT_ORDERS = Array.from({ length: 25 }, (_, i) => i * 2 + 1);

const resolutionLabel = (resolution: HistoryResolution, rawLabel: string, agg: Agg) =>
  resolution === "raw"
    ? rawLabel
    : `${resolution === "hourly" ? "1시간" : "1일"} ${AGGS.find((a) => a.id === agg)?.label}`;

/** 웹 장비 상세의 이력 탭을 휴대폰 폭으로 본 모양 */
export default function HistoryPane({ device }: { device: DeviceWithInstallation }) {
  const { user } = useSignedIn();
  const [tab, setTab] = useState<SubTab>("pf");
  const [pickedPeriod, setPickedPeriod] = useState<Period>("day");
  const [back, setBack] = useState(0);
  const [pickedAgg, setPickedAgg] = useState<Agg>("avg");

  /** 주·월·연 이력은 설치지점마다 고객에게 열려 있을 때만 (서버 longRangeDenied 와 같은 규칙) */
  const longRange =
    user.role === "ADMIN" ||
    user.role === "VIEWER" ||
    device.installation.historyVisible === true;
  const period = longRange ? pickedPeriod : "day";
  const range = historyRange(period, back);
  // 일간은 기록 그대로라 구간 최소·최대가 없다
  const agg = period === "day" ? "avg" : pickedAgg;
  const query = { id: device.installationId, period, start: range.start, agg };

  return (
    <View style={styles.screen}>
      <View style={styles.controls}>
        <Chips items={SUB_TABS} value={tab} onChange={setTab} label="항목" />
        {longRange && (
          <Chips
            items={PERIODS}
            value={period}
            onChange={(next) => {
              setPickedPeriod(next);
              setBack(0);
            }}
            label="조회 기간"
          />
        )}
        <View style={styles.row}>
          <View style={styles.range}>
            <Step
              label="◀"
              name="이전 기간"
              disabled={range.isFirst}
              onPress={() => setBack(back + 1)}
            />
            <Pressable
              style={styles.rangeLabel}
              onPress={() => setBack(0)}
              disabled={back === 0}
              accessibilityRole="button"
              accessibilityHint="누르면 최근으로 돌아갑니다"
            >
              <Text style={styles.rangeText} numberOfLines={1}>
                {range.label}
              </Text>
            </Pressable>
            <Step
              label="▶"
              name="다음 기간"
              disabled={back === 0}
              onPress={() => setBack(back - 1)}
            />
          </View>
          {period !== "day" && (
            <View style={styles.aggs}>
              <Chips items={AGGS} value={agg} onChange={setPickedAgg} label="집계값" />
            </View>
          )}
        </View>
      </View>
      {tab === "harmonics" ? (
        <HarmonicBody {...query} fwVersion={device.fwVersion} />
      ) : (
        // 이번 날·주·월·연은 아직 끝나지 않아 수집률이 뜻이 없다
        <MetricBody {...query} tab={tab} device={device} showCoverage={back !== 1} />
      )}
    </View>
  );
}

type Query = { id: string; period: Period; start: string; agg: Agg };

function MetricBody({
  id,
  period,
  start,
  agg,
  tab,
  device,
  showCoverage,
}: Query & {
  tab: Exclude<SubTab, "harmonics">;
  device: DeviceWithInstallation;
  showCoverage: boolean;
}) {
  const load = useCallback(
    (token: string) => fetchHistory(token, id, { period, start }),
    [id, period, start],
  );
  const { data, error, refresh } = useLoad(load);

  const unit = device.model === "paf" ? "A" : "kvar";
  const facilityTotal = facilityCapacity(
    device.totalCapacity,
    sumModuleCapacity(device.moduleCapacity, unit),
  );
  const charts = useMemo(
    () => (data ? buildCharts(tab, data.points, agg, { unit, facilityTotal }) : []),
    [data, tab, agg, unit, facilityTotal],
  );
  const axis = useAxis(data, true);

  if (!data) return <LoadState error={error} onRetry={refresh} />;

  const received = data.points.filter((p) => !p.gap);
  const now = Date.now();
  // 아직 오지 않은 날은 누락이 아니다
  const missing = data.points.filter((p) => p.gap && Date.parse(p.recordedAt) <= now).length;
  const info =
    received.length > 0
      ? [
          dateRange(received[0].recordedAt, received[received.length - 1].recordedAt),
          showCoverage &&
            data.coverage !== null &&
            `수집률 ${Math.min(100, Math.round(data.coverage * 100))}%`,
          missing > 0 && `누락 ${missing}`,
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  const rawLabel = intervalLabel(observedIntervalMinutes(data.points));

  return (
    <Charts
      charts={charts}
      {...axis}
      subtitle={resolutionLabel(data.resolution, rawLabel, agg)}
      info={info}
      empty={
        received.length > 0
          ? "이 항목의 데이터가 없습니다."
          : "이 기간에 수신된 데이터가 없습니다."
      }
      error={error}
      refresh={refresh}
    />
  );
}

function HarmonicBody({
  id,
  period,
  start,
  agg,
  fwVersion,
}: Query & { fwVersion?: string | null }) {
  const [order, setOrder] = useState(5);
  const [quantity, setQuantity] = useState<Quantity>("current");
  const [orders, setOrders] = useState(DEFAULT_ORDERS);
  const load = useCallback(
    async (token: string) => {
      const history = await fetchHarmonicHistory(token, id, { period, start, agg, order });
      if (history.orders.length > 0) setOrders(history.orders);
      return history;
    },
    [id, period, start, agg, order],
  );
  const { data, error, refresh } = useLoad(load);
  const charts = useMemo(() => (data ? buildHarmonicCharts(data, quantity) : []), [data, quantity]);
  const axis = useAxis(data, false);

  return (
    <>
      <View style={styles.orders}>
        <View style={styles.quantity}>
          <Chips items={QUANTITIES} value={quantity} onChange={setQuantity} label="전류 또는 전압" />
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.orderList}
        >
          {orders.map((o) => (
            <Pressable
              key={o}
              style={[styles.order, o === order && styles.orderActive]}
              onPress={() => setOrder(o)}
              hitSlop={{ top: 6, bottom: 6 }}
              accessibilityRole="button"
              accessibilityState={{ selected: o === order }}
            >
              <Text style={[styles.orderText, o === order && styles.orderTextActive]}>{o}차</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {data ? (
        <Charts
          charts={charts}
          {...axis}
          subtitle={resolutionLabel(data.resolution, "1시간 (원본)", agg)}
          empty={
            harmonicsSupported(fwVersion) === false
              ? harmonicsUnsupportedText(fwVersion)
              : quantity === "volt"
                ? "전압 고조파 데이터 없음"
                : "데이터 없음"
          }
          error={error}
          refresh={refresh}
        />
      ) : (
        <LoadState error={error} onRetry={refresh} />
      )}
    </>
  );
}

function useAxis(
  data: { points: { recordedAt: string }[]; resolution: HistoryResolution } | null,
  clockOnly: boolean,
) {
  return useMemo(() => {
    const times = data?.points.map((p) => p.recordedAt) ?? [];
    const resolution = data?.resolution ?? "raw";
    return { times, labels: axisLabels(times, resolution, clockOnly && resolution === "raw") };
  }, [data, clockOnly]);
}

function Charts({
  charts,
  times,
  labels,
  subtitle,
  info,
  empty,
  error,
  refresh,
}: {
  charts: ChartSpec[];
  times: string[];
  labels: string[];
  subtitle: string;
  info?: string;
  empty: string;
  error: string;
  refresh: () => Promise<void>;
}) {
  const refreshControl = usePullToRefresh(refresh);
  return (
    <>
      <StaleNotice error={error} what="이력" />
      <ScrollView contentContainerStyle={styles.content} refreshControl={refreshControl}>
        {info ? <Text style={styles.info}>{info}</Text> : null}
        {charts.some(hasValues) ? (
          charts.map((spec, i) => (
            <HistoryChart
              key={`${spec.title}${i}`}
              spec={spec}
              times={times}
              labels={labels}
              subtitle={subtitle}
            />
          ))
        ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>{empty}</Text>
          </View>
        )}
      </ScrollView>
    </>
  );
}

function dateRange(from: string, to: string) {
  const [first, last] = [formatKstDate(from), formatKstDate(to)];
  return first === last ? first : `${first} – ${last}`;
}

function Step({
  label,
  name,
  disabled,
  onPress,
}: {
  label: string;
  name: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={[styles.step, disabled && styles.disabled]}
      onPress={onPress}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6 }}
      accessibilityRole="button"
      accessibilityLabel={name}
    >
      <Text style={styles.stepText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  controls: { gap: 8, paddingTop: 10, paddingHorizontal: 12, paddingBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  range: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    height: 34,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  rangeLabel: { flex: 1, height: "100%", justifyContent: "center" },
  rangeText: {
    color: "rgba(226,232,240,0.85)",
    fontSize: 12,
    fontWeight: "600",
    textAlign: "center",
  },
  step: { width: 36, height: "100%", alignItems: "center", justifyContent: "center" },
  stepText: { color: colors.accentBright, fontSize: 11 },
  disabled: { opacity: 0.25 },
  aggs: { width: 126 },

  orders: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 12,
    paddingBottom: 8,
  },
  quantity: { width: 96 },
  orderList: { gap: 4, paddingRight: 12 },
  order: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
  },
  orderActive: { borderColor: "rgba(45,212,191,0.32)", backgroundColor: "rgba(45,212,191,0.14)" },
  orderText: { color: "rgba(226,232,240,0.5)", fontSize: 12, fontWeight: "600" },
  orderTextActive: { color: colors.accentBright },

  content: { gap: 10, paddingHorizontal: 12, paddingBottom: 24 },
  info: {
    color: "rgba(255,255,255,0.4)",
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },
  empty: {
    minHeight: 120,
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  emptyText: { color: "rgba(255,255,255,0.45)", fontSize: 13, textAlign: "center" },
});
