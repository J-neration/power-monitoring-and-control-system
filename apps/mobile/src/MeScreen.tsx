import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { fetchPushPrefs, type PushPrefs, type Role } from "./api";
import { PRIVACY_URL } from "./config";
import { PushUnavailable, pushSupport, registerThisPhone, thisPhoneToken } from "./push";
import { ScreenTitle } from "./parts";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import { colors } from "./theme";
import { useSignedIn } from "./useSession";

const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "관리자",
  CLIENT: "건설사",
  SITE: "현장",
  VIEWER: "영업 열람",
  INSPECTOR: "출고검사",
};

/** 「0.1.0 · 12. 30. 오후 1:05 업데이트」. 자동 업데이트(EAS Update)를 받았는지 여기서 본다 */
function appVersionText(): string {
  const version = Constants.expoConfig?.version ?? "-";
  if (Updates.isEmbeddedLaunch || !Updates.createdAt) return `${version} · 설치 버전`;
  return `${version} · ${formatKstMonthDayTime(Updates.createdAt)} 업데이트`;
}

export default function MeScreen() {
  const { user, signOut } = useSignedIn();
  const admin = user.role === "ADMIN";
  return (
    <View style={styles.screen}>
      <ScreenTitle title="내 정보" />
      <View style={styles.card}>
        <Row label="아이디" value={user.username} />
        <Row label="권한" value={ROLE_LABEL[user.role]} />
        <Row label="앱 버전" value={appVersionText()} />
      </View>
      {admin && <PushCard />}
      <Pressable
        style={({ pressed }) => [styles.signOut, pressed && styles.pressed]}
        onPress={signOut}
        accessibilityRole="button"
      >
        <Text style={styles.signOutText}>로그아웃</Text>
      </Pressable>
      <Pressable
        style={({ pressed }) => [styles.privacy, pressed && styles.privacyPressed]}
        onPress={() => void Linking.openURL(PRIVACY_URL)}
        accessibilityRole="link"
      >
        <Text style={styles.privacyText}>개인정보처리방침</Text>
      </Pressable>
    </View>
  );
}

const UNSUPPORTED: Record<string, string> = {
  web: "웹 화면에서는 알림을 받을 수 없습니다.",
  "expo-go": "개발용 앱(Expo Go)에서는 알림을 받을 수 없습니다. 설치한 앱(APK)에서 받습니다.",
  emulator: "에뮬레이터에서는 알림을 받을 수 없습니다. 실제 폰에 설치한 앱에서 받습니다.",
  "no-project": "알림 설정이 아직 안 된 빌드입니다. (EAS 프로젝트 연결 필요)",
  "dev-app": "dev 테스트 앱은 알림을 받지 않습니다. 알림은 운영 앱(PQMS)에서 받습니다.",
};

type PushState =
  | { kind: "loading" }
  | { kind: "unsupported"; message: string }
  | { kind: "denied" }
  | { kind: "off" }
  | { kind: "on"; prefs: PushPrefs }
  | { kind: "error"; message: string };

