"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  canonicalizeFieldValue,
  fieldsFromPayload,
  isModuleType,
  matchSelectOption,
  migrateBasicRowKeys,
  type BasicSettingRow,
  type DeviceSettingsSnapshot,
  type ModuleType,
  type SettingFieldDef,
  type SettingOption,
} from "../lib/deviceSettingsFields";
import { useWsEvents } from "../hooks/useWsEvents";
import { moduleStatusLabelKo, moduleStatusVariant } from "../lib/moduleStatus";
import {
  commandDeadlineMs,
  commandTtlText,
  fetchOpenCommand,
  useCommandWatch,
} from "../lib/commandExpiry";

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
  | { status: "empty" }
  | { status: "ready"; snapshot: DeviceSettingsSnapshot };

type StatusTone = "pending" | "ok" | "err" | "info";

export type StatusBanner = {
  tone: StatusTone;
  title: string;
  detail?: string;
  commandId?: string;
};

function toEditableRows(
  basic: BasicSettingRow[],
  fields: SettingFieldDef[],
): BasicSettingRow[] {
  return basic.map((row) => {
    const migrated = migrateBasicRowKeys(row);
    const next: BasicSettingRow = { mod: migrated.mod ?? 0 };
    for (const f of fields) {
      const v = migrated[f.key];
      if (v === undefined || v === null) {
        next[f.key] = f.kind === "select" ? (f.options?.[0]?.value ?? 0) : 0;
      } else {
        next[f.key] = canonicalizeFieldValue(f, v);
      }
    }
    return next;
  });
}

function valuesEqual(
  field: SettingFieldDef,
  a: unknown,
  b: unknown,
): boolean {
  if (field.kind === "select") {
    const ca = canonicalizeFieldValue(field, a);
    const cb = canonicalizeFieldValue(field, b);
    if (typeof ca === "string" && typeof cb === "string") {
      return ca.toLowerCase() === cb.toLowerCase();
    }
    return ca === cb;
  }
  const na = Number(a ?? 0);
  const nb = Number(b ?? 0);
  if (!Number.isFinite(na) || !Number.isFinite(nb)) return false;
  return na === nb;
}

function diffFields(
  original: BasicSettingRow,
  edited: BasicSettingRow,
  fields: SettingFieldDef[],
): Record<string, number | string> | null {
  const out: Record<string, number | string> = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    if (valuesEqual(f, original[f.key], edited[f.key])) continue;
    const next = canonicalizeFieldValue(f, edited[f.key]);
    out[f.key] = next;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Full visible row for setBasic — HMI ignores unchanged coils, so send the form as shown. */
/** 대기 중 setBasic 으로 보낸 값 (모듈 번호와 항목) */
type SentFields = { mod: number; fields: Record<string, unknown> };

/**
 * HMI가 아직 적용하지 않은 명령의 값을 그 모듈 줄에 덮어 보여 준다.
 * 새로고침하면 서버 스냅샷(적용 전 값)만 남기 때문이다. 그 줄에 있는 항목만 덮는다.
 */
function overlaySentFields(rows: BasicSettingRow[], sent: SentFields | null): BasicSettingRow[] {
  if (!sent) return rows;
  return rows.map((row) => {
    if (Number(row.mod) !== sent.mod) return row;
    const next: BasicSettingRow = { ...row };
    for (const [key, value] of Object.entries(sent.fields)) {
      if (key in next && (typeof value === "number" || typeof value === "string")) {
        next[key] = value;
      }
    }
    return next;
  });
}

function rowToSetBasicFields(
  row: BasicSettingRow,
  fields: SettingFieldDef[],
): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    out[f.key] = canonicalizeFieldValue(f, row[f.key]);
  }
  return out;
}

