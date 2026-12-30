"use client";

import {
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Site } from "../../types/site";
import type { DeviceStatus } from "../../types/site";
import { CLIENT_LABELS } from "../../data/clients";
import SiteSummaryPanel from "./SiteSummaryPanel";
import { useDataStale } from "../DataClock";
// 지도는 react-simple-maps 의 마커 transform 이 서버/클라이언트에서 부동소수점
// 끝자리까지 달라져 hydration 경고가 발생하므로 클라이언트 전용으로 렌더한다.
const KoreaMap = dynamic(() => import("./KoreaMap"), {
  ssr: false,
  loading: () => <div className="korea-map-loading" aria-hidden />,
});
import LteRadarOverlay from "./LteRadarOverlay";
import CommLostBadge from "../CommLostBadge";
import AlarmTicker from "./AlarmTicker";
import AlarmDrawer, { AlarmCounts, AlarmListView } from "./AlarmDrawer";
import ControlRoomToolbar from "./ControlRoomToolbar";
import EventLogPanel from "./EventLogPanel";
import { useWsEvents } from "../../hooks/useWsEvents";
import { bindPageRefresh, schedulePageRefresh } from "../../lib/pageRefresh";
import { useAlarmSound } from "../../hooks/useAlarmSound";
import { useServerAlarms } from "../../hooks/useServerAlarms";
import { useControlRoomMode } from "../../hooks/useControlRoomMode";
import { useEventLog } from "../../hooks/useEventLog";
import { useFavoriteSites } from "../../hooks/useFavoriteSites";
import { buildAlarms } from "../../lib/alarms";
import { formatIccidListName } from "../../lib/iccidLabel";
import { siteMatchesSearch } from "../../lib/siteSearch";
import {
  compareKoNumeric,
  deriveSiteStatus,
  installationMatchesFilter,
  pickInitialSite,
  siteMatchesFilter,
  siteHasCommLost,
  sortSitesByName,
  sortByLabel,
  STATUS_LABEL,
  type StatusFilter,
} from "../../lib/deviceStatus";
import { isDeviceCommLost } from "../../lib/commStatus";

const REFRESH_SEC = 30;

type MobilePane = "list" | "map" | "detail";

/** 현장 목록 묶는 기준 (브라우저에 기억) */
type GroupBy = "region" | "client";
const GROUP_BY_KEY = "pmcs.sites.groupBy";
/** 별표한 현장 묶음의 키. 지역·건설사 이름과 겹치지 않게 */
const FAVORITE_GROUP = "\u0000favorite";

type SiteGroup = { key: string; label: string; sites: Site[]; favorite: boolean };

const FILTER_OPTIONS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "standby", label: "대기" },
  { id: "fault", label: "이상" },
  { id: "offline", label: "오프라인" },
  { id: "comm_lost", label: "통신 끊김" },
];

function KpiBadge({
  label,
  value,
  variant,
  urgent,
}: {
  label: string;
  value: number;
  variant: "default" | DeviceStatus | "comm_lost";
  urgent?: boolean;
}) {
  return (
    <div className={`kpi-badge kpi-${variant}${urgent ? " kpi-urgent" : ""}`}>
      <span className="kpi-value">{value}</span>
      <span className="kpi-label">{label}</span>
    </div>
  );
}

function LiveIndicator({
  refreshSec,
  refreshEpoch,
}: {
  refreshSec: number;
  refreshEpoch: number;
}) {
  const [countdown, setCountdown] = useState(refreshSec);
  // 새로고침을 몇 번 놓칠 만큼 화면 데이터가 오래됨 (탭을 숨겼다 돌아옴, 네트워크 끊김 등)
  const stale = useDataStale(refreshSec * 3 * 1000);
  const pct = (countdown / refreshSec) * 100;
  const r = 7;
  const circ = 2 * Math.PI * r;
  const dash = (pct / 100) * circ;

  useEffect(() => {
    setCountdown(refreshSec);
    const tick = setInterval(() => {
      setCountdown((c) => Math.max(0, c - 1));
    }, 1000);
    return () => clearInterval(tick);
  }, [refreshSec, refreshEpoch]);

  return (
    <div
      className={`live-indicator${stale ? " live-indicator--stale" : ""}`}
      title={stale ? "화면 데이터가 오래되어 새 데이터를 받는 중입니다" : undefined}
    >
      <span className="live-dot" />
      <span className="live-label">LIVE</span>
      {stale ? (
        <span className="live-countdown">갱신 중…</span>
      ) : (
        <>
          <svg className="live-ring" width="22" height="22" viewBox="0 0 22 22">
            <circle cx="11" cy="11" r={r} className="live-ring-track" />
            <circle
              cx="11"
              cy="11"
              r={r}
              className="live-ring-fill"
              strokeDasharray={`${dash} ${circ}`}
              strokeDashoffset={circ / 4}
            />
          </svg>
          <span className="live-countdown">{countdown}s</span>
        </>
      )}
    </div>
  );
}

