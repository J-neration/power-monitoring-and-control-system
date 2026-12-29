import { useState } from "react";
import { Alert, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { OtaBusy } from "./api";
import { Button, NoticeCard, Note, NUMBER_KEYBOARD, Panel } from "./controls";
import { Chips } from "./parts";
import type { WaitFresh } from "./SettingsPane";
import {
  HARMONIC_SETTING_SLOTS,
  type DeviceSettingsSnapshot,
  type HarmonicSettingRow,
} from "./shared/lib/deviceSettingsFields";
import {
  HARMONIC_FIELD_RULES,
  isValidHarmonicValue,
  parseHarmonicFieldKey,
  type HarmonicFieldKind,
} from "./shared/lib/harmonicSettingFields";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import { formatLastSeen } from "./shared/lib/lteSignal";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors, monoFont } from "./theme";
import { useCommand } from "./useCommand";

/**
 * 모듈 고조파 설정 (웹 DeviceHarmonicSettingsPanel, HMI harm_setting_200 화면, 200A 전용).
 * - 불러오기 = refreshHarmonicSettings(module 0): HMI가 모든 모듈 값을 읽어 settings.harmonic 을 올린다.
 * - 적용 = setHarmonic(선택 모듈, 바뀐 값만) · 초기값 복원 = setHarmonic { reset: 1 }.
 * 쓰기는 웹과 같이 위험 경고 → 관리자 허가 확인 → 고조파 설정 비밀번호(서버 확인) 세 단계를 거친다.
 */

type NumKind = Exclude<HarmonicFieldKind, "en">;

const NUM_FIELDS: { kind: NumKind; label: string }[] = [
  { kind: "ord", label: "차수" },
  { kind: "amp", label: "크기 (0~1.5)" },
  { kind: "deg", label: "위상 (°)" },
  { kind: "kcmp", label: "c_kcmp" },
];

/** HMI가 다시 읽어 보낸 값과 비교할 때의 허용 오차 (웹과 같음) */
const READBACK_TOLERANCE: Record<HarmonicFieldKind, number> = { en: 0, ord: 0, amp: 0.006, deg: 0.02, kcmp: 0 };
const MAX_DECIMALS: Partial<Record<NumKind, number>> = { amp: 2, deg: 2 };
const SLOTS = Array.from({ length: HARMONIC_SETTING_SLOTS }, (_, i) => i);

const OTA_STATE_TEXT: Record<string, string> = {
  waiting: "HMI가 업데이트 명령을 가져가기 전",
  downloading: "다운로드 중",
  verified: "다운로드 검증 완료, 설치 준비 중",
  installing: "설치·재부팅·새 펌웨어 점검 중",
};

const fieldKey = (kind: HarmonicFieldKind, slot: number) => `${kind}${slot + 1}`;
const formatBase = (kind: NumKind, v: number) => (kind === "amp" || kind === "deg" ? v.toFixed(2) : String(v));
const rangeText = (kind: HarmonicFieldKind) => {
  const r = HARMONIC_FIELD_RULES[kind];
  return `${r.min}~${r.max}${r.integer ? " 정수" : ""}`;
};
const parseInput = (t: string) => (t.trim() === "" ? Number.NaN : Number(t.trim()));
const tooManyDecimals = (kind: NumKind, text: string) => {
  const max = MAX_DECIMALS[kind];
  const m = /\.(\d+)$/.exec(text.trim());
  return max !== undefined && m !== null && m[1].length > max;
};
const hasOrder = (ord: number) => Number.isInteger(ord) && ord >= 2 && ord <= 50;

type Ask = {
  summary: string;
  extra?: string[];
  /** 실패 코드, 성공이면 undefined */
  send: (password: string) => Promise<string | undefined>;
};

