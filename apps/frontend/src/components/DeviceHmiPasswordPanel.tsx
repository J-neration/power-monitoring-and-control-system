"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWsEvents } from "../hooks/useWsEvents";
import { StatusCard, type StatusBanner } from "./DeviceSettingsPanel";
import { commandDeadlineMs, commandTtlText, useCommandWatch } from "../lib/commandExpiry";

type Props = {
  installationId: string;
  requestedBy?: string;
};

/** HMI 화면 비밀번호 규칙: 숫자 4자리 (HMI new_password 화면, 백엔드 isHmiPassword 와 같음) */
const PASSWORD_LENGTH = 4;
const isHmiPassword = (v: string) => /^[0-9]{4}$/.test(v);
const digitsOnly = (v: string) => v.replace(/[^0-9]/g, "").slice(0, PASSWORD_LENGTH);

/** 마지막 setPassword 명령 (기록 API, 비밀번호는 서버가 빼고 준다) */
type LastCommand = {
  id: string;
  status: string;
  requestedBy: string | null;
  createdAt: string;
  ackedAt: string | null;
  ackMessage: string | null;
  expiresAt: string | null;
};

const LAST_STATUS_TEXT: Record<string, { text: string; tone: "ok" | "err" | "pending" }> = {
  pending: { text: "변경 대기 중 (HMI가 아직 가져가지 않음)", tone: "pending" },
  sent: { text: "변경 중 (HMI가 가져감, 응답 대기)", tone: "pending" },
  acked: { text: "변경 완료", tone: "ok" },
  failed: { text: "변경 실패", tone: "err" },
  expired: { text: "만료 — 비밀번호 안 바뀜", tone: "err" },
  cancelled: { text: "취소됨 — 비밀번호 안 바뀜", tone: "err" },
};

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * 설정 탭 > HMI 비밀번호: HMI 화면 비밀번호를 원격으로 바꾼다 (관리자만, 설정 탭 자체가 관리자 전용).
 * setPassword 명령(module 0). HMI 는 EEPROM 저장·화면 적용 후 ACK 한다.
 * 현재 비밀번호는 조회하지 않고, 보낸 비밀번호도 화면·서버에 남기지 않는다.
 */
