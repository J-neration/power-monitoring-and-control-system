import { router } from "expo-router";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  ackAlarm,
  ackAlarms,
  ALARM_HISTORY_LIMIT,
  type AlarmList,
  ApiError,
  fetchAlarmHistory,
} from "./api";
import { LoadState, StaleNotice, Tabs, usePullToRefresh } from "./parts";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import {
  ALARM_STATE_LABEL,
  alarmKindLabel,
  formatDuration,
  isUnacked,
  type MaintenanceItem,
  type ServerAlarm,
  type ServerAlarmState,
  sortServerAlarms,
} from "./shared/lib/serverAlarms";
import { colors } from "./theme";
import { useLoad } from "./useLoad";
import type { usePolling } from "./usePolling";
import { useSignedIn } from "./useSession";

type Tab = "open" | "history";

const TABS: { id: Tab; label: string }[] = [
  { id: "open", label: "처리할 알람" },
  { id: "history", label: "이력" },
];

/** 웹 AlarmDrawer 와 같은 순서·문구 */
const GROUPS: { state: ServerAlarmState; title: string; hint: string; color: string }[] = [
  {
    state: "active_unacked",
    title: "발생 · 미확인",
    hint: "지금 이상 상태, 아직 아무도 확인 안 함",
    color: "#f87171",
  },
  {
    state: "cleared_unacked",
    title: "해제 · 미확인",
    hint: "잠깐 발생했다 풀림 — 확인하면 이력으로 이동",
    color: "#cbd5e1",
  },
  {
    state: "active_acked",
    title: "발생 · 확인됨",
    hint: "담당자가 확인함, 아직 이상 상태",
    color: "#fca5a5",
  },
];

const HISTORY_DAYS = [
  { days: 1, label: "24시간" },
  { days: 7, label: "7일" },
  { days: 30, label: "30일" },
];

/** 점검 중 설비의 알람은 미확인 수와 목록에서 뺀다 (웹 useServerAlarms 와 같은 규칙) */
export function splitAlarms({ alarms, maintenance }: AlarmList) {
  const inMaintenance = new Set(maintenance.map((m) => m.installationId));
  const sorted = sortServerAlarms(alarms);
  const visible = sorted.filter((a) => !inMaintenance.has(a.installationId));
  return {
    visible,
    shelved: sorted.filter((a) => inMaintenance.has(a.installationId)),
    unackedIds: visible.filter(isUnacked).map((a) => a.id),
  };
}

/** 열려 있는 확인 입력칸. 한 번에 하나만 연다. ids 는 버튼을 누른 순간 화면에 있던 알람이다. */
type Draft = { kind: "one" | "bulk"; ids: number[]; note: string; busy: boolean; error: string };

type Item =
  | { type: "group"; key: string; title: string; hint: string; color: string; count: number }
  | { type: "alarm"; key: string; alarm: ServerAlarm }
  | { type: "maintenance"; key: string; item: MaintenanceItem };

export default function AlarmsPane({
  data,
  error,
  refresh,
  update,
}: ReturnType<typeof usePolling<AlarmList>>) {
  const [tab, setTab] = useState<Tab>("open");
  const split = data && splitAlarms(data);

  return (
    <View style={styles.screen}>
      <View style={styles.head}>
        <Text style={styles.title}>알람</Text>
        {split && (
          <Text style={styles.counts}>
            미확인 <Text style={styles.countsStrong}>{split.unackedIds.length}</Text> · 전체{" "}
            {split.visible.length}
          </Text>
        )}
      </View>
      <Tabs items={TABS} value={tab} onChange={setTab} />
      {tab === "history" ? (
        <History />
      ) : data ? (
        <>
          <StaleNotice error={error} what="알람" />
          <OpenAlarms data={data} refresh={refresh} update={update} />
        </>
      ) : (
        <LoadState error={error} onRetry={refresh} />
      )}
    </View>
  );
}

