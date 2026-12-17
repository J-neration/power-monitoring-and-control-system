import { router } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { CommLostBadge, StatusBadge } from "./parts";
import { CLIENT_LABELS } from "./shared/data/clients";
import { isDeviceCommLost } from "./shared/lib/commStatus";
import {
  deriveSiteStatus,
  installationMatchesFilter,
  siteHasCommLost,
  siteHasInstallations,
  sortByLabel,
  STATUS_LABEL,
  type StatusFilter,
} from "./shared/lib/deviceStatus";
import { formatIccidListName } from "./shared/lib/iccidLabel";
import type { DeviceStatus, Site } from "./shared/types/site";
import { colors, statusTone } from "./theme";

export const installationStatus = (inst: Site["installations"][number]): DeviceStatus =>
  inst.device?.status ?? "offline";

/** 현장 한 줄. 펼치면 설치지점이 나오고, 설치지점을 누르면 장비 상세로 간다. 목록과 지도가 같이 쓴다. */
export default function SiteRow({
  site,
  filter = "all",
  open,
  onPress,
}: {
  site: Site;
  filter?: StatusFilter;
  open: boolean;
  onPress: () => void;
}) {
  const empty = !siteHasInstallations(site);
  const status = empty ? "offline" : deriveSiteStatus(site);
  const installations = sortByLabel(
    site.installations.filter((inst) =>
      installationMatchesFilter(installationStatus(inst), filter, isDeviceCommLost(inst.device)),
    ),
  );

  return (
    <View>
      <Pressable
        style={[styles.site, open && styles.siteOpen]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <View style={[styles.siteDot, { backgroundColor: statusTone[status].dot }]} />
        <View style={styles.siteInfo}>
          <Text style={[styles.siteName, open && styles.siteNameOpen]} numberOfLines={1}>
            {formatIccidListName(site.name).text}
          </Text>
          <Text style={styles.siteClient} numberOfLines={1}>
            {CLIENT_LABELS[site.client] ?? site.client}
          </Text>
        </View>
        <StatusBadge status={status} label={empty ? "지점 없음" : STATUS_LABEL[status]} />
        {siteHasCommLost(site) && <CommLostBadge />}
      </Pressable>

      {open && (
        <View style={styles.installations}>
          {empty && <Text style={styles.siteEmpty}>설치지점이 없습니다</Text>}
          {installations.map((inst) => {
            const instStatus = installationStatus(inst);
            return (
              <Pressable
                key={inst.id}
                style={({ pressed }) => [styles.inst, pressed && styles.instPressed]}
                onPress={() => router.push({ pathname: "/devices/[id]", params: { id: inst.id } })}
                accessibilityRole="button"
              >
                <View style={[styles.instDot, { backgroundColor: statusTone[instStatus].dot }]} />
                <Text
                  style={[
                    styles.instLabel,
                    instStatus === "fault" && styles.instLabelFault,
                    instStatus === "offline" && styles.instLabelOffline,
                  ]}
                  numberOfLines={1}
                >
                  {formatIccidListName(inst.label).text}
                </Text>
                <StatusBadge status={instStatus} label={STATUS_LABEL[instStatus]} />
                {isDeviceCommLost(inst.device) && <CommLostBadge />}
                <Text style={styles.arrow}>›</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  site: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 53,
    paddingVertical: 10,
    paddingRight: 14,
    paddingLeft: 20,
    borderLeftWidth: 4,
    borderLeftColor: "transparent",
  },
  siteOpen: { borderLeftColor: colors.accent, backgroundColor: "rgba(0,212,170,0.14)" },
  siteDot: { width: 8, height: 8, borderRadius: 4 },
  siteInfo: { flex: 1, gap: 1 },
  siteName: { color: colors.text, fontSize: 13, fontWeight: "600" },
  siteNameOpen: { color: colors.accentBright },
  siteClient: { color: colors.textFaint, fontSize: 11 },
  siteEmpty: { color: colors.textMuted, fontSize: 12, paddingVertical: 10, paddingLeft: 38 },

  installations: { paddingTop: 2, paddingBottom: 6 },
  inst: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 42,
    paddingRight: 14,
    paddingLeft: 38,
  },
  instPressed: { backgroundColor: colors.chipBg },
  instDot: { width: 6, height: 6, borderRadius: 3 },
  instLabel: { flex: 1, color: colors.text, fontSize: 12 },
  instLabelFault: { color: "#fca5a5" },
  instLabelOffline: { color: colors.textMuted },
  arrow: { width: 12, color: colors.textFaint, fontSize: 11, textAlign: "center" },
});
