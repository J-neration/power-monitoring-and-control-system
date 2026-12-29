import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { ApiError } from "./api";
import { useSignedIn } from "./useSession";

/** 웹 대시보드와 같은 주기 */
const REFRESH_MS = 30_000;

/**
 * 화면이 보이는 동안 30초마다, 앱이나 화면으로 돌아올 때 바로 새로 받는다.
 * 다른 화면에 가려져 있을 때는 받지 않는다. `load` 는 렌더마다 바뀌지 않는 함수여야 한다.
 */
export function usePolling<T>(load: (token: string) => Promise<T>) {
  const { token, expire } = useSignedIn();
  const [data, setData] = useState<T | null>(null);
  /** 마지막 요청이 실패했을 때만. 이전 값은 지우지 않는다. */
  const [error, setError] = useState("");
  const inFlight = useRef<Promise<void> | null>(null);
  /** update 로 값을 바꾸기 전에 보낸 요청의 응답을 버리기 위한 번호 */
  const version = useRef(0);

  const refresh = useCallback((): Promise<void> => {
    inFlight.current ??= (async () => {
      const started = version.current;
      const isCurrent = () => started === version.current;
      try {
        const next = await load(token);
        if (!isCurrent()) return;
        setData(next);
        setError("");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) expire();
        else if (isCurrent()) {
          setError(err instanceof Error ? err.message : "데이터를 불러오지 못했습니다.");
        }
      } finally {
        if (isCurrent()) inFlight.current = null;
      }
    })();
    return inFlight.current;
  }, [load, token, expire]);

  /** 서버에서 바꾼 내용을 화면에 바로 반영하고, 서버 상태로 다시 맞춘다. */
  const update = useCallback(
    (change: (data: T) => T) => {
      version.current++;
      inFlight.current = null;
      setData((prev) => (prev === null ? prev : change(prev)));
      void refresh();
    },
    [refresh],
  );

  useFocusEffect(
    useCallback(() => {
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
    }, [refresh]),
  );

  return { data, error, refresh, update };
}
