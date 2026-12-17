import { Tabs } from "expo-router";
import type { ReactNode } from "react";
import type { ColorValue } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { splitAlarms } from "../../AlarmsPane";
import { fetchAlarms, fetchSites } from "../../api";
import { AlarmsContext, SitesContext } from "../../liveData";
import { colors } from "../../theme";
import { usePolling } from "../../usePolling";

const icon =
  (shape: ReactNode) =>
  ({ color }: { color: ColorValue }) => (
    <Svg
      width={24}
      height={24}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shape}
    </Svg>
  );

const sitesIcon = icon(
  <Path d="M4 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16M15 10h3a2 2 0 0 1 2 2v9M2 21h20M8 8h3M8 12h3M8 16h3" />,
);
const mapIcon = icon(
  <>
    <Path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z" />
    <Circle cx={12} cy={10} r={3} />
  </>,
);
const alarmsIcon = icon(
  <Path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />,
);
const meIcon = icon(
  <>
    <Circle cx={12} cy={7} r={4} />
    <Path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
  </>,
);

/** 글자가 잘리지 않는 탭 높이 (폰의 아래쪽 여백 제외) */
const TAB_BAR_HEIGHT = 62;

/** 아래 탭. 현장·지도·알람 숫자가 같은 자료를 쓰도록 여기서 한 번만 받는다. */
export default function TabsLayout() {
  const sites = usePolling(fetchSites);
  const alarms = usePolling(fetchAlarms);
  const { bottom } = useSafeAreaInsets();
  const unacked = alarms.data ? splitAlarms(alarms.data).unackedIds.length : 0;

  return (
    <SitesContext value={sites}>
      <AlarmsContext value={alarms}>
        <Tabs
          screenOptions={{
            headerShown: false,
            tabBarHideOnKeyboard: true,
            tabBarActiveTintColor: colors.accentBright,
            tabBarInactiveTintColor: colors.textMuted,
            tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
            tabBarStyle: {
              height: TAB_BAR_HEIGHT + bottom,
              paddingTop: 4,
              backgroundColor: colors.inset,
              borderTopColor: colors.panelBorder,
            },
            tabBarBadgeStyle: { backgroundColor: "#ef4444", color: "#ffffff", fontSize: 12 },
          }}
        >
          <Tabs.Screen name="index" options={{ title: "현장", tabBarIcon: sitesIcon }} />
          <Tabs.Screen name="map" options={{ title: "지도", tabBarIcon: mapIcon }} />
          <Tabs.Screen
            name="alarms"
            options={{
              title: "알람",
              tabBarIcon: alarmsIcon,
              tabBarBadge: unacked > 99 ? "99+" : unacked || undefined,
              tabBarAccessibilityLabel: unacked ? `알람, 미확인 ${unacked}건` : "알람",
            }}
          />
          <Tabs.Screen name="me" options={{ title: "내 정보", tabBarIcon: meIcon }} />
        </Tabs>
      </AlarmsContext>
    </SitesContext>
  );
}
