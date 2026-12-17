import { Platform } from "react-native";
import type { MetricLevel } from "./shared/lib/metricThreshold";
import type { DeviceStatus } from "./shared/types/site";

/** 웹 관제 화면(apps/frontend/src/app/globals.css)과 같은 색. 웹이 바뀌면 여기도 맞춘다. */
export const colors = {
  bg: "#07090e",
  text: "#e8edf2",
  textStrong: "#f5f6f7",
  textMuted: "rgba(226,232,240,0.55)",
  textFaint: "rgba(255,255,255,0.35)",
  accent: "#2dd4bf",
  accentBright: "#5eead4",
  accentDim: "rgba(45,212,191,0.1)",
  accentBorder: "rgba(45,212,191,0.28)",
  panelBorder: "rgba(148,163,184,0.14)",
  /** 웹 --pmcs-hmi-inset */
  inset: "#080b11",
  /** 계측 카드 안쪽 배경 */
  bay: "#070a10",
  line: "rgba(255,255,255,0.05)",
  chipBg: "rgba(255,255,255,0.04)",
  chipBorder: "rgba(255,255,255,0.08)",
  commLost: "#9ca3af",
};

/** 계측값용 고정폭 글꼴 */
export const monoFont = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: '"JetBrains Mono", "Consolas", monospace',
});

type Tone = { dot: string; text: string; background: string };

const standby: Tone = { dot: "#f59e0b", text: "#f59e0b", background: "rgba(245,158,11,0.12)" };

export const statusTone: Record<DeviceStatus, Tone> = {
  running: { dot: "#34c759", text: "#34c759", background: "rgba(52,199,89,0.12)" },
  standby,
  start: standby,
  fault: { dot: "#ef4444", text: "#ef4444", background: "rgba(239,68,68,0.12)" },
  offline: { dot: "#4b5563", text: "#6b7280", background: "rgba(107,114,128,0.12)" },
};

/** 계측값 글자색: 정상 · 주의 · 위험 */
export const levelColor: Record<MetricLevel, string> = {
  normal: "#e2e8f0",
  warn: "#fbbf24",
  danger: "#f87171",
};
