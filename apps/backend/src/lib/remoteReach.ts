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
 * 최근 수신 시각들(순서 무관)에서 실제 전송 주기(분, 10/30/60).
 * 이웃 간격의 중앙값을 가장 가까운 주기로 맞춘다: 15분 이하 10, 45분 이하 30, 그 위 60.
 * 간격이 3개 미만이면 판단하지 않는다(null).
 */
export function observedPostPeriodMin(times: Date[]): number | null {
  const ms = times.map((t) => t.getTime()).sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let i = 1; i < ms.length; i += 1) {
    const d = ms[i] - ms[i - 1];
    if (d > 0) diffs.push(d);
  }
  if (diffs.length < 3) return null;
  diffs.sort((a, b) => a - b);
  const medianMin = diffs[Math.floor(diffs.length / 2)] / 60_000;
  if (medianMin <= 15) return 10;
  if (medianMin <= 45) return 30;
  return 60;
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
