import { useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import AlarmsPane, { splitAlarms } from "./AlarmsPane";
import { fetchAlarms, fetchSites } from "./api";
import { LoadState, StaleNotice } from "./parts";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import {
  compareKoNumeric,
  installationMatchesFilter,
  siteHasInstallations,
  siteMatchesFilter,
  sortSitesByName,
  type StatusFilter,
} from "./shared/lib/deviceStatus";
import { siteMatchesSearch } from "./shared/lib/siteSearch";
import type { Site } from "./shared/types/site";
import SiteMap from "./SiteMap";
import SiteRow, { installationStatus } from "./SiteRow";
import { colors, statusTone } from "./theme";
import { usePolling } from "./usePolling";

type Pane = "list" | "map" | "alarms";

const PANES: { id: Pane; label: string }[] = [
  { id: "list", label: "목록" },
  { id: "map", label: "지도" },
  { id: "alarms", label: "알람" },
];

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "standby", label: "대기" },
  { id: "fault", label: "이상" },
  { id: "offline", label: "오프라인" },
  { id: "comm_lost", label: "통신 끊김" },
];

const countByStatus = (sites: Site[]) => {
  const count = { total: 0, running: 0, standby: 0, fault: 0, offline: 0, commLost: 0 };
  for (const inst of sites.flatMap((site) => site.installations)) {
    const status = installationStatus(inst);
    count.total++;
    count[status === "start" ? "standby" : status]++;
    if (isDeviceCommLost(inst.device)) count.commLost++;
  }
  return count;
};

