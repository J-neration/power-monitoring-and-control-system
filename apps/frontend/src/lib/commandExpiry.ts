import { useEffect, useRef } from "react";

/** 서버가 명령을 만료 처리한 뒤 화면이 알아차리기까지의 여유 */
const EXPIRY_GRACE_MS = 30_000;

/** 명령 생성 응답의 expiresAt 이 없을 때 쓰는 기본 유효시간 (COMMAND_TTL_SECONDS 900 s) */
const DEFAULT_TTL_MS = 15 * 60_000;

/** 대기 중 명령 상태를 직접 확인하는 간격 */
export const COMMAND_CHECK_MS = 30_000;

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

/** 끝난 명령 상태 */
export type SettledStatus = "acked" | "failed" | "expired" | "cancelled";

const SETTLED = new Set<string>(["acked", "failed", "expired", "cancelled"]);

export const isSettledStatus = (s: unknown): s is SettledStatus =>
  typeof s === "string" && SETTLED.has(s);

/** HMI가 아직 끝내지 않은 명령(pending / sent) */
export type OpenCommand = {
  id: string;
  status: "pending" | "sent";
  module: number | null;
  fields: Record<string, unknown> | null;
  createdAt: string | null;
  expiresAt: string | null;
};

/**
 * 이 장비의 가장 최근 `power` 명령이 아직 끝나지 않았으면 그 명령, 아니면 null.
 * 화면을 새로고침하거나 다시 열어도 「적용 대기 중」 잠금을 이어 가는 데 쓴다.
 * 만료 시각이 지난 명령은 null (서버가 곧 expired 로 바꾼다).
 */
export async function fetchOpenCommand(
  installationId: string,
  power: string,
  now = Date.now(),
): Promise<OpenCommand | null> {
  try {
    const qs = new URLSearchParams({ installationId, power, limit: "1" });
    const res = await fetch(`/api/receiver/commands/history?${qs.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      commands?: Array<{
        id?: string;
        status?: string;
        module?: number | null;
        fields?: Record<string, unknown> | null;
        createdAt?: string | null;
        expiresAt?: string | null;
      }>;
    };
    const cmd = data.commands?.[0];
    if (!cmd?.id || (cmd.status !== "pending" && cmd.status !== "sent")) return null;
    const exp = cmd.expiresAt ? new Date(cmd.expiresAt).getTime() : NaN;
    if (Number.isFinite(exp) && exp <= now) return null;
    return {
      id: cmd.id,
      status: cmd.status,
      module: typeof cmd.module === "number" ? cmd.module : null,
      fields: cmd.fields ?? null,
      createdAt: cmd.createdAt ?? null,
      expiresAt: cmd.expiresAt ?? null,
    };
  } catch {
    return null;
  }
}

/** 서버의 명령 상태. 조회 실패면 null */
async function fetchCommandStatus(
  commandId: string,
): Promise<{ status: string; ackMessage: string | null } | null> {
  try {
    const res = await fetch(`/api/receiver/commands/${encodeURIComponent(commandId)}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      command?: { status?: string; ackMessage?: string | null };
    };
    return typeof data.command?.status === "string"
      ? { status: data.command.status, ackMessage: data.command.ackMessage ?? null }
      : null;
  } catch {
    return null;
  }
}

/**
 * ACK 를 기다리는 명령을 지켜본다. 끝나면 onSettled(상태, HMI 메시지) 를 한 번 부른다.
 *
 * 실시간 command_acked 는 ACK 를 받은 서버에서만 나가고(로컬 서버 + dev HMI 처럼 DB 만 같이 쓰면 오지 않는다),
 * 탭이 백그라운드라 연결이 끊긴 사이에도 놓친다. 그래서 COMMAND_CHECK_MS 마다 서버에 직접 묻는다.
 * 만료 시각이 지나면 한 번 더 묻고, 그래도 끝나지 않았으면 expired 로 본다.
 * 실시간 알림이 먼저 오면 화면이 commandId 를 비우므로 여기서는 더 부르지 않는다.
 */
export function useCommandWatch(
  commandId: string | null,
  deadlineMs: number | null,
  onSettled: (status: SettledStatus, ackMessage: string | null) => void,
): void {
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  useEffect(() => {
    if (!commandId || deadlineMs === null) return;
    let done = false;
    const settle = (status: SettledStatus, msg: string | null) => {
      if (done) return;
      done = true;
      onSettledRef.current(status, msg);
    };
    const check = async (atDeadline: boolean) => {
      const s = await fetchCommandStatus(commandId);
      if (done) return;
      if (s && isSettledStatus(s.status)) settle(s.status, s.ackMessage);
      else if (atDeadline) settle("expired", null);
    };
    const interval = window.setInterval(() => void check(false), COMMAND_CHECK_MS);
    const deadline = window.setTimeout(
      () => void check(true),
      Math.max(0, deadlineMs - Date.now()),
    );
    return () => {
      done = true;
      window.clearInterval(interval);
      window.clearTimeout(deadline);
    };
  }, [commandId, deadlineMs]);
}
