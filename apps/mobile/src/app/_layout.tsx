import { Stack } from "expo-router";
import { DarkTheme, ThemeProvider } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { Role, User } from "../api";
import LoginScreen from "../LoginScreen";
import { colors } from "../theme";
import { SignedInContext, useSession } from "../useSession";

const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "관리자",
  CLIENT: "건설사",
  SITE: "현장",
  VIEWER: "영업 열람",
  INSPECTOR: "출고검사",
};

const navigationTheme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg },
};

export default function RootLayout() {
  const { session, restore, signIn, signOut, expire } = useSession();

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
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
          <SignedInContext value={{ token: session.token, user: session.user, expire }}>
            <KeyboardAvoidingView style={styles.root} behavior="padding">
              <Header user={session.user} onSignOut={signOut} />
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

function Header({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  return (
    <View style={styles.header}>
      <Image source={require("../../assets/logo.png")} style={styles.logo} resizeMode="contain" />
      <Text style={styles.logoText}>PrimeSolution</Text>
      <Text style={styles.user} numberOfLines={1}>
        {ROLE_LABEL[user.role]} · {user.username}
      </Text>
      <Pressable style={styles.signOut} onPress={onSignOut} accessibilityRole="button">
        <Text style={styles.signOutText}>로그아웃</Text>
      </Pressable>
    </View>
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
  muted: { color: colors.textMuted, fontSize: 13, marginBottom: 20, textAlign: "center" },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
  buttonText: { color: colors.accentBright, fontSize: 14, fontWeight: "600" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    paddingLeft: 12,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(45,212,191,0.16)",
  },
  logo: { width: 22, height: 11 },
  logoText: { color: "#f3f6f8", fontSize: 13, fontWeight: "600" },
  user: { flex: 1, color: colors.textMuted, fontSize: 11, textAlign: "right" },
  signOut: { height: 44, justifyContent: "center", paddingHorizontal: 12 },
  signOutText: { color: colors.accentBright, fontSize: 12, fontWeight: "600" },
});
