import type { DeviceStatus, Site } from "../types/site";
import { isDeviceCommLost } from "./commStatus";

export const STATUS_PRIORITY: Record<DeviceStatus, number> = {
  fault: 4,
  offline: 3,
  start: 2,
  standby: 2,
  running: 1,
};

export const STATUS_LABEL: Record<DeviceStatus, string> = {
  running: "가동",
  standby: "대기",
  start: "기동",
  fault: "이상",
  offline: "오프라인",
};

/** 한글 가나다 + 숫자 인식 (1, 2, 10 순). 목록 위치는 상태와 무관하게 고정. */
const KO_NUMERIC = new Intl.Collator("ko", {
  numeric: true,
  sensitivity: "base",
});

export function compareKoNumeric(a: string, b: string): number {
  return KO_NUMERIC.compare(a, b);
}

export function deriveSiteStatus(site: Site): DeviceStatus {
  let worst: DeviceStatus = "running";
  for (const inst of site.installations) {
    const s = inst.device?.status ?? "offline";
    if (STATUS_PRIORITY[s] > STATUS_PRIORITY[worst]) worst = s;
  }
  return worst;
}

export function sortSitesByName(sites: Site[]): Site[] {
  return [...sites].sort((a, b) => compareKoNumeric(a.name, b.name));
}

export function sortByLabel<T extends { label: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => compareKoNumeric(a.label, b.label));
}

/** 관제 자동 순회용: 이상 현장부터 방문. 목록 UI에는 쓰지 않음. */
export function sortSitesByPriority(sites: Site[]): Site[] {
  return [...sites].sort((a, b) => {
    const diff =
      STATUS_PRIORITY[deriveSiteStatus(b)] -
      STATUS_PRIORITY[deriveSiteStatus(a)];
    if (diff !== 0) return diff;
    return compareKoNumeric(a.name, b.name);
  });
}

export type StatusFilter = "all" | "standby" | "fault" | "offline" | "comm_lost";

function isStandbyStatus(status: DeviceStatus): boolean {
  return status === "standby" || status === "start";
}

/** 설치지점이 하나라도 있는 현장. 없는 현장은 지도·관제 순환에서 빼고, 목록에는 "설치지점 없음"으로 보인다. */
export function siteHasInstallations(site: Site): boolean {
  return site.installations.length > 0;
}

/**
 * 대시보드에 처음 열 현장: 출고검사가 아니고 설치지점이 있는 현장 중 목록과 같은 이름순 첫 번째.
 * 없으면 설치지점 있는 현장(출고검사 포함), 그것도 없으면 이름순 첫 현장.
 */
export function pickInitialSite(sites: Site[]): Site | undefined {
  const sorted = sortSitesByName(sites);
  return (
    sorted.find((s) => !s.inspection && siteHasInstallations(s)) ??
    sorted.find(siteHasInstallations) ??
    sorted[0]
  );
}

export function siteMatchesFilter(
  site: Site,
  filter: StatusFilter,
): boolean {
  // 전체 보기에서는 설치지점이 없는 현장도 목록에 보인다 ("설치지점이 없습니다")
  if (filter === "all") return true;
  for (const inst of site.installations) {
    const s = inst.device?.status ?? "offline";
    if (filter === "standby" && isStandbyStatus(s)) return true;
    if (filter === "fault" && s === "fault") return true;
    if (filter === "offline" && s === "offline") return true;
    if (filter === "comm_lost" && isDeviceCommLost(inst.device)) return true;
  }
  return false;
}

export function installationMatchesFilter(
  status: DeviceStatus,
  filter: StatusFilter,
  commLost = false,
): boolean {
  if (filter === "all") return true;
  if (filter === "standby") return isStandbyStatus(status);
  if (filter === "fault") return status === "fault";
  if (filter === "offline") return status === "offline";
  if (filter === "comm_lost") return commLost;
  return true;
}

export function siteHasCommLost(site: Site): boolean {
  return site.installations.some((inst) => isDeviceCommLost(inst.device));
}
