"use client";

import { actorLabel } from "../lib/actorLabel";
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
  group: "basic" | "lte" | "harmonic" | "hmi";
  mod: number | null;
  key: string;
  from: SettingValue;
  to: SettingValue;
};

type ChangeEntry = {
  id: number;
  detectedAt: string;
  /** HMI 가 알려 준 실제 변경 시각. 스냅샷 비교로 찾은 변경은 null */
  changedAt: string | null;
  source: string;
  actor: string | null;
  actorName?: string | null;
  commandId: string | null;
  changes: SettingChange[];
  /** 누락·번호 초기화 설명 */
  note: string | null;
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

/** 경로 이름·설명·색. alert: 관제가 하지 않은 변경 (알람 대상) */
const SOURCE_INFO: Record<string, { label: string; hint?: string; tone: "alert" | "warn" | "plain" }> = {
  /* 사람 조작 */
  touch: { label: "사람 · HMI 화면", hint: "누군가 HMI 화면을 눌러 바꿈 (숫자 입력·버튼)", tone: "alert" },
  remote: { label: "사람 · 관제", tone: "plain" },
  /* HMI 코드 */
  "hmi-code": {
    label: "HMI 코드",
    hint: "아무도 누르지 않았는데 HMI 펌웨어가 스스로 씀 (화면 진입·자동 처리 등): 펌웨어 버그 의심",
    tone: "alert",
  },
  /* 모듈 자체 */
  module: {
    label: "모듈 자체",
    hint: "HMI가 쓰지 않았는데 모듈 값이 바뀜: 모듈 소프트웨어가 스스로 바꿈, 또는 다른 HMI·PC를 모듈에 직접 연결해 바꿈",
    tone: "alert",
  },
  boot: {
    label: "모듈 자체 (HMI 꺼짐 중)",
    hint: "HMI가 꺼져 있던 동안 모듈 값이 바뀜 (HMI가 켜진 뒤 확인): 모듈 자체, 또는 다른 장비로 직접 변경",
    tone: "alert",
  },
  /* 예전 펌웨어 */
  screen: {
    label: "HMI 화면",
    hint: "예전 펌웨어: HMI 화면 쪽에서 씀 (사람 조작인지 HMI 코드인지 구분 못 함)",
    tone: "alert",
  },
  algo: { label: "HMI 알고리즘", tone: "plain" },
  outside: { label: "관제 외 (현장)", tone: "alert" },
  missed: { label: "기록 누락", tone: "warn" },
  seq_reset: { label: "기록 번호 초기화", tone: "warn" },
};

const sourceInfo = (source: string) =>
  SOURCE_INFO[source] ?? { label: source, tone: "plain" as const };

const TONE_CHIP: Record<"alert" | "warn" | "plain", string> = {
  alert: "fault-status-active",
  warn: "fault-status-updated",
  plain: "fault-status-resolved",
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
  if (c.group === "hmi") return c.key === "password" ? "HMI 비밀번호" : c.key;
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

const moduleText = (c: SettingChange) =>
  c.group === "hmi" ? "HMI" : c.mod === null ? "전체" : `M${c.mod + 1}`;

/**
 * 설정 탭 > 변경 이력: 설정 스냅샷이 바뀔 때마다 서버가 남긴 기록.
 * 관제 명령으로 바뀐 것은 보낸 관리자를, 그렇지 않은 것은 "관제 외 (현장)" 로 보여 준다.
 */
export default function DeviceSettingsChangeLogPanel({ installationId }: Props) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  // HMI 비밀번호 줄은 값을 가려 두고, 줄마다 「보기」를 눌러야 보인다.
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const toggleReveal = (key: string) =>
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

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
        <ul className="device-settings-change-note">
          <li>
            관제에서 바꾼 것은 보낸 관리자를, 현장에서 바뀐 것은 경로를 표시하고 관리자 알람을 보냅니다.
          </li>
          <li>
            <strong>HMI 화면</strong>: HMI 화면에서 직접 바꿈 · <strong>HMI 외부 변경</strong>: HMI가 쓰지
            않았는데 모듈 값이 바뀜 (모듈 자체 변경, 또는 다른 HMI·PC를 모듈에 직접 연결해 변경). HMI가 꺼져
            있던 동안 바뀐 것은 켜진 뒤 확인해 <strong>(HMI 꺼짐 중)</strong>으로 표시합니다.
          </li>
          <li>
            <strong>모듈 고조파 설정(200A)</strong> 변경은 아직 이 이력에 기록되지 않습니다.
          </li>
          <li>
            경로를 알려 주지 않는 옛 HMI 펌웨어는 <strong>관제 외 (현장)</strong>으로만 표시하며, 이때 시각은
            서버가 변경을 확인한 때입니다.
          </li>
        </ul>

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
                  <th>시각</th>
                  <th>경로</th>
                  <th>모듈</th>
                  <th>항목</th>
                  <th>변경 전</th>
                  <th>변경 후</th>
                </tr>
              </thead>
              <tbody>
                {load.entries.flatMap((entry) => {
                  const info = sourceInfo(entry.source);
                  const rowClass = info.tone === "alert" ? "fault-row-active" : "";
                  const time = entry.changedAt ?? entry.detectedAt;
                  const span = Math.max(entry.changes.length, 1);
                  const head = (
                    <>
                      <td rowSpan={span}>
                        <div className="fault-time">
                          <span className="fault-time-abs">{formatKst(time)}</span>
                          {entry.changedAt ? null : (
                            <span className="fault-time-rel">서버 확인 시각</span>
                          )}
                        </div>
                      </td>
                      <td rowSpan={span}>
                        <span className={`fault-status-chip ${TONE_CHIP[info.tone]}`} title={info.hint}>
                          {info.label}
                        </span>
                        {entry.actor ? (
                          <span className="device-settings-change-actor">
                            {actorLabel(entry.actor, entry.actorName)}
                          </span>
                        ) : null}
                      </td>
                    </>
                  );
                  if (entry.changes.length === 0) {
                    return [
                      <tr key={entry.id} className={rowClass}>
                        {head}
                        <td colSpan={4} className="device-settings-change-notecell">
                          {entry.note ?? "—"}
                        </td>
                      </tr>,
                    ];
                  }
                  return entry.changes.map((c, i) => {
                    const rowKey = `${entry.id}-${i}`;
                    const isPw = c.group === "hmi" && c.key === "password";
                    const hidden = isPw && !revealed.has(rowKey);
                    const show = (v: SettingValue) =>
                      hidden ? "••••" : valueLabel(c, v, load.moduleType);
                    return (
                    <tr key={rowKey} className={rowClass}>
                      {i === 0 ? head : null}
                      <td>
                        <span className="fault-module-badge">{moduleText(c)}</span>
                      </td>
                      <td>
                        {itemLabel(c, load.moduleType)}
                        {isPw ? (
                          <button
                            type="button"
                            className="device-hmi-pw-reveal"
                            aria-pressed={!hidden}
                            onClick={() => toggleReveal(rowKey)}
                          >
                            {hidden ? "보기" : "숨기기"}
                          </button>
                        ) : null}
                      </td>
                      <td>{show(c.from)}</td>
                      <td>
                        <strong>{show(c.to)}</strong>
                      </td>
                    </tr>
                  );
                  });
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
