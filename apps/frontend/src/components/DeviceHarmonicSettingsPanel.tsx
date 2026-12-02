"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWsEvents } from "../hooks/useWsEvents";
import {
  HARMONIC_SETTING_SLOTS,
  type DeviceSettingsSnapshot,
  type HarmonicSettingRow,
  type ModuleType,
} from "../lib/deviceSettingsFields";
import { StatusCard, type StatusBanner } from "./DeviceSettingsPanel";
import ModuleSlotGrid, { hasVisibleModuleSlots } from "./ModuleSlotGrid";
import { commandDeadlineMs, commandTtlText, useCommandWatch } from "../lib/commandExpiry";

type Props = {
  installationId: string;
  requestedBy?: string;
  numOfMods?: number;
  moduleStatus?: number[];
  moduleCapacity?: number[];
  capUnit?: string;
};

type LoadState =
  | { status: "loading" }
  /** 설정 스냅샷이 아직 없음 (moduleType 모름) */
  | { status: "empty" }
  | {
      status: "ready";
      moduleType: ModuleType;
      /** null = 한 번도 불러오지 않음 */
      harmonic: HarmonicSettingRow[] | null;
      harmonicUpdatedAt: string | null;
    };

function formatKst(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

const SLOT_INDEXES = Array.from({ length: HARMONIC_SETTING_SLOTS }, (_, i) => i);

/**
 * 설정 탭 > 모듈 고조파 설정: HMI 고조파 설정 화면(harm_setting_200, 200A 전용) 값.
 * 불러오기 = refreshHarmonicSettings 명령(module 0). HMI 는 모든 모듈의 고조파 설정
 * 레지스터를 읽어 설정 스냅샷(settings.harmonic 포함)을 올리고 ACK 한다.
 * 평소 스냅샷(갱신·기본 설정 적용)에는 고조파 값이 없으므로, 화면은 마지막으로 불러온 값을 보여 준다.
 */
export default function DeviceHarmonicSettingsPanel({
  installationId,
  requestedBy,
  numOfMods,
  moduleStatus,
  moduleCapacity,
  capUnit,
}: Props) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [selectedMod, setSelectedMod] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pendingCommandId, setPendingCommandId] = useState<string | null>(null);
  const [pendingExpiry, setPendingExpiry] = useState<{ deadline: number; ttl: string } | null>(null);
  const [status, setStatus] = useState<StatusBanner | null>(null);

  const pendingRef = useRef<string | null>(null);
  pendingRef.current = pendingCommandId;

  const fetchSettings = useCallback(async (): Promise<string | null | undefined> => {
    try {
      const res = await fetch(
        `/api/devices/${encodeURIComponent(installationId)}/settings?t=${Date.now()}`,
        {
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Cache-Control": "no-cache" },
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        settings?: DeviceSettingsSnapshot | null;
        message?: string;
      };
      if (!res.ok) {
        setLoad({ status: "empty" });
        setStatus({
          tone: "err",
          title: "설정 조회 실패",
          detail: data.message ?? `HTTP ${res.status}`,
        });
        return undefined;
      }
      if (!data.settings) {
        setLoad({ status: "empty" });
        return undefined;
      }
      const harmonicUpdatedAt = data.settings.harmonicUpdatedAt ?? null;
      setLoad({
        status: "ready",
        moduleType: data.settings.moduleType,
        harmonic: data.settings.harmonic ?? null,
        harmonicUpdatedAt,
      });
      return harmonicUpdatedAt;
    } catch {
      setLoad({ status: "empty" });
      setStatus({
        tone: "err",
        title: "네트워크 오류",
        detail: "설정 스냅샷을 불러오지 못했습니다.",
      });
      return undefined;
    }
  }, [installationId]);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  useWsEvents((msg) => {
    if (msg.type === "settings_updated" && msg.installationId === installationId) {
      void fetchSettings();
      return;
    }
    if (
      msg.type === "command_acked" &&
      msg.installationId === installationId &&
      pendingRef.current &&
      msg.commandId === pendingRef.current
    ) {
      onCommandDone(msg.commandId, msg.status, null);
    }
  });

  /** 대기 중 명령이 끝남: 실시간 알림(command_acked) 또는 직접 확인(useCommandWatch) */
  const onCommandDone = (cmdId: string, done: string, ackMessage: string | null) => {
    if (pendingRef.current !== cmdId) return;
    pendingRef.current = null;
    setPendingCommandId(null);
    if (done !== "acked") {
      setStatus(
        done === "expired"
          ? {
              tone: "err",
              title: "명령 만료",
              detail: `HMI가 ${pendingExpiry?.ttl ?? "유효시간"} 안에 명령을 가져가지 않았습니다. HMI 통신 상태를 확인한 뒤 다시 불러오세요.`,
            }
          : done === "cancelled"
            ? { tone: "err", title: "명령 취소됨" }
            : {
                tone: "err",
                title: "불러오기 실패",
                detail: `${ackMessage ? `HMI 응답: ${ackMessage}. ` : "HMI가 명령을 거절했거나 실행에 실패했습니다. "}모듈이 오프라인이면 값을 읽지 못합니다. 이 기능을 지원하지 않는 HMI 펌웨어일 수도 있습니다.`,
              },
      );
      return;
    }
    // 스냅샷(POST /receiver/settings)은 ACK 보다 먼저 오므로 바로 다시 읽는다.
    void fetchSettings().then(() => {
      setStatus({
        tone: "ok",
        title: "불러오기 완료",
        detail: "HMI 고조파 설정 값을 받았습니다.",
      });
    });
  };

  useCommandWatch(pendingCommandId, pendingExpiry?.deadline ?? null, (done, ackMessage) => {
    if (pendingCommandId) onCommandDone(pendingCommandId, done, ackMessage);
  });

  const locked = busy || pendingCommandId !== null;
  const supported = load.status !== "ready" || load.moduleType === "v3v4";

  const requestLoad = async () => {
    if (locked) return;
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
          power: "refreshHarmonicSettings",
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
              ? "HMI가 처리 중인 다른 명령이 있습니다. 해당 명령의 응답을 받은 뒤 다시 불러오세요."
              : data.code === "NOT_SUPPORTED"
                ? "200A 모델만 고조파 설정을 지원합니다."
                : (data.message ?? data.code ?? `HTTP ${res.status}`),
        });
        return;
      }
      const id = data.command?.id ?? "";
      const ttl = commandTtlText(data.command?.createdAt, data.command?.expiresAt);
      setPendingExpiry({ deadline: commandDeadlineMs(data.command?.expiresAt), ttl });
      setPendingCommandId(id || null);
      setStatus({
        tone: "pending",
        title: "불러오기 대기 중",
        detail: `HMI가 다음 명령 조회(폴링) 때 모든 모듈의 고조파 설정을 읽어 올립니다(명령 유효 ${ttl}).`,
        commandId: id || undefined,
      });
    } catch {
      setStatus({ tone: "err", title: "네트워크 오류" });
    } finally {
      setBusy(false);
    }
  };

  const harmonic = load.status === "ready" ? load.harmonic : null;
  const row = harmonic?.find((r) => r.mod === selectedMod) ?? null;
  const useSlotPicker = hasVisibleModuleSlots(moduleStatus, numOfMods);
  const loadLabel = busy ? "등록 중…" : pendingCommandId ? "HMI 응답 대기 중…" : "불러오기";

  return (
    <section className="device-settings-section">
      <div className="chart-card chart-card-wide device-settings-panel">
        <div className="device-settings-panel-head">
          <h3 className="chart-title">모듈 고조파 설정</h3>
          {supported && harmonic ? (
            useSlotPicker ? (
              <ModuleSlotGrid
                compact
                className="module-slot-grid--settings"
                moduleStatus={moduleStatus}
                numOfMods={numOfMods}
                moduleCapacity={moduleCapacity}
                capUnit={capUnit}
                selectedIndex={selectedMod}
                onSelect={setSelectedMod}
              />
            ) : (
              <div className="device-settings-mod-tabs" role="tablist">
                {harmonic.map((r) => (
                  <button
                    key={r.mod}
                    type="button"
                    role="tab"
                    aria-selected={r.mod === selectedMod}
                    className={`device-settings-mod-tab${r.mod === selectedMod ? " active" : ""}`}
                    onClick={() => setSelectedMod(r.mod)}
                  >
                    M{r.mod + 1}
                  </button>
                ))}
              </div>
            )
          ) : null}
        </div>

        {status ? <StatusCard status={status} /> : null}

        {!supported ? (
          <p className="device-settings-empty">
            고조파 설정은 200A 모델에서만 지원합니다.
          </p>
        ) : (
          <div className="device-harm-settings">
            <div className="device-harm-toolbar">
              <button
                type="button"
                className="device-settings-save"
                disabled={locked}
                aria-busy={locked}
                onClick={() => void requestLoad()}
              >
                {loadLabel}
              </button>
              <span className="device-harm-loaded-at">
                {load.status === "loading"
                  ? "불러오는 중…"
                  : load.status === "ready" && load.harmonicUpdatedAt
                    ? (
                        <>
                          마지막 불러온 시각{" "}
                          <time dateTime={load.harmonicUpdatedAt}>
                            {formatKst(load.harmonicUpdatedAt)}
                          </time>
                        </>
                      )
                    : "아직 불러온 값이 없습니다. 「불러오기」를 누르세요."}
              </span>
            </div>

            {harmonic ? (
              row ? (
                <div className="device-harm-table-wrap">
                  <table className="device-harm-table">
                    <thead>
                      <tr>
                        <th scope="col">슬롯</th>
                        <th scope="col">사용</th>
                        <th scope="col">차수</th>
                        <th scope="col">크기 (0~1.5)</th>
                        <th scope="col">위상 (°)</th>
                        <th scope="col">c_kcmp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {SLOT_INDEXES.map((i) => {
                        const on = row.on[i];
                        return (
                          <tr key={i} className={on ? undefined : "device-harm-row--off"}>
                            <th scope="row">{i + 1}</th>
                            <td>
                              <span className={`device-harm-onoff${on ? " on" : ""}`}>
                                {on ? "ON" : "OFF"}
                              </span>
                            </td>
                            <td>{row.ord[i] > 0 ? row.ord[i] : "—"}</td>
                            <td>{row.amp[i].toFixed(2)}</td>
                            <td>{row.deg[i].toFixed(2)}</td>
                            <td>{row.kcmp[i]}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="device-settings-empty">
                  M{selectedMod + 1} 모듈의 고조파 설정 값이 없습니다. 모듈이 오프라인이었을 수
                  있습니다. 「불러오기」로 다시 받으세요.
                </p>
              )
            ) : null}

            <ul className="device-lte-help">
              <li>
                HMI의 고조파 파라미터 설정 화면과 같은 값입니다. 모듈마다 13개 슬롯의 사용 여부·차수·크기·위상·c_kcmp를
                보여 줍니다.
              </li>
              <li>
                「불러오기」를 누르면 HMI가 모든 모듈의 값을 읽어 올립니다. 설정 탭의 「갱신」으로는 고조파 값이
                갱신되지 않습니다.
              </li>
              <li>차수 「—」는 HMI에 차수가 설정되지 않은(또는 읽지 못한) 슬롯입니다.</li>
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
