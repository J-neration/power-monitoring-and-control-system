"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { clearDataClock, dataAgeMs, setDataClock } from "../lib/commStatus";

/**
 * 페이지 데이터를 받은 시각(서버 시계, ms)을 화면에 건다.
 * 안쪽 화면의 통신 끊김 판정은 이 시각을 기준으로 한다 (lib/commStatus 의 commNow).
 * 탭을 오래 숨겨 두었다가 돌아와도, 새 데이터가 오기 전까지는 받았을 때의 상태 그대로 보인다.
 *
 * 서버 페이지에서 `<DataClock at={Date.now()}>…</DataClock>` 처럼 데이터를 가져온 뒤 감싼다.
 * router.refresh() 로 페이지가 다시 그려지면 at 이 바뀐다.
 */
export default function DataClock({
  at,
  children,
}: {
  at: number;
  children: ReactNode;
}) {
  const owner = useRef<object>({}).current;
  // 안쪽 화면이 그려지기 전에 정해야 하므로 렌더 중에 건다 (같은 값이면 아무것도 안 함)
  setDataClock(at, owner);
  useEffect(() => {
    setDataClock(at, owner);
    return () => clearDataClock(owner);
  }, [at, owner]);
  return <>{children}</>;
}

/**
 * 화면 데이터가 thresholdMs 보다 오래됐는지 (브라우저에 도착한 뒤 기준).
 * 탭을 숨겼다가 돌아왔거나 새로고침이 계속 실패할 때 "갱신 중…" 표시에 쓴다.
 */
export function useDataStale(thresholdMs: number): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const check = () => {
      const age = dataAgeMs();
      setStale(age != null && age > thresholdMs);
    };
    check();
    const tick = setInterval(check, 2_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", check);
    };
  }, [thresholdMs]);
  return stale;
}
