import { Stack } from "expo-router";
import { DarkTheme, ThemeProvider } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useEffect } from "react";
import LoginScreen from "../LoginScreen";
import { setupNotificationHandling } from "../push";
import { colors } from "../theme";
import { SignedInContext, useSession } from "../useSession";

const navigationTheme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg },
};

export default function RootLayout() {
  const { session, restore, signIn, signOut, expire } = useSession();
  const signedIn = session.status === "signedIn";
  // 알림을 누르면 그 장비 화면을 연다 (로그인한 뒤에만 화면이 있다)
  useEffect(() => (signedIn ? setupNotificationHandling() : undefined), [signedIn]);

  return (
    <SafeAreaProvider>
      <SafeAreaView
        style={styles.root}
        // 로그인한 뒤의 아래쪽 여백은 탭과 각 화면이 정한다
        edges={session.status === "signedIn" ? ["top", "left", "right"] : undefined}
      >
        <StatusBar style="light" />
        {session.status === "loading" && (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.accent} />
          </View>
        )}
        {session.status === "signedOut" && (
          <LoginScreen notice={session.notice} onSubmit={signIn} />
        )}
        {session.status === "unreachable" && (
          <View style={styles.center}>
            <Text style={styles.heading}>{session.message}</Text>
            <Text style={styles.muted}>네트워크 상태를 확인한 뒤 다시 시도해 주세요.</Text>
            <TextButton label="다시 시도" onPress={restore} />
            <TextButton label="로그아웃" onPress={signOut} />
          </View>
        )}
        {session.status === "signedIn" && (
          <SignedInContext value={{ token: session.token, user: session.user, signOut, expire }}>
            <KeyboardAvoidingView style={styles.root} behavior="padding">
              <ThemeProvider value={navigationTheme}>
                <Stack screenOptions={{ headerShown: false }} />
              </ThemeProvider>
            </KeyboardAvoidingView>
          </SignedInContext>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable style={styles.button} onPress={onPress} accessibilityRole="button">
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  heading: { color: colors.textStrong, fontSize: 18, fontWeight: "700", marginBottom: 8 },
  muted: { color: colors.textMuted, fontSize: 15, marginBottom: 20, textAlign: "center" },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
  buttonText: { color: colors.accentBright, fontSize: 16, fontWeight: "600" },
});
