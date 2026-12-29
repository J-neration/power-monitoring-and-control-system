import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { ApiError, closeRemoteWindow, fetchRemoteWindow, openRemoteWindow } from "./api";
import { Button, NoticeCard, Note, Panel } from "./controls";
import { moduleStatusLabelKo, moduleTelemetrySuggestsOn } from "./shared/lib/moduleStatus";
import { displayModuleCapacity } from "./shared/lib/ratedKvar";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors } from "./theme";
import { useCommand, type SettledStatus } from "./useCommand";
import { useSignedIn } from "./useSession";

/**
 * 관리자 설정 탭의 원격 연결 · 운전 (웹 장비 상세의 원격 연결 · 데이터 갱신 · 모듈 보상 기능 ON/OFF).
 *
 * 원격 연결을 열거나 명령을 보내면 서버가 15분 동안 창을 연다 → HMI는 다음 데이터 전송
 * (보통 10분 주기) 때 이를 알고, 그때부터 1분마다 명령을 가져간다.
 */

const MODULE_SLOT_COUNT = 6;
const WINDOW_POLL_MS = 20_000;

/** 원격 연결 상태와 연결·연장·끊기. 설정 탭 맨 위에 둔다 */
export function RemoteWindowCard({ installationId }: { installationId: string }) {
  const { token, expire } = useSignedIn();
  const [until, setUntil] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await fetchRemoteWindow(token, installationId);
      setUntil(next ? Date.parse(next) : null);
      setNow(Date.now());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
    }
  }, [token, installationId, expire]);

  // 화면이 보이는 동안 20초마다 (명령을 보내면 서버가 연결을 자동으로 연다)
  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => {
        if (AppState.currentState === "active") void load();
      }, WINDOW_POLL_MS);
      return () => clearInterval(timer);
    }, [load]),
  );

  const open = until !== null && until > now;
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  const run = (action: () => Promise<void>, failText: string) => async () => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setError(`${failText} ${err instanceof Error ? err.message : ""}`.trim());
    }
    setNow(Date.now());
    setBusy(false);
  };

  const left = open ? Math.ceil((until - now) / 1000) : 0;
  const clock = `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;

  return (
    <View style={[styles.remote, open && styles.remoteOpen]}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Text style={styles.remoteTitle}>원격 연결</Text>
          <Text style={[styles.remoteState, open && styles.remoteStateOpen]}>
            {open ? `연결됨 · ${clock} 남음` : "연결 안 됨"}
          </Text>
        </View>
        {open && (
          <Button
            label="끊기"
            kind="ghost"
            disabled={busy}
            onPress={run(async () => {
              await closeRemoteWindow(token, installationId);
              setUntil(null);
            }, "원격 연결을 끊지 못했습니다.")}
          />
        )}
        <Button
          label={open ? "15분 연장" : "연결"}
          disabled={busy}
          onPress={run(async () => {
            const next = await openRemoteWindow(token, installationId);
            setUntil(next ? Date.parse(next) : null);
          }, "원격 연결에 실패했습니다.")}
        />
      </View>
      <Note>
        연결하면 HMI가 다음 데이터 전송 때(보통 10분 이내) 이를 확인하고, 그 뒤로 1분마다 명령을 가져갑니다.
        명령을 보내면 자동으로 연결됩니다.
      </Note>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

/** 설정 탭 > 운전: 계측값 바로 받기 · 모듈 보상 운전 ON/OFF */
export function OperationSection({
  device,
  onApplied,
}: {
  device: DeviceWithInstallation;
  /** 명령이 끝나면 장비 값을 다시 받는다 */
  onApplied: () => void;
}) {
  const id = device.installationId;
  const after = (status: SettledStatus) => {
    if (status === "acked") onApplied();
  };
  const refresh = useCommand(id, "refresh", "계측값 요청", after);
  const on = useCommand(id, "on", "보상 운전 켜기", after);
  const off = useCommand(id, "off", "보상 운전 끄기", after);
  const busy = refresh.busy || on.busy || off.busy;

  const count =
    device.numOfMods == null || Number.isNaN(device.numOfMods)
      ? MODULE_SLOT_COUNT
      : Math.min(Math.max(0, Math.trunc(device.numOfMods)), MODULE_SLOT_COUNT);
  const unit = device.model === "paf" ? "A" : "kvar";

  const confirm = (module: number, power: "on" | "off") => {
    const cmd = power === "on" ? on : off;
    Alert.alert(
      `M${module + 1} 보상 운전을 ${power === "on" ? "켤까요" : "끌까요"}?`,
      `${device.installation.site.name} · ${device.installation.label}\n\n${
        power === "off" ? "이 모듈의 보상 운전이 멈춥니다." : "이 모듈의 보상 운전이 시작됩니다."
      } HMI가 명령을 가져가면 실행됩니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: power === "off" ? "끄기" : "켜기",
          style: power === "off" ? "destructive" : "default",
          onPress: () => void cmd.send({ module }),
        },
      ],
    );
  };

  return (
    <>
      {[refresh, on, off].map((c, i) =>
        c.notice ? <NoticeCard key={i} notice={c.notice} onCancel={c.running ? c.cancel : undefined} /> : null,
      )}

      <Panel
        title="계측값 요청"
        right={<Button label="지금 받기" disabled={busy} onPress={() => void refresh.send({ module: 0 })} />}
      >
        <Note>HMI에 현재 계측값을 바로 보내 달라고 요청합니다. 설정값은 바뀌지 않습니다.</Note>
      </Panel>

      <Panel title="모듈 보상 운전">
        {count === 0 && <Note>연결된 모듈이 없습니다.</Note>}
        {Array.from({ length: count }, (_, i) => {
          const code = device.moduleStatus?.[i];
          const running = moduleTelemetrySuggestsOn(code);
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
                style={[styles.toggle, running && styles.toggleOn, busy && styles.disabled]}
                disabled={busy}
                onPress={() => confirm(i, running ? "off" : "on")}
                accessibilityRole="switch"
                accessibilityState={{ checked: running, disabled: busy }}
                accessibilityLabel={`M${i + 1} 보상 운전 ${running ? "끄기" : "켜기"}`}
              >
                <Text style={[styles.toggleText, running && styles.toggleTextOn]}>{running ? "ON" : "OFF"}</Text>
              </Pressable>
            </View>
          );
        })}
        <Note>누르면 확인 창이 나타납니다. 명령은 한 번에 하나씩 보낼 수 있습니다.</Note>
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  error: { color: "#fca5a5", fontSize: 13 },

  remote: {
    gap: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  remoteOpen: { borderColor: colors.accentBorder },
  remoteTitle: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },
  remoteState: { marginTop: 2, color: colors.textMuted, fontSize: 14, fontWeight: "600" },
  remoteStateOpen: { color: colors.accentBright },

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
  disabled: { opacity: 0.4 },
});