function formatSnapshotAbsolute(iso: string): string {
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

function formatSnapshotRelative(iso: string, nowMs: number): string {
  const diff = Math.max(0, nowMs - new Date(iso).getTime());
  const sec = Math.floor(diff / 1000);
  if (sec < 15) return "방금";
  if (sec < 60) return `${sec}초 전`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}분 전`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}시간 전`;
  const day = Math.floor(hr / 24);
  return `${day}일 전`;
}

export function StatusCard({ status }: { status: StatusBanner }) {
  return (
    <div
      className={`device-settings-status device-settings-status--${status.tone}`}
      role="status"
      aria-live="polite"
      aria-busy={status.tone === "pending"}
      title={status.detail ?? status.title}
    >
      <div className="device-settings-status-icon" aria-hidden>
        {status.tone === "pending" ? (
          <span className="device-settings-status-spinner" />
        ) : status.tone === "ok" ? (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : status.tone === "err" ? (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v5M12 16h.01" strokeLinecap="round" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4M12 16h.01" strokeLinecap="round" />
          </svg>
        )}
      </div>
      <div className="device-settings-status-body">
        <p className="device-settings-status-title">{status.title}</p>
        {status.detail ? (
          <p className="device-settings-status-detail">{status.detail}</p>
        ) : null}
      </div>
    </div>
  );
}

function SettingsDropdown({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: SettingOption[];
  value: string | number | undefined;
  disabled: boolean;
  onChange: (value: string | number) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <div className="device-settings-dropdown" ref={rootRef}>
      <button
        type="button"
        className={`device-settings-dropdown-btn${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="device-settings-dropdown-value">
          {selected?.label ?? "—"}
        </span>
        <span className="device-settings-dropdown-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open ? (
        <ul className="device-settings-dropdown-menu" role="listbox">
          {options.map((o) => {
            const active = selected != null && o.value === selected.value;
            return (
              <li key={String(o.value)}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`device-settings-dropdown-item${active ? " active" : ""}`}
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                >
                  {o.label}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export default function DeviceSettingsPanel({
  installationId,
  requestedBy,
  numOfMods,
  moduleStatus,
  moduleCapacity,
  capUnit = "kvar",
}: Props) {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [rows, setRows] = useState<BasicSettingRow[]>([]);
  const [baseline, setBaseline] = useState<BasicSettingRow[]>([]);
  const [selectedMod, setSelectedMod] = useState(0);
  /** 기본(보상 기능·운전 설정) / 보호·고급 설정 탭 */
  const [fieldTab, setFieldTab] = useState<"main" | "advanced">("main");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<StatusBanner | null>(null);
  const [pendingCommandId, setPendingCommandId] = useState<string | null>(null);
  /** 대기 중인 명령의 만료 판단 시각과 유효시간 문구 */
  const [pendingExpiry, setPendingExpiry] = useState<{ deadline: number; ttl: string } | null>(null);

  const moduleType: ModuleType | null =
    load.status === "ready" && isModuleType(load.snapshot.moduleType)
      ? load.snapshot.moduleType
      : null;

  const fieldDefs = useMemo(() => {
    if (!moduleType || load.status !== "ready") return [];
    return fieldsFromPayload(moduleType, load.snapshot.basic);
  }, [moduleType, load]);

  const snapshotUpdatedAtRef = useRef<string | null>(null);
  const baselineAtCommandRef = useRef<string | null>(null);
  const settledOkRef = useRef(false);
  const syncInFlightRef = useRef(false);
  const syncTokenRef = useRef(0);
  const pendingCommandIdRef = useRef<string | null>(null);
  pendingCommandIdRef.current = pendingCommandId;
  /** 대기 중 명령으로 보낸 값: 스냅샷을 다시 받아도 칸에는 이 값을 보여 준다 */
  const pendingSentRef = useRef<SentFields | null>(null);

  const applySnapshot = useCallback((settings: DeviceSettingsSnapshot) => {
    const mt = isModuleType(settings.moduleType)
      ? settings.moduleType
      : "v1v2";
    const migratedBasic = settings.basic.map(migrateBasicRowKeys);
    const fields = fieldsFromPayload(mt, migratedBasic);
    const editable = toEditableRows(migratedBasic, fields);
    const snapshot = { ...settings, moduleType: mt, basic: migratedBasic };
    snapshotUpdatedAtRef.current = snapshot.updatedAt;
    setLoad({ status: "ready", snapshot });
    setRows(overlaySentFields(editable, pendingCommandIdRef.current ? pendingSentRef.current : null));
    setBaseline(editable.map((r) => ({ ...r })));
    setSelectedMod((prev) =>
      editable.some((r) => Number(r.mod) === prev)
        ? prev
        : Number(editable[0]?.mod ?? 0),
    );
    return snapshot;
  }, []);

  /** Returns applied snapshot, or null on empty/error. */
  const fetchSettings = useCallback(async (): Promise<DeviceSettingsSnapshot | null> => {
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
        return null;
      }
      if (!data.settings || !Array.isArray(data.settings.basic)) {
        setLoad({ status: "empty" });
        setRows([]);
        setBaseline([]);
        return null;
      }
      return applySnapshot(data.settings);
    } catch {
      setLoad({ status: "empty" });
      setStatus({
        tone: "err",
        title: "네트워크 오류",
        detail: "설정 스냅샷을 불러오지 못했습니다.",
      });
      return null;
    }
  }, [installationId, applySnapshot]);

  /**
   * Poll until DB snapshot updatedAt moves past baseline from command send time.
   */
  const syncSnapshotAfterCommand = useCallback(
    async (opts: {
      commandId: string;
      sinceUpdatedAt: string | null;
      token: number;
    }) => {
      const delaysMs = [0, 400, 1200, 2500, 5000, 8000];
      for (let i = 0; i < delaysMs.length; i++) {
        if (syncTokenRef.current !== opts.token || settledOkRef.current) return;
        const wait = delaysMs[i];
        if (wait > 0) {
          await new Promise((r) => window.setTimeout(r, wait - (delaysMs[i - 1] ?? 0)));
        }
        if (syncTokenRef.current !== opts.token || settledOkRef.current) return;
        const snap = await fetchSettings();
        if (!snap) continue;
        const fresh =
          !opts.sinceUpdatedAt ||
          new Date(snap.updatedAt).getTime() >
            new Date(opts.sinceUpdatedAt).getTime();
        if (fresh) {
          settledOkRef.current = true;
          syncInFlightRef.current = false;
          setStatus({
            tone: "ok",
            title: "설정 동기화 완료",
            detail: `스냅샷 ${formatSnapshotRelative(snap.updatedAt, Date.now())} · ${formatSnapshotAbsolute(snap.updatedAt)}`,
            commandId: opts.commandId,
          });
          return;
        }
      }
      if (syncTokenRef.current !== opts.token || settledOkRef.current) return;
      syncInFlightRef.current = false;
      setStatus({
        tone: "err",
        title: "스냅샷이 아직 갱신되지 않음",
        detail:
          "HMI setBasic 후 POST /receiver/settings 가 이 설치에 저장됐는지 확인하세요.",
        commandId: opts.commandId,
      });
    },
    [fetchSettings],
  );

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  useWsEvents((msg) => {
    if (
      msg.type === "settings_updated" &&
      msg.installationId === installationId
    ) {
      void fetchSettings().then((snap) => {
        if (!snap || !syncInFlightRef.current) return;
        const baseline = baselineAtCommandRef.current;
        const fresh =
          !baseline ||
          new Date(snap.updatedAt).getTime() > new Date(baseline).getTime();
        if (!fresh) return;
        settledOkRef.current = true;
        syncInFlightRef.current = false;
        setStatus({
          tone: "ok",
          title: "설정 동기화 완료",
          detail: `스냅샷 ${formatSnapshotRelative(snap.updatedAt, Date.now())}`,
        });
      });
      return;
    }
    if (
      msg.type === "command_acked" &&
      msg.installationId === installationId &&
      pendingCommandIdRef.current &&
      msg.commandId === pendingCommandIdRef.current
    ) {
      onCommandDone(msg.commandId, msg.status, null);
    }
  });

  /** 대기 중 명령이 끝남: 실시간 알림(command_acked) 또는 직접 확인(useCommandWatch) */
  const onCommandDone = (cmdId: string, status: string, ackMessage: string | null) => {
    if (pendingCommandIdRef.current !== cmdId) return;
    pendingCommandIdRef.current = null;
    pendingSentRef.current = null;
    const since = baselineAtCommandRef.current;
    setPendingCommandId(null);
    if (status !== "acked") {
      syncInFlightRef.current = false;
      settledOkRef.current = false;
      syncTokenRef.current += 1;
      setStatus(
        status === "expired"
          ? {
              tone: "err",
              title: "설정 적용 만료",
              detail: `HMI가 ${pendingExpiry?.ttl ?? "유효시간"} 안에 명령을 가져가지 않았습니다. HMI 통신 상태를 확인한 뒤 다시 적용하세요.`,
              commandId: cmdId,
            }
          : {
              tone: "err",
              title: status === "cancelled" ? "설정 적용 취소됨" : "설정 적용 실패",
              detail: ackMessage
                ? `HMI 응답: ${ackMessage}`
                : "HMI가 명령을 거절했거나 실행에 실패했습니다.",
              commandId: cmdId,
            },
      );
      return;
    }
    if (settledOkRef.current) return;
    const token = ++syncTokenRef.current;
    setStatus({
      tone: "pending",
      title: "설정 적용 완료",
      detail: "HMI 스냅샷 동기화 중…",
      commandId: cmdId,
    });
    void syncSnapshotAfterCommand({
      commandId: cmdId,
      sinceUpdatedAt: since,
      token,
    });
  };

  useCommandWatch(pendingCommandId, pendingExpiry?.deadline ?? null, (status, ackMessage) => {
    if (pendingCommandId) onCommandDone(pendingCommandId, status, ackMessage);
  });

  // 새로고침·다시 열기: 아직 HMI가 끝내지 않은 setBasic 이 있으면 잠금과 안내를 이어 간다.
  useEffect(() => {
    let cancelled = false;
    void fetchOpenCommand(installationId, "setBasic").then((cmd) => {
      if (cancelled || !cmd || pendingCommandIdRef.current) return;
      const ttl = commandTtlText(cmd.createdAt, cmd.expiresAt);
      pendingCommandIdRef.current = cmd.id;
      settledOkRef.current = false;
      syncInFlightRef.current = true;
      syncTokenRef.current += 1;
      // 명령을 만든 뒤 들어온 스냅샷이어야 「동기화 완료」로 본다.
      baselineAtCommandRef.current = cmd.createdAt;
      setPendingExpiry({ deadline: commandDeadlineMs(cmd.expiresAt), ttl });
      setPendingCommandId(cmd.id);
      if (cmd.module !== null && cmd.fields) {
        const sent: SentFields = { mod: cmd.module, fields: cmd.fields };
        pendingSentRef.current = sent;
        setRows((prev) => overlaySentFields(prev, sent));
        setSelectedMod(cmd.module);
      }
      const keys = cmd.fields ? Object.keys(cmd.fields) : [];
      const modText = cmd.module !== null ? `M${cmd.module + 1} ` : "";
      setStatus({
        tone: "pending",
        title: cmd.status === "sent" ? "설정 적용 중" : "설정 적용 대기 중",
        detail: `${modText}${keys.length ? `전송 ${keys.join(", ")} · ` : ""}HMI가 처리하면 잠금이 풀립니다(명령 유효 ${ttl}).`,
        commandId: cmd.id,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [installationId]);

  const currentRow = rows.find((r) => Number(r.mod) === selectedMod) ?? rows[0];
  const currentBaseline =
    baseline.find((r) => Number(r.mod) === selectedMod) ?? baseline[0];

  const updateField = (key: string, value: number | string) => {
    setRows((prev) =>
      prev.map((row) =>
        Number(row.mod) === selectedMod ? { ...row, [key]: value } : row,
      ),
    );
  };

  const save = async () => {
    if (!currentRow || !currentBaseline || fieldDefs.length === 0) return;
    const diff = diffFields(currentBaseline, currentRow, fieldDefs);
    if (!diff) {
      setStatus({ tone: "info", title: "변경된 항목이 없습니다." });
      return;
    }
    const fields = rowToSetBasicFields(currentRow, fieldDefs);
    setBusy(true);
    setStatus(null);
    settledOkRef.current = false;
    syncInFlightRef.current = true;
    syncTokenRef.current += 1;
    baselineAtCommandRef.current = snapshotUpdatedAtRef.current;
    try {
      const res = await fetch("/api/receiver/commands/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          installationId,
          module: selectedMod,
          power: "setBasic",
          fields,
          ...(moduleType ? { moduleType } : {}),
          ...(requestedBy ? { requestedBy } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        code?: string;
        command?: { id: string; createdAt?: string; expiresAt?: string | null };
      };
      if (!res.ok) {
        syncInFlightRef.current = false;
        setStatus({
          tone: "err",
          title: "명령 등록 실패",
          detail: data.message ?? data.code ?? `HTTP ${res.status}`,
        });
        return;
      }
      const id = data.command?.id ?? "";
      const ttl = commandTtlText(data.command?.createdAt, data.command?.expiresAt);
      pendingSentRef.current = id ? { mod: selectedMod, fields } : null;
      setPendingExpiry({ deadline: commandDeadlineMs(data.command?.expiresAt), ttl });
      setPendingCommandId(id || null);
      setStatus({
        tone: "pending",
        title: "설정 적용 대기 중",
        detail: `전송 ${Object.keys(fields).join(", ")} · HMI가 다음 폴링에서 적용합니다(명령 유효 ${ttl}).`,
        commandId: id || undefined,
      });
    } catch {
      syncInFlightRef.current = false;
      setStatus({ tone: "err", title: "네트워크 오류" });
    } finally {
      setBusy(false);
    }
  };

  const commandLocked = busy || pendingCommandId !== null;
  const moduleNo = (currentRow ? Number(currentRow.mod) : selectedMod) + 1;
  const saveLabel = busy
    ? "등록 중…"
    : pendingCommandId
      ? "HMI 응답 대기 중…"
      : `모듈 ${moduleNo} 변경사항 적용`;
  const editableFields = fieldDefs.filter((f) => !f.readOnly);
  const mainFields = editableFields.filter((f) => f.group !== "advanced");
  const switchFields = mainFields.filter((f) => f.kind === "switch");
  const compValues = mainFields.filter((f) => f.kind !== "switch" && f.group === "comp");
  const valueFields = mainFields.filter((f) => f.kind !== "switch" && f.group !== "comp");
  const advancedFields = editableFields.filter((f) => f.group === "advanced");
  const advancedSwitches = advancedFields.filter((f) => f.kind === "switch");
  const advancedValues = advancedFields.filter((f) => f.kind !== "switch");
  const isChanged = (f: SettingFieldDef) =>
    currentRow != null &&
    currentBaseline != null &&
    !valuesEqual(f, currentBaseline[f.key], currentRow[f.key]);
  const mainChanged = mainFields.some(isChanged);
  const advancedChanged = advancedFields.some(isChanged);
  const activeTab = advancedFields.length > 0 ? fieldTab : "main";
  const dirty =
    currentRow != null &&
    currentBaseline != null &&
    diffFields(currentBaseline, currentRow, fieldDefs) !== null;

  if (load.status === "loading") {
    return (
      <section className="device-settings-section">
        <div className="chart-card chart-card-wide device-settings-panel">
          <div className="device-settings-panel-head">
            <h3 className="chart-title">기본 설정</h3>
          </div>
          <p className="device-settings-empty">설정 스냅샷 불러오는 중…</p>
        </div>
      </section>
    );
  }

  if (load.status === "empty" || !moduleType || !currentRow) {
    return (
      <section className="device-settings-section">
        <div className="chart-card chart-card-wide device-settings-panel">
          <div className="device-settings-panel-head">
            <h3 className="chart-title">기본 설정</h3>
          </div>
          {status ? <StatusCard status={status} /> : null}
          <p className="device-settings-empty">
            스냅샷이 없습니다. 위 「갱신」으로 HMI에서 받아 오세요.
            {numOfMods != null ? ` (텔레메트리 모듈 수: ${numOfMods})` : null}
          </p>
        </div>
      </section>
    );
  }

  if (fieldDefs.length === 0) {
    return (
      <section className="device-settings-section">
        <div className="chart-card chart-card-wide device-settings-panel">
          <div className="device-settings-panel-head">
            <h3 className="chart-title">기본 설정</h3>
          </div>
          {status ? <StatusCard status={status} /> : null}
          <p className="device-settings-empty">
            이 moduleType({moduleType})용 필드가 스냅샷에 없습니다. 「갱신」으로
            다시 받으세요.
          </p>
        </div>
      </section>
    );
  }

  const renderSwitch = (f: SettingFieldDef) => {
    const on = Number(currentRow[f.key] ?? 0) !== 0;
    const changed =
      currentBaseline != null &&
      !valuesEqual(f, currentBaseline[f.key], currentRow[f.key]);
    return (
      <button
        key={f.key}
        type="button"
        role="switch"
        aria-checked={on}
        title={f.hint}
        className={`dsf-switch-card${on ? " on" : ""}${changed ? " changed" : ""}`}
        disabled={commandLocked}
        onClick={() => updateField(f.key, on ? 0 : 1)}
      >
        <span className="dsf-switch-label">{f.label}</span>
        <span className="mpw-toggle-track" aria-hidden>
          <span className="mpw-toggle-thumb" />
        </span>
        <span className="dsf-switch-state">{on ? "ON" : "OFF"}</span>
      </button>
    );
  };

  const renderValue = (f: SettingFieldDef) => {
    const changed =
      currentBaseline != null &&
      !valuesEqual(f, currentBaseline[f.key], currentRow[f.key]);
    const fieldClass = `dsf-field${changed ? " changed" : ""}`;
    if (f.kind === "select" && f.options?.length) {
      const matched = matchSelectOption(f, currentRow[f.key]);
      const useSegment = f.options.length <= 2;
      const wide = f.options.length > 6;
      if (useSegment) {
        return (
          <div key={f.key} className={fieldClass} title={f.hint}>
            <span className="dsf-label">{f.label}</span>
            <div
              className="dsf-segment"
              role="radiogroup"
              aria-label={f.label}
            >
              {f.options.map((o) => {
                const active = matched != null && o.value === matched.value;
                return (
                  <button
                    key={String(o.value)}
                    type="button"
                    role="radio"
                    className={`dsf-segment-btn${active ? " active" : ""}`}
                    aria-checked={active}
                    disabled={commandLocked}
                    onClick={() => updateField(f.key, o.value)}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      }
      return (
        <div
          key={f.key}
          className={`${fieldClass}${wide ? " dsf-field--wide" : ""}`}
          title={f.hint}
        >
          <span className="dsf-label">{f.label}</span>
          <SettingsDropdown
            label={f.label}
            options={f.options}
            value={matched?.value}
            disabled={commandLocked}
            onChange={(next) => updateField(f.key, next)}
          />
        </div>
      );
    }
    const raw = Number(currentRow[f.key] ?? 0);
    return (
      <label key={f.key} className={fieldClass} title={f.hint}>
        <span className="dsf-label">{f.label}</span>
        <input
          type="number"
          className="dsf-input"
          step={f.step ?? 1}
          min={f.min}
          max={f.max}
          value={Number.isFinite(raw) ? raw : 0}
          disabled={commandLocked}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) updateField(f.key, n);
          }}
        />
      </label>
    );
  };

  return (
    <section className="device-settings-section" aria-label="모듈 기본 설정">
      <div className="chart-card chart-card-wide device-settings-panel">
        {status ? <StatusCard status={status} /> : null}

        {advancedFields.length > 0 || rows.length > 1 ? (
          <div className="dsf-tabbar">
            {advancedFields.length > 0 ? (
              <div className="dsf-tabs" role="tablist" aria-label="설정 묶음">
                {(
                  [
                    ["main", "보상·운전 설정", mainChanged],
                    ["advanced", "보호·고급 설정", advancedChanged],
                  ] as const
                ).map(([key, label, changed]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === key}
                    className={`dsf-tab${activeTab === key ? " active" : ""}`}
                    onClick={() => setFieldTab(key)}
                  >
                    {label}
                    {changed ? <span className="dsf-tab-dot" aria-label="바뀐 항목 있음" /> : null}
                  </button>
                ))}
              </div>
            ) : null}
            {rows.length > 1 ? (
              <div className="dsf-mod-picker" role="tablist" aria-label="모듈 선택">
                {rows.map((row) => {
                  const mod = Number(row.mod);
                  const code = moduleStatus?.[mod];
                  const cap = moduleCapacity?.[mod];
                  const tip = [
                    `${mod + 1}번 모듈`,
                    cap != null && cap > 0 ? `${cap}${capUnit}` : null,
                    moduleStatusLabelKo(code),
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  const active = mod === selectedMod;
                  return (
                    <button
                      key={mod}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      title={tip}
                      className={`dsf-mod-btn${active ? " active" : ""}`}
                      onClick={() => setSelectedMod(mod)}
                    >
                      <span
                        className={`dsf-mod-dot dsf-mod-dot--${moduleStatusVariant(code)}`}
                        aria-hidden
                      />
                      M{mod + 1}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {activeTab === "main" ? (
          <>
            {switchFields.length > 0 || compValues.length > 0 ? (
              <div className="dsf-group">
                <h4 className="dsf-group-title">보상 기능</h4>
                {switchFields.length > 0 ? (
                  <div className="dsf-switch-row">{switchFields.map(renderSwitch)}</div>
                ) : null}
                {compValues.length > 0 ? (
                  <div className="dsf-grid dsf-grid--under-switches">{compValues.map(renderValue)}</div>
                ) : null}
              </div>
            ) : null}
            {valueFields.length > 0 ? (
              <div className="dsf-group">
                <h4 className="dsf-group-title">운전 설정</h4>
                <div className="dsf-grid">{valueFields.map(renderValue)}</div>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {advancedSwitches.length > 0 ? (
              <div className="dsf-group">
                <h4 className="dsf-group-title">보호 스위치</h4>
                <div className="dsf-switch-row">{advancedSwitches.map(renderSwitch)}</div>
              </div>
            ) : null}
            {advancedValues.length > 0 ? (
              <div className="dsf-group">
                <h4 className="dsf-group-title">고급 값</h4>
                <div className="dsf-grid">{advancedValues.map(renderValue)}</div>
              </div>
            ) : null}
          </>
        )}

        {editableFields.length > 0 ? (
        <div className="device-settings-actions dsf-actions">
          <button
            type="button"
            className="device-settings-save"
            disabled={commandLocked}
            onClick={() => void save()}
          >
            {saveLabel}
          </button>
          {dirty && !commandLocked ? (
            <span className="dsf-dirty-note">바뀐 항목이 있습니다 · 적용해야 HMI에 반영됩니다</span>
          ) : null}
        </div>
        ) : null}
      </div>
    </section>
  );
}

