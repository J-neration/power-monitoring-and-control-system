import { NextRequest, NextResponse } from "next/server";
import { safeReturnPath } from "../../../../lib/safeReturnPath";

/**
 * GET /api/auth/session-expired?from=/path
 * Server components cannot clear cookies, and middleware bounces /login
 * back to / while pmcs_token exists — so clear it here, then go to /login.
 */
export function GET(request: NextRequest) {
  const safeFrom = safeReturnPath(request.nextUrl.searchParams.get("from"));

  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("from", safeFrom);
  // 로그인 화면 안내 문구용. 정해 둔 값만 넘긴다.
  if (request.nextUrl.searchParams.get("reason") === "revoked") {
    loginUrl.searchParams.set("reason", "revoked");
  }

  const response = NextResponse.redirect(loginUrl);
  response.cookies.set("pmcs_token", "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