function OpenAlarms({
  data,
  refresh,
  update,
}: {
  data: AlarmList;
  refresh: () => Promise<void>;
  update: (change: (data: AlarmList) => AlarmList) => void;
}) {
  const { token, user, expire } = useSignedIn();
  /** 서버도 같은 규칙으로 막는다 (requireAlarmAcker) */
  const canAck = user.role === "ADMIN" || user.role === "CLIENT";
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState("");
  const listRef = useRef<FlatList<Item>>(null);

  const { visible, shelved, unackedIds } = splitAlarms(data);
  const items: Item[] = GROUPS.flatMap(({ state, ...group }): Item[] => {
    const own = visible.filter((a) => a.state === state);
    if (own.length === 0) return [];
    return [
      { type: "group", key: state, count: own.length, ...group },
      ...own.map((alarm): Item => ({ type: "alarm", key: `a${alarm.id}`, alarm })),
    ];
  });
  if (data.maintenance.length > 0) {
    items.push(
      {
        type: "group",
        key: "maintenance",
        title: "점검 중",
        hint: "미확인 수에서 빠짐 (기록은 계속 남음). 설정·해제는 웹에서 합니다.",
        color: "#93c5fd",
        count: data.maintenance.length,
      },
      ...data.maintenance.map(
        (item): Item => ({ type: "maintenance", key: `m${item.installationId}`, item }),
      ),
    );
  }

  // 키보드가 올라오면 입력 중인 알람을 목록 맨 위로 올려 가려지지 않게 한다
  const editingIndex =
    draft?.kind === "one"
      ? items.findIndex((item) => item.type === "alarm" && item.alarm.id === draft.ids[0])
      : -1;
  useEffect(() => {
    if (editingIndex < 0) return;
    const subscription = Keyboard.addListener("keyboardDidShow", () => {
      listRef.current?.scrollToIndex({ index: editingIndex, viewPosition: 0 });
    });
    return () => subscription.remove();
  }, [editingIndex]);

  const open = (kind: Draft["kind"], ids: number[]) => {
    setNotice("");
    setDraft({ kind, ids, note: "", busy: false, error: "" });
  };

  const submit = async () => {
    if (!draft || draft.busy) return;
    setDraft({ ...draft, busy: true, error: "" });
    try {
      const acked =
        draft.kind === "one"
          ? await ackAlarm(token, draft.ids[0], draft.note)
          : await ackAlarms(token, draft.ids, draft.note);
      const byId = new Map(acked.map((a) => [a.id, a]));
      setDraft(null);
      update((prev) => ({
        ...prev,
        alarms: prev.alarms
          .map((a) => byId.get(a.id) ?? a)
          .filter((a) => a.state !== "cleared_acked"),
      }));
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const message = err instanceof Error ? err.message : "확인하지 못했습니다.";
      if (status === 401) {
        expire();
      } else if (status === 404 || status === 409) {
        // 다른 사람이 먼저 확인했거나 없어진 알람: 다시 눌러도 소용없으니 닫고 목록을 새로 받는다
        setDraft(null);
        setNotice(message);
        update((prev) => prev);
      } else {
        setDraft({ ...draft, busy: false, error: message });
      }
    }
  };

  const form = (placeholder: string, submitLabel: string, busyLabel: string) =>
    draft && (
      <View>
        <TextInput
          style={styles.note}
          value={draft.note}
          onChangeText={(note) => setDraft({ ...draft, note })}
          editable={!draft.busy}
          maxLength={200}
          multiline
          autoFocus
          placeholder={placeholder}
          placeholderTextColor={colors.textFaint}
          selectionColor={colors.accent}
          accessibilityLabel="메모"
        />
        <View style={styles.actions}>
          <AckButton
            label={draft.busy ? busyLabel : submitLabel}
            onPress={submit}
            disabled={draft.busy}
          />
          <Pressable
            style={[styles.button, styles.cancel, draft.busy && styles.disabled]}
            onPress={() => setDraft(null)}
            disabled={draft.busy}
            accessibilityRole="button"
          >
            <Text style={[styles.buttonText, styles.cancelText]}>취소</Text>
          </Pressable>
        </View>
        {draft.error ? <Text style={styles.error}>{draft.error}</Text> : null}
      </View>
    );

  const bulkDraft = draft?.kind === "bulk" ? draft : null;

  return (
    <FlatList
      ref={listRef}
      data={items}
      keyExtractor={(item) => item.key}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      refreshControl={usePullToRefresh(refresh)}
      // 아직 그려지지 않은 줄이면 옮기지 않는다 (누른 줄은 늘 그려져 있다)
      onScrollToIndexFailed={() => {}}
      ListHeaderComponent={
        <>
          {notice ? (
            <Text style={styles.error} accessibilityLiveRegion="polite">
              {notice}
            </Text>
          ) : null}
          {canAck && (bulkDraft || unackedIds.length > 0) && (
            <View style={styles.bulk}>
              {bulkDraft ? (
                <>
                  <Text style={styles.bulkWarn}>
                    지금 목록에 보이는 미확인 알람{" "}
                    <Text style={styles.countsStrong}>{bulkDraft.ids.length}건</Text>을 모두 확인
                    처리합니다. 같은 메모가 모든 건에 남습니다.
                  </Text>
                  {form(
                    "공통 메모 (선택, 200자) — 예: 정기 점검 중 일괄 확인",
                    `${bulkDraft.ids.length}건 모두 확인`,
                    "확인 중…",
                  )}
                </>
              ) : (
                <AckButton
                  label={`미확인 ${unackedIds.length}건 전체 확인`}
                  onPress={() => open("bulk", unackedIds)}
                  disabled={draft?.busy}
                />
              )}
            </View>
          )}
          {visible.length === 0 && (
            <Text style={styles.empty}>
              처리할 알람이 없습니다.
              {data.maintenance.length > 0 ? ` (점검 중 ${data.maintenance.length}곳 제외)` : ""}
            </Text>
          )}
        </>
      }
      renderItem={({ item }) => {
        if (item.type === "group") {
          return (
            <View style={styles.group}>
              <Text style={[styles.groupTitle, { color: item.color }]}>
                {item.title} <Text style={styles.groupCount}>{item.count}</Text>
              </Text>
              <Text style={styles.hint}>{item.hint}</Text>
            </View>
          );
        }
        if (item.type === "maintenance") {
          return (
            <MaintenanceRow
              item={item.item}
              alarms={shelved.filter((a) => a.installationId === item.item.installationId)}
            />
          );
        }
        const { alarm } = item;
        return (
          <AlarmRow alarm={alarm}>
            {canAck &&
              isUnacked(alarm) &&
              (draft?.kind === "one" && draft.ids[0] === alarm.id ? (
                form("조치 메모 (선택, 200자)", "확인 저장", "저장 중…")
              ) : (
                <View style={styles.actions}>
                  <AckButton
                    label="확인"
                    onPress={() => open("one", [alarm.id])}
                    disabled={draft?.busy}
                  />
                </View>
              ))}
          </AlarmRow>
        );
      }}
    />
  );
}

