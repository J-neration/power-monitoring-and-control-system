import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSites } from "./liveData";
import { Chips, LoadState, ScreenTitle, StaleNotice, usePullToRefresh } from "./parts";
import { CLIENT_LABELS } from "./shared/data/clients";
import { compareKoNumeric } from "./shared/lib/deviceStatus";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import { siteMatchesFilter, type StatusFilter } from "./shared/lib/deviceStatus";
import { siteMatchesSearch } from "./shared/lib/siteSearch";
import type { Site } from "./shared/types/site";
import SiteCard, { sortSitesByUrgency } from "./SiteCard";
import { installationStatus } from "./SiteRow";
import { colors, statusTone } from "./theme";
import { useFavoriteSites, useSiteSort, type SiteSort } from "./useSiteList";

const SORTS: { id: SiteSort; label: string }[] = [
  { id: "urgency", label: "이상 우선" },
  { id: "region", label: "지역별" },
  { id: "client", label: "건설사별" },
];

/** 목록 한 줄: 묶음 제목 또는 현장 카드 */
type Header = {
  kind: "header";
  key: string;
  label: string;
  count: number;
  /** 이상 설치지점 수 (접어도 보이게) */
  faults: number;
  favorite: boolean;
  /** 지역·건설사 묶음만 접을 수 있다 */
  collapsible: boolean;
  collapsed: boolean;
};
/** group: 같은 현장이 즐겨찾기와 원래 묶음에 함께 나오므로 줄 키에 묶음을 붙인다 */
type Row = Header | { kind: "site"; site: Site; group: string };

const faultCount = (list: Site[]) =>
  list.reduce((n, site) => n + site.installations.filter((i) => installationStatus(i) === "fault").length, 0);

/**
 * 별표한 현장은 정렬과 상관없이 맨 위 「즐겨찾기」 묶음에 모으고, 원래 자리에도 그대로 둔다.
 * 이상 우선이면 그대로, 지역별·건설사별이면 묶음(가나다)마다 이상 우선으로 놓는다.
 */
const FAVORITE_KEY = "favorite";

