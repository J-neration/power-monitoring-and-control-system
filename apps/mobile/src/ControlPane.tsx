import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, AppState, Pressable, StyleSheet, Text, View } from "react-native";
import {
  ApiError,
  cancelCommand,
  closeRemoteWindow,
  createCommand,
  fetchCommand,
  fetchRemoteWindow,
  openRemoteWindow,
  type CommandStatus,
} from "./api";
import { moduleStatusLabelKo, moduleTelemetrySuggestsOn } from "./shared/lib/moduleStatus";
import { displayModuleCapacity } from "./shared/lib/ratedKvar";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors } from "./theme";
import { useSignedIn } from "./useSession";

/**
 * 관리자 제어 (웹 장비 상세의 원격 연결 · 데이터 갱신 · 모듈 보상 기능 ON/OFF).
 *
 * 흐름은 웹과 같다: 원격 연결을 열거나 명령을 보내면 서버가 15분 동안 창을 연다 →
 * HMI 는 다음 텔레메트리(보통 10분 주기) 응답에서 창이 열린 걸 알고, 그때부터 1분마다 명령을 가져간다.
 * 웹은 WebSocket 으로 결과를 받지만 앱은 명령 상태를 5초마다 물어본다.
 */

const MODULE_SLOT_COUNT = 6;
/** 명령 유효시간(15분) + 여유. 웹과 같다 */
const COMMAND_TIMEOUT_MS = 930_000;
const COMMAND_POLL_MS = 5_000;
const WINDOW_POLL_MS = 20_000;

type Power = "on" | "off" | "refresh";

type Pending = { id: string; label: string; status: CommandStatus; since: number };
type Result = { tone: "ok" | "err"; title: string; detail?: string };

const errorText = (err: unknown) =>
  err instanceof ApiError || err instanceof Error ? err.message : "요청을 처리하지 못했습니다.";

