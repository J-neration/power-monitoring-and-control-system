import { router } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { fetchDevice, type Role } from "./api";
import SettingsPane from "./SettingsPane";
import FaultsPane from "./FaultsPane";
import DeviceSummary, { DeviceStatusCorner, OldValueNotice } from "./DeviceSummary";
import HarmonicsPane from "./HarmonicsPane";
import HistoryPane from "./HistoryPane";
import { LoadState, StaleNotice, Tabs, usePullToRefresh } from "./parts";
import { PowerPanel, UnbalancePanel } from "./PowerPanels";
import { isAreaTempDisconnected, TEMP_THRESHOLDS } from "./shared/lib/chartTheme";
import { deviceModelVersionSpec } from "./shared/lib/deviceSettingsFields";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import { isLowLoadCurrent } from "./shared/lib/lowLoad";
import { formatLastSeen } from "./shared/lib/lteSignal";
import {
  formatMetric,
  getPfLevel,
  getThdLevel,
  getVoltageLevel,
  type MetricLevel,
} from "./shared/lib/metricThreshold";
import { moduleStatusLabel } from "./shared/lib/moduleStatus";
import { displayModuleCapacity } from "./shared/lib/ratedKvar";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors, levelColor, monoFont } from "./theme";
import { usePolling } from "./usePolling";
import { useSignedIn } from "./useSession";

type Value = number | null | undefined;
type Phases = [Value, Value, Value];

type Tab = "overview" | "measure" | "harmonics" | "thermal" | "history" | "faults" | "settings";

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "개요" },
  { id: "measure", label: "계측" },
  { id: "harmonics", label: "고조파" },
  { id: "thermal", label: "열관리" },
  { id: "history", label: "이력" },
];

/** 고장 이력: 관리자·영업 열람·출고검사만 (웹 장비 상세 Fault 탭과 같은 권한) */
const FAULT_TAB: { id: Tab; label: string } = { id: "faults", label: "고장" };
const FAULT_READERS: Role[] = ["ADMIN", "VIEWER", "INSPECTOR"];

/** 관리자만: 원격 연결·제어 (웹 장비 상세와 같은 권한) */
const SETTINGS_TAB: { id: Tab; label: string } = { id: "settings", label: "설정" };

const tabsFor = (role: Role) => [
  ...TABS,
  ...(FAULT_READERS.includes(role) ? [FAULT_TAB] : []),
  ...(role === "ADMIN" ? [SETTINGS_TAB] : []),
];

/** 웹 장비 상세의 탭을 휴대폰에 맞게 묶은 화면. 관리자는 제어 탭도 본다. 탭 줄은 스크롤해도 그대로 있다. */
export default function DeviceScreen({ id, initialTab }: { id: string; initialTab?: "settings" }) {
  const load = useCallback((token: string) => fetchDevice(token, id), [id]);
  const { data: device, error, refresh } = usePolling(load);
  const refreshControl = usePullToRefresh(refresh);
  const { user } = useSignedIn();
  const [tab, setTab] = useState<Tab>(initialTab === "settings" && user.role === "ADMIN" ? "settings" : "overview");
  const tabs = tabsFor(user.role);
  const reload = useCallback(() => void refresh(), [refresh]);

  return (
    <SafeAreaView style={styles.screen} edges={["bottom"]}>
      <Crumb device={device} />
      {!device ? (
        <LoadState error={error} onRetry={refresh} />
      ) : (
        <>
          <Tabs items={tabs} value={tab} onChange={setTab} fill />
          {tab === "history" ? (
            <HistoryPane device={device} />
          ) : tab === "harmonics" ? (
            <HarmonicsPane device={device} />
          ) : tab === "faults" ? (
            <FaultsPane device={device} />
          ) : (
            <>
              <StaleNotice error={error} what="값" />
              <ScrollView
                key={tab} // 탭을 바꾸면 맨 위부터 보인다
                contentContainerStyle={styles.content}
                refreshControl={refreshControl}
              >
                <OldValueNotice device={device} />
                {tab === "overview" && (
                  <>
                    {device.status === "fault" && (
                      <View style={styles.fault}>
                        <Text style={styles.faultText}>
                          <Text style={styles.bold}>이상 상태</Text> — 장비 점검이 필요합니다
                        </Text>
                      </View>
                    )}
                    <Modules device={device} />
                    <DeviceSummary device={device} />
                    <Identity device={device} />
                  </>
                )}
                {tab === "measure" && (
                  <>
                    <Measurements device={device} />
                    <PowerPanel device={device} />
                    <UnbalancePanel device={device} />
                  </>
                )}
                {tab === "thermal" && <Thermal device={device} />}
                {tab === "settings" && <SettingsPane device={device} onApplied={reload} />}
              </ScrollView>
            </>
          )}
        </>
      )}
    </SafeAreaView>
  );
}