export default function HarmonicSettings({
  device,
  snapshot,
  ota,
  waitFresh,
}: {
  device: DeviceWithInstallation;
  snapshot: DeviceSettingsSnapshot | null;
  ota: OtaBusy;
  waitFresh: WaitFresh;
}) {
  const id = device.installationId;
  const harmonic = snapshot?.harmonic ?? null;
  const updatedAt = snapshot?.harmonicUpdatedAt ?? null;
  const [selectedMod, setSelectedMod] = useState(0);
  /** 고친 칸: "amp3" → 입력 글자, "en3" → 켬/끔 */
  const [edits, setEdits] = useState<Record<string, string | boolean>>({});
  const [ask, setAsk] = useState<Ask | null>(null);

  /** 명령이 끝나면 harmonicUpdatedAt 이 바뀐 스냅샷을 기다린다 */
  const afterAck = (prev: string | null, done: (row: HarmonicSettingRow[] | null) => void) =>
    void waitFresh(null, (s) => !!s.harmonic && !!s.harmonicUpdatedAt && s.harmonicUpdatedAt !== prev).then(
      (snap) => done(snap ? (snap.harmonic ?? null) : null),
    );

  const missing = {
    tone: "err" as const,
    title: "새 값을 받지 못함",
    detail: "HMI는 적용을 마쳤지만 새 고조파 값을 아직 받지 못했습니다. 「설정값 불러오기」로 다시 받으세요.",
  };

  const load = useCommand(id, "refreshHarmonicSettings", "고조파 설정값 불러오기", (status) => {
    if (status !== "acked") return;
    load.setNotice({ tone: "pending", title: "HMI가 값을 읽었습니다", detail: "새 값을 받는 중…" });
    afterAck(updatedAt, (rows) =>
      load.setNotice(rows ? { tone: "ok", title: "설정값 불러오기 완료", detail: "HMI의 고조파 설정값을 받았습니다." } : missing),
    );
  });

  const write = useCommand(id, "setHarmonic", "고조파 설정", (status, run, ackMessage) => {
    if (status !== "acked") {
      if (status === "failed") {
        write.setNotice({
          tone: "err",
          title: "고조파 설정 실패",
          detail: `${ackMessage ? `HMI 응답: ${ackMessage}. ` : ""}값이 일부 적용됐을 수 있으니 「설정값 불러오기」로 확인하세요.`,
        });
      }
      return;
    }
    const sent = (run.fields ?? {}) as Record<string, number>;
    const mod = run.module ?? 0;
    write.setNotice({ tone: "pending", title: "HMI가 적용했습니다", detail: "다시 읽은 값을 받는 중…" });
    afterAck(updatedAt, (rows) => {
      if (!rows) return write.setNotice(missing);
      setEdits({});
      if ("reset" in sent) {
        return write.setNotice({ tone: "ok", title: "초기값 복원 완료", detail: `M${mod + 1} · HMI가 다시 읽은 값을 표시합니다.` });
      }
      const row = rows.find((r) => r.mod === mod);
      const bad = Object.entries(sent).flatMap(([key, want]) => {
        const p = parseHarmonicFieldKey(key);
        if (!p) return [];
        if (!row) return [key];
        const slot = p.slot - 1;
        const got = p.kind === "en" ? (row.on[slot] ? 1 : 0) : row[p.kind][slot];
        return Math.abs(got - Number(want)) > READBACK_TOLERANCE[p.kind] + 1e-9 ? [`${key}(요청 ${want}, HMI ${got})`] : [];
      });
      write.setNotice(
        bad.length === 0
          ? { tone: "ok", title: "적용 완료", detail: `M${mod + 1} · ${Object.keys(sent).length}개 값 · HMI가 다시 읽은 값으로 확인했습니다.` }
          : { tone: "err", title: "일부 값이 요청과 다릅니다", detail: `M${mod + 1} · ${bad.join(", ")}` },
      );
    });
  });

  const notices = (
    <>
      {load.notice && <NoticeCard notice={load.notice} onCancel={load.cancel} />}
      {write.notice && <NoticeCard notice={write.notice} onCancel={write.cancel} />}
    </>
  );

  if (snapshot && snapshot.moduleType !== "v3v4") {
    return (
      <Panel title="고조파 설정">
        <Note>고조파 설정은 200A 모델(V3/V4)에서만 지원합니다.</Note>
      </Panel>
    );
  }

  const locked = load.busy || write.busy;
  const otaLocked = ota.busy;
  const row = harmonic?.find((r) => r.mod === selectedMod) ?? null;

  // ---- 고친 칸 ----
  const numCell = (kind: NumKind, slot: number) => {
    if (!row) return { text: "", changed: false, error: null as string | null, value: Number.NaN };
    const base = row[kind][slot];
    const edit = edits[fieldKey(kind, slot)];
    if (typeof edit !== "string") return { text: formatBase(kind, base), changed: false, error: null, value: base };
    const v = parseInput(edit);
    if (!isValidHarmonicValue(kind, v)) return { text: edit, changed: true, error: `${rangeText(kind)} 범위`, value: v };
    if (tooManyDecimals(kind, edit)) return { text: edit, changed: true, error: "소수 둘째 자리까지", value: v };
    return { text: edit, changed: Math.abs(v - base) > 1e-9, error: null, value: v };
  };
  const onCell = (slot: number) => {
    const e = edits[fieldKey("en", slot)];
    return typeof e === "boolean" ? e : !!row?.on[slot];
  };
  /** 차수가 없는 슬롯은 크기를 바꾸거나 새로 켤 수 없다 */
  const needsOrder = (slot: number, what: "amp" | "on") => {
    if (what === "amp") {
      const amp = numCell("amp", slot);
      if (!amp.changed || amp.error) return false;
    } else if (!onCell(slot) || row?.on[slot]) return false;
    const ord = numCell("ord", slot);
    return ord.error === null && !hasOrder(ord.value);
  };

  const changes: Record<string, number> = {};
  let errors = 0;
  if (row) {
    for (const slot of SLOTS) {
      const on = onCell(slot);
      if (on !== row.on[slot]) changes[fieldKey("en", slot)] = on ? 1 : 0;
      for (const { kind } of NUM_FIELDS) {
        const c = numCell(kind, slot);
        if (c.error) errors++;
        else if (c.changed) changes[fieldKey(kind, slot)] = c.value;
      }
      if (needsOrder(slot, "amp")) errors++;
      if (needsOrder(slot, "on")) errors++;
    }
  }
  const changeCount = Object.keys(changes).length;
  const dirty = changeCount > 0 || errors > 0;

  const selectMod = (mod: number) => {
    if (mod === selectedMod) return;
    if (!dirty) return setSelectedMod(mod);
    Alert.alert(`M${selectedMod + 1}에서 적용하지 않은 변경이 있습니다`, "버리고 이동할까요?", [
      { text: "취소", style: "cancel" },
      { text: "버리고 이동", style: "destructive", onPress: () => (setEdits({}), setSelectedMod(mod)) },
    ]);
  };
  const toggleOn = (slot: number) => {
    if (!row) return;
    const key = fieldKey("en", slot);
    setEdits((prev) => {
      const next = { ...prev };
      const cur = typeof prev[key] === "boolean" ? (prev[key] as boolean) : row.on[slot];
      if (!cur === row.on[slot]) delete next[key];
      else next[key] = !cur;
      return next;
    });
  };

  const requestLoad = () => {
    const go = () => {
      setEdits({});
      void load.send({ module: 0 });
    };
    if (!dirty) return go();
    Alert.alert("적용하지 않은 변경이 있습니다", "불러온 값으로 덮어쓸까요?", [
      { text: "취소", style: "cancel" },
      { text: "덮어쓰기", onPress: go },
    ]);
  };

  /** 비밀번호 창에서 보낸다. 틀리면 INVALID_PASSWORD 를 돌려준다 */
  const sendWrite = async (mod: number, fields: Record<string, number>, password: string) => {
    const r = await write.send({ module: mod, fields, password }, ["INVALID_PASSWORD"]);
    return r === true ? undefined : r;
  };

  const apply = () => {
    if (errors > 0) {
      write.setNotice({
        tone: "err",
        title: "입력값을 확인하세요",
        detail: "빨간 칸을 확인하세요. 범위를 벗어난 값이거나, 차수가 없는 슬롯을 켜거나 크기를 바꾼 경우입니다.",
      });
      return;
    }
    if (changeCount === 0) return;
    const mod = selectedMod;
    const sent = { ...changes };
    setAsk({
      summary: `대상: M${mod + 1} 모듈 · 바뀐 값 ${changeCount}개 적용`,
      send: (pw) => sendWrite(mod, sent, pw),
    });
  };

  const requestReset = () => {
    const mod = selectedMod;
    setAsk({
      summary: `대상: M${mod + 1} 모듈 · 제조사 초기값으로 복원`,
      extra: [
        "제조사가 정해 둔 고정값으로 모두 바뀝니다: 차수 3, 5, 7 … 27 · 슬롯 1~5만 사용 · 크기·위상은 제조사 기본 표 값 · c_kcmp 5120",
        "HMI 고조파 설정 화면의 Set Default와 같습니다. 지금 바꾼 값은 모두 사라집니다.",
      ],
      send: async (pw) => {
        const code = await sendWrite(mod, { reset: 1 }, pw);
        if (!code) setEdits({});
        return code;
      },
    });
  };

  const modIds = harmonic?.map((r) => r.mod) ?? [];

  return (
    <>
      {otaLocked && ota.busy && (
        <NoticeCard
          notice={{
            tone: "err",
            title: "펌웨어 업데이트 중에는 고조파 설정을 바꿀 수 없습니다",
            detail: `${OTA_STATE_TEXT[ota.state] ?? ota.state}. 업데이트가 끝나면 자동으로 풀립니다.`,
          }}
        />
      )}
      {notices}

      <Panel
        title="고조파 설정"
        right={
          <Button
            label={load.running ? "응답 대기 중…" : "설정값 불러오기"}
            disabled={locked || otaLocked}
            onPress={requestLoad}
          />
        }
      >
        <Note>
          {updatedAt
            ? `마지막으로 불러온 시각 ${formatKstMonthDayTime(updatedAt)} (${formatLastSeen(updatedAt)})`
            : "아직 불러온 값이 없습니다. 「설정값 불러오기」를 누르세요."}
        </Note>
        <Text style={styles.danger}>
          ⚠️ 고조파 설정을 잘못 바꾸면 현장 공진·모듈 파손 등 심각한 사고가 날 수 있습니다. 반드시 관리자의 허가를
          받고, 관리자가 입회한 상태에서만 바꾸세요.
        </Text>
        {harmonic && modIds.length > 1 && (
          <Chips
            label="모듈 선택"
            value={String(selectedMod)}
            onChange={(v) => selectMod(Number(v))}
            items={modIds.map((m) => ({ id: String(m), label: `M${m + 1}` }))}
          />
        )}
        {harmonic && !row && (
          <Note>
            M{selectedMod + 1} 모듈의 고조파 설정 값이 없습니다. 모듈이 오프라인이었을 수 있습니다. 「설정값
            불러오기」로 다시 받으세요.
          </Note>
        )}
      </Panel>

      {row && (
        <>
          {SLOTS.map((slot) => {
            const on = onCell(slot);
            const onChanged = on !== row.on[slot];
            const onError = needsOrder(slot, "on");
            return (
              <View key={slot} style={[styles.slot, !on && styles.slotOff]}>
                <View style={styles.slotHead}>
                  <Text style={styles.slotTitle}>
                    슬롯 {slot + 1}
                    {hasOrder(row.ord[slot]) ? ` · ${row.ord[slot]}차` : " · 차수 없음"}
                  </Text>
                  <Pressable
                    style={[
                      styles.switch,
                      on && styles.switchOn,
                      onChanged && styles.changed,
                      onError && styles.bad,
                      locked && styles.disabled,
                    ]}
                    disabled={locked}
                    onPress={() => toggleOn(slot)}
                    accessibilityRole="switch"
                    accessibilityLabel={`슬롯 ${slot + 1} 사용`}
                    accessibilityState={{ checked: on, disabled: locked }}
                  >
                    <Text style={[styles.switchText, on && styles.switchTextOn]}>{on ? "ON" : "OFF"}</Text>
                  </Pressable>
                </View>
                {onError && <Text style={styles.errText}>차수가 없는 슬롯은 켤 수 없습니다. 차수를 먼저 넣으세요.</Text>}
                <View style={styles.grid}>
                  {NUM_FIELDS.map(({ kind, label }) => {
                    const c = numCell(kind, slot);
                    const err = c.error ?? (kind === "amp" && needsOrder(slot, "amp") ? "차수를 먼저 입력" : null);
                    return (
                      <View key={kind} style={styles.cell}>
                        <Text style={styles.cellLabel}>{label}</Text>
                        <TextInput
                          style={[styles.input, c.changed && styles.changed, err && styles.bad, locked && styles.disabled]}
                          editable={!locked}
                          value={c.text}
                          onChangeText={(t) => setEdits((p) => ({ ...p, [fieldKey(kind, slot)]: t }))}
                          keyboardType={NUMBER_KEYBOARD}
                          selectTextOnFocus
                          accessibilityLabel={`슬롯 ${slot + 1} ${label}`}
                        />
                        {err ? <Text style={styles.errText}>{err}</Text> : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            );
          })}

          <Panel>
            {errors > 0 && <Text style={styles.errText}>입력 오류 {errors}칸</Text>}
            <View style={styles.actions}>
              <Button label="입력 취소" kind="ghost" disabled={locked || !dirty} onPress={() => setEdits({})} />
              <View style={styles.flex}>
                <Button
                  label={
                    write.running
                      ? "HMI 응답을 기다리는 중…"
                      : changeCount > 0
                        ? `M${selectedMod + 1} 바뀐 ${changeCount}개 적용`
                        : "바뀐 값 없음"
                  }
                  disabled={locked || otaLocked || !dirty}
                  onPress={apply}
                />
              </View>
            </View>
            <Button
              label="제조사 초기값 복원"
              kind="danger"
              disabled={locked || otaLocked}
              onPress={requestReset}
            />
          </Panel>
        </>
      )}

      {ask && <AskModal ask={ask} onClose={() => setAsk(null)} />}
    </>
  );
}

/** 웹과 같은 세 단계 확인: 1 위험 경고 → 2 관리자 허가 → 3 고조파 설정 비밀번호 */
function AskModal({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (!busy) onClose();
  };
  const next = async () => {
    if (step < 3) return setStep((s) => (s + 1) as 2 | 3);
    if (!pw) return setError("비밀번호를 입력하세요.");
    setBusy(true);
    const code = await ask.send(pw);
    setBusy(false);
    if (code === "INVALID_PASSWORD") {
      setPw("");
      setError("비밀번호가 맞지 않습니다. 관리자에게 확인하세요.");
      return;
    }
    onClose();
  };

  return (
    <Modal transparent animationType="fade" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={styles.dialog}>
          <View style={styles.steps}>
            {[1, 2, 3].map((n) => (
              <View key={n} style={[styles.stepDot, n <= step && styles.stepDotOn]} />
            ))}
          </View>
          {step === 1 ? (
            <>
              <Text style={styles.kicker}>⚠️ 위험 경고 · 1/3</Text>
              <Text style={styles.dialogTitle}>고조파 설정을 바꾸려고 합니다</Text>
              <Text style={styles.target}>{ask.summary}</Text>
              {ask.extra?.map((t) => (
                <Text key={t} style={styles.dialogText}>
                  {t}
                </Text>
              ))}
              <Text style={styles.danger}>
                고조파 설정값을 잘못 바꾸면 현장에서 공진이 발생하거나 모듈이 파손되는 등 심각한 설비 사고로 이어질 수
                있습니다.
              </Text>
              <Text style={styles.dialogText}>반드시 관리자의 허가를 받고, 관리자가 입회한 상태에서만 진행하세요.</Text>
            </>
          ) : step === 2 ? (
            <>
              <Text style={styles.kicker}>⚠️ 최종 확인 · 2/3</Text>
              <Text style={styles.dialogTitle}>관리자의 허가를 받았습니까?</Text>
              <Text style={styles.target}>{ask.summary}</Text>
              <Text style={styles.dialogText}>
                관리자의 허가를 받았고, 관리자가 입회한 상태에서 진행하고 있습니까?
              </Text>
              <Text style={styles.danger}>
                다음 단계에서 비밀번호가 맞으면 명령이 HMI로 전송되고 실제 장비 값이 바뀝니다. 허가를 받지 않았다면
                「취소」를 누르세요.
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.kicker}>관리자 비밀번호 확인 · 3/3</Text>
              <Text style={styles.dialogTitle}>고조파 설정 비밀번호를 입력하세요</Text>
              <Text style={styles.dialogText}>
                {ask.summary}
                {"\n"}비밀번호가 맞을 때만 명령이 HMI로 전송됩니다.
              </Text>
              <TextInput
                style={[styles.input, styles.pwInput, error && styles.bad]}
                value={pw}
                onChangeText={(t) => {
                  setPw(t);
                  setError(null);
                }}
                secureTextEntry
                autoFocus
                autoComplete="off"
                keyboardType="number-pad"
                editable={!busy}
                onSubmitEditing={() => void next()}
                accessibilityLabel="고조파 설정 비밀번호"
              />
              {error && <Text style={styles.errText}>{error}</Text>}
            </>
          )}
          <View style={styles.actions}>
            <Button label="취소" kind="ghost" disabled={busy} onPress={close} />
            <View style={styles.flex}>
              <Button
                label={
                  step === 1 ? "위험을 이해했습니다" : step === 2 ? "허가를 받았습니다" : busy ? "확인 중…" : "확인 후 전송"
                }
                kind={step === 3 ? "primary" : "danger"}
                disabled={busy}
                onPress={() => void next()}
              />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  danger: { color: "#fca5a5", fontSize: 13, lineHeight: 19, fontWeight: "600" },
  errText: { color: "#f87171", fontSize: 12 },

  slot: {
    marginTop: 8,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 4,
    backgroundColor: colors.inset,
  },
  slotOff: { opacity: 0.7 },
  slotHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  slotTitle: { color: colors.text, fontSize: 15, fontWeight: "700" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: { width: "48%", gap: 4 },
  cellLabel: { color: colors.textMuted, fontSize: 12 },

  input: {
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
  changed: { borderColor: "#fbbf24" },
  bad: { borderColor: "rgba(239,68,68,0.8)" },
  disabled: { opacity: 0.4 },

  switch: {
    minWidth: 72,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 20,
    backgroundColor: colors.chipBg,
  },
  switchOn: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  switchText: { color: colors.textMuted, fontSize: 14, fontWeight: "800" },
  switchTextOn: { color: colors.accentBright },

  actions: { flexDirection: "row", gap: 8, paddingTop: 4 },

  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "center", padding: 20 },
  dialog: {
    padding: 18,
    gap: 10,
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.35)",
    borderRadius: 6,
    backgroundColor: "#0d1118",
  },
  steps: { flexDirection: "row", gap: 6 },
  stepDot: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.chipBorder },
  stepDotOn: { backgroundColor: "#f87171" },
  kicker: { color: "#fbbf24", fontSize: 13, fontWeight: "700" },
  dialogTitle: { color: colors.textStrong, fontSize: 18, fontWeight: "800" },
  target: { color: colors.accentBright, fontSize: 14, fontWeight: "700" },
  dialogText: { color: colors.text, fontSize: 14, lineHeight: 20 },
  pwInput: { textAlign: "left", letterSpacing: 3 },
});