export default function ControlPane({
  device,
  onApplied,
}: {
  device: DeviceWithInstallation;
  /** 명령이 끝나면 장비 값을 다시 받는다 */
  onApplied: () => void;
}) {
  const { token, expire } = useSignedIn();
  const id = device.installationId;
  const [pending, setPending] = useState<Pending | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [sending, setSending] = useState(false);
  const [windowUntil, setWindowUntil] = useState<number | null>(null);

  const handleError = useCallback(
    (err: unknown, title: string) => {
      if (err instanceof ApiError && err.status === 401) {
        expire();
        return;
      }
      setResult({ tone: "err", title, detail: errorText(err) });
    },
    [expire],
  );

  /* 원격 연결 창 상태: 화면이 보이는 동안 20초마다 */
  const loadWindow = useCallback(async () => {
    try {
      const until = await fetchRemoteWindow(token, id);
      setWindowUntil(until ? Date.parse(until) : null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
    }
  }, [token, id, expire]);

  useFocusEffect(
    useCallback(() => {
      void loadWindow();
      const timer = setInterval(() => {
        if (AppState.currentState === "active") void loadWindow();
      }, WINDOW_POLL_MS);
      return () => clearInterval(timer);
    }, [loadWindow]),
  );

  /* 보낸 명령의 결과: 5초마다 */
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(async () => {
      const current = pendingRef.current;
      if (!current) return;
      if (Date.now() - current.since > COMMAND_TIMEOUT_MS) {
        setPending(null);
        setResult({
          tone: "err",
          title: "HMI 응답 시간 초과",
          detail: "15분 동안 응답이 없었습니다. 명령이 실행됐는지 확인할 수 없습니다.",
        });
        return;
      }
      try {
        const cmd = await fetchCommand(token, current.id);
        if (cmd.status === "pending" || cmd.status === "sent") {
          setPending((p) => (p && p.id === cmd.id ? { ...p, status: cmd.status } : p));
          return;
        }
        setPending(null);
        if (cmd.status === "acked") {
          setResult({
            tone: "ok",
            title: `${current.label} 완료`,
            detail: "HMI 가 실행했습니다. 모듈 상태는 다음 수신 때 바뀝니다.",
          });
          onApplied();
        } else if (cmd.status === "failed") {
          setResult({
            tone: "err",
            title: `${current.label} 실패`,
            detail: cmd.ackMessage || "HMI 가 명령을 거절했거나 실행하지 못했습니다.",
          });
        } else if (cmd.status === "expired") {
          setResult({
            tone: "err",
            title: `${current.label} 만료`,
            detail: "15분 안에 HMI 가 가져가지 않아 취소됐습니다.",
          });
        } else {
          setResult({ tone: "err", title: `${current.label} 취소됨` });
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) expire();
        // 잠깐 끊긴 건 다음 차례에 다시 묻는다
      }
    }, COMMAND_POLL_MS);
    return () => clearInterval(timer);
  }, [pending?.id, token, expire, onApplied]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (module: number, power: Power, label: string) => {
    setSending(true);
    setResult(null);
    try {
      const cmd = await createCommand(token, { installationId: id, module, power });
      setPending({ id: cmd.id, label, status: cmd.status ?? "pending", since: Date.now() });
      void loadWindow(); // 명령을 보내면 서버가 원격 연결 창도 연다
    } catch (err) {
      handleError(err, `${label} 요청 실패`);
    } finally {
      setSending(false);
    }
  };

  const confirmPower = (module: number, power: "on" | "off") => {
    const label = `M${module + 1} 보상 기능 ${power === "on" ? "ON" : "OFF"}`;
    const where = `${device.installation.site.name} · ${device.installation.label}`;
    Alert.alert(
      `${label} 명령을 보낼까요?`,
      `${where}\n\n${
        power === "off"
          ? "이 모듈의 보상 운전이 멈춥니다."
          : "이 모듈의 보상 운전이 시작됩니다."
      } HMI 가 명령을 가져갈 때까지 기다립니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: power === "off" ? "OFF 보내기" : "ON 보내기",
          style: power === "off" ? "destructive" : "default",
          onPress: () => void send(module, power, label),
        },
      ],
    );
  };

  const cancelPending = async () => {
    if (!pending) return;
    try {
      await cancelCommand(token, pending.id);
      setPending(null);
      setResult({ tone: "err", title: `${pending.label} 취소함` });
    } catch (err) {
      handleError(err, "명령 취소 실패");
    }
  };

  const locked = sending || pending !== null;

  return (
    <>
      <RemoteWindowCard
        until={windowUntil}
        onOpen={async () => {
          try {
            const until = await openRemoteWindow(token, id);
            setWindowUntil(until ? Date.parse(until) : null);
          } catch (err) {
            handleError(err, "원격 연결 열기 실패");
          }
        }}
        onClose={async () => {
          try {
            await closeRemoteWindow(token, id);
            setWindowUntil(null);
          } catch (err) {
            handleError(err, "원격 연결 닫기 실패");
          }
        }}
      />

      {(pending || result) && (
        <StatusCard pending={pending} result={result} onCancel={cancelPending} />
      )}

      <View style={styles.panel}>
        <View style={styles.headRow}>
          <Text style={[styles.title, styles.flex]}>데이터 갱신</Text>
          <Button
            label="지금 받기"
            disabled={locked}
            onPress={() => void send(0, "refresh", "데이터 갱신")}
          />
        </View>
        <Text style={styles.note}>
          HMI 에 계측값을 바로 보내 달라고 요청합니다. 설정값은 바뀌지 않습니다.
        </Text>
      </View>

      <ModulePower device={device} locked={locked} onToggle={confirmPower} />
    </>
  );
}

function RemoteWindowCard({
  until,
  onOpen,
  onClose,
}: {
  until: number | null;
  onOpen: () => Promise<void>;
  onClose: () => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const open = until !== null && until > now;

  useEffect(() => {
    if (until === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);

  const run = (action: () => Promise<void>) => async () => {
    setBusy(true);
    await action();
    setNow(Date.now());
    setBusy(false);
  };

  const left = open ? Math.ceil((until - now) / 1000) : 0;
  const clock = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;

  return (
    <View style={[styles.panel, open && styles.panelOpen]}>
      <View style={styles.headRow}>
        <View style={styles.flex}>
          <Text style={styles.title}>원격 연결</Text>
          <Text style={[styles.windowState, open && styles.windowOpen]}>
            {open ? `열림 · ${clock} 남음` : "닫힘"}
          </Text>
        </View>
        {open && <Button label="닫기" kind="ghost" disabled={busy} onPress={run(onClose)} />}
        <Button label={open ? "15분 연장" : "열기"} disabled={busy} onPress={run(onOpen)} />
      </View>
      <Text style={styles.note}>
        HMI 는 다음 수신(보통 10분 안)에 연결을 알고, 그 뒤로 1분마다 명령을 가져갑니다. 명령을
        보내면 연결은 자동으로 열립니다.
      </Text>
    </View>
  );
}

function StatusCard({
  pending,
  result,
  onCancel,
}: {
  pending: Pending | null;
  result: Result | null;
  onCancel: () => void;
}) {
  if (pending) {
    return (
      <View style={[styles.status, styles.statusPending]} accessibilityLiveRegion="polite">
        <ActivityIndicator color="#fcd34d" />
        <View style={styles.flex}>
          <Text style={[styles.statusTitle, { color: "#fcd34d" }]}>{pending.label} 대기 중</Text>
          <Text style={styles.statusDetail}>
            {pending.status === "sent"
              ? "HMI 가 명령을 가져가 실행 중입니다."
              : "HMI 가 명령을 가져가기를 기다립니다 (원격 연결 후 최대 10분 정도)."}
          </Text>
        </View>
        {pending.status === "pending" && <Button label="취소" kind="ghost" onPress={onCancel} />}
      </View>
    );
  }
  if (!result) return null;
  const ok = result.tone === "ok";
  return (
    <View
      style={[styles.status, ok ? styles.statusOk : styles.statusErr]}
      accessibilityLiveRegion="polite"
    >
      <View style={styles.flex}>
        <Text style={[styles.statusTitle, { color: ok ? "#86efac" : "#fca5a5" }]}>
          {result.title}
        </Text>
        {result.detail && <Text style={styles.statusDetail}>{result.detail}</Text>}
      </View>
    </View>
  );
}

function ModulePower({
  device,
  locked,
  onToggle,
}: {
  device: DeviceWithInstallation;
  locked: boolean;
  onToggle: (module: number, power: "on" | "off") => void;
}) {
  const count =
    device.numOfMods == null || Number.isNaN(device.numOfMods)
      ? MODULE_SLOT_COUNT
      : Math.min(Math.max(0, Math.trunc(device.numOfMods)), MODULE_SLOT_COUNT);
  const unit = device.model === "paf" ? "A" : "kvar";

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>모듈 보상 기능</Text>
      {count === 0 && <Text style={styles.note}>연결된 모듈이 없습니다.</Text>}
      {Array.from({ length: count }, (_, i) => {
        const code = device.moduleStatus?.[i];
        const on = moduleTelemetrySuggestsOn(code);
        const raw = device.moduleCapacity?.[i];
        const cap = raw != null && Number.isFinite(raw) ? displayModuleCapacity(raw, unit) : null;
        return (
          <View key={i} style={styles.moduleRow}>
            <View style={styles.flex}>
              <Text style={styles.moduleName}>
                M{i + 1}
                {cap != null && (
                  <Text style={styles.moduleCap}>
                    {"  "}
                    {Number.isInteger(cap) ? cap : cap.toFixed(1)}
                    {unit}
                  </Text>
                )}
              </Text>
              <Text style={styles.moduleState}>{moduleStatusLabelKo(code)}</Text>
            </View>
            <Pressable
              style={[styles.toggle, on && styles.toggleOn, locked && styles.disabled]}
              disabled={locked}
              onPress={() => onToggle(i, on ? "off" : "on")}
              accessibilityRole="switch"
              accessibilityState={{ checked: on, disabled: locked }}
              accessibilityLabel={`M${i + 1} 보상 기능 ${on ? "끄기" : "켜기"}`}
            >
              <Text style={[styles.toggleText, on && styles.toggleTextOn]}>{on ? "ON" : "OFF"}</Text>
            </Pressable>
          </View>
        );
      })}
      <Text style={styles.note}>누르면 확인 창이 뜹니다. 한 번에 명령 하나씩 보냅니다.</Text>
    </View>
  );
}

function Button({
  label,
  onPress,
  disabled = false,
  kind = "primary",
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  kind?: "primary" | "ghost";
}) {
  return (
    <Pressable
      style={[styles.button, kind === "ghost" && styles.buttonGhost, disabled && styles.disabled]}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
    >
      <Text style={[styles.buttonText, kind === "ghost" && styles.buttonGhostText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  panel: {
    gap: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  panelOpen: { borderColor: colors.accentBorder },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },
  note: { color: colors.textMuted, fontSize: 13, lineHeight: 19 },
  windowState: { marginTop: 2, color: colors.textMuted, fontSize: 14, fontWeight: "600" },
  windowOpen: { color: colors.accentBright },

  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderRadius: 3,
  },
  statusPending: { borderColor: "rgba(245,158,11,0.35)", backgroundColor: "rgba(245,158,11,0.08)" },
  statusOk: { borderColor: "rgba(52,199,89,0.35)", backgroundColor: "rgba(52,199,89,0.1)" },
  statusErr: { borderColor: "rgba(239,68,68,0.35)", backgroundColor: "rgba(239,68,68,0.1)" },
  statusTitle: { fontSize: 15, fontWeight: "700" },
  statusDetail: { marginTop: 2, color: colors.text, fontSize: 13, lineHeight: 19 },

  moduleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingVertical: 4,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  moduleName: { color: colors.textStrong, fontSize: 16, fontWeight: "700" },
  moduleCap: { color: colors.textMuted, fontSize: 13, fontWeight: "500" },
  moduleState: { color: colors.textMuted, fontSize: 13 },
  toggle: {
    minWidth: 76,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.chipBorder,
    borderRadius: 22,
    backgroundColor: colors.chipBg,
  },
  toggleOn: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  toggleText: { color: colors.textMuted, fontSize: 15, fontWeight: "800", letterSpacing: 0.5 },
  toggleTextOn: { color: colors.accentBright },

  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  buttonGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.chipBorder },
  buttonText: { color: "#04201c", fontSize: 15, fontWeight: "700" },
  buttonGhostText: { color: colors.text },
  disabled: { opacity: 0.4 },
});
