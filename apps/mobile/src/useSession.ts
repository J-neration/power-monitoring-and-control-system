import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { ApiError, fetchMe, login, type User } from "./api";
import { tokenStore } from "./tokenStore";

type Session =
  | { status: "loading" }
  | { status: "signedOut"; notice?: string }
  /** 저장된 로그인은 있지만 서버에 닿지 못해 확인하지 못함. 로그인은 지우지 않는다. */
  | { status: "unreachable"; message: string }
  | { status: "signedIn"; token: string; user: User };

const EXPIRED_NOTICE = "로그인이 만료되었습니다. 다시 로그인해 주세요.";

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
  }, []);

  const signOut = useCallback(async () => {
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
