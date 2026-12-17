// 웹 KoreaMap.tsx 에서 자동으로 뽑은 파일. 직접 고치지 말고 npm run sync:shared 로 만든다.
import { STATUS_PRIORITY } from "../shared/lib/deviceStatus";
import type { DeviceStatus, Site } from "../shared/types/site";

export const GEO_TO_REGION: Record<string, string> = {
  서울특별시: "서울",
  부산광역시: "부산",
  대구광역시: "대구",
  인천광역시: "인천",
  광주광역시: "광주",
  대전광역시: "대전",
  울산광역시: "울산",
  세종특별자치시: "세종",
  경기도: "경기도",
  강원도: "강원도",
  강원특별자치도: "강원도",
  충청북도: "충청북도",
  충청남도: "충청남도",
  전라북도: "전북특별자치도",
  전북특별자치도: "전북특별자치도",
  전라남도: "전라남도",
  경상북도: "경상북도",
  경상남도: "경상남도",
  제주특별자치도: "제주특별자치도",
};

export type StatusStyle = { active: string; selected: string; stroke: string };

export const STATUS_STYLE: Record<DeviceStatus, StatusStyle> = {
  running: { active: "#0a2e14", selected: "#0f4520", stroke: "#5ee986" },
  standby: { active: "#2a1e00", selected: "#3d2c00", stroke: "#fcd34d" },
  start: { active: "#2a1e00", selected: "#3d2c00", stroke: "#fcd34d" },
  fault: { active: "#2d0a0a", selected: "#3f0e0e", stroke: "#f87171" },
  offline: { active: "#161e2c", selected: "#1e2840", stroke: "#9ca3af" },
};

export function lerpColor(a: string, b: string, t: number): string {
  const pa = [
    parseInt(a.slice(1, 3), 16),
    parseInt(a.slice(3, 5), 16),
    parseInt(a.slice(5, 7), 16),
  ];
  const pb = [
    parseInt(b.slice(1, 3), 16),
    parseInt(b.slice(3, 5), 16),
    parseInt(b.slice(5, 7), 16),
  ];
  const r = Math.round(pa[0] + (pb[0] - pa[0]) * t);
  const g = Math.round(pa[1] + (pb[1] - pa[1]) * t);
  const bl = Math.round(pa[2] + (pb[2] - pa[2]) * t);
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}

export function regionHealthColors(stats: RegionStats): {
  fill: string;
  fillSelected: string;
  stroke: string;
} {
  const { total, counts } = stats;
  if (total === 0)
    return { fill: "#161e2c", fillSelected: "#1e2840", stroke: "#9ca3af" };

  const okRatio = (counts.running ?? 0) / total;
  const faultRatio = (counts.fault ?? 0) / total;
  const standbyRatio =
    ((counts.standby ?? 0) + (counts.start ?? 0)) / total;
  const offlineRatio = (counts.offline ?? 0) / total;

  // 100% running → green, any fault → red blend
  if (faultRatio > 0) {
    const fill = lerpColor("#0a2e14", "#2d0a0a", Math.min(faultRatio * 3, 1));
    const fillSel = lerpColor(
      "#0f4520",
      "#3f0e0e",
      Math.min(faultRatio * 3, 1),
    );
    const stroke = lerpColor(
      "#5ee986",
      "#f87171",
      Math.min(faultRatio * 2.5, 1),
    );
    return { fill, fillSelected: fillSel, stroke };
  }
  if (okRatio >= 0.8)
    return { fill: "#0a2e14", fillSelected: "#0f4520", stroke: "#5ee986" };
  if (okRatio >= 0.5) {
    const fill = lerpColor("#0a2e14", "#2a1e00", 1 - okRatio);
    const fillSel = lerpColor("#0f4520", "#3d2c00", 1 - okRatio);
    const stroke = lerpColor("#5ee986", "#fcd34d", 1 - okRatio);
    return { fill, fillSelected: fillSel, stroke };
  }
  // 가동 절반 미만: 오프라인이 대기보다 많으면 회색, 아니면 노랑
  if (offlineRatio >= standbyRatio) {
    return { fill: "#161e2c", fillSelected: "#1e2840", stroke: "#9ca3af" };
  }
  return { fill: "#2a1e00", fillSelected: "#3d2c00", stroke: "#fcd34d" };
}

export const STATUS_DOT: Record<DeviceStatus, string> = {
  running: "#34C759",
  standby: "#F59E0B",
  start: "#F59E0B",
  fault: "#EF4444",
  offline: "#4B5563",
};

