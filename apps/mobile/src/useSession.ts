import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { ApiError, fetchMe, login, type User } from "./api";
import { registerThisPhone, unregisterThisPhone } from "./push";
import { tokenStore } from "./tokenStore";

type Session =
  | { status: "loading" }
  | { status: "signedOut"; notice?: string }
  /** 저장된 로그인은 있지만 서버에 닿지 못해 확인하지 못함. 로그인은 지우지 않는다. */
  | { status: "unreachable"; message: string }
  | { status: "signedIn"; token: string; user: User };

const EXPIRED_NOTICE = "로그인이 만료되었습니다. 다시 로그인해 주세요.";

/**
 * 푸시 알림은 지금 관리자에게만 보낸다. 관리자로 로그인하면 이 폰을 등록한다.
 * ask: 로그인할 때만 권한을 묻는다 (앱을 다시 열 때는 이미 허용한 경우에만 등록).
 * 실패해도(권한 거부·Expo Go 등) 로그인은 막지 않는다. 내 정보에서 다시 켤 수 있다.
 */
const registerIfAdmin = (token: string, user: User, ask: boolean) => {
  if (user.role !== "ADMIN") return;
  void registerThisPhone(token, { ask }).catch(() => {});
};

/** 로그인한 뒤의 화면들이 쓰는 값. expire 는 서버가 401 을 돌려줬을 때 부른다. */
export const SignedInContext = createContext<{
  token: string;
  user: User;
  signOut: () => void;
  expire: () => void;
} | null>(null);

export function useSignedIn() {
  const value = useContext(SignedInContext);
  if (!value) throw new Error("로그인한 화면에서만 쓸 수 있습니다.");
  return value;
}

export function useSession() {
  const [session, setSession] = useState<Session>({ status: "loading" });

  const restore = useCallback(async () => {
    setSession({ status: "loading" });
    try {
      const token = await tokenStore.get();
      if (!token) {
        setSession({ status: "signedOut" });
        return;
      }
      const { user } = await fetchMe(token);
      setSession({ status: "signedIn", token, user });
      registerIfAdmin(token, user, false);
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        setSession({ status: "unreachable", message: err.message });
        return;
      }
      // 만료된 로그인이거나 저장소를 읽지 못하는 경우. 다시 로그인하면 된다.
      await tokenStore.clear().catch(() => {});
      setSession({ status: "signedOut", notice: EXPIRED_NOTICE });
    }
  }, []);

  useEffect(() => {
    void restore();
  }, [restore]);

  const signIn = useCallback(async (username: string, password: string) => {
    const { token, user } = await login(username, password);
    await tokenStore.set(token);
    setSession({ status: "signedIn", token, user });
    registerIfAdmin(token, user, true);
  }, []);

  const signOut = useCallback(async () => {
    // 로그아웃한 폰으로 이 계정 알림이 더 오지 않게
    const token = await tokenStore.get().catch(() => null);
    if (token) await unregisterThisPhone(token);
    await tokenStore.clear().catch(() => {});
    setSession({ status: "signedOut" });
  }, []);

  /** 사용 중에 서버가 401 을 돌려준 경우 */
  const expire = useCallback(async () => {
    await tokenStore.clear().catch(() => {});
    setSession({ status: "signedOut", notice: EXPIRED_NOTICE });
  }, []);

  return { session, restore, signIn, signOut, expire };
}
