import { useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from "react-native";
import Svg, { Circle, G, Path, Text as SvgText } from "react-native-svg";
import provinces from "./generated/koreaMap.json";
import {
  clusterMarkers,
  GEO_TO_REGION,
  regionHealthColors,
  resolveCoords,
  spiderfyOffsets,
  STATUS_DOT,
  type MarkerCluster,
  type RegionStats,
  type SiteMarker,
} from "./generated/koreaMapRules";
import { useSites } from "./liveData";
import { LoadState, ScreenTitle, StaleNotice } from "./parts";
import {
  deriveSiteStatus,
  siteHasCommLost,
  siteHasInstallations,
  sortSitesByName,
  STATUS_LABEL,
} from "./shared/lib/deviceStatus";
import { formatIccidListName } from "./shared/lib/iccidLabel";
import type { DeviceStatus, Site } from "./shared/types/site";
import SiteRow, { installationStatus } from "./SiteRow";
import { colors } from "./theme";

type Point = { x: number; y: number };
type View2D = { center: Point; zoom: number };

/* 좌표 세 가지: 경위도 → 지도(웹과 같은 300×400 그림판) → 화면(px). 웹 KoreaMap 과 같은 투영·확대 범위를 쓴다. */
const WIDTH = 300;
const HEIGHT = 400;
const SCALE = 3000;
const MIDDLE: Point = { x: WIDTH / 2, y: HEIGHT / 2 };
const MIN_ZOOM = 1;
const MAX_ZOOM = 10;
const ZOOM_STEP = 1.6;

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + radians(lat) / 2));
const project = ([lng, lat]: number[]): Point => ({
  x: MIDDLE.x + SCALE * radians(lng - 127.8),
  y: MIDDLE.y - SCALE * (mercatorY(lat) - mercatorY(35.7)),
});

const INITIAL_VIEW: View2D = { center: project([127.75, 35.95]), zoom: 1 };

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const makeView = (center: Point, zoom: number): View2D => ({
  center: { x: clamp(center.x, 0, WIDTH), y: clamp(center.y, 0, HEIGHT) },
  zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM),
});

const PROVINCES = provinces.map(({ name, rings }) => {
  const projected = rings.map((ring) => ring.map(project));
  return {
    name,
    region: GEO_TO_REGION[name],
    rings: projected,
    path: projected
      .map((ring) => `M${ring.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join("L")}Z`)
      .join(""),
  };
});

/** 점이 시·도 안에 있는지 (짝수-홀수 규칙) */
const contains = (rings: Point[][], { x, y }: Point): boolean => {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
  }
  return inside;
};

const collectRegions = (sites: Site[]): Map<string, RegionStats> => {
  const regions = new Map<string, RegionStats>();
  for (const site of sites) {
    const stats = regions.get(site.region) ?? {
      total: 0,
      counts: { running: 0, standby: 0, start: 0, fault: 0, offline: 0 },
      sites: [],
    };
    stats.sites.push(site);
    for (const inst of site.installations) {
      stats.counts[installationStatus(inst)]++;
      stats.total++;
    }
    regions.set(site.region, stats);
  }
  return regions;
};

const toMarkers = (sites: Site[]): SiteMarker[] =>
  sites.flatMap((site) => {
    const coordinates = resolveCoords(site.address, site.region);
    if (!coordinates) return [];
    return {
      siteId: site.id,
      siteName: site.name,
      instCount: site.installations.length,
      firstInstId: site.installations[0].id,
      coordinates,
      status: deriveSiteStatus(site),
      commLost: siteHasCommLost(site),
    };
  });

/** 화면에 그리는 점 하나: 현장이거나, 가까운 현장을 묶은 것 */
type Pin = { key: string; at: Point } & ({ marker: SiteMarker } | { cluster: MarkerCluster });

/** 손가락이 이만큼(px) 움직이면 누르기가 아니라 이동으로 본다 */
const TAP_SLOP = 8;
/** 점은 작으므로 이 거리(px) 안을 누르면 그 점을 누른 것으로 본다 */
const PIN_REACH = 22;

/** 브라우저로 볼 때 두 손가락 확대가 페이지까지 확대하지 않게 한다 */
const NO_BROWSER_ZOOM = Platform.OS === "web" ? ({ touchAction: "none" } as object) : null;

type Gesture = {
  /** 화면 전체 기준 좌표(pageX)에서 지도 안 좌표를 빼는 값 */
  origin: Point;
  start: Point;
  middle: Point;
  distance: number;
  fingers: number;
  moved: boolean;
};

