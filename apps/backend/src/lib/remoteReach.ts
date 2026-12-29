import { prisma } from "./prisma.js";

/**
 * 원격 명령이 HMI 에 닿기까지 걸리는 시간 (HMI 저장소 docs/LTE_HARMONIC_DATA_PLAN.md 와 함께 볼 것).
 *
 * HMI 는 텔레메트리 POST 응답의 adminSessionActive 를 보고서야 명령 폴링(1분 간격)을 시작한다.
 * 텔레메트리 전송 주기는 HMI 가 설정 스냅샷 lte.postPeriodMin 으로 보고한다 (10/30/60분, 2.5.2+).
 * 보고가 없거나 예전 값일 수 있어 실제 수신 간격과 비교해 긴 쪽을 쓴다 (devicePostPeriodMin).
 * 그래서 명령 유효시간과 원격 연결 창은 "전송 주기 + 여유" 보다 짧으면 안 된다.
 * 그렇지 않으면 60분 주기 장비에서는 HMI 가 명령을 보기 전에 만료된다.
 */
export const DEFAULT_POST_PERIOD_MIN = 10;

/** 텔레메트리가 늦게 나가는 경우(LTE 재연결 등)와 첫 폴링까지의 여유 */
export const REMOTE_REACH_MARGIN_MIN = 5;

/** 저장된 InstallationDeviceSettings.lte(Json) 에서 전송 주기(분). 없거나 10/30/60 이 아니면 null */
export function postPeriodMinFromLte(lte: unknown): number | null {
  const v =
    lte && typeof lte === "object" && !Array.isArray(lte)
      ? (lte as Record<string, unknown>).postPeriodMin
      : undefined;
  return v === 10 || v === 30 || v === 60 ? v : null;
}

/** 실제 수신 간격을 볼 때 읽는 최근 텔레메트리 수 (간격 5개) */
const OBSERVED_SAMPLE_COUNT = 6;

/**
 * 이보다 긴 간격은 전송 주기가 아니라 장비가 꺼져 있던(통신이 끊겼던) 시간으로 보고 뺀다.
 * 가장 긴 주기 60분 + LTE 재연결 등으로 늦는 여유 15분.
 * 빼지 않으면 오랜만에 켠 10분 장비가 60분 장비로 보여 원격 연결 창·명령이 65분으로 잡힌다.
 */
export const OUTAGE_GAP_MIN = 75;

const snapPeriodMin = (ms: number): number => {
  const min = ms / 60_000;
  if (min <= 15) return 10;
  if (min <= 45) return 30;
  return 60;
};

/**
 * 최근 수신 시각들(순서 무관)에서 실제 전송 주기(분, 10/30/60).
 * OUTAGE_GAP_MIN 보다 긴 간격(꺼져 있던 시간)은 먼저 뺀다.
 * max(이웃 간격의 중앙값, 가장 최근 간격)을 가장 가까운 주기로 맞춘다: 15분 이하 10, 45분 이하 30, 그 위 60.
 * 최근 간격을 함께 보는 이유: HMI 에서 10→30분으로 바꾼 직후에는 중앙값이 아직 10분이다.
 * 최근 간격이 짧으면(갱신 명령으로 추가 보고) 중앙값이 받쳐 준다.
 * 간격이 하나도 없으면 null, 3개 미만이면 최근 간격만 본다.
 */
export function observedPostPeriodMin(times: Date[]): number | null {
  const ms = times.map((t) => t.getTime()).sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let i = 1; i < ms.length; i += 1) {
    const d = ms[i] - ms[i - 1];
    if (d > 0 && d <= OUTAGE_GAP_MIN * 60_000) diffs.push(d);
  }
  if (diffs.length === 0) return null;
  const latest = diffs[diffs.length - 1];
  if (diffs.length < 3) return snapPeriodMin(latest);
  const sorted = [...diffs].sort((a, b) => a - b);
  return snapPeriodMin(Math.max(sorted[Math.floor(sorted.length / 2)], latest));
}

/**
 * 명령·원격 연결 창에 쓸 전송 주기(분) = HMI 보고값과 실제 수신 간격 중 긴 쪽.
 *
 * 펌웨어 2.5.1 이하는 lte.postPeriodMin 을 보내지 않고, HMI 화면에서 주기를 바꾸면
 * 다음 설정 보고까지 저장값이 예전 그대로다. 보고값만 믿으면 30분 장비를 10분으로 보고
 * 창·명령이 15분에 끝나, 설정을 다시 받아 오는 명령조차 닿지 않는다.
 * 길게 잡는 쪽의 실수는 창이 조금 더 열려 있는 것뿐이라(2.5.2 는 조회 후 15분으로 줄인다) 긴 쪽을 쓴다.
 */
export async function devicePostPeriodMin(installationId: string): Promise<number> {
  if (!installationId) return DEFAULT_POST_PERIOD_MIN;
  const [row, recent] = await Promise.all([
    prisma.installationDeviceSettings.findUnique({
      where: { installationId },
      select: { lte: true },
    }),
    prisma.telemetryRecord.findMany({
      where: { installationId },
      orderBy: { recordedAt: "desc" },
      take: OBSERVED_SAMPLE_COUNT,
      select: { recordedAt: true, receivedAt: true },
    }),
  ]);
  const reported = postPeriodMinFromLte(row?.lte) ?? DEFAULT_POST_PERIOD_MIN;
  // 서버 시각(receivedAt) 우선: HMI 시계가 틀려도 간격은 맞다
  const observed = observedPostPeriodMin(recent.map((r) => r.receivedAt ?? r.recordedAt));
  return Math.max(reported, observed ?? DEFAULT_POST_PERIOD_MIN);
}

/** 이 주기의 장비에 명령이 닿는 데 필요한 최소 시간(ms) */
export const remoteReachMs = (periodMin: number): number =>
  (periodMin + REMOTE_REACH_MARGIN_MIN) * 60_000;
