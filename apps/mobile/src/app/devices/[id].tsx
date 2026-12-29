import { useLocalSearchParams } from "expo-router";
import DeviceScreen from "../../DeviceScreen";

export default function DeviceRoute() {
  const { id, tab } = useLocalSearchParams<{ id: string; tab?: string }>();
  // 설정 변경 알림을 누르면 설정 탭으로 연다
  return <DeviceScreen key={`${id}:${tab ?? ""}`} id={id} initialTab={tab === "settings" ? "settings" : undefined} />;
}
