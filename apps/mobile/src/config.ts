import Constants from "expo-constants";
import { Platform } from "react-native";

const BACKEND_PORT = 4000;

/**
 * 개발 중에는 앱을 띄워 준 PC 의 백엔드(4000)로 연결한다.
 * 휴대폰에서 localhost 는 휴대폰 자신이므로 Expo 개발 서버의 주소에서 PC IP 를 얻는다.
 */
const devApiBase = (): string => {
  if (Platform.OS === "web") return `http://localhost:${BACKEND_PORT}`;
  const host = Constants.expoConfig?.hostUri?.split(":")[0];
  return `http://${host || "localhost"}:${BACKEND_PORT}`;
};

/** 다른 서버로 연결할 때만 EXPO_PUBLIC_API_BASE 를 준다. 앱에 그대로 들어가는 값이므로 비밀 값은 넣지 않는다. */
export const API_BASE = (process.env.EXPO_PUBLIC_API_BASE || devApiBase()).replace(/\/+$/, "");
