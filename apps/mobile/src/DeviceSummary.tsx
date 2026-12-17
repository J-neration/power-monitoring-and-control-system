import { StyleSheet, Text, View } from "react-native";
import { PfGauge, ThdGauge } from "./CompareGauges";
import { CommLostBadge, StatusBadge } from "./parts";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import { STATUS_LABEL } from "./shared/lib/deviceStatus";
import {
  formatLastSeen,
  getLteSignalInfo,
  isLteOffline,
  type LteSignalGrade,
} from "./shared/lib/lteSignal";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors } from "./theme";

const LTE_TONE: Record<LteSignalGrade, { bar: string; text: string }> = {
  excellent: { bar: "#34c759", text: "#5ee986" },
  fair: { bar: "#f59e0b", text: "#fcd34d" },
  poor: { bar: "#f97316", text: "#fb923c" },
  critical: { bar: "#ef4444", text: "#f87171" },
  unmeasured: { bar: "#6b7280", text: "#9ca3af" },
  none: { bar: "#6b7280", text: "#9ca3af" },
};
const LTE_BAR_HEIGHTS = [4, 6, 8, 11];

/** 화면 맨 윗줄 오른쪽: 상태와 통신. 이력 탭에서도 보인다. */
export function DeviceStatusCorner({ device: d }: { device: DeviceWithInstallation }) {
  const lost = isDeviceCommLost(d);
  const ago = formatLastSeen(d.lastSeenAt);
  const lte = getLteSignalInfo(
    d.rsrp,
    d.csq,
    isLteOffline(d.lastSeenAt, Date.now(), d.postPeriodMin),
  );
  const tone = LTE_TONE[lte.grade];

  return (
    <View style={styles.corner}>
      <View style={styles.cornerRow}>
        {!lost && ago && <Text style={styles.ago}>{ago}</Text>}
        {lost && <CommLostBadge />}
        <StatusBadge status={d.status} label={STATUS_LABEL[d.status]} />
      </View>
      <View style={styles.cornerRow}>
        <Text style={styles.lteLabel}>LTE</Text>
        <View style={styles.lteBars}>
          {LTE_BAR_HEIGHTS.map((height, i) => (
            <View
              key={height}
              style={[styles.lteBar, { height }, i < lte.bars && { backgroundColor: tone.bar }]}
            />
          ))}
        </View>
        <Text style={[styles.lteText, { color: tone.text }]}>{lte.label}</Text>
      </View>
    </View>
  );
}

/** 통신이 끊긴 장비의 옛날 값을 지금 값으로 착각하지 않게 한다. */
export function OldValueNotice({ device }: { device: DeviceWithInstallation }) {
  if (!isDeviceCommLost(device)) return null;
  return (
    <Text style={styles.old}>
      지금 값이 아니라 {formatLastSeen(device.lastSeenAt) ?? "마지막으로 받은"} 값입니다
    </Text>
  );
}

/** 보상 전·후 비교. 웹 개요 화면과 같은 게이지다. */
export default function DeviceSummary({ device: d }: { device: DeviceWithInstallation }) {
  return (
    <View style={[styles.gauges, isDeviceCommLost(d) && styles.dim]}>
      <Heading title="역률" legend="점선 보상 전 · 화살표 보상 후" />
      <PfGauge label="TPF" name="종합역률" before={d.tpf1} after={d.tpf2} />
      <PfGauge label="DPF" name="변위역률" before={d.dpf1} after={d.dpf2} />
      <Heading title="THDi" legend="바깥 보상 전 · 안쪽 보상 후" />
      <ThdGauge
        label="L1"
        before={d.loadCurrentTHDL1}
        after={d.gridCurrentTHDL1}
        loadCurrent={d.loadCurrentL1}
      />
      <ThdGauge
        label="L2"
        before={d.loadCurrentTHDL2}
        after={d.gridCurrentTHDL2}
        loadCurrent={d.loadCurrentL2}
      />
      <ThdGauge
        label="L3"
        before={d.loadCurrentTHDL3}
        after={d.gridCurrentTHDL3}
        loadCurrent={d.loadCurrentL3}
      />
    </View>
  );
}

function Heading({ title, legend }: { title: string; legend: string }) {
  return (
    <View style={styles.heading}>
      <Text style={styles.headingTitle}>{title}</Text>
      <Text style={styles.legend}>{legend}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  corner: { alignItems: "flex-end", gap: 4 },
  cornerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  lteLabel: {
    color: "rgba(148,163,184,0.55)",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  lteBars: { flexDirection: "row", alignItems: "flex-end", gap: 2, height: 11 },
  lteBar: { width: 3, borderRadius: 1, backgroundColor: "rgba(255,255,255,0.12)" },
  lteText: { fontSize: 13, fontWeight: "600" },
  ago: { color: colors.textMuted, fontSize: 12 },
  old: { color: "#fbbf24", fontSize: 14, fontWeight: "600" },

  gauges: { gap: 8 },
  dim: { opacity: 0.65 },
  heading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  headingTitle: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },
  legend: { color: colors.textMuted, fontSize: 12 },
});
