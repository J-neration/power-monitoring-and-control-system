"use client";

import { useEffect, useRef } from "react";

/** 다른 기기에서 비밀번호를 바꾸면 이 화면의 로그인도 끊긴다. 그걸 알아채는 간격. */
const CHECK_EVERY_MS = 60_000;

/**
 * 열어 둔 화면이 아직 로그인 상태인지 주기적으로(그리고 탭으로 돌아올 때) 확인한다.
 * 서버가 "로그인이 끊겼다"(401)고 하면 로그인 화면으로 보낸다.
 * 서버가 잠깐 안 될 때(502 등)는 그대로 둔다.
 */
export default function SessionValidityGuard() {
  const leavingRef = useRef(false);

  useEffect(() => {
    let inFlight = false;

    const check = async () => {
      if (inFlight || leavingRef.current) return;
      if (document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (res.status === 401 && !leavingRef.current) {
          leavingRef.current = true;
          const from = window.location.pathname + window.location.search;
          window.location.assign(
            `/api/auth/session-expired?reason=revoked&from=${encodeURIComponent(from)}`,
          );
        }
      } catch {
        // 네트워크 끊김 — 다음에 다시 본다
      } finally {
        inFlight = false;
      }
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };

    const id = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return null;
}
