import { type ReactNode, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { DeviceStatus } from "./shared/types/site";
import { colors, statusTone } from "./theme";

/** 여러 화면이 같이 쓰는 작은 조각 */

/** 아래 탭 화면의 맨 윗줄. children 은 오른쪽 끝에 놓인다. */
export function ScreenTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={styles.titleRow}>
      <Image source={require("../assets/logo.png")} style={styles.logo} resizeMode="contain" />
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

export function StatusBadge({ status, label }: { status: DeviceStatus; label: string }) {
  const tone = statusTone[status];
  return (
    <View style={[styles.badge, { backgroundColor: tone.background }]}>
      <Text style={[styles.badgeText, { color: tone.text }]}>{label}</Text>
    </View>
  );
}

export function CommLostBadge() {
  return (
    <View style={styles.commLost}>
      <Text style={styles.commLostText}>통신 끊김</Text>
    </View>
  );
}

/** 아직 한 번도 받지 못했을 때: 받는 중 표시, 실패했으면 이유와 다시 시도 */
export function LoadState({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <View style={styles.center}>
      {error ? (
        <>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable style={styles.retry} onPress={onRetry} accessibilityRole="button">
            <Text style={styles.retryText}>다시 시도</Text>
          </Pressable>
        </>
      ) : (
        <ActivityIndicator size="large" color={colors.accent} />
      )}
    </View>
  );
}

/** 새로 받지 못해 이전 값을 보여주고 있다는 안내 */
export function StaleNotice({ error, what }: { error: string; what: string }) {
  if (!error) return null;
  return (
    <Text style={styles.stale} accessibilityLiveRegion="polite">
      {error} 마지막으로 받은 {what}입니다.
    </Text>
  );
}

/** 당겨서 새로고침. ScrollView·FlatList 의 refreshControl 에 넣는다. */
export function usePullToRefresh(refresh: () => Promise<void>) {
  const [pulling, setPulling] = useState(false);
  return (
    <RefreshControl
      refreshing={pulling}
      onRefresh={async () => {
        setPulling(true);
        await refresh();
        setPulling(false);
      }}
      tintColor={colors.accent}
      colors={[colors.accent]}
      progressBackgroundColor="#0b0e14"
    />
  );
}

type Choice<T extends string> = {
  items: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
};

/** 화면 안의 큰 구분 (밑줄 탭) */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  fill = false,
}: Choice<T> & {
  /** 화면 폭을 똑같이 나눠 쓴다 */
  fill?: boolean;
}) {
  return (
    <View style={[styles.tabs, fill && styles.tabsFill]} accessibilityRole="tablist">
      {items.map(({ id, label }, i) => (
        <Pressable
          key={id}
          style={[
            styles.tab,
            fill && styles.tabFill,
            fill && i > 0 && styles.tabDivider,
            value === id && styles.tabActive,
          ]}
          onPress={() => onChange(id)}
          accessibilityRole="tab"
          accessibilityState={{ selected: value === id }}
        >
          <Text style={[styles.tabText, value === id && styles.tabTextActive]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** 하나를 고르는 작은 버튼 묶음 (웹 monitor-view-chips) */
export function Chips<T extends string>({
  items,
  value,
  onChange,
  label: groupLabel,
}: Choice<T> & { label: string }) {
  return (
    <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={groupLabel}>
      {items.map(({ id, label }) => (
        <Pressable
          key={id}
          style={[styles.chip, value === id && styles.chipActive]}
          onPress={() => onChange(id)}
          accessibilityRole="radio"
          accessibilityState={{ checked: value === id }}
        >
          <Text style={[styles.chipText, value === id && styles.chipTextActive]} numberOfLines={1}>
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 16,
  },
  logo: { width: 26, height: 13 },
  title: { flex: 1, color: colors.textStrong, fontSize: 20, fontWeight: "700" },

  tabs: {
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(148,163,184,0.1)",
  },
  tab: {
    minHeight: 46,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  /** 칸을 나눈 탭은 위에도 선을 그어 한 줄 띠처럼 보이게 한다 */
  tabsFill: {
    gap: 0,
    paddingHorizontal: 4,
    borderTopWidth: 1,
    borderTopColor: "rgba(148,163,184,0.16)",
    borderBottomColor: "rgba(148,163,184,0.16)",
  },
  tabFill: { flex: 1, alignItems: "center", paddingHorizontal: 0 },
  /** 폭을 나눠 쓰는 탭 사이 세로 구분선 */
  tabDivider: { borderLeftWidth: 1, borderLeftColor: "rgba(148,163,184,0.16)" },
  tabActive: { borderBottomColor: colors.accent },
  tabText: { color: colors.textMuted, fontSize: 15, fontWeight: "600" },
  tabTextActive: { color: colors.text },

  chips: {
    flexDirection: "row",
    height: 44,
    padding: 2,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  chip: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: 2,
  },
  chipActive: { borderColor: "rgba(45,212,191,0.32)", backgroundColor: "rgba(45,212,191,0.14)" },
  chipText: { color: "rgba(226,232,240,0.5)", fontSize: 14, fontWeight: "600" },
  chipTextActive: { color: colors.accentBright },

  badge: { paddingVertical: 3, paddingHorizontal: 7, borderRadius: 4 },
  badgeText: { fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },
  commLost: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "rgba(156,163,175,0.45)",
    borderRadius: 4,
    backgroundColor: "rgba(107,114,128,0.16)",
  },
  commLostText: { color: "#d1d5db", fontSize: 12, fontWeight: "700", letterSpacing: 0.3 },

  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  errorText: { color: colors.textMuted, fontSize: 15, textAlign: "center", padding: 24 },
  retry: {
    marginTop: 8,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 6,
    backgroundColor: colors.accentDim,
  },
  retryText: { color: colors.accentBright, fontSize: 15, fontWeight: "600" },
  stale: {
    color: "#fbbf24",
    fontSize: 14,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: "rgba(245,158,11,0.12)",
  },
});
