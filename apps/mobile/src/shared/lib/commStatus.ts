/** HMI 텔레메트리 기본 주기. 전송 주기(lte.postPeriodMin)를 보고하지 않은 장비는 이 주기로 본다 */
export const TELEMETRY_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 통신 끊김 기준 = 전송 주기 × 2 + 10분.
 * HMI 는 POST 가 실패하면(바로 2번 시도) 다음 주기까지 기다린다. 그래서 한 번 실패하면 주기 × 2 동안
 * 비는데, 이건 봐주고 두 번 연속 실패하면 끊김으로 본다. 10분은 POST 가 늦게 나가는 경우(모뎀 재연결 등)의 여유.
 */
export const COMM_LOST_PERIODS = 2;
export const COMM_LOST_MARGIN_MS = 10 * 60 * 1000;

/** 기본 주기(10분) 장비의 통신 끊김 기준: 30분. 모듈 상태(대기/오프라인 등)는 덮어쓰지 않음 */
export const COMM_LOST_AFTER_MS = COMM_LOST_PERIODS * TELEMETRY_INTERVAL_MS + COMM_LOST_MARGIN_MS;

/**
 * 장비가 보고한 전송 주기(분)에 맞춘 통신 끊김 기준(ms) = 주기 × 2 + 10분.
 * 10분 → 30분, 30분 → 70분, 60분 → 130분. 보고 전이거나 10/30/60 이 아니면 10분 주기로 본다.
 */
export function commLostAfterMs(postPeriodMin?: number | null): number {
  const period =
    postPeriodMin === 10 || postPeriodMin === 30 || postPeriodMin === 60
      ? postPeriodMin * 60_000
      : TELEMETRY_INTERVAL_MS;
  return COMM_LOST_PERIODS * period + COMM_LOST_MARGIN_MS;
}

/**
 * 화면 데이터 시각(데이터 시계).
 * 페이지가 서버에서 데이터를 받은 시각(`at`, 서버 시계)과, 그 데이터가 브라우저에 도착한 시각(`receivedAt`)을 둔다.
 * 통신 끊김은 "지금"이 아니라 "데이터를 받은 시각" 기준으로 판정한다.
 * 탭을 오래 숨겨 두면 새로고침이 멈추는데, 돌아왔을 때 옛 데이터를 지금 시계와 비교하면 전부 끊김으로 보이기 때문이다.
 * 데이터 시계가 없는 화면(설정하지 않은 페이지, 서버 렌더)은 지금 시각을 쓴다.
 */
type DataClock = { at: number; receivedAt: number; owner: object };
let dataClock: DataClock | null = null;

/** 페이지 데이터 시각을 정한다. 같은 시각이면 아무것도 하지 않는다 */
export function setDataClock(at: number, owner: object): void {
  if (typeof window === "undefined") return;
  if (dataClock && dataClock.at === at && dataClock.owner === owner) return;
  dataClock = { at, receivedAt: Date.now(), owner };
}

/** 페이지를 떠날 때. 다른 페이지가 이미 새로 정했으면 건드리지 않는다 */
export function clearDataClock(owner: object): void {
  if (dataClock?.owner === owner) dataClock = null;
}

/** 통신 끊김 판정에 쓰는 기준 시각: 화면 데이터를 받은 시각, 없으면 지금 */
export function commNow(): number {
  if (typeof window !== "undefined" && dataClock) return dataClock.at;
  return Date.now();
}

/** 화면 데이터가 브라우저에 도착한 뒤 지난 시간(ms). 데이터 시계가 없으면 null */
export function dataAgeMs(): number | null {
  if (!dataClock) return null;
  return Math.max(0, Date.now() - dataClock.receivedAt);
}

/**
 * 한 번이라도 받은 뒤 끊김 기준을 넘기면 true.
 * 설치만 하고 미수신(`lastSeenAt` null)은 통신 끊김이 아니라 수신 없음.
 * `postPeriodMin` 은 장비가 보고한 전송 주기(분). 없으면 10분 주기 기준(30분).
 */
export function isCommLost(
  lastSeenAt?: string | Date | null,
  now = commNow(),
  postPeriodMin?: number | null,
): boolean {
  if (lastSeenAt == null || lastSeenAt === "") return false;
  const t =
    typeof lastSeenAt === "string"
      ? Date.parse(lastSeenAt)
      : lastSeenAt.getTime();
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  if (age < 0) return false;
  return age >= commLostAfterMs(postPeriodMin);
}

/** 장비 객체(lastSeenAt + postPeriodMin)로 통신 끊김 판정 */
export function isDeviceCommLost(
  device?: { lastSeenAt?: string | Date | null; postPeriodMin?: number | null } | null,
  now = commNow(),
): boolean {
  return isCommLost(device?.lastSeenAt, now, device?.postPeriodMin);
}
