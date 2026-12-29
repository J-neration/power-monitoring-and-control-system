/**
 * 모바일 중계(/api/m/...)가 백엔드로 넘길 경로.
 * - 로그인은 받지 않는다. 앱도 /api/auth/login 을 써서 웹과 같은 횟수 제한을 받는다.
 * - HMI 전용 /receiver 는 HMI 키로 보호되는 경로라 중계하지 않는다.
 */
const BLOCKED_PREFIXES = ["auth/login", "receiver"];

/** 막힌 경로·이상한 경로면 null */
export function mobileBackendPath(segments: string[]): string | null {
  if (segments.length === 0) return null;
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("/") || s.includes("\\"))) {
    return null;
  }
  const joined = segments.join("/");
  const lower = joined.toLowerCase();
  if (BLOCKED_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}/`))) return null;
  return `/${segments.map(encodeURIComponent).join("/")}`;
}

