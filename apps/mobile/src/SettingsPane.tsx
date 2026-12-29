import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { ApiError, fetchLastCommand, fetchSettings, type DeviceCommand, type OtaBusy } from "./api";
import { OperationSection, RemoteWindowCard } from "./ControlPane";
import FirmwareSettings from "./FirmwareSettings";
import HarmonicSettings from "./HarmonicSettings";
import { Button, NoticeCard, Note, NUMBER_KEYBOARD, Panel } from "./controls";
import { Chips } from "./parts";
import {
  canonicalizeFieldValue,
  fieldsFromPayload,
  isModuleType,
  LTE_POST_PERIODS_MIN,
  matchSelectOption,
  migrateBasicRowKeys,
  moduleTypeLabel,
  type BasicSettingRow,
  type DeviceSettingsSnapshot,
  type SettingFieldDef,
} from "./shared/lib/deviceSettingsFields";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import { formatLastSeen } from "./shared/lib/lteSignal";
import { moduleStatusLabelKo } from "./shared/lib/moduleStatus";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors, monoFont } from "./theme";
import { useCommand } from "./useCommand";
import { useSignedIn } from "./useSession";

/**
 * 관리자 설정 (웹 장비 상세 > 설정 탭의 기본 설정 · LTE 통신 · HMI 비밀번호).
 * 값은 HMI가 올린 설정 스냅샷으로 보여 주고, 바꾸면 명령(setBasic / setLte / setPassword)을 보낸다.
 * 값을 바꾸는 명령은 모두 확인 창을 거친다.
 */

type Section = "operation" | "basic" | "harmonic" | "lte" | "password" | "firmware";

const SECTIONS: { id: Section; label: string }[] = [
  { id: "operation", label: "운전" },
  { id: "basic", label: "기본" },
  { id: "harmonic", label: "고조파" },
  { id: "lte", label: "LTE 주기" },
  { id: "password", label: "비밀번호" },
  { id: "firmware", label: "펌웨어" },
];