/** 관리자만: 이 폰으로 알람·설정 변경 푸시 받기 */
function PushCard() {
  const { token } = useSignedIn();
  const [state, setState] = useState<PushState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const support = pushSupport();
    if (support !== "ok") {
      setState({ kind: "unsupported", message: UNSUPPORTED[support] ?? "" });
      return;
    }
    void (async () => {
      const pushToken = await thisPhoneToken();
      if (!pushToken) return setState({ kind: "off" });
      try {
        setState({ kind: "on", prefs: await fetchPushPrefs(token, pushToken) });
      } catch {
        setState({ kind: "off" });
      }
    })();
  }, [token]);

  const register = useCallback(
    async (change: { alarms?: boolean; settings?: boolean }) => {
      setBusy(true);
      try {
        setState({ kind: "on", prefs: await registerThisPhone(token, { ask: true, ...change }) });
      } catch (err) {
        if (err instanceof PushUnavailable && err.message === "denied") setState({ kind: "denied" });
        else if (err instanceof PushUnavailable) setState({ kind: "unsupported", message: UNSUPPORTED[err.message] ?? "" });
        else setState({ kind: "error", message: err instanceof Error ? err.message : "알림을 켜지 못했습니다." });
      } finally {
        setBusy(false);
      }
    },
    [token],
  );

  return (
    <View style={[styles.card, styles.pushCard]}>
      <Text style={styles.cardTitle}>알림</Text>
      {state.kind === "loading" && <Text style={styles.note}>확인 중…</Text>}
      {state.kind === "unsupported" && <Text style={styles.note}>{state.message}</Text>}
      {state.kind === "denied" && (
        <>
          <Text style={styles.note}>폰 설정에서 이 앱의 알림이 꺼져 있습니다.</Text>
          <TextLink label="폰 설정 열기" onPress={() => void Linking.openSettings()} />
        </>
      )}
      {(state.kind === "off" || state.kind === "error") && (
        <>
          <Text style={styles.note}>
            {state.kind === "error" ? state.message : "이 폰은 아직 알림을 받지 않습니다."}
          </Text>
          <TextLink label={busy ? "켜는 중…" : "알림 켜기"} onPress={() => void register({})} disabled={busy} />
        </>
      )}
      {state.kind === "on" && (
        <>
          <SwitchRow
            label="이상·통신 끊김"
            hint="메일과 같은 알림"
            value={state.prefs.alarms}
            disabled={busy}
            onChange={(alarms) => void register({ alarms })}
          />
          <SwitchRow
            label="설정 변경"
            hint="HMI·관제에서 설정값이 바뀌면"
            value={state.prefs.settings}
            disabled={busy}
            onChange={(settings) => void register({ settings })}
          />
        </>
      )}
    </View>
  );
}

function SwitchRow(props: {
  label: string;
  hint: string;
  value: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.switchText}>
        <Text style={styles.switchLabel}>{props.label}</Text>
        <Text style={styles.switchHint}>{props.hint}</Text>
      </View>
      <Switch
        value={props.value}
        disabled={props.disabled}
        onValueChange={props.onChange}
        trackColor={{ true: colors.accent, false: colors.panelBorder }}
        accessibilityLabel={`${props.label} 알림`}
      />
    </View>
  );
}

function TextLink({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" style={styles.link}>
      <Text style={[styles.linkText, disabled && styles.linkDisabled]}>{label}</Text>
    </Pressable>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  card: {
    marginTop: 8,
    marginHorizontal: 16,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 8,
    backgroundColor: colors.inset,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 16, minHeight: 52 },
  label: { color: colors.textMuted, fontSize: 15 },
  value: { flex: 1, color: colors.text, fontSize: 16, fontWeight: "600", textAlign: "right" },
  signOut: {
    minHeight: 50,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 20,
    marginHorizontal: 16,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 8,
  },
  pressed: { backgroundColor: colors.chipBg },
  pushCard: { marginTop: 12, paddingVertical: 12 },
  cardTitle: { color: colors.textStrong, fontSize: 16, fontWeight: "700", marginBottom: 4 },
  note: { color: colors.textMuted, fontSize: 14, lineHeight: 20, paddingVertical: 6 },
  switchText: { flex: 1 },
  switchLabel: { color: colors.text, fontSize: 16, fontWeight: "600" },
  switchHint: { color: colors.textMuted, fontSize: 13, marginTop: 2 },
  link: { minHeight: 44, justifyContent: "center" },
  linkText: { color: colors.accentBright, fontSize: 16, fontWeight: "600" },
  linkDisabled: { opacity: 0.5 },
  signOutText: { color: "#fca5a5", fontSize: 16, fontWeight: "600" },
  privacy: { minHeight: 44, alignSelf: "center", justifyContent: "center", paddingHorizontal: 12, marginTop: 12 },
  privacyPressed: { opacity: 0.6 },
  privacyText: { color: colors.textMuted, fontSize: 14, textDecorationLine: "underline" },
});
