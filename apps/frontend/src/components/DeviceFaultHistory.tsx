"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import type { FaultEvent } from "../lib/api";
import {
  durationLabel,
  FAULT_CODE_GUIDE,
  FAULT_STATUS_LABEL,
  faultLabel,
  faultStatus,
  isOffStatus,
  moduleLabel,
  parseEventCodes,
  relativeTime,
} from "../lib/faultCodes";

type Props = {
  installationId: string;
  faults: FaultEvent[];
  /** 확인(Ack) 버튼 표시 — 관리자만. 영업 열람은 보기만 한다 */
  canAck?: boolean;
};

function formatKst(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}

function EventCodes({ text }: { text: string }) {
  const groups = parseEventCodes(text);
  if (!groups) return <>{text}</>;
  return (
    <div className="fault-event-groups" title={text}>
      {groups.faults.length > 0 && (
        <div className="fault-event-group">
          {groups.faults.map((item, index) => (
            <span
              key={`${item.raw}-${index}`}
              className="fault-code-chip fault-code-chip-fault"
            >
              <b>{item.raw}</b>
              {item.label ? <span>{item.label}</span> : null}
            </span>
          ))}
        </div>
      )}
      {groups.statuses.length > 0 && (
        <div className="fault-event-group">
          {groups.statuses.map((item, index) => (
            <span
              key={`${item.raw}-${index}`}
              className={`fault-code-chip fault-code-chip-status${isOffStatus(item) ? " is-off" : ""}`}
            >
              <b>{item.raw}</b>
              {item.label ? <span>{item.label}</span> : null}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default function DeviceFaultHistory({ installationId, faults, canAck = true }: Props) {
  const router = useRouter();
  const [ackingId, setAckingId] = useState<string | null>(null);

  const activeFaults = faults.filter((f) => f.active);
  const activeModules = [...new Set(activeFaults.map((f) => f.module))]
    .sort((a, b) => a - b)
    .map(moduleLabel);

  const handleAck = useCallback(
    async (f: FaultEvent) => {
      setAckingId(f.id);
      try {
        const res = await fetch(
          `/api/devices/${encodeURIComponent(installationId)}/faults/ack`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ module: f.module }),
          },
        );
        if (res.ok) {
          router.refresh();
        }
      } catch {
        /* 무시 — 사용자가 다시 시도 가능 */
      } finally {
        setAckingId(null);
      }
    },
    [installationId, router],
  );

  return (
    <section className="device-detail-body">
      <div className="chart-card chart-card-wide fault-history-card">
        <div className="fault-history-header">
          <div className="fault-history-title-row">
            <h3 className="chart-title">
              Fault 이력
              <span className="chart-title-sub">최근 50건</span>
            </h3>
            {activeFaults.length > 0 ? (
              <span className="fault-latest-badge">
                <span className="fault-badge-dot" />
                {activeModules.join(", ")} fault 활성
              </span>
            ) : (
              <span className="fault-latest-badge fault-latest-badge-clear">
                활성 fault 없음
              </span>
            )}
          </div>
        </div>

        <details className="fault-code-guide">
          <summary>
            <span className="fault-code-guide-chevron" aria-hidden>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none">
                <path
                  d="M6 9l6 6 6-6"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            오류 코드 표
            <span className="fault-code-guide-hint">
              이벤트 코드와 맞춰 보기
            </span>
          </summary>
          <div className="fault-code-guide-body">
            <div className="fault-table-wrap fault-code-guide-table">
              <table className="fault-table">
                <thead>
                  <tr>
                    <th>오류코드</th>
                    <th>내용</th>
                  </tr>
                </thead>
                <tbody>
                  {FAULT_CODE_GUIDE.map((row) => (
                    <tr key={`${row.code}-${row.detail}`}>
                      <td className="fault-code-cell">{row.code}</td>
                      <td>{row.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </details>

        {faults.length === 0 ? (
          <p className="fault-empty">최근 fault 이력이 없습니다.</p>
        ) : (
          <div className="fault-table-wrap">
            <table className="fault-table">
              <thead>
                <tr>
                  <th>발생시각</th>
                  <th>해제·갱신 시각</th>
                  <th>모듈</th>
                  <th>이벤트</th>
                  <th>상태</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {faults.map((f) => {
                  const status = faultStatus(f);
                  return (
                    <tr
                      key={f.id}
                      className={status === "active" ? "fault-row-active" : ""}
                    >
                      {/* td 에 display:flex 를 주면 표 칸이 아니게 되어 이웃한 두 시각 칸이
                          한 칸으로 합쳐지고 뒤 칸이 한 칸씩 밀린다. flex 는 안쪽 div 에만 준다. */}
                      <td>
                        <div className="fault-time">
                          <span className="fault-time-abs">
                            {formatKst(f.occurredAt)}
                          </span>
                          <span className="fault-time-rel">
                            {relativeTime(f.occurredAt)}
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="fault-time">
                          {f.resolvedAt ? (
                            <>
                              <span className="fault-time-abs">
                                {formatKst(f.resolvedAt)}
                              </span>
                              <span className="fault-time-rel">
                                {f.endReason === "updated" ? "새 코드로 갱신 · " : ""}
                                지속 {durationLabel(f.occurredAt, f.resolvedAt)}
                              </span>
                            </>
                          ) : (
                            <span className="fault-time-rel">—</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <span className="fault-module-badge">
                          {moduleLabel(f.module)}
                        </span>
                      </td>
                      <td className="fault-event-name">
                        <EventCodes text={faultLabel(f)} />
                      </td>
                      <td>
                        <span
                          className={`fault-status-chip fault-status-${status}`}
                        >
                          {FAULT_STATUS_LABEL[status]}
                        </span>
                      </td>
                      <td>
                        {canAck && status === "active" && (
                          <button
                            type="button"
                            className="fault-ack-btn"
                            disabled={ackingId === f.id}
                            onClick={() => void handleAck(f)}
                          >
                            {ackingId === f.id ? "…" : "확인"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
