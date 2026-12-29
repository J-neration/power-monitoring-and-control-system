import type { ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type KeyboardTypeOptions } from "react-native";

/**
 * 숫자 입력칸 키보드 (음수·소수 가능). numbers-and-punctuation 은 iOS 전용이라
 * 안드로이드는 numeric(부호·소수점 있는 숫자 키패드)을 쓴다.
 */
export const NUMBER_KEYBOARD: KeyboardTypeOptions = Platform.OS === "ios" ? "numbers-and-punctuation" : "numeric";
import { colors } from "./theme";
import type { Notice } from "./useCommand";

/** 제어·설정 화면에서 같이 쓰는 카드·버튼·안내 */

export function Panel({ title, right, children }: { title?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <View style={styles.panel}>
      {(title || right) && (
        <View style={styles.headRow}>
          {title ? <Text style={[styles.title, styles.flex]}>{title}</Text> : <View style={styles.flex} />}
          {right}
        </View>
      )}
      {children}
    </View>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <Text style={styles.note}>{children}</Text>;
}

export function Button({
  label,
  onPress,
  disabled = false,
  kind = "primary",
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  kind?: "primary" | "ghost" | "danger";
}) {
  return (
    <Pressable
      style={[
        styles.button,
        kind === "ghost" && styles.buttonGhost,
        kind === "danger" && styles.buttonDanger,
        disabled && styles.disabled,
      ]}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
    >
      <Text
        style={[
          styles.buttonText,
          kind === "ghost" && styles.buttonGhostText,
          kind === "danger" && styles.buttonDangerText,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const TONE = {
  pending: { color: "#fcd34d", box: { borderColor: "rgba(245,158,11,0.35)", backgroundColor: "rgba(245,158,11,0.08)" } },
  ok: { color: "#86efac", box: { borderColor: "rgba(52,199,89,0.35)", backgroundColor: "rgba(52,199,89,0.1)" } },
  err: { color: "#fca5a5", box: { borderColor: "rgba(239,68,68,0.35)", backgroundColor: "rgba(239,68,68,0.1)" } },
  info: { color: colors.text, box: { borderColor: colors.chipBorder, backgroundColor: colors.chipBg } },
};

/** 명령 진행·결과 안내. 대기 중이고 onCancel 이 있으면 취소 버튼을 보인다 */
export function NoticeCard({ notice, onCancel }: { notice: Notice; onCancel?: () => void }) {
  const tone = TONE[notice.tone];
  return (
    <View style={[styles.status, tone.box]} accessibilityLiveRegion="polite">
      {notice.tone === "pending" && <ActivityIndicator color={tone.color} />}
      <View style={styles.flex}>
        <Text style={[styles.statusTitle, { color: tone.color }]}>{notice.title}</Text>
        {notice.detail ? <Text style={styles.statusDetail}>{notice.detail}</Text> : null}
      </View>
      {notice.tone === "pending" && onCancel && <Button label="취소" kind="ghost" onPress={onCancel} />}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  panel: {
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderRadius: 3,
    backgroundColor: colors.inset,
  },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },
  note: { color: colors.textMuted, fontSize: 13, lineHeight: 19 },

  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderWidth: 1,
    borderRadius: 3,
  },
  statusTitle: { fontSize: 15, fontWeight: "700" },
  statusDetail: { marginTop: 2, color: colors.text, fontSize: 13, lineHeight: 19 },

  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  buttonGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.chipBorder },
  buttonDanger: { backgroundColor: "rgba(239,68,68,0.15)", borderWidth: 1, borderColor: "rgba(239,68,68,0.45)" },
  buttonText: { color: "#04201c", fontSize: 15, fontWeight: "700" },
  buttonGhostText: { color: colors.text },
  buttonDangerText: { color: "#fca5a5" },
  disabled: { opacity: 0.4 },
});
