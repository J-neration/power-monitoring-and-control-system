"use client";

import { useState, Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { safeReturnPath } from "../../../lib/safeReturnPath";

function LoginCard() {
  const searchParams = useSearchParams();
  const idleReason = searchParams.get("reason") === "idle";
  const passwordChanged = searchParams.get("reason") === "password-changed";
  const revokedReason = searchParams.get("reason") === "revoked";
  /** 로그인 전에 보던 페이지. 로그인 성공 후 이곳으로 돌아간다 */
  const returnTo = safeReturnPath(searchParams.get("from"));

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(
    idleReason
      ? "장시간 입력이 없어 보안을 위해 로그아웃되었습니다. 다시 로그인해 주세요."
      : revokedReason
        ? "비밀번호가 바뀌었거나 로그인이 만료되어 로그아웃되었습니다. 다시 로그인해 주세요."
        : "",
  );
  const [notice, setNotice] = useState(
    passwordChanged
      ? "비밀번호가 변경되었습니다. 새 비밀번호로 다시 로그인해 주세요."
      : "",
  );
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");

    if (!username || !password) {
      setError("아이디와 비밀번호를 입력해주세요.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.message ?? "로그인에 실패했습니다.");
        setLoading(false);
        return;
      }

      // 성공: 로딩·비활성 상태 유지한 채 전체 이동 (finally에서 loading 해제하면
      // 대시보드 SSR 전환 전까지 버튼이 다시 활성화되어 중복 클릭 유발)
      window.location.assign(returnTo);
    } catch {
      setError("서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.");
      setLoading(false);
    }
  }

  return (
    <div className="login-card">
      <div className="login-status-strip" aria-hidden>
        <span className="login-status-dot login-status-dot--live" />
        <span>SYSTEM ONLINE</span>
        <span className="login-status-sep">|</span>
        <span>PQMS v0.1</span>
      </div>

      <div className="login-logo">
        <Image
          src="/logo.png"
          alt="PrimeSolution"
          width={48}
          height={22}
          priority
        />
        <span className="login-logo-text">PRIMESOLUTION</span>
      </div>

      <p className="login-system-badge">전력 모니터링 관제센터</p>

      <h1 className="login-title">운영자 로그인</h1>
      <p className="login-subtitle">
        Power Monitoring and Control System
      </p>

      <form className="login-form" onSubmit={handleSubmit} noValidate>
        <div className="login-field">
          <label className="login-label" htmlFor="username">
            아이디
          </label>
          <input
            id="username"
            className="login-input"
            type="text"
            placeholder="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoFocus
            disabled={loading}
          />
        </div>

        <div className="login-field">
          <label className="login-label" htmlFor="password">
            비밀번호
          </label>
          <input
            id="password"
            className="login-input"
            type="password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            disabled={loading}
          />
        </div>

        {notice && (
          <p className="login-notice" role="status">
            {notice}
          </p>
        )}
        {error && <p className="login-error">{error}</p>}

        <button
          type="submit"
          className={`login-btn${loading ? " loading" : ""}`}
          disabled={loading}
          aria-busy={loading}
        >
          {loading ? (
            <>
              <span className="login-spinner" aria-hidden />
              <span>관제 시스템 접속 중…</span>
            </>
          ) : (
            "관제 시스템 접속"
          )}
        </button>
      </form>

      <p className="login-footer">
        <span className="login-footer-contact">
          문의{" "}
          <a href="tel:031-464-1051">031-464-1051</a>
          <span aria-hidden> · </span>
          <a href="mailto:SPD@primepowersolutions.com">
            SPD@primepowersolutions.com
          </a>
        </span>
        <Link className="login-footer-privacy" href="/privacy">
          개인정보처리방침
        </Link>
        <span className="login-footer-copy">
          &copy; {new Date().getFullYear()} PrimeSolution. All rights reserved.
        </span>
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className="login-page">
      <div className="login-page-grid" aria-hidden />
      <div className="login-page-scanline" aria-hidden />
      <Suspense fallback={null}>
        <LoginCard />
      </Suspense>
    </div>
  );
}
