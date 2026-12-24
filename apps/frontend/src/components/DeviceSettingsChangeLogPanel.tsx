"use client";

import { useCallback, useEffect, useState } from "react";
import { useWsEvents } from "../hooks/useWsEvents";
import {
  fieldsForModuleType,
  isModuleType,
  type ModuleType,
  type SettingFieldDef,
} from "../lib/deviceSettingsFields";

type Props = {
  installationId: string;
};

type SettingValue = number | string | boolean | null;

/** 백엔드 settingsChangeDiff 의 SettingChange 와 같다 */
type SettingChange = {
  group: "basic" | "lte" | "harmonic";
  mod: number | null;
  key: string;
  from: SettingValue;
  to: SettingValue;
};

type ChangeEntry = {
  id: number;
  detectedAt: string;
  /** remote: 관제 명령 · outside: 관제 명령으로 설명 안 됨 (현장에서 바뀜) */
  source: string;
  actor: string | null;
  commandId: string | null;
  changes: SettingChange[];
};

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entries: ChangeEntry[]; moduleType: ModuleType | null };

const HARMONIC_KIND_LABEL: Record<string, string> = {
  en: "사용",
  ord: "차수",
  amp: "크기",
  deg: "위상",
  kcmp: "c_kcmp",
};

const SOURCE_LABEL: Record<string, string> = {
  remote: "관제",
  outside: "관제 외 (현장)",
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

const fieldDef = (moduleType: ModuleType | null, key: string): SettingFieldDef | undefined =>
  moduleType ? fieldsForModuleType(moduleType).find((f) => f.key === key) : undefined;

function itemLabel(c: SettingChange, moduleType: ModuleType | null): string {
  if (c.group === "lte") return "텔레메트리 전송 주기";
  if (c.group === "harmonic") {
    const m = /^(en|ord|amp|deg|kcmp)(\d+)$/.exec(c.key);
    return m ? `고조파 슬롯 ${m[2]} ${HARMONIC_KIND_LABEL[m[1]]}` : c.key;
  }
  if (c.key === "moduleType") return "장비 종류";
  if (c.key === "numOfMods") return "모듈 수";
  return fieldDef(moduleType, c.key)?.label ?? c.key;
}

function valueLabel(c: SettingChange, v: SettingValue, moduleType: ModuleType | null): string {
  if (v === null) return "—";
  if (c.group === "lte") return `${v}분`;
  if (c.group === "harmonic" && c.key.startsWith("en")) return v ? "사용" : "안 함";
  if (c.group === "basic") {
    const def = fieldDef(moduleType, c.key);
    if (def?.kind === "switch") return v === true || v === 1 ? "켜짐" : "꺼짐";
    if (def?.kind === "select" && def.options) {
      const opt = def.options.find((o) => o.value === v);
      if (opt) return opt.label;
    }
  }
  return String(v);
}

const moduleText = (mod: number | null) => (mod === null ? "전체" : `M${mod + 1}`);

/**
 * 설정 탭 > 변경 이력: 설정 스냅샷이 바뀔 때마다 서버가 남긴 기록.
 * 관제 명령으로 바뀐 것은 보낸 관리자를, 그렇지 않은 것은 "관제 외 (현장)" 로 보여 준다.
 */
export default function DeviceSettingsChangeLogPanel({ installationId }: Props) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });

  const reload = useCallback(async () => {
    try {
      const id = encodeURIComponent(installationId);
      const [changesRes, settingsRes] = await Promise.all([
        fetch(`/api/devices/${id}/settings-changes?limit=200`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch(`/api/devices/${id}/settings`, { credentials: "same-origin", cache: "no-store" }),
      ]);
      if (!changesRes.ok) {
        setLoad({ status: "error", message: `변경 이력을 불러오지 못했습니다 (HTTP ${changesRes.status}).` });
        return;
      }
      const data = (await changesRes.json().catch(() => ({}))) as { changes?: ChangeEntry[] };
      const settings = settingsRes.ok
        ? ((await settingsRes.json().catch(() => ({}))) as { settings?: { moduleType?: unknown } | null })
        : {};
      const mt = settings.settings?.moduleType;
      setLoad({
        status: "ready",
        entries: data.changes ?? [],
        moduleType: isModuleType(mt) ? mt : null,
      });
    } catch {
      setLoad({ status: "error", message: "서버에 연결할 수 없습니다." });
    }
  }, [installationId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 새 스냅샷이 오면 서버가 이력을 먼저 남기고 settings_updated 를 보낸다
  useWsEvents((msg) => {
    if (msg.type === "settings_updated" && msg.installationId === installationId) {
      void reload();
    }
  });

  return (
    <section className="device-settings-section">
      <div className="chart-card chart-card-wide device-settings-panel">
        <div className="device-settings-panel-head">
          <h3 className="chart-title">설정 변경 이력</h3>
        </div>
        <p className="device-settings-change-note">
          HMI가 설정을 올릴 때마다 이전 값과 비교해 바뀐 항목을 남깁니다. 관제에서 보낸 명령으로
          바뀐 것은 보낸 관리자를, 그렇지 않은 것은 <strong>관제 외 (현장)</strong>으로 표시합니다.
          시각은 서버가 변경을 확인한 때이며, 현장에서 바뀐 실제 시각과 다를 수 있습니다.
        </p>

        {load.status === "loading" ? (
          <p className="fault-empty">불러오는 중…</p>
        ) : load.status === "error" ? (
          <p className="fault-empty">{load.message}</p>
        ) : load.entries.length === 0 ? (
          <p className="fault-empty">기록된 설정 변경이 없습니다.</p>
        ) : (
          <div className="fault-table-wrap">
            <table className="fault-table device-settings-change-table">
              <thead>
                <tr>
                  <th>확인 시각</th>
                  <th>경로</th>
                  <th>모듈</th>
                  <th>항목</th>
                  <th>변경 전</th>
                  <th>변경 후</th>
                </tr>
              </thead>
              <tbody>
                {load.entries.flatMap((entry) =>
                  entry.changes.map((c, i) => (
                    <tr
                      key={`${entry.id}-${i}`}
                      className={entry.source === "outside" ? "fault-row-active" : ""}
                    >
                      {i === 0 ? (
                        <>
                          <td rowSpan={entry.changes.length}>
                            <span className="fault-time-abs">{formatKst(entry.detectedAt)}</span>
                          </td>
                          <td rowSpan={entry.changes.length}>
                            <span
                              className={`fault-status-chip ${entry.source === "outside" ? "fault-status-active" : "fault-status-resolved"}`}
                            >
                              {SOURCE_LABEL[entry.source] ?? entry.source}
                            </span>
                            {entry.actor ? (
                              <span className="device-settings-change-actor">{entry.actor}</span>
                            ) : null}
                          </td>
                        </>
                      ) : null}
                      <td>
                        <span className="fault-module-badge">{moduleText(c.mod)}</span>
                      </td>
                      <td>{itemLabel(c, load.moduleType)}</td>
                      <td>{valueLabel(c, c.from, load.moduleType)}</td>
                      <td>
                        <strong>{valueLabel(c, c.to, load.moduleType)}</strong>
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