function History() {
  const [days, setDays] = useState(1);
  const load = useCallback((token: string) => fetchAlarmHistory(token, days), [days]);
  const { data: alarms, error, refresh } = useLoad(load);
  const refreshControl = usePullToRefresh(refresh);

  return (
    <View style={styles.screen}>
      <View style={styles.ranges}>
        {HISTORY_DAYS.map((range) => {
          const active = range.days === days;
          return (
            <Pressable
              key={range.days}
              style={[styles.range, active && styles.rangeActive]}
              onPress={() => setDays(range.days)}
              hitSlop={{ top: 6, bottom: 6 }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.rangeText, active && styles.rangeTextActive]}>{range.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {alarms ? (
        <>
          <StaleNotice error={error} what="이력" />
          <FlatList
            key={days}
            data={alarms}
            keyExtractor={(alarm) => String(alarm.id)}
            contentContainerStyle={styles.list}
            refreshControl={refreshControl}
            ListHeaderComponent={
              alarms.length > 0 ? (
                <Text style={styles.hint}>
                  {alarms.length}건
                  {alarms.length >= ALARM_HISTORY_LIMIT
                    ? ` (최근 ${ALARM_HISTORY_LIMIT}건까지 표시)`
                    : ""}{" "}
                  · 최신 발생 순
                </Text>
              ) : undefined
            }
            ListEmptyComponent={
              <Text style={styles.empty}>이 기간에 발생한 알람이 없습니다.</Text>
            }
            renderItem={({ item }) => <AlarmRow alarm={item} showState />}
          />
        </>
      ) : (
        <LoadState error={error} onRetry={refresh} />
      )}
    </View>
  );
}

const openDevice = (id: string) => router.push({ pathname: "/devices/[id]", params: { id } });

function AlarmRow({
  alarm,
  showState = false,
  children,
}: {
  alarm: ServerAlarm;
  /** 이력에서만: 4단계 상태 표시 */
  showState?: boolean;
  children?: ReactNode;
}) {
  const active = alarm.clearedAt === null;
  return (
    <View
      style={[
        styles.row,
        alarm.state === "active_unacked" && styles.rowUrgent,
        alarm.state === "cleared_acked" && styles.rowDone,
      ]}
    >
      <View
        style={[
          styles.bar,
          active && { backgroundColor: "#ef4444" },
          alarm.state === "cleared_unacked" && { backgroundColor: "#94a3b8" },
        ]}
      />
      <Pressable onPress={() => openDevice(alarm.installationId)} accessibilityRole="button">
        <View style={styles.rowMain}>
          {showState && (
            <Text style={[styles.tag, STATE_TAG[alarm.state]]}>
              {ALARM_STATE_LABEL[alarm.state]}
            </Text>
          )}
          <Text style={[styles.tag, KIND_TAG[alarm.kind]]}>{alarmKindLabel(alarm.kind)}</Text>
          <SiteLabel site={alarm.siteName} installation={alarm.installationLabel} />
        </View>
        <Text style={styles.time}>
          발생 {formatKstMonthDayTime(alarm.raisedAt)}
          {alarm.clearedAt
            ? ` → 해제 ${formatKstMonthDayTime(alarm.clearedAt)} · ${formatDuration(alarm.raisedAt, alarm.clearedAt)} 지속`
            : ` · ${formatDuration(alarm.raisedAt, null)}째`}
        </Text>
        {alarm.ackedAt && (
          <Text style={[styles.time, styles.acked]}>
            ✓ {alarm.ackedBy ?? "알 수 없음"} · {formatKstMonthDayTime(alarm.ackedAt)}
          </Text>
        )}
        {alarm.ackNote ? <Text style={styles.ackNote}>“{alarm.ackNote}”</Text> : null}
      </Pressable>
      {children}
    </View>
  );
}

function MaintenanceRow({ item, alarms }: { item: MaintenanceItem; alarms: ServerAlarm[] }) {
  return (
    <View style={styles.row}>
      <View style={[styles.bar, { backgroundColor: "#60a5fa" }]} />
      <Pressable onPress={() => openDevice(item.installationId)} accessibilityRole="button">
        <View style={styles.rowMain}>
          <Text style={[styles.tag, styles.tagMaintenance]}>점검 중</Text>
          <SiteLabel site={item.siteName} installation={item.installationLabel} />
        </View>
        <Text style={styles.time}>
          {item.until ? `${formatKstMonthDayTime(item.until)}까지` : "해제할 때까지"} ·{" "}
          {item.by ?? "알 수 없음"} 설정 ({formatKstMonthDayTime(item.since)})
        </Text>
        {item.note ? <Text style={styles.ackNote}>“{item.note}”</Text> : null}
        {alarms.length > 0 && (
          <Text style={styles.time}>
            보류 중 알람:{" "}
            {alarms
              .map((a) => `${alarmKindLabel(a.kind)}(${ALARM_STATE_LABEL[a.state]})`)
              .join(", ")}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

function SiteLabel({ site, installation }: { site: string; installation: string }) {
  return (
    <>
      <Text style={styles.site} numberOfLines={1}>
        <Text style={styles.siteName}>{site}</Text>
        <Text style={{ color: colors.textMuted }}> · </Text>
        {installation}
      </Text>
      <Text style={styles.arrow}>›</Text>
    </>
  );
}

function AckButton({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.button,
        styles.ack,
        pressed && styles.ackPressed,
        disabled && styles.disabled,
      ]}
      onPress={onPress}
      disabled={disabled}
      hitSlop={{ top: 4, bottom: 4 }}
      accessibilityRole="button"
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },

  head: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 10,
    paddingTop: 6,
    paddingHorizontal: 16,
  },
  title: { color: colors.text, fontSize: 15, fontWeight: "700" },
  counts: { color: colors.textMuted, fontSize: 12 },
  countsStrong: { color: "#fca5a5", fontWeight: "700" },
  list: { flexGrow: 1, gap: 6, paddingTop: 8, paddingHorizontal: 16, paddingBottom: 24 },
  empty: { color: colors.textMuted, fontSize: 13, marginVertical: 16 },
  error: { color: "#fca5a5", fontSize: 13, marginVertical: 8 },
  group: { marginTop: 8 },
  groupTitle: { fontSize: 13, fontWeight: "700" },
  groupCount: { color: colors.textMuted, fontWeight: "600" },
  hint: { color: colors.textMuted, fontSize: 11, marginTop: 2 },

  bulk: {
    marginTop: 4,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "rgba(239,68,68,0.35)",
    borderRadius: 6,
    backgroundColor: "rgba(239,68,68,0.05)",
  },
  bulkWarn: { color: colors.text, fontSize: 12, lineHeight: 18 },

  row: {
    paddingVertical: 9,
    paddingRight: 10,
    paddingLeft: 13,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.02)",
  },
  rowUrgent: { borderColor: "rgba(239,68,68,0.45)", backgroundColor: "rgba(239,68,68,0.08)" },
  rowDone: { opacity: 0.75 },
  bar: {
    position: "absolute",
    left: 0,
    top: 6,
    bottom: 6,
    width: 3,
    borderRadius: 2,
    backgroundColor: "rgba(148,163,184,0.4)",
  },
  rowMain: { flexDirection: "row", alignItems: "center", gap: 8 },
  tag: {
    overflow: "hidden",
    paddingVertical: 1,
    paddingHorizontal: 6,
    borderRadius: 4,
    backgroundColor: "rgba(148,163,184,0.16)",
    color: "#e2e8f0",
    fontSize: 11,
    fontWeight: "700",
  },
  tagMaintenance: { backgroundColor: "rgba(96,165,250,0.18)", color: "#bfdbfe" },
  site: { flex: 1, color: colors.text, fontSize: 13 },
  siteName: { fontWeight: "700" },
  arrow: { color: colors.textFaint, fontSize: 13 },
  time: {
    marginTop: 5,
    color: colors.textMuted,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  acked: { color: "#86efac" },
  ackNote: { marginTop: 2, color: colors.text, fontSize: 11 },

  actions: { flexDirection: "row", gap: 6, marginTop: 8 },
  button: {
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
    borderWidth: 1,
    borderRadius: 6,
  },
  buttonText: { color: "#fecaca", fontSize: 12, fontWeight: "700" },
  ack: { borderColor: "rgba(239,68,68,0.5)", backgroundColor: "rgba(239,68,68,0.18)" },
  ackPressed: { backgroundColor: "rgba(239,68,68,0.3)" },
  cancel: { borderColor: colors.panelBorder },
  cancelText: { color: colors.textMuted },
  disabled: { opacity: 0.6 },
  note: {
    minHeight: 52,
    marginTop: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 6,
    backgroundColor: colors.inset,
    color: colors.text,
    fontSize: 13,
    textAlignVertical: "top",
  },

  ranges: { flexDirection: "row", gap: 4, paddingTop: 10, paddingHorizontal: 16 },
  range: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 6,
  },
  rangeActive: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  rangeText: { color: colors.textMuted, fontSize: 12, fontWeight: "600" },
  rangeTextActive: { color: colors.text },
});

const KIND_TAG: Record<string, { backgroundColor: string; color: string } | undefined> = {
  fault: { backgroundColor: "rgba(239,68,68,0.22)", color: "#fecaca" },
  comm_lost: { backgroundColor: "rgba(245,158,11,0.2)", color: "#fde68a" },
};

const STATE_TAG: Partial<Record<ServerAlarmState, { backgroundColor: string; color: string }>> = {
  active_unacked: { backgroundColor: "rgba(239,68,68,0.22)", color: "#fecaca" },
  cleared_acked: { backgroundColor: "rgba(52,199,89,0.15)", color: "#bbf7d0" },
};
