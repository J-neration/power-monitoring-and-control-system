import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Device, DeviceWithInstallation, Site, TelemetryReading } from "../types/site";
import type { TimedReading } from "./opsSavings";
import type {
  ClientOptionFromApi,
  RoleOptionFromApi,
  SiteListFromApi,
} from "../types/admin";
import {
  DEFAULT_CLIENT_OPTIONS,
  DEFAULT_ROLE_OPTIONS,
  withRegistryDefaults,
} from "../data/registryDefaults";

export type FaultEvent = {
  id: string;
  /** 0부터 모듈 번호 (M1 = 0). -1 = HMI 자체 이벤트 */
  module: number;
  desc: string;
  occurredAt: string;
  installationId: string;
  /** ModuleFaultState 병합 행 — HMI eventName (예: Over Temperature) */
  eventName?: string | null;
  /** 현재 활성(빨강) 여부 — RAISE 상태 + 미확인 + 자동해제 시간 미경과 */
  active?: boolean;
  /** 이 건이 끝난 시각 — 해제 또는 갱신 (없으면 진행 중) */
  resolvedAt?: string | null;
  /** 끝난 이유 — cleared: HMI 해제, updated: 풀리지 않은 채 새 코드로 갱신 */
  endReason?: "cleared" | "updated" | null;
  /** 사용자 Acknowledge 시각 */
  acknowledgedAt?: string | null;
  /** event: 1회성 기록 (HMI 재시작 H…, 모듈 상태 변화 S…). 없으면 고장 */
  kind?: "event";
};

const apiBase = (() => {
  const raw =
    process.env.API_BASE_INTERNAL ??
    process.env.NEXT_PUBLIC_API_BASE ??
    "http://127.0.0.1:4000";
  try {
    const url = new URL(raw);
    // Node undici on Windows often fails localhost → ::1 while the API
    // listens on IPv4. Pin loopback to v4 for server-side fetches.
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    return url.origin;
  } catch {
    return raw;
  }
})();

