import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { fetchFavoriteSites, setFavoriteSite } from "./api";
import { useSignedIn } from "./useSession";

/**
 * 계정별 하트(즐겨찾기) 현장 (웹과 같은 /sites/favorites).
 * 누르면 화면을 먼저 바꾸고 서버에 저장한다. 실패하면 되돌린다.
 */
export function useFavoriteSites() {
  const { token } = useSignedIn();
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const idsRef = useRef(ids);
  idsRef.current = ids;
  /** 하트를 누를 때마다 늘린다. 불러온 목록이 누른 뒤에 도착하면 덮어쓰지 않는다 */
  const editsRef = useRef(0);
  const busyRef = useRef(new Set<string>());

  const reload = useCallback(async () => {
    const startedAt = editsRef.current;
    try {
      const list = await fetchFavoriteSites(token);
      if (editsRef.current === startedAt) setIds(new Set(list));
    } catch {
      // 못 불러오면 하트 없이 보인다 (목록은 그대로)
    }
  }, [token]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const toggle = useCallback(
    async (siteId: string) => {
      if (busyRef.current.has(siteId)) return;
      busyRef.current.add(siteId);
      editsRef.current++;
      const on = !idsRef.current.has(siteId);
      const flip = (want: boolean) =>
        setIds((prev) => {
          const next = new Set(prev);
          if (want) next.add(siteId);
          else next.delete(siteId);
          return next;
        });
      flip(on);
      try {
        await setFavoriteSite(token, siteId, on);
      } catch {
        flip(!on);
      } finally {
        busyRef.current.delete(siteId);
      }
    },
    [token],
  );

  return { favoriteIds: ids, toggleFavorite: toggle, reloadFavorites: reload };
}

export type SiteSort = "urgency" | "region" | "client";

const SORT_KEY = "pmcs_sites_sort";
const isWeb = Platform.OS === "web";
const isSort = (v: string | null): v is SiteSort => v === "urgency" || v === "region" || v === "client";

/** 현장 목록 정렬 기준. 휴대폰에 기억한다 */
export function useSiteSort() {
  const [sort, setSortState] = useState<SiteSort>("urgency");
  useEffect(() => {
    const read = isWeb ? Promise.resolve(localStorage.getItem(SORT_KEY)) : SecureStore.getItemAsync(SORT_KEY);
    read.then((v) => isSort(v) && setSortState(v)).catch(() => {});
  }, []);
  const setSort = useCallback((next: SiteSort) => {
    setSortState(next);
    if (isWeb) localStorage.setItem(SORT_KEY, next);
    else void SecureStore.setItemAsync(SORT_KEY, next).catch(() => {});
  }, []);
  return [sort, setSort] as const;
}
