import Constants from "expo-constants";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Role } from "./api";
import { ScreenTitle } from "./parts";
import { colors } from "./theme";
import { useSignedIn } from "./useSession";

const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "관리자",
  CLIENT: "건설사",
  SITE: "현장",
  VIEWER: "영업 열람",
  INSPECTOR: "출고검사",
};

export default function MeScreen() {
  const { user, signOut } = useSignedIn();
  return (
    <View style={styles.screen}>
      <ScreenTitle title="내 정보" />
      <View style={styles.card}>
        <Row label="아이디" value={user.username} />
        <Row label="권한" value={ROLE_LABEL[user.role]} />
        <Row label="앱 버전" value={Constants.expoConfig?.version ?? "-"} />
      </View>
      <Pressable
        style={({ pressed }) => [styles.signOut, pressed && styles.pressed]}
        onPress={signOut}
        accessibilityRole="button"
      >
        <Text style={styles.signOutText}>로그아웃</Text>
      </Pressable>
    </View>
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
  signOutText: { color: "#fca5a5", fontSize: 16, fontWeight: "600" },
});
