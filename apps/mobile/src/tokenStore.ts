import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const KEY = "pmcs_token";

/**
 * 휴대폰은 OS 보안 저장소에 둔다. 다른 기기로 백업·복원되지 않게 한다.
 * 웹은 PC 에서 화면을 확인하는 개발용이라 탭을 닫으면 지워지는 sessionStorage 를 쓴다.
 */
const isWeb = Platform.OS === "web";

export const tokenStore = {
  async get(): Promise<string | null> {
    return isWeb ? sessionStorage.getItem(KEY) : SecureStore.getItemAsync(KEY);
  },
  async set(token: string): Promise<void> {
    if (isWeb) sessionStorage.setItem(KEY, token);
    else {
      await SecureStore.setItemAsync(KEY, token, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
    }
  },
  async clear(): Promise<void> {
    if (isWeb) sessionStorage.removeItem(KEY);
    else await SecureStore.deleteItemAsync(KEY);
  },
};
