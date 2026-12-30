import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ackFaults, fetchFaults, type FaultEvent } from "./api";
import { LoadState, StaleNotice, usePullToRefresh } from "./parts";
import {
  durationLabel,
  type EventCode,
  FAULT_CODE_GUIDE,
  FAULT_STATUS_LABEL,
  faultLabel,
  faultStatus,
  type FaultStatus,
  isOffStatus,
  moduleLabel,
  parseEventCodes,
  relativeTime,
} from "./shared/lib/faultCodes";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors, monoFont } from "./theme";
import { useLoad } from "./useLoad";
import { useSignedIn } from "./useSession";

/** 웹 globals.css 의 fault 칩 색과 같다 */
type Tone = { color: string; borderColor: string; backgroundColor: string };
const RED: Tone = { color: "#fca5a5", borderColor: "rgba(239,68,68,0.3)", backgroundColor: "rgba(239,68,68,0.12)" };
const INDIGO: Tone = { color: "#a5b4fc", borderColor: "rgba(99,102,241,0.3)", backgroundColor: "rgba(99,102,241,0.12)" };
const AMBER: Tone = { color: "#fcd34d", borderColor: "rgba(245,158,11,0.28)", backgroundColor: "rgba(245,158,11,0.1)" };
const GRAY: Tone = { color: "rgba(255,255,255,0.55)", borderColor: "rgba(255,255,255,0.12)", backgroundColor: "rgba(255,255,255,0.05)" };

const STATUS_TONE: Record<FaultStatus, Tone> = {
  active: RED,
  acknowledged: INDIGO,
  updated: AMBER,
  resolved: GRAY,
  history: GRAY,
  event: GRAY,
};

const CODE_TONE = {
  fault: { color: "#fecaca", borderColor: "rgba(239,68,68,0.28)", backgroundColor: "rgba(239,68,68,0.12)" },
  status: { color: "#c7d2fe", borderColor: "rgba(99,102,241,0.32)", backgroundColor: "rgba(99,102,241,0.14)" },
  off: { color: "rgba(226,232,240,0.72)", borderColor: "rgba(255,255,255,0.12)", backgroundColor: "rgba(255,255,255,0.04)" },
};

