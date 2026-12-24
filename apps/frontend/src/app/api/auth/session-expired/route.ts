import { NextRequest } from "next/server";
import { safeReturnPath } from "../../../../lib/safeReturnPath";
import { relativeRedirect } from "../../../../lib/relativeRedirect";

/**
 * GET /api/auth/session-expired?from=/path
 * Server components cannot clear cookies, and middleware bounces /login
 * back to / while pmcs_token exists — so clear it here, then go to /login.
 */
export function GET(request: NextRequest) {
  const safeFrom = safeReturnPath(request.nextUrl.searchParams.get("from"));

  const params = new URLSearchParams({ from: safeFrom });
  // 로그인 화면 안내 문구용. 정해 둔 값만 넘긴다.
  if (request.nextUrl.searchParams.get("reason") === "revoked") {
    params.set("reason", "revoked");
  }

  // request.url 기준으로 만들면 prod 에서 내부 호스트명으로 튄다 → 상대 경로로.
  const response = relativeRedirect(`/login?${params}`);
  response.cookies.set("pmcs_token", "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
