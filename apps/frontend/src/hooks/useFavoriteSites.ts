"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 계정별 별표(즐겨찾기) 현장 (GET /api/sites/favorites).
 * 누르면 화면을 먼저 바꾸고 서버에 저장한다. 저장에 실패하면 되돌린다.
 */
export function useFavoriteSites() {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const idsRef = useRef(ids);
  idsRef.current = ids;
  /** 별표를 누를 때마다 늘린다. 처음 불러온 목록이 누른 뒤에 도착하면 덮어쓰지 않는다 */
  const editsRef = useRef(0);
  const busyRef = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    const startedAt = editsRef.current;
    fetch("/api/sites/favorites", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { siteIds?: string[] } | null) => {
        if (!alive || !data?.siteIds) return;
        if (editsRef.current === startedAt) {
          setIds(new Set(data.siteIds));
          return;
        }
        // 불러오는 사이에 누른 별표는 그대로 두고, 나머지만 서버 값으로
        const touched = new Set(busyRef.current);
        setIds((prev) => {
          const next = new Set(data.siteIds);
          for (const id of prev) if (!next.has(id)) next.add(id);
          for (const id of touched) if (!prev.has(id)) next.delete(id);
          return next;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const toggle = useCallback(async (siteId: string) => {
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
      const res = await fetch(`/api/sites/${encodeURIComponent(siteId)}/favorite`, {
        method: on ? "PUT" : "DELETE",
        headers: on ? { "Content-Type": "application/json" } : undefined,
        body: on ? "{}" : undefined,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      flip(!on);
    } finally {
      busyRef.current.delete(siteId);
    }
  }, []);

  return { favoriteIds: ids, toggleFavorite: toggle };
}
