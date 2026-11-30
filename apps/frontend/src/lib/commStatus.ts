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
 * 한 번이라도 받은 뒤 끊김 기준을 넘기면 true.
 * 설치만 하고 미수신(`lastSeenAt` null)은 통신 끊김이 아니라 수신 없음.
 * `postPeriodMin` 은 장비가 보고한 전송 주기(분). 없으면 10분 주기 기준(30분).
 */
export function isCommLost(
  lastSeenAt?: string | Date | null,
  now = Date.now(),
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
  now = Date.now(),
): boolean {
  return isCommLost(device?.lastSeenAt, now, device?.postPeriodMin);
}
