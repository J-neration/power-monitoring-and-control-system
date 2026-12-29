import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  cancelCommand,
  createCommand,
  fetchCommand,
  fetchLastCommand,
  type CommandPower,
  type CommandStatus,
  type DeviceCommand,
} from "./api";
import { useSignedIn } from "./useSession";

/**
 * 명령 하나를 보내고 HMI가 끝낼 때까지 지켜본다 (웹 lib/commandExpiry 의 useCommandWatch + fetchOpenCommand).
 *
 * - 화면을 다시 열면 아직 끝나지 않은 같은 종류의 명령을 찾아 이어서 기다린다(잠금 유지).
 * - 웹은 실시간 알림(WebSocket)을 쓰지만 앱은 5초마다 상태를 묻는다.
 * - 만료 시각이 지나도 끝나지 않았으면 한 번 더 묻고 만료로 본다.
 */

const POLL_MS = 5_000;
/** 서버가 만료 처리하기까지의 여유 (웹과 같음) */
const EXPIRY_GRACE_MS = 30_000;
const DEFAULT_TTL_MS = 15 * 60_000;

export type Notice = { tone: "pending" | "ok" | "err" | "info"; title: string; detail?: string };

export type RunningCommand = {
  id: string;
  status: "pending" | "sent";
  module: number | null;
  fields: Record<string, unknown> | null;
  deadline: number;
};

export type SettledStatus = Exclude<CommandStatus, "pending" | "sent">;

const deadlineOf = (cmd: DeviceCommand) => {
  const t = cmd.expiresAt ? Date.parse(cmd.expiresAt) : NaN;
  return (Number.isFinite(t) ? t : Date.now() + DEFAULT_TTL_MS) + EXPIRY_GRACE_MS;
};

const ttlText = (cmd: DeviceCommand) => {
  const ms =
    cmd.createdAt && cmd.expiresAt ? Date.parse(cmd.expiresAt) - Date.parse(cmd.createdAt) : NaN;
  return `${Math.round((Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TTL_MS) / 60_000)}분`;
};

const toRunning = (cmd: DeviceCommand): RunningCommand => ({
  id: cmd.id,
  status: cmd.status === "sent" ? "sent" : "pending",
  module: typeof cmd.module === "number" ? cmd.module : null,
  fields: cmd.fields ?? null,
  deadline: deadlineOf(cmd),
});

export function sendErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "ACTIVE_COMMAND_EXISTS") {
      return "HMI가 다른 명령을 처리하는 중입니다. 그 명령이 끝난 뒤 다시 보내세요.";
    }
    if (err.code === "OTA_IN_PROGRESS") return "펌웨어 업데이트가 진행 중입니다. 끝난 뒤 다시 보내세요.";
    if (err.code === "NOT_SUPPORTED") return "이 장비는 이 기능을 지원하지 않습니다.";
    if (err.status === 403) return "관리자 계정만 사용할 수 있습니다.";
    return err.message;
  }
  return err instanceof Error ? err.message : "요청을 처리하지 못했습니다.";
}

