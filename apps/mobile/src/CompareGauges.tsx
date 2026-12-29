import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Line, Path, Polygon, Text as SvgText } from "react-native-svg";
import { THD_LOW_LOAD_COLOR, THD_THRESHOLDS } from "./shared/lib/chartTheme";
import { isLowLoadCurrent } from "./shared/lib/lowLoad";
import { formatMetric } from "./shared/lib/metricThreshold";
import { colors } from "./theme";

/*
 * 보상 전·후 비교 게이지. 웹 개요 화면의 PfNeedleGauge·ThdArcGauge 와 계산·색·기준이 같다.
 * 웹을 고치면 여기도 맞춘다. 글자 크기와 자리만 휴대폰 폭에 맞췄다.
 */

type Value = number | null | undefined;
type Props = { label: string; before: Value; after: Value };

const VB_W = 240;
const CX = VB_W / 2;

const finite = (v: Value): number | null => (v != null && Number.isFinite(v) ? v : null);
const percent = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);

/** 반원 위의 점. t=0 왼쪽 끝, 0.5 꼭대기, 1 오른쪽 끝 */
function polar(cy: number, t: number, r: number) {
  const rad = (1 - t) * Math.PI;
  return { x: CX + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
}

function radial(cy: number, t: number, r0: number, r1: number) {
  const a = polar(cy, t, r0);
  const b = polar(cy, t, r1);
  return `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
}

type Reading = { value: number | null; color: string };

/** 가로 한 줄을 다 쓰는 카드. 왼쪽 게이지, 오른쪽 보상 전·후 값 */
function Card({
  label,
  name,
  before,
  after,
  aspectRatio,
  gauge,
  children,
}: {
  label: string;
  name: string;
  before: Reading;
  after: Reading;
  aspectRatio: number;
  gauge: ReactNode;
  /** 값 아래에 덧붙일 것 */
  children?: ReactNode;
}) {
  const empty = before.value == null && after.value == null;
  return (
    <View style={styles.card} accessible>
      {!empty && (
        <View style={styles.plot}>
          <View style={[styles.plotInner, { aspectRatio }]}>{gauge}</View>
        </View>
      )}
      <View style={styles.info}>
        <Text style={styles.title}>
          {label} <Text style={styles.name}>{name}</Text>
        </Text>
        {empty ? (
          <Text style={styles.empty}>데이터 없음</Text>
        ) : (
          <>
            <View style={styles.reading}>
              <Text style={styles.when}>보상 전</Text>
              <Text style={[styles.before, { color: before.color }]}>{percent(before.value)}</Text>
            </View>
            <View style={styles.reading}>
              <Text style={styles.when}>보상 후</Text>
              <Text style={[styles.after, { color: after.color }]}>{percent(after.value)}</Text>
            </View>
          </>
        )}
        {children}
      </View>
    </View>
  );
}

/* ── 역률: 왼쪽 Lead(음수) → 꼭대기 100% → 오른쪽 Lag ── */

const PF_CY = 128;
const PF_R = 92;
const PF_STROKE = 11;
const PF_MIN = 50;
const PF_GREEN = 90;
const PF_YELLOW = 80;
const PF_VB_H = 152;

const PF_COLOR = {
  orange: "#c47a38",
  yellow: "#d4b44a",
  green: "#3cba7c",
  bezel: "rgba(255,255,255,0.12)",
  tick: "rgba(255,255,255,0.28)",
  tickMajor: "rgba(255,255,255,0.5)",
  before: "#cbd5e1",
  after: "#2dd4bf",
  text: "rgba(226,232,240,0.72)",
  muted: "rgba(148,163,184,0.75)",
  hub: "#0d1218",
};

function pfToT(pf: number): number {
  const mag = Math.max(PF_MIN, Math.min(100, Math.abs(pf)));
  const fromUnity = (100 - mag) / (100 - PF_MIN);
  return pf < 0 ? 0.5 - fromUnity * 0.5 : 0.5 + fromUnity * 0.5;
}

function pfArc(t0: number, t1: number) {
  const a = polar(PF_CY, t0, PF_R);
  const b = polar(PF_CY, t1, PF_R);
  return `M ${a.x} ${a.y} A ${PF_R} ${PF_R} 0 0 1 ${b.x} ${b.y}`;
}

function pfArrow(t: number) {
  const rad = (1 - t) * Math.PI;
  const tip = polar(PF_CY, t, PF_R - PF_STROKE - 1);
  const base = polar(PF_CY, t, 14);
  const nx = Math.sin(rad) * 5;
  const ny = Math.cos(rad) * 5;
  return `${tip.x},${tip.y} ${base.x + nx},${base.y + ny} ${base.x - nx},${base.y - ny}`;
}

const PF_BANDS = [
  { t0: 0, t1: pfToT(-PF_YELLOW), color: PF_COLOR.orange },
  { t0: pfToT(-PF_YELLOW), t1: pfToT(-PF_GREEN), color: PF_COLOR.yellow },
  { t0: pfToT(-PF_GREEN), t1: pfToT(PF_GREEN), color: PF_COLOR.green },
  { t0: pfToT(PF_GREEN), t1: pfToT(PF_YELLOW), color: PF_COLOR.yellow },
  { t0: pfToT(PF_YELLOW), t1: 1, color: PF_COLOR.orange },
];
const PF_TICKS = [-50, -60, -70, -80, -90, 100, 90, 80, 70, 60, 50];

export function PfGauge({ label, name, before, after }: Props & { name: string }) {
  const b = finite(before);
  const a = finite(after);
  const tipB = b == null ? null : polar(PF_CY, pfToT(b), PF_R - PF_STROKE - 8);

  return (
    <Card
      label={label}
      name={name}
      before={{ value: b, color: "#94a3b8" }}
      after={{ value: a, color: PF_COLOR.after }}
      aspectRatio={VB_W / PF_VB_H}
      gauge={
        <Svg width="100%" height="100%" viewBox={`0 0 ${VB_W} ${PF_VB_H}`}>
          <Path
            d={pfArc(0, 1)}
            fill="none"
            stroke={PF_COLOR.bezel}
            strokeWidth={PF_STROKE + 5}
            strokeLinecap="round"
          />
          {PF_BANDS.map((band) => (
            <Path
              key={band.t0}
              d={pfArc(band.t0, band.t1)}
              fill="none"
              stroke={band.color}
              strokeWidth={PF_STROKE}
              strokeLinecap="round"
            />
          ))}
          {PF_TICKS.map((pf) => {
            const major = Math.abs(pf) >= 80;
            return (
              <Path
                key={pf}
                d={radial(
                  PF_CY,
                  pfToT(pf),
                  PF_R - PF_STROKE / 2 - 1,
                  PF_R + PF_STROKE / 2 + (major ? 3 : 1),
                )}
                stroke={major ? PF_COLOR.tickMajor : PF_COLOR.tick}
                strokeWidth={major ? 1.2 : 0.8}
              />
            );
          })}
          <SvgText x={88} y={24} textAnchor="end" {...pfText}>
            −90
          </SvgText>
          <SvgText x={CX} y={18} textAnchor="middle" {...pfText}>
            100%
          </SvgText>
          <SvgText x={152} y={24} textAnchor="start" {...pfText}>
            90
          </SvgText>
          <SvgText x={46} y={PF_CY + 18} textAnchor="start" {...pfText} fill={PF_COLOR.muted}>
            LEAD
          </SvgText>
          <SvgText x={194} y={PF_CY + 18} textAnchor="end" {...pfText} fill={PF_COLOR.muted}>
            LAG
          </SvgText>
          {tipB && (
            <>
              <Line
                x1={CX}
                y1={PF_CY}
                x2={tipB.x}
                y2={tipB.y}
                stroke={PF_COLOR.before}
                strokeWidth={2.4}
                strokeLinecap="round"
                strokeDasharray="4.5 4"
              />
              <Circle
                cx={tipB.x}
                cy={tipB.y}
                r={4}
                fill="none"
                stroke={PF_COLOR.before}
                strokeWidth={1.8}
              />
            </>
          )}
          {a != null && <Polygon points={pfArrow(pfToT(a))} fill={PF_COLOR.after} />}
          <Circle
            cx={CX}
            cy={PF_CY}
            r={8}
            fill={PF_COLOR.hub}
            stroke={PF_COLOR.before}
            strokeWidth={1.2}
          />
          <Circle cx={CX} cy={PF_CY} r={3.4} fill={PF_COLOR.after} />
        </Svg>
      }
    />
  );
}

const pfText = { fill: PF_COLOR.text, fontSize: 13, fontWeight: "600" } as const;

/* ── 전류 왜곡: 바깥 띠 보상 전, 안쪽 띠 보상 후. 0 ~ 100% ── */

const THD_CY = 118;
const R_OUT = 88;
const R_MID = 70;
const R_IN = 50;
const THD_VB_H = 140;

const THD_COLOR = {
  green: "#22c55e",
  warn: "#eab308",
  danger: "#f87171",
  track: "rgba(255,255,255,0.08)",
  trackInner: "rgba(255,255,255,0.05)",
  tick: "rgba(255,255,255,0.28)",
  text: "rgba(255,255,255,0.72)",
};

function sector(t: number, outer: number, inner: number) {
  const o0 = polar(THD_CY, 0, outer);
  const o1 = polar(THD_CY, t, outer);
  const i1 = polar(THD_CY, t, inner);
  const i0 = polar(THD_CY, 0, inner);
  return `M ${o0.x} ${o0.y} A ${outer} ${outer} 0 0 1 ${o1.x} ${o1.y} L ${i1.x} ${i1.y} A ${inner} ${inner} 0 0 0 ${i0.x} ${i0.y} Z`;
}

function thdColor(v: number, lowLoad: boolean): string {
  if (v < THD_THRESHOLDS.danger) return THD_COLOR.green;
  // 저부하에서는 값이 부풀려지므로 경고색 대신 참고색
  if (lowLoad) return THD_LOW_LOAD_COLOR;
  return v < 30 ? THD_COLOR.warn : THD_COLOR.danger;
}

export function ThdGauge({ label, before, after, loadCurrent }: Props & { loadCurrent: Value }) {
  const b = finite(before);
  const a = finite(after);
  const low = isLowLoadCurrent(loadCurrent);
  const amps = formatMetric(loadCurrent);

  const ring = (value: number | null, outer: number, inner: number, edge: string) => {
    const t = value == null ? 0 : Math.min(1, Math.abs(value) / 100);
    if (value == null || t < 0.002) return null;
    return (
      <>
        <Path d={sector(t, outer, inner)} fill={thdColor(value, low)} />
        <Path d={radial(THD_CY, t, inner, outer)} stroke={edge} strokeWidth={2.4} />
      </>
    );
  };
  const reading = (v: number | null) => ({
    value: v,
    color: v == null ? colors.textMuted : thdColor(v, low),
  });

  return (
    <Card
      label={label}
      name="전류 왜곡"
      before={reading(b)}
      after={reading(a)}
      aspectRatio={VB_W / THD_VB_H}
      gauge={
        <Svg width="100%" height="100%" viewBox={`0 0 ${VB_W} ${THD_VB_H}`}>
          <Path d={sector(1, R_OUT, R_MID)} fill={THD_COLOR.track} />
          <Path d={sector(1, R_MID - 3, R_IN)} fill={THD_COLOR.trackInner} />
          {ring(a, R_MID - 3, R_IN, "rgba(255,255,255,0.7)")}
          {ring(b, R_OUT, R_MID, "#f8fafc")}
          {[0, 0.2, 0.5, 1].map((t) => (
            <Path
              key={t}
              d={radial(THD_CY, t, R_IN - 2, R_OUT + 3)}
              stroke={THD_COLOR.tick}
              strokeWidth={1.4}
            />
          ))}
          <SvgText x={41} y={THD_CY + 17} textAnchor="middle" {...thdText}>
            0
          </SvgText>
          <SvgText x={44} y={62} textAnchor="end" {...thdText}>
            20
          </SvgText>
          <SvgText x={CX} y={22} textAnchor="middle" {...thdText}>
            50
          </SvgText>
          <SvgText x={199} y={THD_CY + 17} textAnchor="middle" {...thdText}>
            100
          </SvgText>
        </Svg>
      }
    >
      <View style={styles.loadRow}>
        <Text style={styles.load}>부하 {amps === "-" ? "—" : `${amps} A`}</Text>
        {low && <Text style={styles.lowLoad}>저부하</Text>}
      </View>
    </Card>
  );
}

const thdText = { fill: THD_COLOR.text, fontSize: 14, fontWeight: "600" } as const;

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderTopColor: "rgba(45,212,191,0.32)",
    borderRadius: 8,
    backgroundColor: colors.inset,
  },
  plot: { flex: 3, alignItems: "center" },
  plotInner: { width: "100%", maxWidth: 300 },
  info: { flex: 2, gap: 4 },
  title: { color: colors.textStrong, fontSize: 16, fontWeight: "700" },
  name: { color: colors.textMuted, fontSize: 13, fontWeight: "600" },
  empty: { color: colors.textFaint, fontSize: 14 },
  reading: { gap: 0 },
  when: { color: colors.textMuted, fontSize: 12, fontWeight: "600" },
  before: { fontSize: 18, fontWeight: "600", fontVariant: ["tabular-nums"] },
  after: { fontSize: 28, lineHeight: 33, fontWeight: "800", fontVariant: ["tabular-nums"] },
  loadRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  load: { color: colors.textMuted, fontSize: 13 },
  lowLoad: {
    paddingHorizontal: 5,
    borderRadius: 2,
    backgroundColor: "#fbbf24",
    color: "#451a03",
    fontSize: 12,
    fontWeight: "800",
    overflow: "hidden",
  },
});
