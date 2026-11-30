import { useEffect, useRef } from "react";

/** 서버가 명령을 만료 처리한 뒤 화면이 알아차리기까지의 여유 */
const EXPIRY_GRACE_MS = 30_000;

/** 명령 생성 응답의 expiresAt 이 없을 때 쓰는 기본 유효시간 (COMMAND_TTL_SECONDS 900 s) */
const DEFAULT_TTL_MS = 15 * 60_000;

/** 명령 만료를 화면에서 판단할 시각(ms). expiresAt 이 없거나 이상하면 지금 + 15분 */
export function commandDeadlineMs(expiresAt: string | null | undefined, now = Date.now()): number {
  const t = expiresAt ? new Date(expiresAt).getTime() : NaN;
  return (Number.isFinite(t) ? t : now + DEFAULT_TTL_MS) + EXPIRY_GRACE_MS;
}

/** 유효시간 문구: "35분" */
export function commandTtlText(createdAt: string | null | undefined, expiresAt: string | null | undefined): string {
  const ms =
    createdAt && expiresAt ? new Date(expiresAt).getTime() - new Date(createdAt).getTime() : NaN;
  return `${Math.round((Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TTL_MS) / 60_000)}분`;
}

/**
 * 명령 ACK 를 기다리는 동안, 서버 만료 시각이 지나면 onExpire 를 부른다.
 * 서버는 만료를 실시간으로 알려 주지 않으므로(ACK 만 command_acked 로 온다),
 * 이것이 없으면 "대기 중"이 영원히 남는다.
 */
export function useCommandExpiry(
  commandId: string | null,
  deadlineMs: number | null,
  onExpire: () => void,
): void {
  // onExpire 는 매 렌더 새로 만들어져도 같은 명령이면 타이머를 다시 걸지 않는다 (최신 함수만 부른다)
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  useEffect(() => {
    if (!commandId || deadlineMs === null) return;
    const timer = window.setTimeout(
      () => onExpireRef.current(),
      Math.max(0, deadlineMs - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [commandId, deadlineMs]);
}