export function useCommand(
  installationId: string,
  power: CommandPower,
  /** 화면에 쓰는 이름 (예: "설정 적용") */
  label: string,
  /** 끝났을 때. 기본 안내를 띄운 뒤 부르므로, 바꾸려면 setNotice 를 부른다 */
  onSettled?: (status: SettledStatus, run: RunningCommand, ackMessage: string | null) => void,
) {
  const { token, expire } = useSignedIn();
  const [running, setRunning] = useState<RunningCommand | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const runningRef = useRef(running);
  runningRef.current = running;

  const settle = useCallback(
    (run: RunningCommand, status: SettledStatus, ackMessage: string | null) => {
      if (runningRef.current?.id !== run.id) return;
      runningRef.current = null;
      setRunning(null);
      setNotice(
        status === "acked"
          ? { tone: "ok", title: `${label} 완료` }
          : status === "expired"
            ? {
                tone: "err",
                title: `${label} 만료`,
                detail: "HMI가 유효시간 안에 명령을 가져가지 않았습니다. 통신 상태를 확인한 뒤 다시 보내세요.",
              }
            : status === "cancelled"
              ? { tone: "err", title: `${label} 취소됨` }
              : {
                  tone: "err",
                  title: `${label} 실패`,
                  detail: ackMessage
                    ? `HMI 응답: ${ackMessage}`
                    : "HMI가 명령을 거절했거나 실행하지 못했습니다.",
                },
      );
      onSettledRef.current?.(status, run, ackMessage);
    },
    [label],
  );

  // 화면을 열 때: 아직 끝나지 않은 같은 종류의 명령이 있으면 이어서 기다린다
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      fetchLastCommand(token, installationId, power)
        .then((cmd) => {
          if (cancelled || !cmd || runningRef.current) return;
          if (cmd.status !== "pending" && cmd.status !== "sent") return;
          if (cmd.expiresAt && Date.parse(cmd.expiresAt) <= Date.now()) return;
          const run = toRunning(cmd);
          runningRef.current = run;
          setRunning(run);
          setNotice({
            tone: "pending",
            title: `${label} ${cmd.status === "sent" ? "진행 중" : "대기 중"}`,
            detail: `앞서 보낸 명령을 HMI가 처리하는 중입니다(명령은 ${ttlText(cmd)} 동안 유효).`,
          });
        })
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) expire();
        });
      return () => {
        cancelled = true;
      };
    }, [token, installationId, power, label, expire]),
  );

  // 기다리는 동안 5초마다 상태 확인
  useEffect(() => {
    if (!running) return;
    const run = running;
    const timer = setInterval(async () => {
      try {
        const cmd = await fetchCommand(token, run.id);
        if (cmd.status === "pending" || cmd.status === "sent") {
          if (Date.now() > run.deadline) settle(run, "expired", null);
          else if (cmd.status !== runningRef.current?.status) {
            setRunning((r) => (r && r.id === run.id ? { ...r, status: cmd.status as "pending" | "sent" } : r));
          }
          return;
        }
        settle(run, cmd.status, cmd.ackMessage ?? null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) expire();
        else if (Date.now() > run.deadline) settle(run, "expired", null);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running?.id, token, expire, settle]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 명령을 보낸다. 성공하면 true, 실패하면 서버 오류 코드(없으면 "ERROR").
   * quietCodes 에 든 코드는 안내를 띄우지 않고 돌려주기만 한다 (예: 비밀번호 창이 직접 알림).
   */
  const send = useCallback(
    async (
      body: {
        module: number;
        fields?: Record<string, number | string>;
        moduleType?: string;
        password?: string;
      },
      quietCodes: string[] = [],
    ): Promise<true | string> => {
      if (runningRef.current) return "BUSY";
      setSending(true);
      setNotice(null);
      try {
        const cmd = await createCommand(token, { installationId, power, ...body });
        const run = toRunning({ ...cmd, fields: body.fields ?? null });
        runningRef.current = run;
        setRunning(run);
        setNotice({
          tone: "pending",
          title: `${label} 대기 중`,
          detail: `HMI가 다음 명령 확인 때 가져갑니다(원격 연결 후 최대 10분 정도, 명령은 ${ttlText(cmd)} 동안 유효).`,
        });
        return true;
      } catch (err) {
        const code = err instanceof ApiError && err.code ? err.code : "ERROR";
        if (err instanceof ApiError && err.status === 401) expire();
        else if (!quietCodes.includes(code)) {
          setNotice({ tone: "err", title: `${label} 요청 실패`, detail: sendErrorText(err) });
        }
        return code;
      } finally {
        setSending(false);
      }
    },
    [token, installationId, power, label, expire],
  );

  const cancel = useCallback(async () => {
    const run = runningRef.current;
    if (!run) return;
    try {
      await cancelCommand(token, run.id);
      settle(run, "cancelled", null);
    } catch (err) {
      setNotice({ tone: "err", title: "명령을 취소하지 못했습니다", detail: sendErrorText(err) });
    }
  }, [token, settle]);

  return { running, sending, busy: sending || running !== null, notice, setNotice, send, cancel };
}