function Crumb({ device }: { device: DeviceWithInstallation | null }) {
  return (
    <View style={styles.crumb}>
      <Pressable
        style={styles.back}
        // 주소로 바로 열어 돌아갈 화면이 없으면 현장 목록으로 간다
        onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        accessibilityRole="button"
        accessibilityLabel="현장 목록으로 돌아가기"
      >
        <Svg width={24} height={24} viewBox="0 0 24 24">
          <Path
            d="M19 12H5M11 6l-6 6 6 6"
            stroke={colors.text}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </Svg>
      </Pressable>
      {device && (
        <>
          <View style={styles.crumbs}>
            {/* 현장 목록으로는 ← 로 간다 */}
            <View style={styles.crumbPart}>
              <Text style={styles.crumbSite} numberOfLines={1}>
                {device.installation.site.name}
              </Text>
            </View>
            <View style={styles.crumbPart}>
              <Text style={styles.crumbSep}>›</Text>
              <Text style={styles.crumbCurrent} numberOfLines={1} accessibilityRole="header">
                {device.installation.label}
              </Text>
            </View>
          </View>
          <DeviceStatusCorner device={device} />
        </>
      )}
    </View>
  );
}

/** 장비 정보. 상태와 통신은 맨 윗줄 오른쪽에 있다. */
function Identity({ device }: { device: DeviceWithInstallation }) {
  const { installation } = device;
  const spec = [deviceModelVersionSpec(device), installation.moduleName?.trim()]
    .filter(Boolean)
    .join(" · ");
  const seenAt = device.lastSeenAt ? formatKstMonthDayTime(device.lastSeenAt) : "";

  return (
    <View style={[styles.panel, styles.identity]}>
      <Text style={styles.panelTitle}>장비 정보</Text>
      <Text style={styles.name}>{installation.label}</Text>
      {spec ? <Text style={styles.spec}>{spec}</Text> : null}
      <Text style={styles.deviceId}>
        {installation.site.region || "-"} · {device.installationId}
      </Text>

      <Text style={styles.deviceId}>
        {seenAt
          ? `최근 수신 ${[formatLastSeen(device.lastSeenAt), seenAt].filter(Boolean).join(" · ")}`
          : "수신 기록 없음"}
      </Text>
    </View>
  );
}

const MODULE_LABEL: Record<string, string> = {
  STANDBY: "대기",
  START: "기동",
  RUNNING: "가동중",
  FAULT: "이상",
};
const MODULE_WAITING = {
  color: "#fcd34d",
  borderColor: "rgba(245,158,11,0.35)",
  backgroundColor: "rgba(245,158,11,0.08)",
};
const MODULE_TONE: Record<string, typeof MODULE_WAITING> = {
  RUNNING: {
    color: "#86efac",
    borderColor: "rgba(52,199,89,0.35)",
    backgroundColor: "rgba(52,199,89,0.1)",
  },
  FAULT: {
    color: "#fca5a5",
    borderColor: "rgba(239,68,68,0.35)",
    backgroundColor: "rgba(239,68,68,0.1)",
  },
};
/** 꺼졌거나 없는 모듈. 웹과 같이 표시하지 않는다. */
const MODULE_OFFLINE = 4;

function Modules({ device }: { device: DeviceWithInstallation }) {
  const all = device.moduleStatus ?? [];
  const count = device.numOfMods ?? 0;
  const codes = count > 0 && count <= all.length ? all.slice(0, count) : all;
  if (codes.every((code) => code === MODULE_OFFLINE)) return null;
  const unit = device.model === "paf" ? "A" : "kvar";

  return (
    <View style={styles.modules}>
        {codes.map((code, i) => {
          if (code === MODULE_OFFLINE) return null;
          const status = moduleStatusLabel(code);
          const { color, ...box } = MODULE_TONE[status] ?? MODULE_WAITING;
          const raw = device.moduleCapacity?.[i];
          const capacity =
            raw != null && Number.isFinite(raw) ? displayModuleCapacity(raw, unit) : null;
          return (
            <View key={i} style={[styles.module, box]} accessible>
              <Text style={[styles.moduleId, { color }]}>모듈 {i + 1}</Text>
              <Text style={[styles.moduleText, { color }]}>
                {capacity != null &&
                  `${Number.isInteger(capacity) ? capacity : capacity.toFixed(1)}${unit} `}
                {MODULE_LABEL[status] ?? status}
              </Text>
            </View>
          );
        })}
    </View>
  );
}

