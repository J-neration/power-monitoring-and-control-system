import { API_BASE, LOGIN_URL } from "./config";
import type { MaintenanceItem, ServerAlarm } from "./shared/lib/serverAlarms";
import type { DeviceSettingsSnapshot } from "./shared/lib/deviceSettingsFields";
import type { DeviceWithInstallation, Site, TelemetryReading } from "./shared/types/site";

export type Role = "ADMIN" | "CLIENT" | "SITE" | "VIEWER" | "INSPECTOR";

export type User = {
  username: string;
  role: Role;
  clientKey?: string | null;
  siteId?: string | null;
};

/** status 0 = 서버에 닿지 못함(꺼짐·네트워크·시간 초과) */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** 서버가 준 오류 코드 (예: ACTIVE_COMMAND_EXISTS) */
    readonly code?: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 15_000;

async function request<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    token?: string;
    body?: unknown;
    /** API_BASE 대신 쓸 전체 주소 (로그인) */
    url?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(options.url ?? `${API_BASE}${path}`, {
      method: options.method ?? "GET",
      headers: {
        ...options.headers,
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(res.status, data?.message ?? "요청을 처리하지 못했습니다.", data?.code);
    }
    return data as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(0, "서버에 연결할 수 없습니다.");
  } finally {
    clearTimeout(timer);
  }
}

export const login = (username: string, password: string) =>
  request<{ token: string; user: User }>("/auth/login", {
    url: LOGIN_URL,
    // 웹 로그인 경로가 쿠키 대신 토큰을 본문으로 돌려주게 한다 (백엔드에 바로 붙을 때는 무시됨)
    headers: { "X-PQMS-Client": "mobile" },
    method: "POST",
    body: { username, password },
  });

export const fetchMe = (token: string) => request<{ user: User }>("/auth/me", { token });

export const fetchSites = async (token: string): Promise<Site[]> => {
  const { sites } = await request<{ sites: (Omit<Site, "id"> & { siteId: string })[] }>("/sites", {
    token,
  });
  return sites.map(({ siteId, ...site }) => ({ ...site, id: siteId }));
};

/** 내가 별표(즐겨찾기)한 현장 id (웹과 같은 계정 기준) */
export const fetchFavoriteSites = async (token: string): Promise<string[]> => {
  const { siteIds } = await request<{ siteIds?: string[] }>("/sites/favorites", { token });
  return siteIds ?? [];
};

/** 별표 켜기 / 끄기 */
export const setFavoriteSite = (token: string, siteId: string, on: boolean) =>
  request<unknown>(`/sites/${encodeURIComponent(siteId)}/favorite`, {
    token,
    method: on ? "PUT" : "DELETE",
    ...(on ? { body: {} } : {}),
  });

export const fetchDevice = async (token: string, id: string): Promise<DeviceWithInstallation> => {
  try {
    const { device } = await request<{ device: DeviceWithInstallation }>(
      `/devices/${encodeURIComponent(id)}`,
      { token },
    );
    return device;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      throw new ApiError(404, "수신 기록이 없거나 조회 권한이 없는 장비입니다.");
    }
    throw err;
  }
};

export type AlarmList = { alarms: ServerAlarm[]; maintenance: MaintenanceItem[] };

export const fetchAlarms = (token: string) => request<AlarmList>("/alarms", { token });

/** 최근 days 일 동안의 알람. 서버가 한 번에 주는 최대 건수는 ALARM_HISTORY_LIMIT 로 제한한다. */
export const ALARM_HISTORY_LIMIT = 500;
export const fetchAlarmHistory = async (token: string, days: number): Promise<ServerAlarm[]> => {
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const { alarms } = await request<{ alarms: ServerAlarm[] }>(
    `/alarms/history?from=${from.toISOString()}&to=${to.toISOString()}&limit=${ALARM_HISTORY_LIMIT}`,
    { token },
  );
  return alarms;
};

/** 알람 확인 처리. 확인된 알람들을 돌려준다. */
export const ackAlarm = async (token: string, id: number, note: string) => {
  const { alarm } = await request<{ alarm: ServerAlarm }>(`/alarms/${id}/ack`, {
    method: "POST",
    token,
    body: { note: note.trim() || null },
  });
  return [alarm];
};

/** 여러 건 확인. 이미 확인된 건은 서버가 건너뛴다. */
export const ackAlarms = async (token: string, ids: number[], note: string) => {
  const { alarms } = await request<{ alarms: ServerAlarm[] }>("/alarms/ack-bulk", {
    method: "POST",
    token,
    body: { ids, note: note.trim() || null },
  });
  return alarms;
};

export type HistoryResolution = "raw" | "hourly" | "daily";
type RangeValues = Record<string, number | (number | null)[] | null>;

/** gap = 그 시각에 받은 기록이 없음. metricMin·metricMax 는 시간·일 요약에만 있다. */
export type HistoryPoint = TelemetryReading & {
  gap?: boolean;
  metricMin?: RangeValues;
  metricMax?: RangeValues;
};
export type History = {
  resolution: HistoryResolution;
  coverage: number | null;
  points: HistoryPoint[];
};