export type SiteMarker = {
  siteId: string;
  siteName: string;
  instCount: number;
  firstInstId: string;
  coordinates: [number, number];
  status: DeviceStatus;
  commLost: boolean;
};

export type MarkerCluster = {
  id: string;
  center: [number, number];
  members: SiteMarker[];
  status: DeviceStatus;
};

export function worstStatus(members: SiteMarker[]): DeviceStatus {
  let worst: DeviceStatus = "running";
  for (const m of members) {
    if (STATUS_PRIORITY[m.status] > STATUS_PRIORITY[worst]) worst = m.status;
  }
  return worst;
}

export function clusterMarkers(markers: SiteMarker[], zoom: number): MarkerCluster[] {
  const cell = 0.09 / Math.max(zoom, 1);
  const buckets = new Map<string, SiteMarker[]>();
  for (const m of markers) {
    const [lng, lat] = m.coordinates;
    const key = `${Math.round(lng / cell)}_${Math.round(lat / cell)}`;
    const arr = buckets.get(key) ?? [];
    arr.push(m);
    buckets.set(key, arr);
  }
  return [...buckets.values()].map((members) => {
    const lng =
      members.reduce((sum, m) => sum + m.coordinates[0], 0) / members.length;
    const lat =
      members.reduce((sum, m) => sum + m.coordinates[1], 0) / members.length;
    return {
      id: members
        .map((m) => m.siteId)
        .sort()
        .join("|"),
      center: [lng, lat] as [number, number],
      members,
      status: worstStatus(members),
    };
  });
}

export function spiderfyOffsets(
  center: [number, number],
  count: number,
  zoom: number,
): [number, number][] {
  if (count <= 1) return [center];
  const radius = (0.15 + 0.028 * count) / Math.max(zoom, 1);
  const latScale = Math.cos((center[1] * Math.PI) / 180) || 1;
  return Array.from({ length: count }, (_, i) => {
    const a = (2 * Math.PI * i) / count - Math.PI / 2;
    return [
      center[0] + (radius * Math.cos(a)) / latScale,
      center[1] + radius * Math.sin(a),
    ];
  });
}

export const CITY_COORDS: Record<string, [number, number]> = {
  // 광역시/특별시 구 단위
  송파구: [127.11, 37.51],
  강남구: [127.05, 37.5],
  종로구: [126.98, 37.57],
  마포구: [126.9, 37.55],
  서초구: [127.01, 37.48],
  양재동: [127.04, 37.47],
  동안구: [126.95, 37.39],
  분당구: [127.12, 37.41],
  야탑동: [127.13, 37.41],
  영등포구: [126.9, 37.52],
  해운대구: [129.16, 35.16],
  마린시티: [129.14, 35.15],
  센텀중앙로: [129.13, 35.17],
  사하구: [128.97, 35.1],
  수영구: [129.11, 35.15],
  연수구: [126.68, 37.41],
  송도동: [126.66, 37.39],
  테크노파크로: [126.70, 37.42],
  남동구: [126.73, 37.45],
  상암동: [126.88, 37.58],
  신수로: [126.92, 37.54],
  유성구: [127.34, 36.36],
  "테크노4로 77": [127.38, 36.38],
  "테크노4로 17": [127.32, 36.34],
  수성구: [128.63, 35.85],
  달서구: [128.53, 35.83],
  // 경기도 시 단위
  안양시: [126.92, 37.40],
  수원시: [127.0, 37.26],
  성남시: [127.13, 37.42],
  화성시: [127.10, 37.18],
  동탄: [127.07, 37.20],
  용인시: [127.18, 37.24],
  고양시: [126.77, 37.66],
  일산: [126.77, 37.68],
  평택시: [127.09, 36.99],
  파주시: [126.78, 37.76],
  김포시: [126.72, 37.62],
  시흥시: [126.8, 37.38],
  광명시: [126.87, 37.47],
  광주시: [127.26, 37.43],
  하남시: [127.21, 37.54],
  // 경상북도 시 단위
  구미시: [128.34, 36.12],
  포항시: [129.34, 36.02],
  경주시: [129.23, 35.86],
  안동시: [128.73, 36.57],
  김천시: [128.11, 36.12],
  영주시: [128.74, 36.81],
  // 경상남도
  창원시: [128.68, 35.23],
  진주시: [128.08, 35.18],
  김해시: [128.89, 35.23],
  // 충청북도
  청주시: [127.49, 36.64],
  충주시: [127.93, 36.99],
  제천시: [128.19, 37.13],
  // 충청남도
  천안시: [127.15, 36.82],
  아산시: [127.0, 36.79],
  서산시: [126.45, 36.78],
  // 전북특별자치도
  전주시: [127.15, 35.82],
  익산시: [126.95, 35.95],
  군산시: [126.74, 35.97],
  // 전라남도
  여수시: [127.66, 34.76],
  순천시: [127.49, 34.95],
  목포시: [126.39, 34.81],
  // 강원도
  춘천시: [127.73, 37.88],
  원주시: [127.92, 37.34],
  강릉시: [128.9, 37.75],
  // 제주
  제주시: [126.53, 33.51],
  서귀포시: [126.56, 33.25],
  // 광역시 폴백 (구 매칭 실패 시)
  서울: [127.0, 37.56],
  부산: [129.08, 35.18],
  대구: [128.6, 35.87],
  인천: [126.7, 37.46],
  광주: [126.85, 35.16],
  대전: [127.38, 36.35],
  울산: [129.31, 35.54],
  세종: [127.0, 36.48],
  // 도 폴백
  경기도: [127.05, 37.28],
  강원도: [128.2, 37.75],
  충청북도: [127.7, 36.64],
  충청남도: [126.8, 36.52],
  전북특별자치도: [127.1, 35.82],
  전라남도: [126.95, 34.82],
  경상북도: [128.73, 36.07],
  경상남도: [128.25, 35.24],
  제주특별자치도: [126.57, 33.38],
};

