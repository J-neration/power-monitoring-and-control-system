import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { CLIENT_LABELS } from "./shared/data/clients";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import {
  compareKoNumeric,
  deriveSiteStatus,
  installationMatchesFilter,
  siteHasCommLost,
  siteHasInstallations,
  siteMatchesFilter,
  sortByLabel,
  sortSitesByName,
  STATUS_LABEL,
  type StatusFilter,
} from "./shared/lib/deviceStatus";
import { formatIccidListName } from "./shared/lib/iccidLabel";
import { siteMatchesSearch } from "./shared/lib/siteSearch";
import type { DeviceStatus, Site } from "./shared/types/site";
import { colors, statusTone } from "./theme";
import { useSites } from "./useSites";

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "standby", label: "대기" },
  { id: "fault", label: "이상" },
  { id: "offline", label: "오프라인" },
  { id: "comm_lost", label: "통신 끊김" },
];

const installationStatus = (inst: Site["installations"][number]): DeviceStatus =>
  inst.device?.status ?? "offline";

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

export default function SitesScreen({ token, onExpired }: { token: string; onExpired: () => void }) {
  const { sites, error, refresh } = useSites(token, onExpired);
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
    return (
      <View style={styles.center}>
        {error ? (
          <>
            <Text style={styles.emptyText}>{error}</Text>
            <Pressable style={styles.retry} onPress={refresh} accessibilityRole="button">
              <Text style={styles.retryText}>다시 시도</Text>
            </Pressable>
          </>
        ) : (
          <ActivityIndicator size="large" color={colors.accent} />
        )}
      </View>
    );
  }

  const count = countByStatus(sites);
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

      {error ? (
        <Text style={styles.stale} accessibilityLiveRegion="polite">
          {error} 마지막으로 받은 목록입니다.
        </Text>
      ) : null}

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

function SiteRow({
  site,
  filter,
  open,
  onPress,
}: {
  site: Site;
  filter: StatusFilter;
  open: boolean;
  onPress: () => void;
}) {
  const empty = !siteHasInstallations(site);
  const status = empty ? "offline" : deriveSiteStatus(site);
  const installations = sortByLabel(
    site.installations.filter((inst) =>
      installationMatchesFilter(installationStatus(inst), filter, isDeviceCommLost(inst.device)),
    ),
  );

  return (
    <View>
      <Pressable
        style={[styles.site, open && styles.siteOpen]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <View style={[styles.siteDot, { backgroundColor: statusTone[status].dot }]} />
        <View style={styles.siteInfo}>
          <Text style={[styles.siteName, open && styles.siteNameOpen]} numberOfLines={1}>
            {formatIccidListName(site.name).text}
          </Text>
          <Text style={styles.siteClient} numberOfLines={1}>
            {CLIENT_LABELS[site.client] ?? site.client}
          </Text>
        </View>
        <StatusBadge status={status} label={empty ? "지점 없음" : STATUS_LABEL[status]} />
        {siteHasCommLost(site) && <CommLostBadge />}
      </Pressable>

      {open && (
        <View style={styles.installations}>
          {empty && <Text style={styles.siteEmpty}>설치지점이 없습니다</Text>}
          {installations.map((inst) => {
            const instStatus = installationStatus(inst);
            return (
              <View key={inst.id} style={styles.inst}>
                <View style={[styles.instDot, { backgroundColor: statusTone[instStatus].dot }]} />
                <Text
                  style={[
                    styles.instLabel,
                    instStatus === "fault" && styles.instLabelFault,
                    instStatus === "offline" && styles.instLabelOffline,
                  ]}
                  numberOfLines={1}
                >
                  {formatIccidListName(inst.label).text}
                </Text>
                <StatusBadge status={instStatus} label={STATUS_LABEL[instStatus]} />
                {isDeviceCommLost(inst.device) && <CommLostBadge />}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

function StatusBadge({ status, label }: { status: DeviceStatus; label: string }) {
  const tone = statusTone[status];
  return (
    <View style={[styles.badge, { backgroundColor: tone.background }]}>
      <Text style={[styles.badgeText, { color: tone.text }]}>{label}</Text>
    </View>
  );
}

function CommLostBadge() {
  return (
    <View style={styles.commLost}>
      <Text style={styles.commLostText}>통신 끊김</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  retry: {
    marginTop: 8,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 6,
    backgroundColor: colors.accentDim,
  },
  retryText: { color: colors.accentBright, fontSize: 13, fontWeight: "600" },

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

  stale: {
    color: "#fbbf24",
    fontSize: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: "rgba(245,158,11,0.12)",
  },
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

  site: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 53,
    paddingVertical: 10,
    paddingRight: 14,
    paddingLeft: 20,
    borderLeftWidth: 4,
    borderLeftColor: "transparent",
  },
  siteOpen: { borderLeftColor: colors.accent, backgroundColor: "rgba(0,212,170,0.14)" },
  siteDot: { width: 8, height: 8, borderRadius: 4 },
  siteInfo: { flex: 1, gap: 1 },
  siteName: { color: colors.text, fontSize: 13, fontWeight: "600" },
  siteNameOpen: { color: colors.accentBright },
  siteClient: { color: colors.textFaint, fontSize: 11 },
  siteEmpty: { color: colors.textMuted, fontSize: 12, paddingVertical: 10, paddingLeft: 38 },

  installations: { paddingTop: 2, paddingBottom: 6 },
  inst: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 42,
    paddingRight: 14,
    paddingLeft: 38,
  },
  instDot: { width: 6, height: 6, borderRadius: 3 },
  instLabel: { flex: 1, color: colors.text, fontSize: 12 },
  instLabelFault: { color: "#fca5a5" },
  instLabelOffline: { color: colors.textMuted },

  badge: { paddingVertical: 3, paddingHorizontal: 7, borderRadius: 4 },
  badgeText: { fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },
  commLost: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "rgba(156,163,175,0.45)",
    borderRadius: 4,
    backgroundColor: "rgba(107,114,128,0.16)",
  },
  commLostText: { color: "#d1d5db", fontSize: 10, fontWeight: "700", letterSpacing: 0.3 },
});