/** 장비 고장(Fault) 이력 한 건. 웹 lib/api.ts 의 FaultEvent 와 같은 모양 */
export type FaultEvent = {
  id: string;
  /** 0부터 모듈 번호 (M1 = 0). -1 = HMI 자체 이벤트 */
  module: number;
  desc: string;
  occurredAt: string;
  installationId: string;
  eventName?: string | null;
  /** 지금 켜져 있는 고장 */
  active?: boolean;
  /** 끝난 시각 (해제 또는 새 코드로 갱신). 없으면 진행 중 */
  resolvedAt?: string | null;
  endReason?: "cleared" | "updated" | null;
  acknowledgedAt?: string | null;
  /** event: 1회성 기록 (HMI 재시작 H…, 모듈 상태 S…). 없으면 고장 */
  kind?: "event";
};

/** 고장 이력 최근 50건 (웹 장비 상세 Fault 탭과 같다). 관리자·영업 열람·출고검사만 */
export const fetchFaults = async (token: string, id: string): Promise<FaultEvent[]> => {
  const { faults } = await request<{ faults?: FaultEvent[] }>(
    `/devices/${encodeURIComponent(id)}/faults?limit=50`,
    { token },
  );
  return faults ?? [];
};

/** 고장 확인(Acknowledge). 그 모듈의 켜진 고장을 확인 처리한다. 관리자만 */
export const ackFaults = (token: string, id: string, module: number) =>
  request<unknown>(`/devices/${encodeURIComponent(id)}/faults/ack`, {
    method: "POST",
    token,
    body: { module },
  });

/** start 가 비어 있으면 최근 기간 */
export const fetchHistory = (token: string, id: string, range: { period: string; start: string }) =>
  request<History>(
    `/devices/${encodeURIComponent(id)}/history?period=${range.period}&start=${range.start}`,
    { token },
  );

type Phases = { a: number | null; b: number | null; c: number | null };
export type HarmonicHistory = {
  order: number;
  orders: number[];
  resolution: HistoryResolution;
  points: { recordedAt: string; uncomp: Phases; comp: Phases; volt?: Phases }[];
};

export const fetchHarmonicHistory = (
  token: string,
  id: string,
  query: { period: string; start: string; agg: string; order: number },
) =>
  request<HarmonicHistory>(
    `/devices/${encodeURIComponent(id)}/harmonics/history?period=${query.period}&start=${query.start}&aggregation=${query.agg}&order=${query.order}`,
    { token },
  );

type RawPhases = { a: number[]; b: number[]; c: number[] };
/** 값은 정수 그대로: 전류 0.01 A, 전압 0.1 V. 순서는 orders 와 같다. */
export type HarmonicRecord = {
  recordedAt: string;
  orders: number[];
  uncomp: RawPhases;
  comp: RawPhases;
  /** 전압을 보내지 않는 펌웨어면 null */
  volt?: (RawPhases & { recordedAt: string }) | null;
};

/** 가장 최근에 받은 차수별 고조파. 장비는 1시간마다 보낸다. */
export const fetchHarmonics = (token: string, id: string) =>
  request<{ latest: HarmonicRecord | null }>(
    `/devices/${encodeURIComponent(id)}/harmonics?hours=1`,
    { token },
  );

/* ── 원격 연결·제어 (관리자) ───────────────────────────────────────── */

/** 원격 연결 창이 열려 있으면 닫히는 시각(ISO), 아니면 null */
export const fetchRemoteWindow = async (token: string, id: string): Promise<string | null> => {
  const { until } = await request<{ until: string | null }>(
    `/devices/${encodeURIComponent(id)}/viewing/status`,
    { token },
  );
  return until ?? null;
};

/** 원격 연결 열기·연장 (서버에서 15분). 닫히는 시각을 돌려준다 */
export const openRemoteWindow = async (token: string, id: string): Promise<string | null> => {
  const { until } = await request<{ until: string | null }>(
    `/devices/${encodeURIComponent(id)}/viewing/start`,
    { token, method: "POST" },
  );
  return until ?? null;
};

export const closeRemoteWindow = (token: string, id: string) =>
  request<unknown>(`/devices/${encodeURIComponent(id)}/viewing/stop`, { token, method: "POST" });

/** pending: HMI가 아직 안 가져감 · sent: HMI가 가져가 실행 중 · 나머지는 끝난 상태 */
export type CommandStatus = "pending" | "sent" | "acked" | "failed" | "expired" | "cancelled";

export type DeviceCommand = {
  id: string;
  module: number | null;
  power: string;
  status: CommandStatus;
  ackMessage?: string | null;
  /** setBasic·setLte 등으로 보낸 값. 비밀번호는 서버가 빼고 준다 */
  fields?: Record<string, unknown> | null;
  createdAt?: string | null;
  expiresAt?: string | null;
};

export type CommandPower =
  | "on"
  | "off"
  | "refresh"
  | "refreshSettings"
  | "setBasic"
  | "setLte"
  | "setPassword"
  | "refreshHarmonicSettings"
  | "setHarmonic"
  | "ota";

