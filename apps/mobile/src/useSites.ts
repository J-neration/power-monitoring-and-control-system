import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { ApiError, fetchSites } from "./api";
import type { Site } from "./shared/types/site";

/** 웹 대시보드와 같은 주기 */
const REFRESH_MS = 30_000;

/** 현장 목록. 화면이 보이는 동안 30초마다, 앱으로 돌아올 때 바로 새로 받는다. */
export function useSites(token: string, onExpired: () => void) {
  const [sites, setSites] = useState<Site[] | null>(null);
  /** 마지막 요청이 실패했을 때만. 이전 목록은 지우지 않는다. */
  const [error, setError] = useState("");
  const inFlight = useRef<Promise<void> | null>(null);

  const refresh = useCallback((): Promise<void> => {
    inFlight.current ??= (async () => {
      try {
        setSites(await fetchSites(token));
        setError("");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onExpired();
        else setError(err instanceof Error ? err.message : "현장 목록을 불러오지 못했습니다.");
      } finally {
        inFlight.current = null;
      }
    })();
    return inFlight.current;
  }, [token, onExpired]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
    }, REFRESH_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [refresh]);

  return { sites, error, refresh };
}