function Metric({
  value,
  unit,
  level = "normal",
  digits = 1,
  lowLoad = false,
}: {
  value: Value;
  /** 자리가 좁은 표에서는 비우고 줄 이름에 적는다 */
  unit?: string;
  level?: MetricLevel;
  digits?: number;
  /** 부하가 낮아 THDi 가 높게 나올 수 있는 상 */
  lowLoad?: boolean;
}) {
  const text = formatMetric(value, digits);
  return (
    <View style={styles.metric}>
      <Text style={[styles.metricValue, { color: levelColor[level] }]} numberOfLines={1}>
        {text}
        {unit && text !== "-" && <Text style={styles.metricUnit}> {unit}</Text>}
      </Text>
      {lowLoad && <Text style={styles.lowLoad}>저부하</Text>}
    </View>
  );
}

function Tag({ tag, name }: { tag: string; name: string }) {
  return (
    <View style={styles.tag}>
      <Text style={styles.tagText}>{tag}</Text>
      <Text style={styles.tagName}>{name}</Text>
    </View>
  );
}

function Measurements({ device: d }: { device: DeviceWithInstallation }) {
  return (
    <View style={styles.panel}>
      <Text style={styles.panelTitle}>실시간 계측 비교</Text>

      <View style={styles.bus}>
        <Text style={styles.busLabel}>계통 전압 RMS</Text>
        <View style={styles.busPhases}>
          {[d.vL1, d.vL2, d.vL3].map((volts, i) => (
            <View key={i} style={styles.busPhase}>
              <Text style={styles.busTag}>L{i + 1}</Text>
              <Metric value={volts} unit="V" level={getVoltageLevel(volts)} />
            </View>
          ))}
        </View>
      </View>

      <Text style={styles.blockLabel}>전류 · THD · 역률</Text>
      <PhaseBay
        kicker="LOAD"
        title="보상 전"
        lineColor="#f59e0b"
        kickerColor="#fbbf24"
        current={[d.loadCurrentL1, d.loadCurrentL2, d.loadCurrentL3]}
        neutral={d.loadCurrentN}
        thd={[d.loadCurrentTHDL1, d.loadCurrentTHDL2, d.loadCurrentTHDL3]}
        tpf={d.tpf1}
        dpf={d.dpf1}
      />
      <PhaseBay
        kicker="GRID"
        title="보상 후"
        lineColor={colors.accent}
        kickerColor={colors.accentBright}
        current={[d.gridCurrentL1, d.gridCurrentL2, d.gridCurrentL3]}
        neutral={d.gridCurrentN}
        thd={[d.gridCurrentTHDL1, d.gridCurrentTHDL2, d.gridCurrentTHDL3]}
        tpf={d.tpf2}
        dpf={d.dpf2}
      />
    </View>
  );
}

function PhaseBay({
  kicker,
  title,
  lineColor,
  kickerColor,
  current,
  neutral,
  thd,
  tpf,
  dpf,
}: {
  kicker: string;
  title: string;
  lineColor: string;
  kickerColor: string;
  current: Phases;
  /** N상 전류. 200A 모델만 보낸다. 없으면 줄을 숨긴다. */
  neutral: Value;
  thd: Phases;
  tpf: Value;
  dpf: Value;
}) {
  return (
    <View style={[styles.bay, { borderTopColor: lineColor }]}>
      <View style={styles.bayHead}>
        <Text style={[styles.kicker, { color: kickerColor }]}>{kicker}</Text>
        <Text style={styles.bayTitle}>{title}</Text>
      </View>
      <View style={styles.cols}>
        <Text style={[styles.colText, styles.rowTag]}>TAG</Text>
        {["L1", "L2", "L3"].map((phase) => (
          <Text key={phase} style={[styles.colText, styles.colPhase]}>
            {phase}
          </Text>
        ))}
      </View>
      <Row tag="I" name="전류 (A)">
        {current.map((amps, i) => (
          <View key={i} style={styles.cell}>
            <Metric value={amps} />
          </View>
        ))}
      </Row>
      <Row tag="THDi" name="왜곡 (%)">
        {thd.map((percent, i) => (
          <View key={i} style={styles.cell}>
            <Metric
              value={percent}
              level={getThdLevel(percent)}
              lowLoad={isLowLoadCurrent(current[i])}
            />
          </View>
        ))}
      </Row>
      {neutral != null && (
        <Row tag="IN" name="N상 (A)">
          <View style={styles.cell}>
            <Metric value={neutral} />
          </View>
        </Row>
      )}
      <Text style={styles.sumLabel}>3상 합계</Text>
      <View style={styles.sum}>
        <View style={styles.sumCell}>
          <Tag tag="TPF" name="종합역률" />
          <Metric value={tpf} unit="%" digits={2} level={getPfLevel(tpf)} />
        </View>
        <View style={styles.sumCell}>
          <Tag tag="DPF" name="변위역률" />
          <Metric value={dpf} unit="%" digits={2} level={getPfLevel(dpf)} />
        </View>
      </View>
    </View>
  );
}

