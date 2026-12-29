import { LinearGradient } from "expo-linear-gradient";
import { type ComponentRef, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { colors } from "./theme";

type Props = {
  notice?: string;
  onSubmit: (username: string, password: string) => Promise<void>;
};

export default function LoginScreen({ notice, onSubmit }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [focused, setFocused] = useState<"username" | "password" | null>(null);
  const [message, setMessage] = useState(notice ?? "");
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);

  const submit = async () => {
    if (busy) return;
    if (!username.trim() || !password) {
      setMessage("아이디와 비밀번호를 입력해주세요.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await onSubmit(username.trim(), password);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "로그인에 실패했습니다.");
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <View style={styles.strip}>
            <View style={styles.liveDot} />
            <Text style={styles.stripText}>SYSTEM ONLINE</Text>
            <Text style={[styles.stripText, styles.stripSep]}>|</Text>
            <Text style={styles.stripText}>PQMS V0.1</Text>
          </View>

          <View style={styles.logoRow}>
            <Image source={require("../assets/logo.png")} style={styles.logo} resizeMode="contain" />
            <Text style={styles.logoText}>PRIMESOLUTION</Text>
          </View>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>전력 모니터링 관제센터</Text>
          </View>
          <Text style={styles.title}>운영자 로그인</Text>
          <Text style={styles.subtitle}>Power Monitoring and Control System</Text>

          <Text style={styles.label}>아이디</Text>
          <TextInput
            style={[styles.input, focused === "username" && styles.inputFocused]}
            value={username}
            onChangeText={setUsername}
            onFocus={() => setFocused("username")}
            onBlur={() => setFocused(null)}
            placeholder="username"
            placeholderTextColor="rgba(255,255,255,0.2)"
            selectionColor={colors.accent}
            accessibilityLabel="아이디"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="username"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordRef.current?.focus()}
          />

          <Text style={styles.label}>비밀번호</Text>
          <TextInput
            ref={passwordRef}
            style={[styles.input, focused === "password" && styles.inputFocused]}
            value={password}
            onChangeText={setPassword}
            onFocus={() => setFocused("password")}
            onBlur={() => setFocused(null)}
            placeholder="••••••••"
            placeholderTextColor="rgba(255,255,255,0.2)"
            selectionColor={colors.accent}
            accessibilityLabel="비밀번호"
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            returnKeyType="done"
            onSubmitEditing={submit}
          />

          {message ? (
            <Text style={styles.message} accessibilityLiveRegion="polite">
              {message}
            </Text>
          ) : null}

          <Pressable
            style={({ pressed }) => (pressed || busy) && styles.buttonDim}
            onPress={submit}
            disabled={busy}
            accessibilityRole="button"
          >
            <LinearGradient
              colors={["#00b894", colors.accent]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.button}
            >
              {busy && <ActivityIndicator size="small" color="#042018" />}
              <Text style={styles.buttonText}>
                {busy ? "관제 시스템 접속 중…" : "관제 시스템 접속"}
              </Text>
            </LinearGradient>
          </Pressable>

          <Text style={styles.footer}>
            © {new Date().getFullYear()} PrimeSolution. All rights reserved.
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 24 },
  card: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#0e1118",
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 16,
    paddingTop: 36,
    paddingHorizontal: 32,
    paddingBottom: 32,
  },
  strip: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 20 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent },
  stripText: { color: "rgba(255,255,255,0.35)", fontSize: 10, fontWeight: "600", letterSpacing: 1.2 },
  stripSep: { opacity: 0.35 },
  logoRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 },
  logo: { width: 48, height: 24 },
  logoText: { color: colors.textStrong, fontSize: 16, fontWeight: "700", letterSpacing: 2 },
  badge: {
    alignSelf: "flex-start",
    marginBottom: 12,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    backgroundColor: colors.accentDim,
  },
  badgeText: { color: colors.accentBright, fontSize: 11, fontWeight: "700", letterSpacing: 0.66 },
  title: { color: colors.textStrong, fontSize: 22, fontWeight: "700", marginBottom: 6 },
  subtitle: { color: "rgba(255,255,255,0.4)", fontSize: 13, marginBottom: 28 },
  label: {
    color: "rgba(255,255,255,0.55)",
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.4,
    marginBottom: 6,
  },
  input: {
    height: 44,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.09)",
    borderRadius: 10,
    backgroundColor: "rgba(255,255,255,0.05)",
    color: colors.textStrong,
    fontSize: 14,
    marginBottom: 16,
  },
  inputFocused: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  message: {
    color: "#f87171",
    fontSize: 13,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "rgba(248,113,113,0.2)",
    borderRadius: 8,
    backgroundColor: "rgba(248,113,113,0.08)",
    marginBottom: 16,
  },
  button: {
    height: 46,
    marginTop: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  buttonDim: { opacity: 0.6 },
  buttonText: { color: "#042018", fontSize: 14, fontWeight: "700" },
  footer: { color: "rgba(255,255,255,0.32)", fontSize: 11, textAlign: "center", marginTop: 28 },
});