/** 서버 컴포넌트 전용: pmcs_token 쿠키를 Authorization 헤더로 포워딩 */
const authHeaders = (): Record<string, string> => {
  try {
    const token = cookies().get("pmcs_token")?.value;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    // 클라이언트 컴포넌트나 쿠키 없는 환경에서는 빈 객체 반환
    return {};
  }
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/**
 * Backend restarts and socket resets can fail before headers ("fetch failed")
 * or mid-body ("TypeError: terminated" / ECONNRESET). The body is buffered
 * here so both cases are retried once; callers' .json() can't retry.
 * Only used for idempotent GETs.
 */
const requestApi = async (
  path: string,
  init?: RequestInit,
): Promise<Response | null> => {
  const url = `${apiBase}${path}`;
  const options: RequestInit = {
    cache: "no-store",
    ...init,
    headers: { ...authHeaders(), ...(init?.headers as Record<string, string> | undefined) },
  };
  const attempt = async () => {
    const res = await fetch(url, options);
    const body = NULL_BODY_STATUSES.has(res.status) ? null : await res.arrayBuffer();
    return new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
  try {
    return await attempt();
  } catch {
    await wait(350);
    try {
      return await attempt();
    } catch (err) {
      console.error(`[api] fetch failed ${path}`, err);
      return null;
    }
  }
};

export const fetchDevicesRaw = async (): Promise<DeviceWithInstallation[]> => {
  const response = await requestApi("/devices");
  if (!response || response.status === 401) return [];
  if (!response.ok) throw new Error("Failed to fetch devices");
  const data = (await response.json()) as { devices: DeviceWithInstallation[] };
  return data.devices;
};

export const fetchSites = async (): Promise<Site[]> => {
  const response = await requestApi("/sites");
  if (!response || response.status === 401) return [];
  if (!response.ok) throw new Error("Failed to fetch sites");
  const data = (await response.json()) as {
    sites: Array<{
      siteId: string;
      name: string;
      client: string;
      region: string;
      address: string;
      inspection?: boolean;
      installations: Array<{
        id: string;
        label: string;
        device: (Device & { status: string }) | null;
      }>;
    }>;
  };
  return (data.sites ?? []).map((s) => ({
    id: s.siteId,
    name: s.name,
    client: s.client,
    region: s.region,
    address: s.address,
    inspection: s.inspection === true,
    installations: s.installations.map((inst) => ({
      id: inst.id,
      label: inst.label,
      device: inst.device ?? null,
    })),
  }));
};

export const fetchReadings = async (
  installationId: string,
  hours = 24
): Promise<TelemetryReading[]> => {
  const response = await requestApi(
    `/devices/${encodeURIComponent(installationId)}/readings?hours=${hours}`,
  );
  if (!response?.ok) return [];
  const data = (await response.json()) as { readings: TelemetryReading[] };
  return data.readings ?? [];
};

/** 절감 카드용 최근 30일 시간 평균. 실패하면 연간 숫자는 집계 중으로 둔다. */
export const fetchOpsSamples = async (installationId: string): Promise<TimedReading[]> => {
  const response = await requestApi(
    `/devices/${encodeURIComponent(installationId)}/ops-samples`,
  );
  if (!response?.ok) return [];
  const data = (await response.json()) as { samples?: TimedReading[] };
  return data.samples ?? [];
};

export const fetchDevice = async (installationId: string) => {
  const response = await requestApi(
    `/devices/${encodeURIComponent(installationId)}`,
  );
  if (!response) {
    throw new Error(`Failed to fetch device (network) id=${installationId}`);
  }
  if (response.status === 404) return null;
  if (response.status === 401) {
    redirect(
      `/api/auth/session-expired?from=${encodeURIComponent(`/devices/${installationId}`)}`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch device (HTTP ${response.status}) id=${installationId}`,
    );
  }
  const data = (await response.json()) as { device: DeviceWithInstallation };
  return data.device ?? null;
};

/** GET /devices/:id/faults — Admin 전용, installationId로 fault 이력 조회 (lte-{iccid} 자동 설치와 합침) */
export const fetchFaults = async (
  installationId: string,
  limit = 50
): Promise<FaultEvent[]> => {
  const response = await requestApi(
    `/devices/${encodeURIComponent(installationId)}/faults?limit=${limit}`,
  );
  if (!response?.ok) return [];
  const data = (await response.json()) as { faults: FaultEvent[] };
  return data.faults ?? [];
};

/** GET /sites — ADMIN 응답에 installations[].iccid 포함 */
export const fetchSitesListFromApi = async (): Promise<SiteListFromApi[]> => {
  const response = await requestApi("/sites");
  if (!response || response.status === 401) return [];
  if (!response.ok) throw new Error("Failed to fetch sites");
  const data = (await response.json()) as { sites: SiteListFromApi[] };
  return data.sites ?? [];
};

export const fetchClientOptionsFromApi = async (
  includeInactive = true,
): Promise<ClientOptionFromApi[]> => {
  const q = includeInactive ? "?includeInactive=1" : "";
  try {
    const response = await requestApi(`/admin/registry/clients${q}`);
    if (response?.ok) {
      const data = (await response.json()) as {
        clients?: ClientOptionFromApi[];
      };
      return withRegistryDefaults(
        data.clients ?? [],
        DEFAULT_CLIENT_OPTIONS,
      );
    }
  } catch {
    /* use fallback below */
  }
  return DEFAULT_CLIENT_OPTIONS;
};

export const fetchRoleOptionsFromApi = async (): Promise<RoleOptionFromApi[]> => {
  try {
    const response = await requestApi("/admin/registry/roles");
    if (response?.ok) {
      const data = (await response.json()) as { roles?: RoleOptionFromApi[] };
      return withRegistryDefaults(data.roles ?? [], DEFAULT_ROLE_OPTIONS);
    }
  } catch {
    /* use fallback below */
  }
  return DEFAULT_ROLE_OPTIONS;
};