function buildRows(
  sites: Site[],
  favoriteIds: Set<string>,
  sort: SiteSort,
  /** 펼친 묶음 (지역·건설사). 검색·상태 필터 중이면 모두 펼친다 */
  isOpen: (key: string) => boolean,
): Row[] {
  const favorites = sortSitesByUrgency(sites.filter((s) => favoriteIds.has(s.id)));
  // 별표한 현장도 원래 묶음에 그대로 둔다 (즐겨찾기 묶음에 한 번 더 보인다)
  const rest = sites;
  const rows: Row[] = [];
  const section = (key: string, label: string, list: Site[], favorite = false, collapsible = false) => {
    const collapsed = collapsible && !isOpen(key);
    rows.push({ kind: "header", key, label, count: list.length, faults: faultCount(list), favorite, collapsible, collapsed });
    if (!collapsed) for (const site of list) rows.push({ kind: "site", site, group: key });
  };
  if (favorites.length > 0) section(FAVORITE_KEY, "즐겨찾기", favorites, true, true);
  if (sort === "urgency") {
    if (favorites.length > 0 && rest.length > 0) section("rest", "전체 현장", sortSitesByUrgency(rest));
    else for (const site of sortSitesByUrgency(rest)) rows.push({ kind: "site", site, group: "" });
    return rows;
  }
  const groups = new Map<string, Site[]>();
  for (const site of rest) {
    // 출고검사 현장은 건설사별에서 프라임솔루션 아래에 둔다
    const client = site.inspection ? "prime" : site.client;
    const label = sort === "client" ? (CLIENT_LABELS[client] ?? client) : site.region;
    groups.set(label, [...(groups.get(label) ?? []), site]);
  }
  for (const [label, list] of [...groups].sort(([a], [b]) => compareKoNumeric(a, b))) {
    section(`${sort}:${label}`, label, sortSitesByUrgency(list), false, true);
  }
  return rows;
}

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
  const [sort, setSort] = useSiteSort();
  const { favoriteIds, toggleFavorite, reloadFavorites } = useFavoriteSites();
  // 웹에서 바꾼 별표도 이 화면으로 돌아오면 다시 맞춘다
  useFocusEffect(
    useCallback(() => {
      void reloadFavorites();
    }, [reloadFavorites]),
  );

  const visible = useMemo(
    () =>
      (sites ?? []).filter(
        (site) => siteMatchesFilter(site, filter) && siteMatchesSearch(site, query),
      ),
    [sites, filter, query],
  );
  /** 누른 묶음. 지역·건설사 묶음은 처음에 접혀 있어 누르면 펼치고, 즐겨찾기는 처음에 펼쳐져 있어 누르면 접는다 */
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set());
  const narrowed = filter !== "all" || query.trim() !== "";
  const toggleGroup = useCallback(
    (key: string) =>
      setOpenGroups((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [],
  );
  const rows = useMemo(
    () =>
      buildRows(
        visible,
        favoriteIds,
        sort,
        (key) => narrowed || (key === FAVORITE_KEY ? !openGroups.has(key) : openGroups.has(key)),
      ),
    [visible, favoriteIds, sort, narrowed, openGroups],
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
        <Chips items={SORTS} value={sort} onChange={setSort} label="정렬 기준" />
      </View>

      <FlatList
        key={`${filter}:${sort}`} // 거르는 상태·정렬을 바꾸면 맨 위부터 다시 보인다
        data={rows}
        keyExtractor={(row) => (row.kind === "header" ? `h:${row.key}` : `${row.group}:${row.site.id}`)}
        renderItem={({ item }) =>
          item.kind === "header" ? (
            <GroupHeader header={item} onToggle={narrowed ? undefined : () => toggleGroup(item.key)} />
          ) : (
            <SiteCard
              site={item.site}
              filter={filter}
              favorite={favoriteIds.has(item.site.id)}
              onToggleFavorite={() => void toggleFavorite(item.site.id)}
            />
          )
        }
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

/** 묶음 제목. 지역·건설사 묶음은 누르면 접고 편다 */
function GroupHeader({ header, onToggle }: { header: Header; onToggle?: () => void }) {
  const content = (
    <>
      <Text style={[styles.groupLabel, header.favorite && styles.groupLabelFavorite]}>{header.label}</Text>
      <Text style={styles.groupCount}>{header.count}개 현장</Text>
      {header.faults > 0 && <Text style={styles.groupFault}>이상 {header.faults}</Text>}
      {header.collapsible && onToggle ? (
        <Text style={styles.groupChevron}>{header.collapsed ? "▸" : "▾"}</Text>
      ) : null}
    </>
  );
  if (!header.collapsible || !onToggle) return <View style={styles.groupHead}>{content}</View>;
  return (
    <Pressable
      style={({ pressed }) => [styles.groupHead, styles.groupHeadButton, pressed && styles.groupHeadPressed]}
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={`${header.label} ${header.count}개 현장`}
      accessibilityState={{ expanded: !header.collapsed }}
    >
      {content}
    </Pressable>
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
  groupHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 6, paddingHorizontal: 2 },
  groupHeadButton: {
    minHeight: 48,
    paddingTop: 0,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 8,
    backgroundColor: colors.inset,
  },
  groupHeadPressed: { backgroundColor: colors.accentDim },
  groupFault: { color: statusTone.fault.text, fontSize: 12, fontWeight: "700" },
  groupChevron: { marginLeft: "auto", color: colors.textMuted, fontSize: 16 },
  groupLabel: { color: colors.text, fontSize: 15, fontWeight: "700" },
  groupLabelFavorite: { color: colors.accentBright },
  groupCount: { color: colors.textMuted, fontSize: 12 },
  emptyText: { color: colors.textMuted, fontSize: 15, textAlign: "center", padding: 24 },
});