function Row({ tag, name, children }: { tag: string; name: string; children: ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowTag}>
        <Tag tag={tag} name={name} />
      </View>
      {children}
    </View>
  );
}

function Thermal({ device }: { device: DeviceWithInstallation }) {
  const { areaWarn, areaAlarm, moduleAlarm } = TEMP_THRESHOLDS;
  return (
    <View style={styles.panel}>
      <ThermalStat
        title="주위 온도"
        unit="°C"
        values={device.areaTemp?.filter((v) => !isAreaTempDisconnected(v))}
        warn={areaWarn}
        alarm={areaAlarm}
      />
      <ThermalStat title="모듈 온도" unit="°C" values={device.moduleTemp} alarm={moduleAlarm} />
      <ThermalStat title="팬 속도" unit=" m/s" values={device.fanSpeed} />
    </View>
  );
}

const THERMAL_TONE: Record<
  MetricLevel,
  { label: string; color: string; background: string; line: string }
> = {
  normal: {
    label: "정상",
    color: "#86efac",
    background: "rgba(134,239,172,0.1)",
    line: "rgba(45,212,191,0.45)",
  },
  warn: {
    label: "주의",
    color: "#fbbf24",
    background: "rgba(251,191,36,0.12)",
    line: "#f59e0b",
  },
  danger: {
    label: "경보",
    color: "#fca5a5",
    background: "rgba(248,113,113,0.14)",
    line: "#f87171",
  },
};

function ThermalStat({
  title,
  unit,
  values,
  warn,
  alarm,
}: {
  title: string;
  unit: string;
  values?: number[] | null;
  warn?: number;
  alarm?: number;
}) {
  const finite = (values ?? []).filter((v) => Number.isFinite(v));
  const max = finite.length ? Math.max(...finite) : null;
  const avg = finite.length ? finite.reduce((sum, v) => sum + v, 0) / finite.length : null;
  let level: MetricLevel = "normal";
  if (max != null && alarm != null && max >= alarm) level = "danger";
  else if (max != null && warn != null && max >= warn) level = "warn";
  const tone = THERMAL_TONE[level];
  const limits = [
    warn != null && `주의 ${warn}${unit}`,
    alarm != null && `경보 ${alarm}${unit}`,
  ].filter(Boolean);

  return (
    <View style={[styles.bay, { borderTopColor: tone.line }]}>
      <View style={styles.thermalHead}>
        <Text style={styles.bayTitle}>{title}</Text>
        {max != null && alarm != null && (
          <Text
            style={[styles.thermalStatus, { color: tone.color, backgroundColor: tone.background }]}
          >
            {tone.label}
          </Text>
        )}
      </View>
      <View style={styles.thermalPair}>
        <ThermalMetric label="최고" value={max} unit={unit} color={levelColor[level]} />
        <ThermalMetric label="평균" value={avg} unit={unit} color={levelColor.normal} />
      </View>
      {limits.length > 0 && <Text style={styles.thermalFoot}>{limits.join(" · ")}</Text>}
    </View>
  );
}

