import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { StatusBadge } from "./parts";
import { CLIENT_LABELS } from "./shared/data/clients";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import {
  compareKoNumeric,
  installationMatchesFilter,
  siteHasInstallations,
  type StatusFilter,
} from "./shared/lib/deviceStatus";
import { formatIccidListName } from "./shared/lib/iccidLabel";
import type { Site } from "./shared/types/site";
import { InstallationRow, installationStatus } from "./SiteRow";
import { colors, statusTone } from "./theme";

type Installation = Site["installations"][number];

/** 처음에 보여줄 설치지점 수. 나머지는 "더 보기"로 편다. */
const FIRST_ROWS = 3;

/** 급한 순서. 이상 → 통신 끊김 → 오프라인 → 대기 → 가동 */
function urgency(inst: Installation): number {
  const status = installationStatus(inst);
  if (status === "fault") return 5;
  if (isDeviceCommLost(inst.device)) return 4;
  if (status === "offline") return 3;
  return status === "running" ? 1 : 2;
}

/** 급한 현장부터, 같으면 이름순. 설치지점이 없는 현장은 맨 뒤. */
export function sortSitesByUrgency(sites: Site[]): Site[] {
  return sites
    .map((site) => ({ site, rank: Math.max(0, ...site.installations.map(urgency)) }))
    .sort((a, b) => b.rank - a.rank || compareKoNumeric(a.site.name, b.site.name))
    .map(({ site }) => site);
}

/** 별 모양 (웹 .site-fav-btn 과 같은 그림) */
const STAR_PATH =
  "M12 3.6l2.6 5.27 5.82.85-4.21 4.1.99 5.8L12 16.88l-5.2 2.74.99-5.8-4.21-4.1 5.82-.85L12 3.6z";

/** 현장 카드. 설치지점이 몇 곳이든 같은 모양: 현장 이름 아래 설치지점 줄(누르면 장비 상세). */
/** 별(즐겨찾기) 버튼. 꺼지면 회색 테두리, 켜지면 청록으로 채운 별. 누르면 목록 맨 위에 고정된다 */
function FavoriteButton({ name, on, onPress }: { name: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.star, pressed && styles.starPressed]}
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={on ? `${name} 즐겨찾기 해제` : `${name} 즐겨찾기`}
      accessibilityState={{ selected: on }}
    >
      <Svg width={20} height={20} viewBox="0 0 24 24">
        <Path
          d={STAR_PATH}
          fill={on ? colors.accent : "none"}
          stroke={on ? colors.accent : colors.textFaint}
          strokeWidth={1.6}
          strokeLinejoin="round"
        />
      </Svg>
    </Pressable>
  );
}

export default function SiteCard({
  site,
  filter,
  favorite = false,
  onToggleFavorite,
}: {
  site: Site;
  filter: StatusFilter;
  favorite?: boolean;
  onToggleFavorite?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const installations = site.installations
    .filter((inst) =>
      installationMatchesFilter(installationStatus(inst), filter, isDeviceCommLost(inst.device)),
    )
    .sort((a, b) => urgency(b) - urgency(a) || compareKoNumeric(a.label, b.label));

  const name = formatIccidListName(site.name).text;
  const place = `${CLIENT_LABELS[site.client] ?? site.client} · ${site.region}`;
  const star = onToggleFavorite ? (
    <FavoriteButton name={name} on={favorite} onPress={onToggleFavorite} />
  ) : null;

  if (!siteHasInstallations(site)) {
    return (
      <View style={[styles.card, styles.head]}>
        <View style={styles.line}>
          <Text style={[styles.name, styles.grow, styles.nameEmpty]} numberOfLines={2}>
            {name}
          </Text>
          <StatusBadge status="offline" label="지점 없음" />
          {star}
        </View>
        <Text style={styles.sub}>{place}</Text>
      </View>
    );
  }

  const worst = installations[0];
  const edge = {
    borderLeftColor:
      urgency(worst) === 4 ? colors.commLost : statusTone[installationStatus(worst)].dot,
  };

  const rows = expanded ? installations : installations.slice(0, FIRST_ROWS);
  const more = installations.length - FIRST_ROWS;

  return (
    <View style={[styles.card, edge]}>
      <View style={styles.head}>
        <View style={styles.line}>
          <Text style={[styles.name, styles.grow]} numberOfLines={2}>
            {name}
          </Text>
          {star}
        </View>
        <Text style={styles.sub} numberOfLines={1}>
          {place} · 설치지점{" "}
          {installations.length === site.installations.length
            ? `${installations.length}곳`
            : `${installations.length}/${site.installations.length}곳`}
        </Text>
      </View>
      {rows.map((inst) => (
        <InstallationRow key={inst.id} inst={inst} style={styles.row} />
      ))}
      {more > 0 && (
        <Pressable
          style={({ pressed }) => [styles.row, styles.more, pressed && styles.pressed]}
          onPress={() => setExpanded(!expanded)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
        >
          <Text style={styles.moreText}>{expanded ? "접기" : `${more}곳 더 보기`}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.panelBorder,
    borderLeftWidth: 4,
    borderLeftColor: statusTone.offline.dot,
    borderRadius: 8,
    backgroundColor: colors.chipBg,
  },
  pressed: { backgroundColor: colors.accentDim },
  star: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
  },
  starPressed: { backgroundColor: colors.accentDim },
  head: { gap: 4, paddingVertical: 12, paddingHorizontal: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { color: colors.textStrong, fontSize: 16, fontWeight: "700" },
  /** 가로줄 안에서만 쓴다. 세로로 쌓인 글자에 주면 안드로이드에서 높이가 0이 된다. */
  grow: { flex: 1 },
  nameEmpty: { color: colors.textMuted },
  sub: { color: colors.textMuted, fontSize: 13 },
  row: { paddingLeft: 14, borderTopWidth: 1, borderTopColor: colors.line },
  more: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  moreText: { color: colors.accentBright, fontSize: 14, fontWeight: "600" },
});
