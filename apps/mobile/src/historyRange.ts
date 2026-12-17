export type Period = "day" | "week" | "month" | "year";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

const RECENT_LABEL: Record<Period, string> = {
  day: "최근 24시간",
  week: "최근 7일",
  month: "최근 30일",
  year: "최근 1년",
};

/** 이보다 앞선 기록은 없다 (웹 연도 선택의 최솟값) */
const FIRST_YEAR = 2020;

const dayLabel = (date: Date) => `${date.getUTCMonth() + 1}. ${date.getUTCDate()}.`;

/**
 * 조회 구간. back 0 = 최근, 1 = 이번 날·주·월·연(달력 기준, 한국 시각), 2 = 그 앞, …
 * start 는 서버 /history 의 start 값이고, 최근이면 비운다.
 */
export function historyRange(period: Period, back: number, now = Date.now()) {
  if (back === 0) return { start: "", label: RECENT_LABEL[period], isFirst: false };

  const n = back - 1;
  const today = new Date(now + KST_OFFSET_MS);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const d = today.getUTCDate();

  /** 올해가 아닐 때만 연도를 붙인다 (좁은 화면에서 잘리지 않게) */
  const dateLabel = (date: Date) =>
    date.getUTCFullYear() === y ? dayLabel(date) : `${date.getUTCFullYear()}. ${dayLabel(date)}`;

  let from: Date;
  let start: string;
  let label: string;
  if (period === "day") {
    from = new Date(Date.UTC(y, m, d - n));
    start = from.toISOString().slice(0, 10);
    label = n === 0 ? "오늘" : n === 1 ? "어제" : dateLabel(from);
  } else if (period === "week") {
    const sinceMonday = (today.getUTCDay() + 6) % 7;
    from = new Date(Date.UTC(y, m, d - sinceMonday - 7 * n));
    start = from.toISOString().slice(0, 10);
    const last = new Date(from.getTime() + 6 * DAY_MS);
    label = `${dateLabel(from)} – ${dayLabel(last)}`;
  } else if (period === "month") {
    from = new Date(Date.UTC(y, m - n, 1));
    start = from.toISOString().slice(0, 7);
    label = `${from.getUTCFullYear()}년 ${from.getUTCMonth() + 1}월`;
  } else {
    from = new Date(Date.UTC(y - n, 0, 1));
    start = String(y - n);
    label = `${y - n}년`;
  }
  return { start, label, isFirst: from.getTime() <= Date.UTC(FIRST_YEAR, 0, 1) };
}
