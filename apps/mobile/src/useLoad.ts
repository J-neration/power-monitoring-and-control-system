import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";
import { useSignedIn } from "./useSession";

type Result<T> = { load: unknown; data: T | null; error: string };

/**
 * 조건(기간 등)이 바뀔 때 한 번 받는다. 계속 새로 받아야 하는 값은 usePolling 을 쓴다.
 * 조건이 바뀌면 이전 조건의 값은 보여주지 않고, 늦게 온 이전 응답은 버린다.
 * `load` 는 조건이 같으면 바뀌지 않는 함수여야 한다.
 */
export function useLoad<T>(load: (token: string) => Promise<T>) {
  const { token, expire } = useSignedIn();
  const [result, setResult] = useState<Result<T>>({ load, data: null, error: "" });
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const isCurrent = () => request === latest.current;
    try {
      const data = await load(token);
      if (isCurrent()) setResult({ load, data, error: "" });
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof ApiError && err.status === 401) {
        expire();
        return;
      }
      const error = err instanceof Error ? err.message : "데이터를 불러오지 못했습니다.";
      setResult((prev) => ({ load, data: prev.load === load ? prev.data : null, error }));
    }
  }, [load, token, expire]);

  useEffect(() => {
    void refresh();
    return () => {
      latest.current++;
    };
  }, [refresh]);

  const current = result.load === load;
  return {
    data: current ? result.data : null,
    error: current ? result.error : "",
    refresh,
  };
}
