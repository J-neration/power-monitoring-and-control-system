import { useLocalSearchParams } from "expo-router";
import DeviceScreen from "../../DeviceScreen";

export default function DeviceRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <DeviceScreen key={id} id={id} />;
}