// 남구/북구/서구/동구/중구는 여러 도시에 있어서 지역별로만 매칭한다.
export const REGION_DISTRICT_COORDS: Record<string, Record<string, [number, number]>> =
  {
    서울: { 중구: [126.997, 37.564] },
    부산: {
      중구: [129.034, 35.106],
      서구: [129.024, 35.098],
      동구: [129.047, 35.129],
      남구: [129.084, 35.136],
      북구: [129.011, 35.198],
    },
    대구: {
      중구: [128.608, 35.869],
      동구: [128.635, 35.887],
      서구: [128.559, 35.872],
      남구: [128.598, 35.846],
      북구: [128.583, 35.886],
    },
    인천: {
      중구: [126.618, 37.474],
      동구: [126.643, 37.474],
      서구: [126.676, 37.545],
    },
    광주: {
      동구: [126.923, 35.146],
      서구: [126.89, 35.152],
      남구: [126.903, 35.133],
      북구: [126.882, 35.174],
      광산구: [126.793, 35.14],
    },
    대전: {
      동구: [127.455, 36.329],
      중구: [127.421, 36.325],
      서구: [127.384, 36.355],
      대덕구: [127.416, 36.347],
    },
    울산: {
      중구: [129.333, 35.569],
      남구: [129.33, 35.544],
      동구: [129.417, 35.505],
      북구: [129.361, 35.582],
      울주군: [129.242, 35.522],
    },
  };

export const METRO_FALLBACKS = new Set([
  "서울",
  "부산",
  "대구",
  "인천",
  "광주",
  "대전",
  "울산",
  "세종",
]);

export function matchLongestKey(
  address: string,
  table: Record<string, [number, number]>,
): [number, number] | null {
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (address.includes(key)) return table[key];
  }
  return null;
}

export function resolveCoords(
  address: string,
  region: string,
): [number, number] | null {
  const districtHit = matchLongestKey(
    address,
    REGION_DISTRICT_COORDS[region] ?? {},
  );
  if (districtHit) return districtHit;

  const parts = address
    .replace(/특별시|광역시|특별자치시|특별자치도/g, "")
    .split(/\s+/);
  // 도 이름("전라남도")이 시 이름("목포시")보다 길어 먼저 걸리지 않게, 도는 맨 뒤에 본다.
  const allKeys = Object.keys(CITY_COORDS).sort(
    (a, b) =>
      Number(a.endsWith("도")) - Number(b.endsWith("도")) ||
      b.length - a.length,
  );
  for (const key of allKeys) {
    if (!address.includes(key)) continue;
    if (METRO_FALLBACKS.has(key) && region !== key) continue;
    return CITY_COORDS[key];
  }
  for (const part of parts) {
    if (CITY_COORDS[part]) return CITY_COORDS[part];
  }
  return CITY_COORDS[region] ?? null;
}

export type RegionStats = {
  total: number;
  counts: Record<DeviceStatus, number>;
  sites: Site[];
};