export default function DeviceHmiPasswordPanel({ installationId, requestedBy }: Props) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingCommandId, setPendingCommandId] = useState<string | null>(null);
  const [pendingExpiry, setPendingExpiry] = useState<{ deadline: number; ttl: string } | null>(null);
  const [status, setStatus] = useState<StatusBanner | null>(null);

  /** undefined = 불러오는 중, null = 기록 없음 */
  const [last, setLast] = useState<LastCommand | null | undefined>(undefined);

  const pendingRef = useRef<string | null>(null);
  pendingRef.current = pendingCommandId;

  /**
   * 마지막 비밀번호 변경 명령. 다른 화면에 다녀와도 상태를 알 수 있게, 아직 진행 중이면
   * 이어서 기다린다(실시간 알림 + useCommandWatch).
   */
  const loadLast = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ installationId, power: "setPassword", limit: "1" });
      const res = await fetch(`/api/receiver/commands/history?${qs.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        setLast(null);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { commands?: LastCommand[] };
      const cmd = data.commands?.[0] ?? null;
      setLast(cmd);
      if (cmd && (cmd.status === "pending" || cmd.status === "sent") && !pendingRef.current) {
        const ttl = commandTtlText(cmd.createdAt, cmd.expiresAt);
        pendingRef.current = cmd.id;
        setPendingExpiry({ deadline: commandDeadlineMs(cmd.expiresAt), ttl });
        setPendingCommandId(cmd.id);
        setStatus({
          tone: "pending",
          title: cmd.status === "sent" ? "변경 중" : "변경 대기 중",
          detail: `${formatTime(cmd.createdAt)}에 보낸 변경을 HMI가 처리하는 중입니다(명령 유효 ${ttl}).`,
          commandId: cmd.id,
        });
      }
    } catch {
      setLast(null);
    }
  }, [installationId]);

  useEffect(() => {
    void loadLast();
  }, [loadLast]);

  const locked = busy || pendingCommandId !== null;
  const pwValid = isHmiPassword(pw);
  const mismatch = pw2.length === PASSWORD_LENGTH && pw !== pw2;
  const ready = pwValid && pw === pw2;

  const onCommandDone = (cmdId: string, result: string, ackMessage: string | null) => {
    if (pendingRef.current !== cmdId) return;
    pendingRef.current = null;
    setPendingCommandId(null);
    void loadLast();
    if (result === "acked") {
      setStatus({
        tone: "ok",
        title: "변경 완료",
        detail: "HMI가 새 비밀번호를 저장했습니다. 현장 작업자에게 새 비밀번호를 알려 주세요.",
      });
      return;
    }
    setStatus(
      result === "expired"
        ? {
            tone: "err",
            title: "명령 만료",
            detail: `HMI가 ${pendingExpiry?.ttl ?? "유효시간"} 안에 명령을 가져가지 않았습니다. 비밀번호는 바뀌지 않았습니다. HMI 통신 상태를 확인한 뒤 다시 시도하세요.`,
          }
        : result === "cancelled"
          ? { tone: "err", title: "명령 취소됨", detail: "비밀번호는 바뀌지 않았습니다." }
          : {
              tone: "err",
              title: "변경 실패",
              detail: `${ackMessage ? `HMI 응답: ${ackMessage}. ` : "HMI가 명령을 거절했거나 실행에 실패했습니다. "}원격 비밀번호 변경을 지원하는 HMI 펌웨어가 필요합니다.`,
            },
    );
  };

  useWsEvents((msg) => {
    if (
      msg.type === "command_acked" &&
      msg.installationId === installationId &&
      pendingRef.current &&
      msg.commandId === pendingRef.current
    ) {
      onCommandDone(msg.commandId, msg.status, null);
    }
  });

  useCommandWatch(pendingCommandId, pendingExpiry?.deadline ?? null, (result, ackMessage) => {
    if (pendingCommandId) onCommandDone(pendingCommandId, result, ackMessage);
  });

  const send = async () => {
    if (locked || !ready) return;
    const password = pw;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/receiver/commands/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          installationId,
          module: 0,
          power: "setPassword",
          fields: { password },
          ...(requestedBy ? { requestedBy } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        code?: string;
        command?: { id: string; createdAt?: string; expiresAt?: string | null };
      };
      if (!res.ok) {
        setStatus({
          tone: "err",
          title: "명령 등록 실패",
          detail:
            data.code === "ACTIVE_COMMAND_EXISTS"
              ? "HMI가 처리 중인 다른 명령이 있습니다. 해당 명령의 응답을 받은 뒤 다시 시도하세요."
              : res.status === 403
                ? "관리자 계정만 HMI 비밀번호를 바꿀 수 있습니다."
                : (data.message ?? data.code ?? `HTTP ${res.status}`),
        });
        return;
      }
      // 보낸 비밀번호는 화면에 남기지 않는다
      setPw("");
      setPw2("");
      const id = data.command?.id ?? "";
      const ttl = commandTtlText(data.command?.createdAt, data.command?.expiresAt);
      setPendingExpiry({ deadline: commandDeadlineMs(data.command?.expiresAt), ttl });
      setPendingCommandId(id || null);
      setStatus({
        tone: "pending",
        title: "변경 대기 중",
        detail: `HMI가 다음 명령 조회(폴링) 시 적용합니다(명령 유효 ${ttl}).`,
        commandId: id || undefined,
      });
      void loadLast();
    } catch {
      setStatus({ tone: "err", title: "네트워크 오류" });
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };

  const buttonLabel = busy ? "등록 중…" : pendingCommandId ? "HMI 응답 대기 중…" : "비밀번호 변경";

  return (
    <section className="device-settings-section">
      <div className="chart-card chart-card-wide device-settings-panel">
        <div className="device-settings-panel-head">
          <h3 className="chart-title">HMI 비밀번호</h3>
        </div>

        {status ? <StatusCard status={status} /> : null}

        <form
          className="device-lte-settings device-hmi-pw"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !locked) setAsking(true);
          }}
        >
          <dl className="device-lte-current">
            <div className="device-lte-current-row">
              <dt className="device-settings-field-label">마지막 원격 변경</dt>
              <dd
                className={`device-hmi-pw-last${last ? ` device-hmi-pw-last--${LAST_STATUS_TEXT[last.status]?.tone ?? "err"}` : ""}`}
              >
                {last === undefined
                  ? "불러오는 중…"
                  : last === null
                    ? "기록 없음"
                    : (LAST_STATUS_TEXT[last.status]?.text ?? last.status) +
                      (last.status === "failed" && last.ackMessage ? ` (HMI 응답: ${last.ackMessage})` : "")}
              </dd>
            </div>
            {last ? (
              <div className="device-lte-current-row">
                <dt className="device-settings-field-label">보낸 시각 · 보낸 사람</dt>
                <dd className="device-lte-current-time">
                  <time dateTime={last.createdAt}>{formatTime(last.createdAt)}</time>
                  {last.requestedBy ? ` · ${last.requestedBy}` : ""}
                  {last.status === "acked" && last.ackedAt ? (
                    <>
                      {" "}
                      (적용 <time dateTime={last.ackedAt}>{formatTime(last.ackedAt)}</time>)
                    </>
                  ) : null}
                </dd>
              </div>
            ) : null}
          </dl>

          <div className="device-hmi-pw-fields">
            <label className="device-settings-field">
              <span className="device-settings-field-label">새 비밀번호 (숫자 4자리)</span>
              <input
                type="password"
                className="device-harm-pw-input"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={PASSWORD_LENGTH}
                value={pw}
                disabled={locked}
                onChange={(e) => setPw(digitsOnly(e.target.value))}
              />
            </label>
            <label className="device-settings-field">
              <span className="device-settings-field-label">새 비밀번호 확인</span>
              <input
                type="password"
                className="device-harm-pw-input"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={PASSWORD_LENGTH}
                aria-invalid={mismatch ? true : undefined}
                value={pw2}
                disabled={locked}
                onChange={(e) => setPw2(digitsOnly(e.target.value))}
              />
            </label>
          </div>
          {mismatch ? (
            <p className="device-harm-pw-error" role="alert">
              두 비밀번호가 다릅니다.
            </p>
          ) : null}

          <div className="device-settings-actions">
            <button
              type="submit"
              className="device-settings-save"
              disabled={locked || !ready}
              aria-busy={locked}
            >
              {buttonLabel}
            </button>
          </div>

          <ul className="device-lte-help">
            <li>HMI 화면에서 설정 메뉴에 들어갈 때 쓰는 비밀번호입니다. 숫자 4자리만 쓸 수 있습니다.</li>
            <li>현재 비밀번호는 보안상 조회할 수 없습니다. 보낸 비밀번호도 서버에 남지 않습니다.</li>
            <li>HMI가 원격 연결로 명령을 가져갈 때 적용되며, 재시작 후에도 유지됩니다.</li>
          </ul>
        </form>
      </div>

      {asking ? (
        <div
          className="module-power-confirm-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setAsking(false);
          }}
        >
          <div
            className="module-power-confirm device-harm-ask"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="hmi-pw-title"
            aria-describedby="hmi-pw-desc"
            onKeyDown={(e) => {
              if (e.key === "Escape" && !busy) setAsking(false);
            }}
          >
            <p className="module-power-confirm-kicker device-harm-ask-kicker--warn">⚠️ 확인</p>
            <h4 id="hmi-pw-title" className="module-power-confirm-title">
              HMI 비밀번호를 바꿉니다
            </h4>
            <div id="hmi-pw-desc" className="module-power-confirm-desc">
              <p className="device-harm-ask-target">{installationId}</p>
              <p>
                적용되면 현장에서는 <strong>새 비밀번호로만</strong> HMI 설정 화면에 들어갈 수 있습니다. 현장
                작업자에게 새 비밀번호를 꼭 알려 주세요.
              </p>
            </div>
            <div className="module-power-confirm-actions">
              <button
                type="button"
                className="module-power-confirm-cancel"
                disabled={busy}
                autoFocus
                onClick={() => setAsking(false)}
              >
                취소
              </button>
              <button
                type="button"
                className="module-power-confirm-submit module-power-confirm-submit--off"
                disabled={busy}
                onClick={() => void send()}
              >
                {busy ? "전송 중…" : "변경 전송"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
