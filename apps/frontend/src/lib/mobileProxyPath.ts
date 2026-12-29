/**
 * 모바일 중계(/api/m/...)가 백엔드로 넘길 경로.
 * - 로그인은 받지 않는다. 앱도 /api/auth/login 을 써서 웹과 같은 횟수 제한을 받는다.
 * - /receiver 아래는 HMI 전용(x-api-key) 경로와 관리자 전용(로그인 토큰) 경로가 섞여 있다.
 *   HMI 전용은 막고, 웹이 쓰는 관리자 경로(명령·Fault·OTA 관리)만 넘긴다.
 */

/** /receiver 아래에서 앱이 쓸 수 있는 관리자 경로 (메서드, 경로) */
const RECEIVER_ADMIN_ROUTES: Array<[string, RegExp]> = [
  ["GET", /^receiver\/faults$/],
  ["POST", /^receiver\/commands\/create$/],
  ["POST", /^receiver\/commands\/[^/]+\/cancel$/],
  ["GET", /^receiver\/commands\/[^/]+$/], // history 포함. HMI 폴링(GET receiver/commands)은 id 가 없어 걸리지 않는다
  ["GET", /^receiver\/ota\/status$/],
  ["GET", /^receiver\/ota\/files$/],
  ["POST", /^receiver\/ota\/files$/],
  ["DELETE", /^receiver\/ota\/files\/[^/]+$/],
];

/** 막힌 경로·이상한 경로면 null */
export function mobileBackendPath(segments: string[], method = "GET"): string | null {
  if (segments.length === 0) return null;
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("/") || s.includes("\\"))) {
    return null;
  }
  const lower = segments.join("/").toLowerCase();
  if (lower === "auth/login" || lower.startsWith("auth/login/")) return null;
  if (lower === "receiver" || lower.startsWith("receiver/")) {
    const m = method.toUpperCase();
    if (!RECEIVER_ADMIN_ROUTES.some(([rm, re]) => rm === m && re.test(lower))) return null;
  }
  return `/${segments.map(encodeURIComponent).join("/")}`;
}