const readFingers = (event: GestureResponderEvent, origin: Point) => {
  const { touches, pageX, pageY } = event.nativeEvent;
  const points = (touches.length ? touches : [{ pageX, pageY }])
    .slice(0, 2)
    .map((t) => ({ x: t.pageX - origin.x, y: t.pageY - origin.y }));
  const [a, b = a] = points;
  return {
    fingers: points.length,
    middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
};

/** 웹 KoreaMap 을 휴대폰에 맞게 그린 것. 누르면 나오는 말풍선 대신 아래 칸에 현장을 보여준다. */
export default function MapScreen() {
  const { data: sites, error, refresh } = useSites();
  return (
    <View style={styles.screen}>
      <ScreenTitle title="지도" />
      {sites ? (
        <>
          <StaleNotice error={error} what="지도" />
          <SiteMap sites={sites} />
        </>
      ) : (
        <LoadState error={error} onRetry={refresh} />
      )}
    </View>
  );
}

function SiteMap({ sites }: { sites: Site[] }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState(INITIAL_VIEW);
  const [picked, setPicked] = useState<{ region: string; siteId: string | null } | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const gesture = useRef<Gesture | null>(null);

  const mapSites = useMemo(() => sites.filter(siteHasInstallations), [sites]);
  const regions = useMemo(() => collectRegions(mapSites), [mapSites]);
  const markers = useMemo(() => toMarkers(mapSites), [mapSites]);

  const { center, zoom } = view;
  const pins = useMemo<Pin[]>(
    () =>
      clusterMarkers(markers, zoom).flatMap((cluster): Pin | Pin[] => {
        const { id, members } = cluster;
        if (members.length > 1 && id !== expandedId) {
          return { key: id, at: project(cluster.center), cluster };
        }
        const spots =
          members.length > 1
            ? spiderfyOffsets(cluster.center, members.length, zoom)
            : [members[0].coordinates];
        return members.map((marker, i) => ({ key: marker.siteId, at: project(spots[i]), marker }));
      }),
    [markers, zoom, expandedId],
  );

  /** 지도 1칸이 화면에서 몇 px 인지 (확대 전) */
  const unit = Math.min(size.width / WIDTH, size.height / HEIGHT);
  const toBoard = (p: Point): Point => ({
    x: (p.x - size.width / 2) / unit,
    y: (p.y - size.height / 2) / unit,
  });

  const onGrant = (event: GestureResponderEvent) => {
    const { pageX, pageY, locationX, locationY } = event.nativeEvent;
    const origin = { x: pageX - locationX, y: pageY - locationY };
    const now = readFingers(event, origin);
    gesture.current = { origin, start: now.middle, moved: now.fingers > 1, ...now };
  };

  const onMove = (event: GestureResponderEvent) => {
    const last = gesture.current;
    if (!last) return;
    const now = readFingers(event, last.origin);
    if (now.fingers !== last.fingers) {
      // 손가락 수가 바뀌면 중심이 튀므로 여기서부터 다시 잰다
      gesture.current = { ...last, ...now, moved: true };
      return;
    }
    if (
      !last.moved &&
      Math.hypot(now.middle.x - last.start.x, now.middle.y - last.start.y) < TAP_SLOP
    ) {
      return;
    }
    gesture.current = { ...last, ...now, moved: true };
    const from = toBoard(last.middle);
    const to = toBoard(now.middle);
    const factor = now.fingers > 1 && last.distance > 0 ? now.distance / last.distance : 1;
    setView((v) => {
      const nextZoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      // 손가락 아래에 있던 지점이 계속 손가락 아래에 있게 한다
      return makeView(
        {
          x: v.center.x + from.x / v.zoom - to.x / nextZoom,
          y: v.center.y + from.y / v.zoom - to.y / nextZoom,
        },
        nextZoom,
      );
    });
  };

  const onRelease = () => {
    const last = gesture.current;
    gesture.current = null;
    if (last && !last.moved) tap(last.start);
  };

  const tap = (point: Point) => {
    const board = toBoard(point);
    const at = { x: center.x + board.x / zoom, y: center.y + board.y / zoom };
    let nearest: Pin | null = null;
    let reach = PIN_REACH / (unit * zoom);
    for (const pin of pins) {
      const distance = Math.hypot(pin.at.x - at.x, pin.at.y - at.y);
      if (distance <= reach) {
        nearest = pin;
        reach = distance;
      }
    }
    if (!nearest) {
      const region = PROVINCES.find((p) => contains(p.rings, at))?.region;
      setExpandedId(null);
      setPicked(region && regions.has(region) ? { region, siteId: null } : null);
    } else if ("cluster" in nearest) {
      if (zoom < 2.3) setView(makeView(nearest.at, zoom * 1.7));
      setExpandedId(nearest.cluster.id);
    } else {
      const { siteId } = nearest.marker;
      const site = mapSites.find((s) => s.id === siteId);
      if (site) setPicked({ region: site.region, siteId });
    }
  };

  const zoomBy = (factor: number) => setView((v) => makeView(v.center, v.zoom * factor));
  const pickedStats = picked ? regions.get(picked.region) : undefined;

  return (
    <View style={styles.screen}>
      <View
        style={styles.map}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setSize({ width, height });
        }}
      >
        {unit > 0 && (
          <Svg width={size.width} height={size.height} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
            <G
              transform={`translate(${MIDDLE.x - center.x * zoom} ${MIDDLE.y - center.y * zoom}) scale(${zoom})`}
            >
              <Provinces regions={regions} picked={picked?.region} zoom={zoom} />
              {pins.map((pin) => (
                <G
                  key={pin.key}
                  transform={`translate(${pin.at.x} ${pin.at.y}) scale(${1 / zoom})`}
                >
                  {"cluster" in pin ? (
                    <ClusterPin
                      cluster={pin.cluster}
                      selected={pin.cluster.members.some((m) => m.siteId === picked?.siteId)}
                    />
                  ) : (
                    <SitePin
                      marker={pin.marker}
                      selected={pin.marker.siteId === picked?.siteId}
                      dimmed={picked?.siteId != null && pin.marker.siteId !== picked.siteId}
                    />
                  )}
                </G>
              ))}
            </G>
          </Svg>
        )}
        {/* 그림 위를 덮는 투명한 판이 손가락을 모두 받는다 */}
        <View
          style={[StyleSheet.absoluteFill, NO_BROWSER_ZOOM]}
          accessible
          accessibilityLabel="현장 지도. 현장은 목록에서도 고를 수 있습니다."
          onStartShouldSetResponder={() => true}
          onResponderTerminationRequest={() => false}
          onResponderGrant={onGrant}
          onResponderMove={onMove}
          onResponderRelease={onRelease}
          onResponderTerminate={() => {
            gesture.current = null;
          }}
        />
        <View style={styles.zoomControls}>
          <ZoomButton label="확대" text="+" onPress={() => zoomBy(ZOOM_STEP)} />
          <ZoomButton label="축소" text="−" onPress={() => zoomBy(1 / ZOOM_STEP)} />
          {(zoom > 1.08 || center !== INITIAL_VIEW.center) && (
            <ZoomButton label="처음 위치로" text="↺" onPress={() => setView(INITIAL_VIEW)} />
          )}
        </View>
      </View>

      {picked && pickedStats && (
        <RegionPanel
          region={picked.region}
          stats={pickedStats}
          openSiteId={picked.siteId}
          onPickSite={(siteId) => setPicked({ region: picked.region, siteId })}
          onClose={() => setPicked(null)}
        />
      )}
    </View>
  );
}