/** 명령이 끝난 뒤 새 스냅샷이 들어왔는지 다시 볼 간격 */
const FRESH_DELAYS_MS = [0, 1500, 4000, 8000, 15000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function SettingsPane({
  device,
  onApplied,
}: {
  device: DeviceWithInstallation;
  /** 운전 명령이 끝나면 장비 값을 다시 받는다 */
  onApplied: () => void;
}) {
  const { token, expire } = useSignedIn();
  const id = device.installationId;
  const [section, setSection] = useState<Section>("operation");
  /** undefined = 불러오는 중, null = 스냅샷 없음 */
  const [snapshot, setSnapshot] = useState<DeviceSettingsSnapshot | null | undefined>(undefined);
  const [loadError, setLoadError] = useState("");
  const [ota, setOta] = useState<OtaBusy>({ busy: false });
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const reload = useCallback(async (): Promise<DeviceSettingsSnapshot | null | undefined> => {
    try {
      const { snapshot: next, ota: nextOta } = await fetchSettings(token, id);
      setSnapshot(next);
      setOta(nextOta);
      setLoadError("");
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setLoadError(err instanceof Error ? err.message : "설정을 불러오지 못했습니다.");
      return snapshotRef.current;
    }
  }, [token, id, expire]);

  /** 명령이 끝난 뒤: since 이후의 스냅샷이 오고 accept 를 만족할 때까지 잠시 다시 받는다 */
  const waitFresh = useCallback(
    async (since: string | null, accept: (s: DeviceSettingsSnapshot) => boolean = () => true) => {
      let elapsed = 0;
      for (const at of FRESH_DELAYS_MS) {
        await sleep(at - elapsed);
        elapsed = at;
        const snap = await reload();
        if (snap && (!since || Date.parse(snap.updatedAt) > Date.parse(since)) && accept(snap)) {
          return snap;
        }
      }
      return null;
    },
    [reload],
  );

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return (
    <>
      <RemoteWindowCard installationId={id} />
      <Chips items={SECTIONS} value={section} onChange={setSection} label="설정 종류" />
      {section !== "operation" && section !== "firmware" && <SyncCard id={id} snapshot={snapshot} waitFresh={waitFresh} />}
      {section !== "operation" && section !== "firmware" && loadError ? (
        <NoticeCard notice={{ tone: "err", title: "설정을 불러오지 못했습니다", detail: loadError }} />
      ) : null}
      {section === "operation" ? (
        <OperationSection device={device} onApplied={onApplied} />
      ) : section === "firmware" ? (
        <FirmwareSettings device={device} />
      ) : snapshot === undefined ? (
        <Panel>
          <Note>설정 불러오는 중…</Note>
        </Panel>
      ) : section === "basic" ? (
        <BasicSettings device={device} snapshot={snapshot} waitFresh={waitFresh} />
      ) : section === "harmonic" ? (
        <HarmonicSettings device={device} snapshot={snapshot} ota={ota} waitFresh={waitFresh} />
      ) : section === "lte" ? (
        <LteSettings id={id} snapshot={snapshot} waitFresh={waitFresh} />
      ) : (
        <PasswordSettings id={id} snapshot={snapshot} reload={reload} />
      )}
    </>
  );
}

export type WaitFresh = (
  since: string | null,
  accept?: (s: DeviceSettingsSnapshot) => boolean,
) => Promise<DeviceSettingsSnapshot | null>;

/* ── 설정값 갱신 (refreshSettings) ─────────────────────────────────── */

function SyncCard({
  id,
  snapshot,
  waitFresh,
}: {
  id: string;
  snapshot: DeviceSettingsSnapshot | null | undefined;
  waitFresh: WaitFresh;
}) {
  const sinceRef = useRef<string | null>(null);
  const cmd = useCommand(id, "refreshSettings", "설정값 갱신", (status) => {
    if (status !== "acked") return;
    cmd.setNotice({ tone: "pending", title: "HMI가 보냈습니다", detail: "새 설정값을 받는 중…" });
    void waitFresh(sinceRef.current).then((snap) =>
      cmd.setNotice(
        snap
          ? { tone: "ok", title: "설정값 갱신 완료", detail: "HMI의 현재 설정값을 받았습니다." }
          : {
              tone: "err",
              title: "설정값이 아직 그대로임",
              detail: "HMI가 응답했지만 새 설정값이 아직 저장되지 않았습니다. 잠시 뒤 다시 확인하세요.",
            },
      ),
    );
  });

  const mt = snapshot && isModuleType(snapshot.moduleType) ? moduleTypeLabel(snapshot.moduleType) : null;
  const at = snapshot ? formatKstMonthDayTime(snapshot.updatedAt) : null;

  return (
    <>
      <Panel
        title="설정값 갱신"
        right={
          <Button
            label="HMI에서 받기"
            disabled={cmd.busy}
            onPress={() => {
              sinceRef.current = snapshot?.updatedAt ?? null;
              void cmd.send({ module: 0 });
            }}
          />
        }
      >
        <Note>
          {snapshot
            ? `${mt ? `${mt} · ` : ""}마지막으로 받은 설정 ${at} (${formatLastSeen(snapshot.updatedAt)})`
            : snapshot === null
              ? "아직 받은 설정이 없습니다. 「HMI에서 받기」를 누르세요."
              : "불러오는 중…"}
        </Note>
      </Panel>
      {cmd.notice && <NoticeCard notice={cmd.notice} onCancel={cmd.cancel} />}
    </>
  );
}

/* ── 기본 설정 (setBasic) ──────────────────────────────────────────── */

type Draft = Record<string, number | string>;

type ValidChange = { field: SettingFieldDef; next: number | string; invalid: false };
type Change = ValidChange | { field: SettingFieldDef; invalid: true };

function toEditableRow(row: BasicSettingRow, fields: SettingFieldDef[]): BasicSettingRow {
  const migrated = migrateBasicRowKeys(row);
  const next: BasicSettingRow = { mod: migrated.mod ?? 0 };
  for (const f of fields) {
    const v = migrated[f.key];
    next[f.key] =
      v === undefined || v === null
        ? f.kind === "select"
          ? (f.options?.[0]?.value ?? 0)
          : 0
        : canonicalizeFieldValue(f, v);
  }
  return next;
}

function valuesEqual(field: SettingFieldDef, a: unknown, b: unknown): boolean {
  if (field.kind === "select") {
    const ca = canonicalizeFieldValue(field, a);
    const cb = canonicalizeFieldValue(field, b);
    if (typeof ca === "string" && typeof cb === "string") return ca.toLowerCase() === cb.toLowerCase();
    return ca === cb;
  }
  const na = Number(a ?? 0);
  const nb = Number(b ?? 0);
  return Number.isFinite(na) && Number.isFinite(nb) && na === nb;
}

/** 숫자 칸의 글자를 숫자로. 비었거나 숫자가 아니면 null */
const parseNumber = (text: string): number | null => {
  const t = text.trim();
  if (t === "" || t === "-" || t === ".") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

function displayValue(field: SettingFieldDef, value: unknown): string {
  if (field.kind === "switch") return Number(value ?? 0) !== 0 ? "ON" : "OFF";
  if (field.kind === "select") return matchSelectOption(field, value)?.label ?? String(value ?? "—");
  return String(value ?? "—");
}

function BasicSettings({
  device,
  snapshot,
  waitFresh,
}: {
  device: DeviceWithInstallation;
  snapshot: DeviceSettingsSnapshot | null;
  waitFresh: WaitFresh;
}) {
  const id = device.installationId;
  const moduleType = snapshot && isModuleType(snapshot.moduleType) ? snapshot.moduleType : null;
  const fields = useMemo(
    () => (snapshot && moduleType ? fieldsFromPayload(moduleType, snapshot.basic.map(migrateBasicRowKeys)) : []),
    [snapshot, moduleType],
  );
  const rows = useMemo(
    () => (snapshot ? snapshot.basic.map((r) => toEditableRow(r, fields)) : []),
    [snapshot, fields],
  );
  const [selectedMod, setSelectedMod] = useState(0);
  const [group, setGroup] = useState<"main" | "advanced">("main");
  /** 모듈별로 고친 값. 숫자 칸은 입력 중인 글자 그대로 둔다 */
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const sinceRef = useRef<string | null>(null);

  const cmd = useCommand(id, "setBasic", "설정 적용", (status, run) => {
    if (status !== "acked") return;
    cmd.setNotice({ tone: "pending", title: "HMI가 적용했습니다", detail: "바뀐 설정값을 받는 중…" });
    void waitFresh(sinceRef.current).then((snap) => {
      if (run.module !== null) setDrafts((d) => ({ ...d, [run.module as number]: {} }));
      cmd.setNotice(
        snap
          ? { tone: "ok", title: "설정 적용 완료", detail: "HMI가 적용한 값으로 화면을 바꿨습니다." }
          : {
              tone: "err",
              title: "설정값이 아직 그대로임",
              detail: "HMI가 적용했다고 응답했지만 새 설정값이 아직 오지 않았습니다. 「HMI에서 받기」로 확인하세요.",
            },
      );
    });
  });

  if (!snapshot || !moduleType) {
    return (
      <Panel title="기본 설정">
        <Note>받은 설정이 없습니다. 위 「HMI에서 받기」를 누르세요.</Note>
      </Panel>
    );
  }
  if (fields.length === 0 || rows.length === 0) {
    return (
      <Panel title="기본 설정">
        <Note>이 장비({moduleType})의 설정 항목이 없습니다. 「HMI에서 받기」로 다시 받으세요.</Note>
      </Panel>
    );
  }

  const row = rows.find((r) => Number(r.mod) === selectedMod) ?? rows[0];
  const mod = Number(row.mod);
  const running = cmd.running;
  /** 대기 중인 명령으로 보낸 값은 적용 전이라도 그 값으로 보여 준다 */
  const sent = running && running.module === mod ? (running.fields ?? {}) : {};
  const draft = drafts[mod] ?? {};
  const locked = cmd.busy;

  const valueOf = (f: SettingFieldDef): number | string => {
    if (f.key in sent) return sent[f.key] as number | string;
    if (f.key in draft) return draft[f.key];
    return row[f.key] as number | string;
  };
  const editable = fields.filter((f) => !f.readOnly);
  const changes = editable.flatMap((f): Change[] => {
    if (!(f.key in draft)) return [];
    const v = draft[f.key];
    const next = f.kind === "number" ? parseNumber(String(v)) : v;
    if (next === null) return [{ field: f, invalid: true }];
    return valuesEqual(f, row[f.key], next) ? [] : [{ field: f, next, invalid: false }];
  });
  const invalid = changes.some((c) => c.invalid);
  const changed = changes.filter((c): c is ValidChange => !c.invalid);

  const setValue = (key: string, value: number | string) =>
    setDrafts((d) => ({ ...d, [mod]: { ...(d[mod] ?? {}), [key]: value } }));

  const apply = () => {
    if (invalid || changed.length === 0) return;
    const lines = changed
      .map((c) => `${c.field.label}: ${displayValue(c.field, row[c.field.key])} → ${displayValue(c.field, c.next)}`)
      .join("\n");
    Alert.alert(
      `모듈 ${mod + 1} 설정을 바꿀까요?`,
      `${device.installation.site.name} · ${device.installation.label}\n\n${lines}`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "적용",
          onPress: () => {
            // HMI는 바뀌지 않은 값은 무시하므로 화면의 한 줄을 통째로 보낸다 (웹과 같음)
            const fieldsOut: Record<string, number | string> = {};
            for (const f of editable) {
              const hit = changed.find((c) => c.field.key === f.key);
              fieldsOut[f.key] = canonicalizeFieldValue(f, hit ? hit.next : row[f.key]);
            }
            sinceRef.current = snapshot.updatedAt;
            void cmd.send({ module: mod, fields: fieldsOut, moduleType });
          },
        },
      ],
    );
  };

  const main = editable.filter((f) => f.group !== "advanced");
  const advanced = editable.filter((f) => f.group === "advanced");
  const shown = advanced.length > 0 && group === "advanced" ? advanced : main;
  const switches = shown.filter((f) => f.kind === "switch");
  const values = shown.filter((f) => f.kind !== "switch");

  return (
    <>
      {cmd.notice && <NoticeCard notice={cmd.notice} onCancel={cmd.cancel} />}
      <Panel title="기본 설정">
        {rows.length > 1 && (
          <Chips
            label="모듈 선택"
            value={String(mod)}
            onChange={(v) => setSelectedMod(Number(v))}
            items={rows.map((r) => {
              const m = Number(r.mod);
              const dirty = Object.keys(drafts[m] ?? {}).length > 0;
              return { id: String(m), label: `M${m + 1}${dirty ? " •" : ""}` };
            })}
          />
        )}
        <Note>
          모듈 {mod + 1} · {moduleStatusLabelKo(device.moduleStatus?.[mod])}
          {running ? " · 적용 대기 중에는 바꿀 수 없습니다" : ""}
        </Note>
        {advanced.length > 0 && (
          <Chips
            label="설정 묶음"
            value={group}
            onChange={setGroup}
            items={[
              { id: "main", label: "보상·운전" },
              { id: "advanced", label: "보호·고급" },
            ]}
          />
        )}

        {switches.map((f) => {
          const on = Number(valueOf(f) ?? 0) !== 0;
          const isChanged = changed.some((c) => c.field.key === f.key);
          return (
            <FieldRow key={f.key} label={f.label} changed={isChanged}>
              <Pressable
                style={[styles.switch, on && styles.switchOn, locked && styles.disabled]}
                disabled={locked}
                onPress={() => setValue(f.key, on ? 0 : 1)}
                accessibilityRole="switch"
                accessibilityLabel={f.label}
                accessibilityState={{ checked: on, disabled: locked }}
              >
                <Text style={[styles.switchText, on && styles.switchTextOn]}>{on ? "ON" : "OFF"}</Text>
              </Pressable>
            </FieldRow>
          );
        })}

        {values.map((f) => {
          const isChanged = changed.some((c) => c.field.key === f.key);
          const bad = changes.some((c) => c.field.key === f.key && c.invalid);
          if (f.kind === "select" && f.options?.length) {
            const current = matchSelectOption(f, valueOf(f))?.value;
            return (
              <FieldRow key={f.key} label={f.label} changed={isChanged} stacked>
                <View style={styles.options}>
                  {f.options.map((o) => {
                    const active = o.value === current;
                    return (
                      <Pressable
                        key={String(o.value)}
                        style={[styles.option, active && styles.optionActive, locked && styles.disabled]}
                        disabled={locked}
                        onPress={() => setValue(f.key, o.value)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active, disabled: locked }}
                      >
                        <Text style={[styles.optionText, active && styles.optionTextActive]}>{o.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </FieldRow>
            );
          }
          return (
            <FieldRow key={f.key} label={f.label} changed={isChanged} hint={bad ? "숫자를 넣으세요" : f.hint}>
              <TextInput
                style={[styles.input, bad && styles.inputBad, locked && styles.disabled]}
                editable={!locked}
                value={String(valueOf(f) ?? "")}
                onChangeText={(t) => setValue(f.key, t)}
                keyboardType={NUMBER_KEYBOARD}
                selectTextOnFocus
                accessibilityLabel={f.label}
              />
            </FieldRow>
          );
        })}

        <View style={styles.actions}>
          {changed.length > 0 && !locked && (
            <Button label="되돌리기" kind="ghost" onPress={() => setDrafts((d) => ({ ...d, [mod]: {} }))} />
          )}
          <View style={styles.flex}>
            <Button
              label={
                running
                  ? "HMI 응답을 기다리는 중…"
                  : changed.length > 0
                    ? `모듈 ${mod + 1} 바뀐 ${changed.length}개 적용`
                    : "바뀐 항목 없음"
              }
              disabled={locked || invalid || changed.length === 0}
              onPress={apply}
            />
          </View>
        </View>
      </Panel>
    </>
  );
}

function FieldRow({
  label,
  changed,
  hint,
  stacked = false,
  children,
}: {
  label: string;
  changed: boolean;
  hint?: string;
  /** 선택지가 많으면 이름 아래로 */
  stacked?: boolean;
  children: ReactNode;
}) {
  return (
    <View style={[styles.field, stacked && styles.fieldStacked]}>
      <View style={stacked ? undefined : styles.flex}>
        <Text style={[styles.fieldLabel, changed && styles.fieldChanged]}>
          {label}
          {changed ? " •" : ""}
        </Text>
        {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/* ── LTE 전송 주기 (setLte) ────────────────────────────────────────── */

const isPostPeriod = (v: unknown): v is number =>
  typeof v === "number" && (LTE_POST_PERIODS_MIN as readonly number[]).includes(v);

function LteSettings({
  id,
  snapshot,
  waitFresh,
}: {
  id: string;
  snapshot: DeviceSettingsSnapshot | null;
  waitFresh: WaitFresh;
}) {
  const reported = snapshot?.lte?.postPeriodMin;
  const current = isPostPeriod(reported) ? reported : null;
  const [picked, setPicked] = useState<number | null>(null);
  const cmd = useCommand(id, "setLte", "전송 주기 변경", (status, run) => {
    if (status !== "acked") return;
    const requested = Number(run.fields?.postPeriodMin);
    cmd.setNotice({ tone: "pending", title: "HMI가 적용했습니다", detail: "HMI 보고값 확인 중…" });
    void waitFresh(null, (s) => s.lte?.postPeriodMin === requested).then((snap) => {
      setPicked(null);
      cmd.setNotice(
        snap
          ? { tone: "ok", title: "적용 완료", detail: `전송 주기 ${requested}분 · HMI 보고값으로 확인했습니다.` }
          : {
              tone: "err",
              title: "보고값이 아직 그대로임",
              detail: "HMI가 적용했다고 응답했지만 보고값이 아직 그대로입니다. 「HMI에서 받기」로 확인하세요.",
            },
      );
    });
  });
  const sent = cmd.running ? Number(cmd.running.fields?.postPeriodMin) : NaN;
  const selected = Number.isFinite(sent) ? sent : (picked ?? current);

  const apply = () => {
    if (selected === null || selected === current) return;
    Alert.alert(
      `전송 주기를 ${selected}분으로 바꿀까요?`,
      `현재 ${current ?? "알 수 없음"}${current ? "분" : ""} → ${selected}분\n\n주기가 짧을수록 화면이 자주 바뀌지만 LTE 데이터를 더 씁니다.`,
      [
        { text: "취소", style: "cancel" },
        { text: "적용", onPress: () => void cmd.send({ module: 0, fields: { postPeriodMin: selected } }) },
      ],
    );
  };

  return (
    <>
      {cmd.notice && <NoticeCard notice={cmd.notice} onCancel={cmd.cancel} />}
      <Panel title="LTE 전송 주기">
        <Note>
          {current !== null
            ? `현재 ${current}분마다 계측값을 보냅니다.`
            : snapshot
              ? "이 HMI는 전송 주기를 알려 주지 않습니다(HMI 펌웨어 2.5.2 이상 필요)."
              : "받은 설정이 없습니다. 위 「HMI에서 받기」를 누르세요."}
        </Note>
        <Chips
          label="전송 주기"
          value={selected === null ? "" : String(selected)}
          onChange={(v) => !cmd.busy && setPicked(Number(v))}
          items={LTE_POST_PERIODS_MIN.map((m) => ({ id: String(m), label: `${m}분${m === current ? " (현재)" : ""}` }))}
        />
        <Button
          label={cmd.running ? "HMI 응답을 기다리는 중…" : "적용"}
          disabled={cmd.busy || selected === null || selected === current}
          onPress={apply}
        />
      </Panel>
    </>
  );
}

/* ── HMI 비밀번호 (setPassword) ────────────────────────────────────── */

const isHmiPassword = (v: string) => /^[0-9]{4}$/.test(v);
const digitsOnly = (v: string) => v.replace(/[^0-9]/g, "").slice(0, 4);

const LAST_STATUS: Record<string, string> = {
  pending: "변경 대기 중 (HMI가 아직 가져가지 않음)",
  sent: "변경 중 (HMI 응답을 기다리는 중)",
  acked: "변경 완료",
  failed: "변경 실패",
  expired: "만료됨 · 비밀번호는 그대로",
  cancelled: "취소됨 · 비밀번호는 그대로",
};

function PasswordSettings({
  id,
  snapshot,
  reload,
}: {
  id: string;
  snapshot: DeviceSettingsSnapshot | null;
  reload: () => Promise<unknown>;
}) {
  const { token } = useSignedIn();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [reveal, setReveal] = useState(false);
  const [last, setLast] = useState<DeviceCommand | null>(null);

  const loadLast = useCallback(() => {
    fetchLastCommand(token, id, "setPassword")
      .then(setLast)
      .catch(() => {});
  }, [token, id]);
  useFocusEffect(loadLast);

  const cmd = useCommand(id, "setPassword", "비밀번호 변경", (status) => {
    loadLast();
    if (status === "acked") {
      cmd.setNotice({
        tone: "ok",
        title: "비밀번호 변경 완료",
        detail: "HMI가 새 비밀번호를 저장했습니다. 현장 작업자에게 알려 주세요.",
      });
      void reload();
    }
  });

  const current = typeof snapshot?.hmiPassword === "string" ? snapshot.hmiPassword : null;
  const ready = isHmiPassword(pw) && pw === pw2;
  const mismatch = pw2.length === 4 && pw !== pw2;

  const send = () =>
    Alert.alert("HMI 비밀번호를 바꿀까요?", "현장 HMI 화면에 들어갈 때 쓰는 비밀번호가 바뀝니다.", [
      { text: "취소", style: "cancel" },
      {
        text: "변경",
        style: "destructive",
        onPress: async () => {
          const ok = await cmd.send({ module: 0, fields: { password: pw } });
          if (ok === true) {
            // 보낸 비밀번호는 화면에 남기지 않는다
            setPw("");
            setPw2("");
            loadLast();
          }
        },
      },
    ]);

  return (
    <>
      {cmd.notice && <NoticeCard notice={cmd.notice} onCancel={cmd.cancel} />}
      <Panel title="HMI 비밀번호">
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, styles.flex]}>현재 비밀번호</Text>
          {current ? (
            <>
              <Text style={styles.password}>{reveal ? current : "••••"}</Text>
              <Button label={reveal ? "숨기기" : "보기"} kind="ghost" onPress={() => setReveal((v) => !v)} />
            </>
          ) : (
            <Text style={styles.fieldHint}>알 수 없음</Text>
          )}
        </View>
        {!current && (
          <Note>비밀번호를 알려 주는 HMI 펌웨어로 업데이트한 뒤 「HMI에서 받기」를 누르면 보입니다.</Note>
        )}
        {last && (
          <Note>
            마지막 변경 요청: {last.createdAt ? formatKstMonthDayTime(last.createdAt) : ""} ·{" "}
            {LAST_STATUS[last.status] ?? last.status}
          </Note>
        )}

        <FieldRow label="새 비밀번호" changed={false} hint="숫자 4자리">
          <TextInput
            style={[styles.input, cmd.busy && styles.disabled]}
            editable={!cmd.busy}
            value={pw}
            onChangeText={(t) => setPw(digitsOnly(t))}
            keyboardType="number-pad"
            secureTextEntry
            maxLength={4}
            accessibilityLabel="새 비밀번호"
          />
        </FieldRow>
        <FieldRow label="한 번 더 입력" changed={false} hint={mismatch ? "두 번 넣은 값이 다릅니다" : undefined}>
          <TextInput
            style={[styles.input, mismatch && styles.inputBad, cmd.busy && styles.disabled]}
            editable={!cmd.busy}
            value={pw2}
            onChangeText={(t) => setPw2(digitsOnly(t))}
            keyboardType="number-pad"
            secureTextEntry
            maxLength={4}
            accessibilityLabel="새 비밀번호 확인"
          />
        </FieldRow>
        <Button
          label={cmd.running ? "HMI 응답을 기다리는 중…" : "비밀번호 변경"}
          disabled={cmd.busy || !ready}
          onPress={send}
        />
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  fieldStacked: { flexDirection: "column", alignItems: "stretch", gap: 6 },
  fieldLabel: { color: colors.text, fontSize: 15, fontWeight: "600" },
  fieldChanged: { color: "#fcd34d" },
  fieldHint: { color: colors.textMuted, fontSize: 12 },

  input: {
    width: 120,
    minHeight: 44,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 3,
    backgroundColor: colors.bay,
    color: colors.textStrong,
    fontSize: 16,
    fontFamily: monoFont,
    textAlign: "right",
  },
  inputBad: { borderColor: "rgba(239,68,68,0.6)" },

  switch: {
    minWidth: 76,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 22,
    backgroundColor: colors.chipBg,
  },
  switchOn: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  switchText: { color: colors.textMuted, fontSize: 15, fontWeight: "800" },
  switchTextOn: { color: colors.accentBright },

  options: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  option: {
    minHeight: 40,
    paddingHorizontal: 12,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 3,
    backgroundColor: colors.chipBg,
  },
  optionActive: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  optionText: { color: colors.textMuted, fontSize: 14, fontWeight: "600" },
  optionTextActive: { color: colors.accentBright },

  password: { color: colors.textStrong, fontSize: 18, fontFamily: monoFont, letterSpacing: 3 },
  actions: { flexDirection: "row", gap: 8, paddingTop: 4 },
  disabled: { opacity: 0.4 },
});
