import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSites } from "./liveData";
import { LoadState, ScreenTitle, StaleNotice, usePullToRefresh } from "./parts";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import { siteMatchesFilter, type StatusFilter } from "./shared/lib/deviceStatus";
import { siteMatchesSearch } from "./shared/lib/siteSearch";
import type { Site } from "./shared/types/site";
import SiteCard, { sortSitesByUrgency } from "./SiteCard";
import { installationStatus } from "./SiteRow";
import { colors, statusTone } from "./theme";

const countByStatus = (sites: Site[]) => {
  const count = { all: 0, running: 0, standby: 0, fault: 0, offline: 0, comm_lost: 0 };
  for (const inst of sites.flatMap((site) => site.installations)) {
    const status = installationStatus(inst);
    count.all++;
    count[status === "start" ? "standby" : status]++;
    if (isDeviceCommLost(inst.device)) count.comm_lost++;
  }
  return count;
};

/** 숫자(장비 대수)를 누르면 그 상태의 현장만 보인다. 급한 순서로 놓는다. */
const FILTERS: { id: StatusFilter; label: string; color: string }[] = [
  { id: "all", label: "전체", color: colors.textStrong },
  { id: "fault", label: "이상", color: statusTone.fault.text },
  { id: "comm_lost", label: "통신 끊김", color: colors.commLost },
  { id: "offline", label: "오프라인", color: statusTone.offline.text },
  { id: "standby", label: "대기", color: statusTone.standby.text },
];

export default function SitesScreen() {
  const { data: sites, error, refresh } = useSites();
  const refreshControl = usePullToRefresh(refresh);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");

  const visible = useMemo(
    () =>
      sortSitesByUrgency(
        (sites ?? []).filter(
          (site) => siteMatchesFilter(site, filter) && siteMatchesSearch(site, query),
        ),
      ),
    [sites, filter, query],
  );

  if (!sites) {
    return <LoadState error={error} onRetry={refresh} />;
  }

  const count = countByStatus(sites);

  return (
    <View style={styles.screen}>
      <ScreenTitle title="현장">
        <Text style={styles.headCount}>
          {visible.length === sites.length
            ? `${sites.length}개`
            : `${visible.length}/${sites.length}개`}
          {` · 가동 ${count.running}대`}
        </Text>
      </ScreenTitle>

      <StaleNotice error={error} what="목록" />

      <View style={styles.head}>
        <View style={styles.tiles}>
          {FILTERS.map(({ id, label, color }) => {
            const active = filter === id;
            return (
              <Pressable
                key={id}
                style={[styles.tile, active && styles.tileActive]}
                onPress={() => setFilter(active ? "all" : id)}
                accessibilityRole="button"
                accessibilityLabel={`${label} ${count[id]}대`}
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.tileValue, { color: count[id] ? color : colors.textFaint }]}>
                  {count[id]}
                </Text>
                <Text style={[styles.tileLabel, active && styles.tileLabelActive]} numberOfLines={1}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View>
          <TextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder="현장·건설사·지역 검색"
            placeholderTextColor={colors.textFaint}
            selectionColor={colors.accent}
            accessibilityLabel="현장 검색"
            autoCorrect={false}
            returnKeyType="search"
          />
          {query ? (
            <Pressable
              style={styles.searchClear}
              onPress={() => setQuery("")}
              accessibilityRole="button"
              accessibilityLabel="검색 지우기"
            >
              <Text style={styles.searchClearText}>×</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <FlatList
        key={filter} // 거르는 상태를 바꾸면 맨 위부터 다시 보인다
        data={visible}
        keyExtractor={(site) => site.id}
        renderItem={({ item }) => <SiteCard site={item} filter={filter} />}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {query.trim() ? "검색 결과가 없습니다" : "해당 상태의 현장이 없습니다"}
          </Text>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  head: {
    gap: 8,
    paddingBottom: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  headCount: { color: colors.accentBright, fontSize: 13, fontWeight: "600" },
  search: {
    height: 46,
    paddingVertical: 0,
    paddingLeft: 10,
    paddingRight: 40,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 6,
    backgroundColor: colors.chipBg,
    color: colors.text,
    fontSize: 15,
  },
  searchClear: {
    position: "absolute",
    right: 0,
    width: 40,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
  },
  searchClearText: { color: colors.textMuted, fontSize: 20 },
  tiles: { flexDirection: "row", gap: 6 },
  tile: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 58,
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 8,
    backgroundColor: colors.chipBg,
  },
  tileActive: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  tileValue: { fontSize: 20, fontWeight: "700" },
  tileLabel: { color: colors.textMuted, fontSize: 12 },
  tileLabelActive: { color: colors.accentBright },

  list: { gap: 10, padding: 12, paddingBottom: 24 },
  emptyText: { color: colors.textMuted, fontSize: 15, textAlign: "center", padding: 24 },
});