export const createCommand = async (
  token: string,
  body: {
    installationId: string;
    module: number;
    power: CommandPower;
    fields?: Record<string, number | string>;
    moduleType?: string;
    /** setHarmonic: 고조파 설정 비밀번호 (서버가 확인) */
    password?: string;
  },
): Promise<DeviceCommand> => {
  const { command } = await request<{ command: DeviceCommand }>("/receiver/commands/create", {
    token,
    method: "POST",
    body,
  });
  return command;
};

export const fetchCommand = async (token: string, id: string): Promise<DeviceCommand> => {
  const { command } = await request<{ command: DeviceCommand }>(
    `/receiver/commands/${encodeURIComponent(id)}`,
    { token },
  );
  return command;
};

export const cancelCommand = (token: string, id: string) =>
  request<unknown>(`/receiver/commands/${encodeURIComponent(id)}/cancel`, {
    token,
    method: "POST",
  });

/** 이 장비에서 가장 최근에 보낸 power 명령 (없으면 null) */
export const fetchLastCommand = async (
  token: string,
  installationId: string,
  power: CommandPower,
): Promise<DeviceCommand | null> => {
  const qs = `installationId=${encodeURIComponent(installationId)}&power=${power}&limit=1`;
  const { commands } = await request<{ commands?: DeviceCommand[] }>(
    `/receiver/commands/history?${qs}`,
    { token },
  );
  return commands?.[0] ?? null;
};

/** 펌웨어 업데이트 진행 상태 (서버 otaStatusService.busy) */
export type OtaBusy = { busy: false } | { busy: true; state: string; since: string };

/** HMI가 올린 설정 스냅샷 (없으면 null) + 펌웨어 업데이트 진행 여부 */
export const fetchSettings = async (
  token: string,
  id: string,
): Promise<{ snapshot: DeviceSettingsSnapshot | null; ota: OtaBusy }> => {
  const { settings, otaBusy } = await request<{
    settings: DeviceSettingsSnapshot | null;
    otaBusy?: OtaBusy;
  }>(`/devices/${encodeURIComponent(id)}/settings`, { token });
  return {
    snapshot: settings && Array.isArray(settings.basic) ? settings : null,
    ota: otaBusy?.busy ? otaBusy : { busy: false },
  };
};

/* ── 펌웨어(OTA) ─────────────────────────────────────────────── */

/** 서버에 올린 OTA 패키지 (GET /receiver/ota/files) */
export type OtaFile = {
  id: string;
  name: string;
  size: number;
  /** "code" | "asset" | null(일반 파일) */
  kind?: string | null;
  version: string | null;
  productId: number | null;
  assetVersion: number | null;
  uploadedBy?: string | null;
  createdAt: string;
};

/** HMI 가 보낸 진행/결과 보고 */
export type OtaEvent = {
  id: string;
  commandId: string | null;
  state: string;
  percent: number | null;
  fw: string | null;
  target: string | null;
  /** 화면을 바꾸는 OTA 의 단계: backup | screen | code */
  stage?: string | null;
  error: string | null;
  createdAt: string;
};

/** 서버의 OTA 명령 */
export type OtaCommand = {
  id: string;
  status: string;
  requestedBy: string | null;
  createdAt: string;
  sentAt: string | null;
  ackedAt: string | null;
  ackMessage: string | null;
  expiresAt?: string | null;
  retryCount: number;
  maxRedeliveries?: number;
  version: string | null;
  assetVersion: number | null;
  withScreen: boolean;
};

export type OtaStatus = {
  device: {
    fwVersion: string | null;
    otaCapable: boolean | null;
    otaState: string | null;
    assetVersion?: number | null;
    assetOta?: boolean | null;
  } | null;
  events: OtaEvent[];
  commands?: OtaCommand[];
};

export const fetchOtaStatus = (token: string, installationId: string) =>
  request<OtaStatus>(`/receiver/ota/status?installationId=${encodeURIComponent(installationId)}`, { token });

export const fetchOtaFiles = async (token: string): Promise<OtaFile[]> =>
  (await request<{ files?: OtaFile[] }>("/receiver/ota/files", { token })).files ?? [];

export const deleteOtaFile = (token: string, id: string) =>
  request<unknown>(`/receiver/ota/files/${encodeURIComponent(id)}`, { token, method: "DELETE" });

/** 이 폰의 푸시 알림 설정 (계정 기준). admin: 지금은 관리자 폰에만 보낸다 */
export type PushPrefs = { alarms: boolean; settings: boolean; admin: boolean };

export const registerPushToken = (
  token: string,
  body: { token: string; platform: "android" | "ios"; alarms?: boolean; settings?: boolean },
) => request<PushPrefs>("/push/token", { token, method: "PUT", body });

export const fetchPushPrefs = (token: string, pushToken: string) =>
  request<PushPrefs>(`/push/token?token=${encodeURIComponent(pushToken)}`, { token });

export const deletePushToken = (token: string, pushToken: string) =>
  request<unknown>(`/push/token?token=${encodeURIComponent(pushToken)}`, { token, method: "DELETE" });
