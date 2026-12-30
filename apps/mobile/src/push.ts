import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";
import { Platform } from "react-native";
import { deletePushToken, registerPushToken, type PushPrefs } from "./api";

/**
 * 앱 푸시 알림 (관리자: 이상·통신 끊김, 설정 변경).
 * 서버(services/pushService.ts)가 Expo 푸시로 보내고, 구글(FCM)을 거쳐 폰에 온다.
 * Expo Go(안드로이드)는 원격 푸시를 받을 수 없어 설치한 앱(APK)에서만 동작한다.
 */

type NotificationsModule = typeof import("expo-notifications");

/** 서버가 보내는 채널 (pushService.PUSH_CHANNEL_ID 와 같아야 한다) */
const CHANNEL_ID = "alerts";
const STORE_KEY = "pmcs_push_token";

export type PushSupport = "ok" | "web" | "emulator" | "expo-go" | "no-project" | "dev-app";

export const pushSupport = (): PushSupport => {
  if (Platform.OS === "web") return "web";
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return "expo-go";
  if (!Device.isDevice) return "emulator";
  if (!projectId()) return "no-project";
  // 「PQMS dev」 앱: 푸시는 운영 서버에서만 보내고, Firebase 도 연결하지 않았다 (app.config.js)
  if (Constants.expoConfig?.extra?.appVariant === "development") return "dev-app";
  return "ok";
};

const projectId = (): string | undefined =>
  (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
  Constants.easConfig?.projectId;

/** Expo Go·에뮬레이터에서는 불러오기만 해도 경고가 떠서, 푸시를 받을 수 있을 때만 불러온다 */
let loaded: NotificationsModule | null = null;
const notifications = (): NotificationsModule | null => {
  if (pushSupport() !== "ok") return null;
  loaded ??= require("expo-notifications") as NotificationsModule;
  return loaded;
};

const savedToken = () => SecureStore.getItemAsync(STORE_KEY).catch(() => null);

/** 앱이 켜져 있을 때도 알림을 보여 주고, 알림을 누르면 그 장비 화면을 연다 */
export function setupNotificationHandling(): () => void {
  const N = notifications();
  if (!N) return () => {};
  N.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
  const open = (data: unknown) => {
    const d = (data ?? {}) as { installationId?: unknown; tab?: unknown };
    if (typeof d.installationId !== "string") return;
    router.push({
      pathname: "/devices/[id]",
      params: { id: d.installationId, ...(d.tab === "settings" ? { tab: "settings" } : {}) },
    });
  };
  // 앱이 꺼져 있다가 알림으로 열린 경우
  void N.getLastNotificationResponseAsync().then((r) => {
    if (r) {
      open(r.notification.request.content.data);
      void N.clearLastNotificationResponseAsync();
    }
  });
  const sub = N.addNotificationResponseReceivedListener((r) => open(r.notification.request.content.data));
  return () => sub.remove();
}

export class PushUnavailable extends Error {}

/**
 * 알림 권한을 묻고 이 폰을 서버에 등록한다 (로그인할 때, 설정을 바꿀 때).
 * ask=false 면 권한을 새로 묻지 않는다 (이미 허용했으면 등록만).
 */
export async function registerThisPhone(
  authToken: string,
  opts: { ask: boolean; alarms?: boolean; settings?: boolean },
): Promise<PushPrefs> {
  const N = notifications();
  const support = pushSupport();
  if (!N || support !== "ok") throw new PushUnavailable(support);

  if (Platform.OS === "android") {
    await N.setNotificationChannelAsync(CHANNEL_ID, {
      name: "알람·설정 변경",
      importance: N.AndroidImportance.HIGH,
      sound: "default",
      vibrationPattern: [0, 250, 250, 250],
    });
  }
  let { status } = await N.getPermissionsAsync();
  if (status !== "granted" && opts.ask) status = (await N.requestPermissionsAsync()).status;
  if (status !== "granted") throw new PushUnavailable("denied");

  const { data: pushToken } = await N.getExpoPushTokenAsync({ projectId: projectId() });
  const prefs = await registerPushToken(authToken, {
    token: pushToken,
    platform: Platform.OS === "ios" ? "ios" : "android",
    ...(opts.alarms !== undefined ? { alarms: opts.alarms } : {}),
    ...(opts.settings !== undefined ? { settings: opts.settings } : {}),
  });
  await SecureStore.setItemAsync(STORE_KEY, pushToken).catch(() => {});
  return prefs;
}

/** 이 폰에 저장된 푸시 토큰 (등록한 적이 없으면 null) */
export const thisPhoneToken = savedToken;

/** 로그아웃할 때: 이 폰으로 이 계정 알림이 더 오지 않게 지운다. 실패해도 로그아웃은 막지 않는다 */
export async function unregisterThisPhone(authToken: string): Promise<void> {
  const pushToken = await savedToken();
  if (!pushToken) return;
  await deletePushToken(authToken, pushToken).catch(() => {});
  await SecureStore.deleteItemAsync(STORE_KEY).catch(() => {});
}