function Provinces({
  regions,
  picked,
  zoom,
}: {
  regions: Map<string, RegionStats>;
  picked?: string;
  zoom: number;
}) {
  // 고른 시·도의 굵은 테두리가 이웃에 가리지 않게 마지막에 그린다
  const ordered = [...PROVINCES].sort(
    (a, b) => Number(a.region === picked) - Number(b.region === picked),
  );
  return ordered.map(({ name, region, path }) => {
    const stats = regions.get(region);
    if (!stats) {
      return (
        <Path
          key={name}
          d={path}
          fill="#161c28"
          stroke="rgba(203,213,225,0.55)"
          strokeWidth={0.5 / zoom}
        />
      );
    }
    const selected = region === picked;
    const tone = regionHealthColors(stats);
    return (
      <Path
        key={name}
        d={path}
        fill={selected ? tone.fillSelected : tone.fill}
        stroke={tone.stroke}
        strokeWidth={(selected ? 2.4 : 1.05) / zoom}
      />
    );
  });
}

function ClusterPin({ cluster, selected }: { cluster: MarkerCluster; selected: boolean }) {
  const color = STATUS_DOT[cluster.status];
  const commLost = cluster.members.some((m) => m.commLost);
  return (
    <>
      <Circle
        r={9.4}
        fill={color}
        fillOpacity={0.22}
        stroke={selected ? colors.accentBright : color}
        strokeOpacity={selected ? 1 : 0.5}
        strokeWidth={selected ? 1.3 : 0.8}
        strokeDasharray={commLost ? "2.2 1.6" : undefined}
      />
      <Circle r={6.2} fill={color} stroke="#0b0d12" strokeWidth={0.85} />
      <SvgText y={2.6} textAnchor="middle" fill="#0b0d12" fontSize={7.4} fontWeight="800">
        {cluster.members.length}
      </SvgText>
    </>
  );
}

