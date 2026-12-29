import type { ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import HeaderMenu from "../../components/HeaderMenu";
import SessionTimeoutGuard from "../../components/SessionTimeoutGuard";
import SessionValidityGuard from "../../components/SessionValidityGuard";
import SystemStatusBar from "../../components/SystemStatusBar";
import { CLIENT_LABELS } from "../../data/clients";
import { serverApiBase } from "../../lib/serverApiBase";

const ROLE_LABEL: Record<string, string> = {
  ADMIN: "관리자",
  CLIENT: "건설사",
  SITE: "현장",
  VIEWER: "영업 열람",
  INSPECTOR: "출고검사",
};

type AuthUser = {
  username: string;
  /** 계정 표시 이름 (예: "이지은 전임"). 없으면 아이디 */
  displayName?: string | null;
  role: string;
  clientKey?: string;
  siteId?: string;
};

/** null: 알 수 없음(백엔드 장애 등). "revoked": 백엔드가 이 로그인을 거절했다. */
async function getCurrentUser(): Promise<AuthUser | "revoked" | null> {
  const token = cookies().get("pmcs_token")?.value;
  if (!token) return null;

  const apiBase = serverApiBase();
  try {
    const res = await fetch(`${apiBase}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (res.status === 401) return "revoked";
    if (!res.ok) return null;
    const data = await res.json();
    return data.user as AuthUser;
  } catch {
    return null;
  }
}

async function getSiteName(
  siteId: string,
  token: string,
): Promise<string | null> {
  const apiBase = serverApiBase();
  try {
    const res = await fetch(`${apiBase}/sites/${encodeURIComponent(siteId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data.site?.name as string) ?? null;
  } catch {
    return null;
  }
}

function resolveDisplayName(user: AuthUser, siteName: string | null): string {
  if (user.role === "CLIENT" && user.clientKey) {
    return CLIENT_LABELS[user.clientKey] ?? user.clientKey;
  }
  if (user.role === "SITE") {
    return siteName ?? user.siteId ?? user.username;
  }
  // ADMIN · VIEWER · INSPECTOR
  return user.displayName || user.username;
}

export default async function MainLayout({
  children,
}: {
  children: ReactNode;
}) {
  const token = cookies().get("pmcs_token")?.value;
  const current = await getCurrentUser();
  // 다른 곳에서 비밀번호를 바꿨거나 만료된 로그인 — 쿠키를 지우고 로그인 화면으로
  if (current === "revoked") {
    redirect("/api/auth/session-expired?reason=revoked&from=/");
  }
  const user = current;

  let siteName: string | null = null;
  if (user?.role === "SITE" && user.siteId && token) {
    siteName = await getSiteName(user.siteId, token);
  }

  const displayName = user ? resolveDisplayName(user, siteName) : null;
  const roleLabel = user ? (ROLE_LABEL[user.role] ?? user.role) : null;

  return (
    <>
      <SessionTimeoutGuard />
      <SessionValidityGuard />
      <header className="global-header">
        <div className="global-header-brand">
          <Link href="/" className="global-logo">
            <Image
              src="/logo.png"
              alt=""
              width={22}
              height={10}
              priority
            />
            <span className="global-logo-text">PrimeSolution</span>
          </Link>
        </div>

        <p className="global-header-title">Power Quality Monitoring System</p>

        <div className="global-header-right">
          <SystemStatusBar />
          {user ? (
            <>
              <span className="global-header-sep" aria-hidden />
              <div className="header-user-info">
                <span className="header-user-role">{roleLabel}</span>
                <span className="header-username">{displayName}</span>
              </div>
            </>
          ) : null}
          <HeaderMenu
            roleLabel={roleLabel}
            displayName={displayName}
            isAdmin={user?.role === "ADMIN"}
            isInspector={user?.role === "INSPECTOR"}
          />
        </div>
      </header>
      <div className="global-content">{children}</div>
    </>
  );
}
