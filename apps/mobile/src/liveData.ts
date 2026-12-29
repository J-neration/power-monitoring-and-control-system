import { createContext, useContext } from "react";
import type { AlarmList } from "./api";
import type { Site } from "./shared/types/site";
import type { usePolling } from "./usePolling";

/** 아래 탭 화면들이 같이 쓰는 값. (tabs)/_layout.tsx 가 30초마다 받아 넣어 준다. */
export const SitesContext = createContext<ReturnType<typeof usePolling<Site[]>> | null>(null);
export const AlarmsContext = createContext<ReturnType<typeof usePolling<AlarmList>> | null>(null);

function required<T>(value: T | null): T {
  if (!value) throw new Error("아래 탭 화면에서만 쓸 수 있습니다.");
  return value;
}

export const useSites = () => required(useContext(SitesContext));
export const useAlarms = () => required(useContext(AlarmsContext));