function ThermalMetric({
  label,
  value,
  unit,
  color,
}: {
  label: string;
  value: number | null;
  unit: string;
  color: string;
}) {
  return (
    <View style={styles.thermalMetric}>
      <Text style={styles.thermalLabel}>{label}</Text>
      <Text style={[styles.thermalValue, { color }]}>
        {value == null ? "—" : value.toFixed(1)}
        {value != null && <Text style={styles.thermalUnit}>{unit}</Text>}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { gap: 10, paddingTop: 10, paddingHorizontal: 12, paddingBottom: 24 },
  bold: { fontWeight: "700" },

  crumb: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 48,
    marginTop: 4,
    marginLeft: 4,
    marginRight: 12,
  },
  back: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  /** 현장 이름 › 설치지점. 자리가 모자라면 설치지점이 아랫줄로 내려간다. */
  crumbs: { flex: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 6, rowGap: 2 },
  crumbPart: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  crumbSep: { color: colors.textFaint, fontSize: 14 },
  crumbSite: { flexShrink: 1, color: colors.textMuted, fontSize: 14 },
  crumbCurrent: { flexShrink: 1, color: colors.textStrong, fontSize: 15, fontWeight: "700" },

  fault: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.35)",
    borderRadius: 8,
    backgroundColor: "rgba(239,68,68,0.12)",
  },
  faultText: { color: "#fca5a5", fontSize: 15 },

  panel: {
    gap: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  panelTitle: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },

  identity: { gap: 4 },
  name: { marginTop: 4, color: "#e2e8f0", fontSize: 16, fontWeight: "700" },
  spec: { color: "rgba(226,232,240,0.72)", fontSize: 13 },
  deviceId: { color: "rgba(148,163,184,0.78)", fontSize: 13 },

  modules: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  module: {
    flexGrow: 1,
    maxWidth: 200,
    alignItems: "center",
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
  },
  moduleText: { fontSize: 14, fontWeight: "700" },
  moduleId: { fontSize: 12, fontWeight: "600", opacity: 0.75 },

  bus: {
    gap: 6,
    padding: 8,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.bay,
  },
  busLabel: { color: "rgba(148,163,184,0.55)", fontSize: 13, fontWeight: "800" },
  busPhases: { flexDirection: "row", gap: 6 },
  busPhase: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 4,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.03)",
  },
  busTag: { color: "rgba(148,163,184,0.5)", fontSize: 12, fontWeight: "800" },
  blockLabel: {
    marginTop: 4,
    color: "rgba(148,163,184,0.55)",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.8,
  },

  bay: {
    paddingTop: 10,
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderTopWidth: 2,
    borderRadius: 3,
    backgroundColor: colors.bay,
  },
  bayHead: { flexDirection: "row", alignItems: "baseline", gap: 10, marginBottom: 8 },
  kicker: { fontSize: 12, fontWeight: "800", letterSpacing: 1.2 },
  bayTitle: { color: "rgba(226,232,240,0.88)", fontSize: 16, fontWeight: "700" },
  cols: {
    flexDirection: "row",
    gap: 4,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.panelBorder,
  },
  colText: {
    color: "rgba(148,163,184,0.45)",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  colPhase: { flex: 1, textAlign: "right" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(148,163,184,0.08)",
  },
  rowTag: { width: 60 },
  tag: { flexShrink: 1 },
  tagText: { color: "rgba(226,232,240,0.55)", fontSize: 14, fontWeight: "700" },
  tagName: { color: "rgba(148,163,184,0.5)", fontSize: 13, fontWeight: "600" },
  cell: { flex: 1 },
  metric: { alignItems: "flex-end", gap: 2 },
  metricValue: { fontFamily: monoFont, fontSize: 15, fontWeight: "700" },
  metricUnit: { color: "rgba(148,163,184,0.55)", fontSize: 12 },
  lowLoad: {
    paddingHorizontal: 5,
    borderRadius: 2,
    backgroundColor: "#fbbf24",
    color: "#451a03",
    fontSize: 12,
    fontWeight: "800",
    overflow: "hidden",
  },
  sumLabel: {
    marginTop: 8,
    marginBottom: 6,
    color: "rgba(148,163,184,0.5)",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  sum: { flexDirection: "row", gap: 6 },
  sumCell: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: "rgba(148,163,184,0.1)",
    borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.03)",
  },

  thermalHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  thermalStatus: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: 999,
    fontSize: 13,
    fontWeight: "700",
    overflow: "hidden",
  },
  thermalPair: { flexDirection: "row", gap: 6 },
  thermalMetric: {
    flex: 1,
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "rgba(148,163,184,0.08)",
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.035)",
  },
  thermalLabel: { color: "rgba(148,163,184,0.68)", fontSize: 14, fontWeight: "600" },
  thermalValue: { fontFamily: monoFont, fontSize: 20, fontWeight: "800" },
  thermalUnit: { color: "rgba(148,163,184,0.7)", fontSize: 15 },
  thermalFoot: { marginTop: 8, color: "rgba(148,163,184,0.55)", fontSize: 14, fontWeight: "600" },
});
