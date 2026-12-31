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

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/**
 * 운영·dev 서버는 백엔드가 밖에 열려 있지 않아 웹 서버를 거친다 (EXPO_PUBLIC_WEB_ORIGIN, 예: https://app.pqms.co.kr).
 *   - 로그인: <웹>/api/auth/login (웹과 같은 횟수 제한, 앱이면 토큰을 본문으로 받음)
 *   - 나머지: <웹>/api/m/... (토큰을 그대로 백엔드에 넘기는 중계)
 * 값이 없으면 개발용으로 백엔드에 바로 붙는다 (EXPO_PUBLIC_API_BASE 또는 PC 의 4000).
 * 앱에 그대로 들어가는 값이므로 비밀 값은 넣지 않는다.
 */
const WEB_ORIGIN = process.env.EXPO_PUBLIC_WEB_ORIGIN ? trimSlash(process.env.EXPO_PUBLIC_WEB_ORIGIN) : null;

export const API_BASE = WEB_ORIGIN
  ? `${WEB_ORIGIN}/api/m`
  : trimSlash(process.env.EXPO_PUBLIC_API_BASE || devApiBase());

export const LOGIN_URL = WEB_ORIGIN ? `${WEB_ORIGIN}/api/auth/login` : `${API_BASE}/auth/login`;

/** 개인정보처리방침 (웹 공개 페이지). dev 앱도 회사의 정식 방침인 운영 페이지를 연다. 스토어 심사에 앱 안 링크가 필요하다 */
export const PRIVACY_URL = "https://app.pqms.co.kr/privacy";