export default function SitesScreen() {
  const { data: sites, error, refresh } = usePolling(fetchSites);
  const alarms = usePolling(fetchAlarms);
  const [pane, setPane] = useState<Pane>("list");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  /** undefined = 아직 고르지 않음(첫 현장을 연다), null = 사용자가 접음 */
  const [pickedRegion, setPickedRegion] = useState<string | null>();
  const [pickedSiteId, setPickedSiteId] = useState<string | null>();
  const [pulling, setPulling] = useState(false);

  const regions = useMemo(() => {
    const groups = new Map<string, Site[]>();
    for (const site of sites ?? []) {
      if (!siteMatchesFilter(site, filter) || !siteMatchesSearch(site, query)) continue;
      groups.set(site.region, [...(groups.get(site.region) ?? []), site]);
    }
    return [...groups]
      .sort(([a], [b]) => compareKoNumeric(a, b))
      .map(([region, list]) => ({ region, sites: sortSitesByName(list) }));
  }, [sites, filter, query]);

  if (!sites) {
    return <LoadState error={error} onRetry={refresh} />;
  }

  const count = countByStatus(sites);
  const unacked = alarms.data ? splitAlarms(alarms.data).unackedIds.length : 0;
  const visibleCount = regions.reduce((sum, group) => sum + group.sites.length, 0);
  const firstSite = sites.find(siteHasInstallations) ?? sites[0];
  const openRegion = pickedRegion === undefined ? firstSite?.region : pickedRegion;
  const openSiteId = pickedSiteId === undefined ? firstSite?.id : pickedSiteId;
  const narrowed = filter !== "all" || query.trim() !== "";

  const onPull = async () => {
    setPulling(true);
    await refresh();
    setPulling(false);
  };

  return (
    <View style={styles.screen}>
      <View style={styles.kpiStrip}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.kpiContent}
        >
          <Kpi label="장비 전체" value={count.total} color={colors.textStrong} />
          <Kpi label="가동" value={count.running} color={statusTone.running.text} />
          <Kpi label="대기" value={count.standby} color={statusTone.standby.text} />
          <Kpi label="이상" value={count.fault} color={statusTone.fault.text} />
          <Kpi label="오프라인" value={count.offline} color={statusTone.offline.text} />
          <Kpi label="통신 끊김" value={count.commLost} color="#9ca3af" />
        </ScrollView>
      </View>

      <View style={styles.nav} accessibilityRole="tablist">
        {PANES.map(({ id, label }) => (
          <Pressable
            key={id}
            style={[styles.navTab, pane === id && styles.navTabActive]}
            onPress={() => setPane(id)}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="tab"
            accessibilityState={{ selected: pane === id }}
          >
            <Text style={[styles.navText, pane === id && styles.navTextActive]}>{label}</Text>
            {id === "alarms" && unacked > 0 && (
              <Text style={styles.navBadge} accessibilityLabel={`미확인 ${unacked}건`}>
                {unacked}
              </Text>
            )}
          </Pressable>
        ))}
      </View>

      {pane !== "alarms" && <StaleNotice error={error} what="목록" />}

      {/* 전환해도 스크롤·확대 위치와 입력하던 메모가 남도록 모두 두고 하나만 보인다 */}
      <View style={[styles.screen, pane !== "alarms" && styles.hidden]}>
        <AlarmsPane {...alarms} />
      </View>
      <View style={[styles.screen, pane !== "map" && styles.hidden]}>
        <SiteMap sites={sites} />
      </View>
      <View style={[styles.screen, pane !== "list" && styles.hidden]}>
        <View style={styles.head}>
          <View style={styles.headRow}>
            <Text style={styles.headTitle}>설치 현황</Text>
            <Text style={styles.headCount}>
              {visibleCount === sites.length
                ? `총 ${sites.length}개 현장`
                : `${visibleCount}/${sites.length}개 현장`}
            </Text>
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
          <View style={styles.filters}>
            {FILTERS.map(({ id, label }) => {
              const active = filter === id;
              const danger = active && id === "fault";
              return (
                <Pressable
                  key={id}
                  style={[styles.chip, active && styles.chipActive, danger && styles.chipFault]}
                  onPress={() => setFilter(id)}
                  hitSlop={{ top: 6, bottom: 6 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text
                    style={[
                      styles.chipText,
                      active && styles.chipTextActive,
                      danger && styles.chipTextFault,
                    ]}
                    numberOfLines={1}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <ScrollView
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={pulling}
              onRefresh={onPull}
              tintColor={colors.accent}
              colors={[colors.accent]}
              progressBackgroundColor="#0b0e14"
            />
          }
        >
          {regions.length === 0 ? (
            <Text style={styles.emptyText}>
              {query.trim() ? "검색 결과가 없습니다" : "해당 상태의 현장이 없습니다"}
            </Text>
          ) : (
            regions.map((group) => {
              const open = narrowed || openRegion === group.region;
              const devices = group.sites
                .flatMap((site) => site.installations)
                .filter((inst) =>
                  installationMatchesFilter(
                    installationStatus(inst),
                    filter,
                    isDeviceCommLost(inst.device),
                  ),
                ).length;
              return (
                <View key={group.region} style={styles.region}>
                  <Pressable
                    style={styles.regionHead}
                    onPress={() => setPickedRegion(open ? null : group.region)}
                    disabled={narrowed}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                  >
                    <Text style={styles.regionName}>{group.region}</Text>
                    <Text style={styles.regionCount}>
                      {group.sites.length}현장 · {devices}대
                    </Text>
                    <Text style={styles.chevron}>{open ? "▾" : "▸"}</Text>
                  </Pressable>
                  {open &&
                    group.sites.map((site) => (
                      <SiteRow
                        key={site.id}
                        site={site}
                        filter={filter}
                        open={openSiteId === site.id}
                        onPress={() => setPickedSiteId(openSiteId === site.id ? null : site.id)}
                      />
                    ))}
                </View>
              );
            })
          )}
        </ScrollView>
      </View>
    </View>
  );
}

function Kpi({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <View style={styles.kpi}>
      <Text style={[styles.kpiValue, { color }]}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hidden: { display: "none" },

  nav: {
    flexDirection: "row",
    gap: 4,
    marginTop: 8,
    marginHorizontal: 12,
    marginBottom: 6,
    padding: 3,
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 10,
    backgroundColor: colors.chipBg,
  },
  navTab: {
    flex: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
  },
  navTabActive: { backgroundColor: colors.accentDim },
  navText: { color: "rgba(255,255,255,0.55)", fontSize: 13, fontWeight: "700" },
  navTextActive: { color: colors.accentBright },
  navBadge: {
    overflow: "hidden",
    paddingVertical: 1,
    paddingHorizontal: 6,
    borderRadius: 8,
    backgroundColor: "rgba(239,68,68,0.22)",
    color: "#fecaca",
    fontSize: 11,
    fontWeight: "700",
  },

  kpiStrip: { borderBottomWidth: 1, borderBottomColor: colors.line },
  kpiContent: { gap: 6, paddingVertical: 6, paddingHorizontal: 12 },
  kpi: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 999,
    backgroundColor: colors.chipBg,
  },
  kpiValue: { fontSize: 12, fontWeight: "700" },
  kpiLabel: { color: colors.textMuted, fontSize: 10 },

  head: {
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  headRow: { flexDirection: "row", justifyContent: "space-between" },
  headTitle: { color: colors.textMuted, fontSize: 11, fontWeight: "600", letterSpacing: 1 },
  headCount: { color: colors.accentBright, fontSize: 11, fontWeight: "600" },
  search: {
    height: 40,
    paddingVertical: 0,
    paddingLeft: 10,
    paddingRight: 40,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 6,
    backgroundColor: colors.chipBg,
    color: colors.text,
    fontSize: 13,
  },
  searchClear: {
    position: "absolute",
    right: 0,
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  searchClearText: { color: colors.textMuted, fontSize: 18 },
  filters: { flexDirection: "row", gap: 4 },
  chip: {
    flexGrow: 1,
    minHeight: 32,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 6,
    backgroundColor: "rgba(255,255,255,0.03)",
  },
  chipActive: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  chipFault: { borderColor: "rgba(239,68,68,0.35)", backgroundColor: "rgba(239,68,68,0.12)" },
  chipText: { color: "rgba(255,255,255,0.5)", fontSize: 11, fontWeight: "600" },
  chipTextActive: { color: colors.accentBright },
  chipTextFault: { color: "#fca5a5" },

  list: { flexGrow: 1, paddingTop: 4, paddingHorizontal: 6, paddingBottom: 24 },
  emptyText: { color: colors.textMuted, fontSize: 13, textAlign: "center", padding: 24 },

  region: { borderBottomWidth: 1, borderBottomColor: colors.line },
  regionHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
  },
  regionName: { flex: 1, color: "rgba(255,255,255,0.85)", fontSize: 13, fontWeight: "700" },
  regionCount: { color: colors.textFaint, fontSize: 11 },
  chevron: { width: 12, color: colors.textFaint, fontSize: 11, textAlign: "center" },
});