function SitePin({
  marker,
  selected,
  dimmed,
}: {
  marker: SiteMarker;
  selected: boolean;
  dimmed: boolean;
}) {
  const color = STATUS_DOT[marker.status];
  const size = selected ? 1.55 : 1;
  return (
    <G opacity={dimmed ? 0.22 : 1}>
      {selected && (
        <>
          <Circle r={21.7} fill="none" stroke={colors.accent} strokeWidth={1.4} />
          <Circle r={15.7} fill="none" stroke={colors.accentBright} strokeWidth={1.1} />
        </>
      )}
      <Circle
        r={7 * size}
        fill={color}
        fillOpacity={selected ? 0.35 : 0.2}
        stroke={selected ? colors.accentBright : color}
        strokeOpacity={selected ? 1 : 0.5}
        strokeWidth={selected ? 1.3 : 0.8}
      />
      <Circle
        r={3 * size}
        fill={selected ? "#ffffff" : color}
        stroke={selected ? color : "#0b0d12"}
        strokeWidth={selected ? 1.4 : 0.8}
      />
      {marker.commLost && (
        <Circle
          r={9.45 * size}
          fill="none"
          stroke="#9ca3af"
          strokeWidth={1.1}
          strokeDasharray="1.8 1.4"
        />
      )}
    </G>
  );
}

function ZoomButton({
  label,
  text,
  onPress,
}: {
  label: string;
  text: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={styles.zoomButton}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text style={styles.zoomText}>{text}</Text>
    </Pressable>
  );
}

function RegionPanel({
  region,
  stats,
  openSiteId,
  onPickSite,
  onClose,
}: {
  region: string;
  stats: RegionStats;
  openSiteId: string | null;
  onPickSite: (siteId: string | null) => void;
  onClose: () => void;
}) {
  const running = Math.round((stats.counts.running / stats.total) * 100);
  const summary = (Object.entries(stats.counts) as [DeviceStatus, number][])
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${STATUS_LABEL[status]} ${count}`)
    .join(" · ");
  // 지도에서 고른 현장이 스크롤 아래에 숨지 않게 맨 위에 둔다
  const ordered = sortSitesByName(stats.sites).sort(
    (a, b) => Number(b.id === openSiteId) - Number(a.id === openSiteId),
  );

  return (
    <View style={styles.panel}>
      <View style={styles.panelHead}>
        <View style={styles.panelInfo}>
          <Text style={styles.panelTitle} numberOfLines={1}>
            {region} — {stats.sites.length}현장 · {stats.total}대 (정상 {running}%)
          </Text>
          <Text style={styles.panelSummary}>{summary}</Text>
        </View>
        <Pressable
          style={styles.close}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="닫기"
        >
          <Text style={styles.closeText}>×</Text>
        </Pressable>
      </View>
      <ScrollView key={openSiteId}>
        {ordered.map((site) => (
          <SiteRow
            key={site.id}
            site={site}
            open={site.id === openSiteId}
            onPress={() => onPickSite(site.id === openSiteId ? null : site.id)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  map: { flex: 1, overflow: "hidden" },
  zoomControls: { position: "absolute", top: 8, right: 8, gap: 4 },
  zoomButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    borderRadius: 8,
    backgroundColor: "rgba(14,17,24,0.9)",
  },
  zoomText: { color: "rgba(255,255,255,0.65)", fontSize: 20 },

  panel: {
    maxHeight: "45%",
    borderTopWidth: 1,
    borderTopColor: colors.chipBorder,
    backgroundColor: colors.inset,
  },
  panelHead: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  panelInfo: { flex: 1, gap: 2, paddingVertical: 8 },
  panelTitle: { color: colors.textStrong, fontSize: 15, fontWeight: "700" },
  panelSummary: { color: colors.textMuted, fontSize: 13 },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  closeText: { color: colors.textMuted, fontSize: 20 },
});