/** 건설사별 묶기의 묶음 키. 출고검사 현장은 프라임솔루션 아래에 둔다 */
const clientGroupKey = (site: Pick<Site, "client" | "inspection">) =>
  site.inspection ? "prime" : site.client;

export default function DashboardClient({
  sites,
  canAckAlarms = false,
}: {
  sites: Site[];
  /** 관리자·고객사 계정: 알람 목록에서 한 건씩 확인 가능 */
  canAckAlarms?: boolean;
}) {
  const router = useRouter();
  // 처음 선택할 현장: 출고검사가 아닌, 설치지점이 있는 첫 현장 (목록과 같은 이름순)
  const initialSite = pickInitialSite(sites);
  const [selectedSiteId, setSelectedSiteId] = useState<string>(
    initialSite?.id ?? "",
  );
  const [selectedInstallationId, setSelectedInstallationId] = useState<
    string | null
  >(null);
  const [focusSeq, setFocusSeq] = useState(0);
  const [openRegion, setOpenRegion] = useState<string | null>(
    initialSite?.region ?? null,
  );
  const [scrollToRegion, setScrollToRegion] = useState<string | null>(null);
  /** 즐겨찾기 묶음은 다른 묶음과 따로 접고 편다 (처음엔 펼침) */
  const [favoritesOpen, setFavoritesOpen] = useState(true);
  const sidebarListRef = useRef<HTMLDivElement>(null);
  const regionElRefs = useRef(new Map<string, HTMLElement>());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [groupBy, setGroupByState] = useState<GroupBy>("region");
  const groupByRef = useRef<GroupBy>("region");
  groupByRef.current = groupBy;
  const { favoriteIds, toggleFavorite } = useFavoriteSites();
  useEffect(() => {
    if (window.localStorage.getItem(GROUP_BY_KEY) === "client") setGroupByState("client");
  }, []);
  /** 현장이 들어가는 묶음 (지역 이름 또는 건설사 키) */
  const groupKeyOf = useCallback(
    (site: Site) => (groupByRef.current === "client" ? clientGroupKey(site) : site.region),
    [],
  );
  const [mobilePane, setMobilePane] = useState<MobilePane>("list");
  const [detailFrom, setDetailFrom] = useState<"list" | "map">("list");
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const sitesRef = useRef(sites);
  sitesRef.current = sites;
  const mobilePaneRef = useRef(mobilePane);
  mobilePaneRef.current = mobilePane;
  const isMobileRef = useRef(false);
  const isCompactRef = useRef(false);
  const layoutRef = useRef<"default" | "map" | "alarm">("default");

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 768px)");
    const compact = window.matchMedia("(max-width: 1024px)");
    const apply = () => {
      isMobileRef.current = mobile.matches;
      isCompactRef.current = compact.matches;
    };
    apply();
    mobile.addEventListener("change", apply);
    compact.addEventListener("change", apply);
    return () => {
      mobile.removeEventListener("change", apply);
      compact.removeEventListener("change", apply);
    };
  }, []);

  const scrollRegionIntoView = useCallback((region: string) => {
    const list = sidebarListRef.current;
    const el = regionElRefs.current.get(region);
    if (!list || !el) return;
    const listRect = list.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const delta = elRect.top - listRect.top - 8;
    if (Math.abs(delta) < 2) return;
    list.scrollTo({
      top: Math.max(0, list.scrollTop + delta),
      behavior: "auto",
    });
  }, []);

  useLayoutEffect(() => {
    if (!scrollToRegion) return;
    scrollRegionIntoView(scrollToRegion);
    setScrollToRegion(null);
  }, [scrollToRegion, openRegion, scrollRegionIntoView]);

  const handleSelectSite = useCallback(
    (siteId: string, installationId?: string, openDetail = true) => {
      setSelectedSiteId(siteId);
      setSelectedInstallationId(installationId ?? null);
      setFocusSeq((n) => n + 1);
      const site = sitesRef.current.find((s) => s.id === siteId);
      if (site) setOpenRegion(groupKeyOf(site));
      if (
        openDetail &&
        isCompactRef.current &&
        layoutRef.current === "default"
      ) {
        if (isMobileRef.current) {
          if (mobilePaneRef.current !== "detail") {
            setDetailFrom(mobilePaneRef.current === "map" ? "map" : "list");
          }
        } else {
          setDetailFrom("list");
        }
        setMobilePane("detail");
      }
    },
    [groupKeyOf],
  );

  const handleSelectRegion = useCallback((region: string, siteId?: string) => {
    // 건설사별로 묶었으면 지도에서 누른 지역 대신 그 현장의 건설사 묶음을 연다
    const site = siteId ? sitesRef.current.find((s) => s.id === siteId) : undefined;
    const key = groupByRef.current === "client" ? (site ? clientGroupKey(site) : null) : region;
    if (key) setOpenRegion(key);
    if (siteId) {
      setSelectedSiteId(siteId);
      setSelectedInstallationId(null);
      setFocusSeq((n) => n + 1);
    }
    if (key) setScrollToRegion(key);
  }, []);

  const setGroupBy = useCallback((next: GroupBy) => {
    setGroupByState(next);
    window.localStorage.setItem(GROUP_BY_KEY, next);
    const site = sitesRef.current.find((s) => s.id === selectedSiteId);
    setOpenRegion(site ? (next === "client" ? clientGroupKey(site) : site.region) : null);
  }, [selectedSiteId]);

  const {
    layout,
    setLayout,
    controlRoom,
    autoRotate,
    setAutoRotate,
    toggleControlRoom,
    rotateSec,
  } = useControlRoomMode(sites, selectedSiteId, handleSelectSite);
  layoutRef.current = layout;

  // 현재 장비 상태로 만든 알람 문구 (THD·마지막 수신) — 띠 문구용. 미확인·확인은 서버 알람 기준
  const liveAlarms = useMemo(() => buildAlarms(sites), [sites]);

  const eventLogEntries = useEventLog(sites);

  const [alarmDrawerOpen, setAlarmDrawerOpen] = useState(false);

  const triggerRefresh = useCallback(() => {
    schedulePageRefresh(() => {
      setRefreshEpoch((n) => n + 1);
      router.refresh();
    });
  }, [router]);

  useEffect(() => bindPageRefresh(triggerRefresh), [triggerRefresh]);

  useEffect(() => {
    const tick = setInterval(() => {
      triggerRefresh();
    }, REFRESH_SEC * 1000);
    return () => clearInterval(tick);
  }, [triggerRefresh]);

  const serverAlarms = useServerAlarms(refreshEpoch);
  const { soundOn, toggleSound } = useAlarmSound(
    serverAlarms.unackedCount,
    serverAlarms.loaded,
  );

  const handleAlarmSelectSite = useCallback(
    (siteId: string, installationId?: string) => {
      handleSelectSite(siteId, installationId);
      // 좁은 화면에서는 서랍이 지도를 가리므로 닫는다
      if (isCompactRef.current) setAlarmDrawerOpen(false);
    },
    [handleSelectSite],
  );

  useWsEvents((msg) => {
    if (msg.type === "device_updated") {
      triggerRefresh();
    }
  });

  useEffect(() => {
    if (layout === "alarm") {
      setStatusFilter("fault");
    }
  }, [layout]);

  useEffect(() => {
    document.body.classList.toggle("pmcs-control-room", controlRoom);
    return () => document.body.classList.remove("pmcs-control-room");
  }, [controlRoom]);

  const selectedSite = useMemo(
    () => sites.find((s) => s.id === selectedSiteId) ?? null,
    [sites, selectedSiteId],
  );

  // 별표한 현장은 맨 위 「즐겨찾기」 묶음에 모으고, 원래 지역(또는 건설사) 묶음에도 그대로 둔다
  const regionGroups = useMemo((): SiteGroup[] => {
    const favorites: Site[] = [];
    const map = new Map<string, Site[]>();
    for (const site of sites) {
      if (!siteMatchesFilter(site, statusFilter)) continue;
      if (!siteMatchesSearch(site, searchQuery)) continue;
      if (favoriteIds.has(site.id)) favorites.push(site);
      const key = groupBy === "client" ? clientGroupKey(site) : site.region;
      const arr = map.get(key) ?? [];
      arr.push(site);
      map.set(key, arr);
    }
    const labelOf = (key: string) =>
      groupBy === "client" ? (CLIENT_LABELS[key] ?? key) : key;
    const groups = Array.from(map.entries())
      .map(([key, groupSites]) => ({
        key,
        label: labelOf(key),
        sites: sortSitesByName(groupSites),
        favorite: false,
      }))
      .sort((a, b) => compareKoNumeric(a.label, b.label));
    return favorites.length > 0
      ? [
          { key: FAVORITE_GROUP, label: "즐겨찾기", sites: sortSitesByName(favorites), favorite: true },
          ...groups,
        ]
      : groups;
  }, [sites, statusFilter, searchQuery, favoriteIds, groupBy]);

  // 설치지점이 0개인 현장은 사이드바와 동일하게 지도에서도 숨김
  const mapSites = useMemo(
    () => sites.filter((s) => s.installations.length > 0),
    [sites],
  );

  const visibleSiteCount = useMemo(
    () =>
      // 즐겨찾기 묶음은 다른 묶음에도 있는 현장이라 세지 않는다
      regionGroups.reduce((sum, group) => (group.favorite ? sum : sum + group.sites.length), 0),
    [regionGroups],
  );

  const kpis = useMemo(() => {
    let total = 0,
      running = 0,
      fault = 0,
      standby = 0,
      offline = 0,
      commLost = 0;
    for (const site of sites) {
      for (const inst of site.installations) {
        total++;
        const s = inst.device?.status ?? "offline";
        if (s === "running") running++;
        else if (s === "fault") fault++;
        else if (s === "standby" || s === "start") standby++;
        else offline++;
        if (isDeviceCommLost(inst.device)) commLost++;
      }
    }
    return { total, running, fault, standby, offline, commLost };
  }, [sites]);

  const dashClass = [
    "new-dashboard",
    controlRoom ? "dashboard-control-room" : "",
    `dashboard-layout-${layout}`,
    `dashboard-mobile-${mobilePane}`,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={dashClass}>
      <div className="dash-kpi-strip">
        <LiveIndicator refreshSec={REFRESH_SEC} refreshEpoch={refreshEpoch} />
        <div className="kpi-divider" />
        <KpiBadge label="장비 전체" value={kpis.total} variant="default" />
        <KpiBadge label="가동" value={kpis.running} variant="running" />
        <KpiBadge label="대기" value={kpis.standby} variant="standby" />
        <KpiBadge
          label="이상"
          value={kpis.fault}
          variant="fault"
          urgent={kpis.fault > 0}
        />
        <KpiBadge label="오프라인" value={kpis.offline} variant="offline" />
        <KpiBadge
          label="통신 끊김"
          value={kpis.commLost}
          variant="comm_lost"
        />
        <div className="kpi-strip-spacer" />
        <ControlRoomToolbar
          layout={layout}
          onLayoutChange={setLayout}
          controlRoom={controlRoom}
          onToggleControlRoom={toggleControlRoom}
          autoRotate={autoRotate}
          onToggleAutoRotate={() => setAutoRotate((v) => !v)}
          rotateSec={rotateSec}
        />
      </div>

      {layout !== "alarm" && (
        <AlarmTicker
          alarms={serverAlarms.alarms}
          loaded={serverAlarms.loaded}
          liveAlarms={liveAlarms}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onOpenList={() => setAlarmDrawerOpen(true)}
        />
      )}

      <AlarmDrawer
        open={alarmDrawerOpen}
        onClose={() => setAlarmDrawerOpen(false)}
        alarms={serverAlarms.alarms}
        loaded={serverAlarms.loaded}
        error={serverAlarms.error}
        canAck={canAckAlarms}
        onAck={serverAlarms.ack}
        onAckMany={serverAlarms.ackMany}
        onSelectSite={handleAlarmSelectSite}
        maintenance={serverAlarms.maintenance}
        shelved={serverAlarms.shelved}
        onSetMaintenance={serverAlarms.setMaintenance}
        onClearMaintenance={serverAlarms.clearMaintenance}
      />

      {layout !== "alarm" && <EventLogPanel entries={eventLogEntries} />}

      {layout !== "alarm" && (
        <div className="dash-mobile-chrome">
          {mobilePane === "detail" ? (
            <div className="dash-mobile-back">
              <button
                type="button"
                onClick={() => setMobilePane(detailFrom)}
              >
                {detailFrom === "map" ? "← 지도" : "← 목록"}
              </button>
              <span className="dash-mobile-back-title">
                {selectedSite?.name ?? "현장"}
              </span>
            </div>
          ) : (
            <div
              className="dash-mobile-nav"
              role="tablist"
              aria-label="모바일 화면"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mobilePane === "list"}
                onClick={() => setMobilePane("list")}
              >
                목록
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobilePane === "map"}
                onClick={() => setMobilePane("map")}
              >
                지도
              </button>
            </div>
          )}
        </div>
      )}

      <div className="dash-body">
        {layout === "alarm" ? (
          <>
            <div className="dash-alarm-column">
              <div className="alarm-panel alarm-panel--server">
                <div className="alarm-panel-head">
                  <h3 className="alarm-panel-title">
                    알람 목록{" "}
                    <AlarmCounts alarms={serverAlarms.alarms} loaded={serverAlarms.loaded} />
                  </h3>
                  <div className="alarm-panel-actions">
                    <button
                      type="button"
                      className="alarm-action-btn"
                      onClick={toggleSound}
                      title={soundOn ? "알람음 끄기" : "알람음 켜기"}
                    >
                      {soundOn ? "🔔" : "🔕"}
                    </button>
                  </div>
                </div>
                <AlarmListView
                  alarms={serverAlarms.alarms}
                  loaded={serverAlarms.loaded}
                  error={serverAlarms.error}
                  canAck={canAckAlarms}
                  onAck={serverAlarms.ack}
                  onAckMany={serverAlarms.ackMany}
                  onSelectSite={handleSelectSite}
                  maintenance={serverAlarms.maintenance}
                  shelved={serverAlarms.shelved}
                  onSetMaintenance={serverAlarms.setMaintenance}
                  onClearMaintenance={serverAlarms.clearMaintenance}
                  selectedSiteId={selectedSiteId}
                  active
                />
              </div>
            </div>
            <SiteSummaryPanel
              site={selectedSite}
              showSparklines
              selectedInstallationId={selectedInstallationId}
              focusSeq={focusSeq}
            />
          </>
        ) : (
          <>
            <aside className="dash-sidebar">
              <div className="sidebar-head">
                <div className="sidebar-title-row">
                  <p className="sidebar-title">설치 현황</p>
                  <span className="sidebar-title-count">
                    {visibleSiteCount === sites.length
                      ? `총 ${sites.length}개 현장`
                      : `${visibleSiteCount}/${sites.length}개 현장`}
                  </span>
                </div>
                <div className="sidebar-search-wrap">
                  <input
                    type="search"
                    className="sidebar-search"
                    placeholder="현장·건설사·지역 검색"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    aria-label="현장 검색"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="sidebar-search-clear"
                      onClick={() => setSearchQuery("")}
                      aria-label="검색 지우기"
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="sidebar-groupby" role="group" aria-label="목록 묶기">
                  {(
                    [
                      ["region", "지역별"],
                      ["client", "건설사별"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`sidebar-groupby-btn${groupBy === id ? " active" : ""}`}
                      aria-pressed={groupBy === id}
                      onClick={() => setGroupBy(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div
                  className="sidebar-filters"
                  role="group"
                  aria-label="상태 필터"
                >
                  {FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`sidebar-filter-chip${statusFilter === opt.id ? " active" : ""}${opt.id === "standby" ? " sidebar-filter-chip--standby" : ""}${opt.id === "fault" ? " sidebar-filter-chip--fault" : ""}${opt.id === "offline" ? " sidebar-filter-chip--offline" : ""}${opt.id === "comm_lost" ? " sidebar-filter-chip--comm-lost" : ""}`}
                      onClick={() => setStatusFilter(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="sidebar-list" ref={sidebarListRef}>
                {regionGroups.length === 0 ? (
                  <p className="sidebar-empty">
                    {searchQuery
                      ? "검색 결과가 없습니다"
                      : "해당 상태의 현장이 없습니다"}
                  </p>
                ) : (
                  regionGroups.map(({ key: region, label: groupLabel, sites: regionSites, favorite: favoriteGroup }) => {
                    const instCount = regionSites.reduce(
                      (sum, s) =>
                        sum +
                        s.installations.filter((inst) =>
                          installationMatchesFilter(
                            (inst.device?.status as DeviceStatus) ??
                              "offline",
                            statusFilter,
                            isDeviceCommLost(inst.device),
                          ),
                        ).length,
                      0,
                    );
                    const regionOpen =
                      (favoriteGroup ? favoritesOpen : openRegion === region) ||
                      statusFilter !== "all" ||
                      !!searchQuery.trim();

                    return (
                      <details
                        key={region}
                        ref={(node) => {
                          if (node) regionElRefs.current.set(region, node);
                          else regionElRefs.current.delete(region);
                        }}
                        className={`region-group${favoriteGroup ? " region-group--favorite" : ""}`}
                        open={regionOpen}
                      >
                        <summary
                          className="region-group-summary"
                          onClick={(e) => {
                            e.preventDefault();
                            if (statusFilter !== "all" || searchQuery.trim()) return;
                            if (favoriteGroup) {
                              setFavoritesOpen((v) => !v);
                              return;
                            }
                            if (openRegion === region) {
                              setOpenRegion(null);
                              return;
                            }
                            setOpenRegion(region);
                            setScrollToRegion(region);
                          }}
                        >
                          <span className="region-group-name">{groupLabel}</span>
                          <span className="region-group-count">
                            {regionSites.length}현장 · {instCount}대
                          </span>
                          <span className="region-chevron">▾</span>
                        </summary>

                        <div className="region-group-content">
                          {regionSites.map((site) => {
                            const siteStatus = deriveSiteStatus(site);
                            const isSiteSelected = site.id === selectedSiteId;
                            const visibleInstallations = sortByLabel(
                              site.installations.filter((inst) =>
                                installationMatchesFilter(
                                  (inst.device?.status as DeviceStatus) ??
                                    "offline",
                                  statusFilter,
                                  isDeviceCommLost(inst.device),
                                ),
                              ),
                            );

                            // 상태 필터에 걸리는 설비가 없으면 숨김. 단 전체 보기의 빈 현장은 "설치지점 없음"으로 보인다
                            const emptySite = site.installations.length === 0;
                            if (visibleInstallations.length === 0 && !(emptySite && statusFilter === "all"))
                              return null;

                            const siteListName = formatIccidListName(site.name);

                            return (
                              <details
                                key={site.id}
                                className={`site-group site-group--${siteStatus}`}
                                open={isSiteSelected}
                              >
                                <summary
                                  className={`site-group-summary${isSiteSelected ? " selected" : ""}`}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    handleSelectSite(
                                      site.id,
                                      undefined,
                                      !isCompactRef.current,
                                    );
                                  }}
                                >
                                  <div
                                    className={`site-group-dot ${emptySite ? "offline" : siteStatus}`}
                                  />
                                  <div className="site-group-info">
                                    <strong
                                      className="site-group-name"
                                      title={siteListName.title}
                                    >
                                      {siteListName.text}
                                    </strong>
                                    <span className="site-group-client">
                                      {CLIENT_LABELS[site.client] ?? site.client}
                                    </span>
                                  </div>
                                  <span
                                    className={`site-card-badge ${emptySite ? "offline" : siteStatus}`}
                                  >
                                    {emptySite ? "지점 없음" : STATUS_LABEL[siteStatus]}
                                  </span>
                                  {siteHasCommLost(site) ? <CommLostBadge /> : null}
                                  {isSiteSelected && (
                                    <span className="site-group-selected-tag">
                                      선택
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    className={`site-fav-btn${favoriteIds.has(site.id) ? " on" : ""}`}
                                    aria-pressed={favoriteIds.has(site.id)}
                                    aria-label={favoriteIds.has(site.id) ? `${siteListName.text} 즐겨찾기 해제` : `${siteListName.text} 즐겨찾기`}
                                    title={favoriteIds.has(site.id) ? "즐겨찾기 해제" : "즐겨찾기 — 목록 맨 위에 고정"}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      void toggleFavorite(site.id);
                                    }}
                                  >
                                    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
                                      <path
                                        fill={favoriteIds.has(site.id) ? "currentColor" : "none"}
                                        stroke="currentColor"
                                        strokeWidth="1.6"
                                        strokeLinejoin="round"
                                        d="M12 3.6l2.6 5.27 5.82.85-4.21 4.1.99 5.8L12 16.88l-5.2 2.74.99-5.8-4.21-4.1 5.82-.85L12 3.6z"
                                      />
                                    </svg>
                                  </button>
                                </summary>

                                <div className="site-group-installations">
                                  {!emptySite && (
                                    <Link
                                      href={`/sites/${encodeURIComponent(site.id)}`}
                                      className="site-group-detail-link"
                                    >
                                      현장 상세보기 →
                                    </Link>
                                  )}
                                  {emptySite && (
                                    <p className="site-group-empty">설치지점이 없습니다</p>
                                  )}
                                  {visibleInstallations.map((inst) => {
                                    const instStatus =
                                      (inst.device?.status as DeviceStatus) ??
                                      "offline";
                                    const commLost = isDeviceCommLost(inst.device);
                                    const instListName = formatIccidListName(
                                      inst.label,
                                    );

                                    return (
                                      <button
                                        key={inst.id}
                                        type="button"
                                        className={`inst-card inst-card--${instStatus}${commLost ? " inst-card--comm-lost" : ""}${selectedInstallationId === inst.id ? " selected" : ""}`}
                                        onClick={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          handleSelectSite(site.id, inst.id);
                                        }}
                                      >
                                        <div
                                          className={`inst-card-dot ${instStatus}`}
                                        />
                                        <div className="inst-card-info">
                                          <span
                                            className="inst-card-label"
                                            title={instListName.title}
                                          >
                                            {instListName.text}
                                          </span>
                                        </div>
                                        <span
                                          className={`site-card-badge ${instStatus}`}
                                        >
                                          {STATUS_LABEL[instStatus]}
                                        </span>
                                        {commLost ? <CommLostBadge /> : null}
                                      </button>
                                    );
                                  })}
                                </div>
                              </details>
                            );
                          })}
                        </div>
                      </details>
                    );
                  })
                )}
              </div>
            </aside>

            <div className="dash-map-panel">
              <KoreaMap
                allSites={mapSites}
                selectedSiteId={selectedSite?.id ?? ""}
                deriveSiteStatus={deriveSiteStatus}
                onSelect={handleSelectSite}
                onSelectRegion={handleSelectRegion}
              />
              <LteRadarOverlay />
            </div>

            <div className="dash-detail-slot">
              <div className="dash-tablet-back">
                <button type="button" onClick={() => setMobilePane("list")}>
                  ← 목록
                </button>
                <span className="dash-tablet-back-title">
                  {selectedSite?.name ?? "현장"}
                </span>
              </div>
              <SiteSummaryPanel
                site={selectedSite}
                showSparklines
                selectedInstallationId={selectedInstallationId}
                focusSeq={focusSeq}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