/** 웹 장비 상세의 Fault 이력 탭 (최근 50건)을 휴대폰에 맞게 카드로 */
export default function FaultsPane({ device }: { device: DeviceWithInstallation }) {
  const load = useCallback((token: string) => fetchFaults(token, device.installationId), [device.installationId]);
  const { data: faults, error, refresh } = useLoad(load);
  const refreshControl = usePullToRefresh(refresh);
  const { token, user } = useSignedIn();
  const canAck = user.role === "ADMIN";
  /** 확인 중인 모듈 (같은 모듈의 켜진 고장은 한 번에 확인된다) */
  const [acking, setAcking] = useState<number | null>(null);

  const confirmAck = (f: FaultEvent) => {
    const module = moduleLabel(f.module);
    Alert.alert(
      `${module} 고장을 확인 처리할까요?`,
      `${device.installation.site.name} · ${device.installation.label}\n\n${module}의 켜진 고장이 모두 「확인됨」으로 바뀌고 활성 표시가 꺼집니다. 장비(HMI)에는 아무 명령도 가지 않습니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "확인 처리",
          onPress: async () => {
            setAcking(f.module);
            try {
              await ackFaults(token, device.installationId, f.module);
              await refresh();
            } catch (err) {
              Alert.alert("확인 처리하지 못했습니다", err instanceof Error ? err.message : "다시 시도해주세요.");
            } finally {
              setAcking(null);
            }
          },
        },
      ],
    );
  };

  if (!faults) return <LoadState error={error} onRetry={() => void refresh()} />;

  return (
    <>
      <StaleNotice error={error} what="고장 이력" />
      <ScrollView contentContainerStyle={styles.content} refreshControl={refreshControl}>
        <View style={styles.head}>
          <Text style={styles.title}>
            고장 이력 <Text style={styles.sub}>최근 50건</Text>
          </Text>
          <ActiveSummary faults={faults} />
        </View>
        <CodeGuide />
        {faults.length === 0 ? (
          <Text style={styles.empty}>최근 고장 이력이 없습니다.</Text>
        ) : (
          faults.map((f) => (
            <FaultCard
              key={f.id}
              fault={f}
              onAck={canAck && f.active ? () => confirmAck(f) : undefined}
              acking={acking === f.module}
            />
          ))
        )}
      </ScrollView>
    </>
  );
}

/** 지금 켜진 고장이 있는 모듈 (웹 「M1, M2 fault 활성」 배지) */
function ActiveSummary({ faults }: { faults: FaultEvent[] }) {
  const modules = [...new Set(faults.filter((f) => f.active).map((f) => f.module))]
    .sort((a, b) => a - b)
    .map(moduleLabel);
  const tone = modules.length > 0 ? RED : GRAY;
  return (
    <View style={[styles.summary, tone]}>
      {modules.length > 0 && <View style={styles.summaryDot} />}
      <Text style={[styles.summaryText, { color: tone.color }]}>
        {modules.length > 0 ? `${modules.join(", ")} 고장 활성` : "활성 고장 없음"}
      </Text>
    </View>
  );
}

function FaultCard({
  fault: f,
  onAck,
  acking,
}: {
  fault: FaultEvent;
  /** 관리자 · 켜진 고장에만 */
  onAck?: () => void;
  acking: boolean;
}) {
  const status = faultStatus(f);
  const tone = STATUS_TONE[status];
  const text = faultLabel(f);
  const codes = parseEventCodes(text);

  return (
    <View style={[styles.card, status === "active" && styles.cardActive]}>
      <View style={styles.cardTop}>
        <Text style={[styles.module, RED, { color: RED.color }]}>{moduleLabel(f.module)}</Text>
        <Text style={styles.when}>
          {formatKstMonthDayTime(f.occurredAt)} · {relativeTime(f.occurredAt)}
        </Text>
        <Text style={[styles.status, tone, { color: tone.color }]}>{FAULT_STATUS_LABEL[status]}</Text>
      </View>

      {codes ? (
        <View style={styles.codes}>
          {[...codes.faults, ...codes.statuses].map((code, i) => (
            <CodeChip key={`${code.raw}-${i}`} code={code} />
          ))}
        </View>
      ) : (
        <Text style={styles.plain}>{text}</Text>
      )}

      {f.resolvedAt ? (
        <Text style={styles.ended}>
          {f.endReason === "updated" ? "새 코드로 갱신" : "해제"} {formatKstMonthDayTime(f.resolvedAt)} · 지속{" "}
          {durationLabel(f.occurredAt, f.resolvedAt)}
        </Text>
      ) : null}

      {onAck ? (
        <Pressable
          style={({ pressed }) => [styles.ack, (pressed || acking) && styles.ackDim]}
          onPress={onAck}
          disabled={acking}
          accessibilityRole="button"
          accessibilityLabel={`${moduleLabel(f.module)} 고장 확인 처리`}
        >
          {acking ? <ActivityIndicator size="small" color={colors.accentBright} /> : null}
          <Text style={styles.ackText}>{acking ? "확인 처리 중…" : "확인"}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** 오류 코드 표 (웹 「오류 코드 표」와 같은 내용). 눌러서 펴고 접는다 */
function CodeGuide() {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.guide}>
      <Pressable
        style={({ pressed }) => [styles.guideHead, pressed && styles.guideHeadPressed]}
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.guideTitle}>오류 코드 표</Text>
        <Text style={styles.guideHint}>이벤트 코드와 맞춰 보기</Text>
        <Text style={styles.guideChevron}>{open ? "▾" : "▸"}</Text>
      </Pressable>
      {open &&
        FAULT_CODE_GUIDE.map((row) => (
          <View key={`${row.code}-${row.detail}`} style={styles.guideRow}>
            <Text style={styles.guideCode}>{row.code}</Text>
            <Text style={styles.guideDetail}>{row.detail}</Text>
          </View>
        ))}
    </View>
  );
}

function CodeChip({ code }: { code: EventCode }) {
  const tone = code.kind === "fault" ? CODE_TONE.fault : isOffStatus(code) ? CODE_TONE.off : CODE_TONE.status;
  return (
    <View style={[styles.chip, tone]}>
      <Text style={[styles.chipCode, { color: tone.color }]}>{code.raw}</Text>
      {code.label ? <Text style={[styles.chipLabel, { color: tone.color }]}>{code.label}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10 },
  head: { gap: 8, marginBottom: 4 },
  title: { color: colors.textStrong, fontSize: 16, fontWeight: "700" },
  sub: { color: colors.textMuted, fontSize: 12, fontWeight: "400" },
  summary: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderRadius: 6,
  },
  summaryDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#ef4444" },
  summaryText: { fontSize: 13 },
  empty: { color: colors.textMuted, fontSize: 15, textAlign: "center", padding: 24 },
  card: {
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 8,
    backgroundColor: colors.chipBg,
  },
  cardActive: { borderColor: "rgba(239,68,68,0.45)", backgroundColor: "rgba(239,68,68,0.04)" },
  cardTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  module: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 5,
    fontSize: 12,
    fontWeight: "700",
    overflow: "hidden",
  },
  when: { flex: 1, color: colors.textMuted, fontSize: 12 },
  status: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 999,
    fontSize: 11,
    fontWeight: "600",
    overflow: "hidden",
  },
  codes: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 5,
    maxWidth: "100%",
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
  },
  chipCode: { fontFamily: monoFont, fontSize: 12, fontWeight: "700" },
  chipLabel: { fontSize: 13, flexShrink: 1 },
  plain: { color: colors.text, fontSize: 14 },
  ended: { color: colors.textFaint, fontSize: 12 },
  guide: {
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 8,
    backgroundColor: colors.inset,
    overflow: "hidden",
  },
  guideHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12, paddingHorizontal: 12 },
  guideHeadPressed: { backgroundColor: colors.accentDim },
  guideTitle: { color: colors.text, fontSize: 14, fontWeight: "700" },
  guideHint: { flex: 1, color: colors.textFaint, fontSize: 12 },
  guideChevron: { color: colors.textMuted, fontSize: 16 },
  guideRow: {
    flexDirection: "row",
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  guideCode: { width: 40, color: colors.accentBright, fontFamily: monoFont, fontSize: 12, fontWeight: "700" },
  guideDetail: { flex: 1, color: colors.textMuted, fontSize: 13 },
  ack: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    height: 40,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 8,
    backgroundColor: colors.accentDim,
  },
  ackDim: { opacity: 0.6 },
  ackText: { color: colors.accentBright, fontSize: 14, fontWeight: "700" },
});
