import { NextRequest, NextResponse } from "next/server";
import { serverApiBase } from "../../../../lib/serverApiBase";

const API_BASE = serverApiBase();

/** 로그인한 사용자가 자기 비밀번호를 바꾼다. */
export async function POST(request: NextRequest) {
  const token = request.cookies.get("pmcs_token")?.value;
  if (!token) {
    return NextResponse.json({ message: "인증이 필요합니다." }, { status: 401 });
  }

  let body: { currentPassword?: unknown; newPassword?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "잘못된 요청입니다." }, { status: 400 });
  }

  try {
    const res = await fetch(`${API_BASE}/auth/password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        currentPassword: body.currentPassword,
        newPassword: body.newPassword,
      }),
    });
    const data = await res.json().catch(() => ({}));
    const retryAfter = res.headers.get("retry-after");
    const response = NextResponse.json(data, {
      status: res.status,
      headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
    });
    // 바꾼 뒤에는 로그아웃시킨다. 새 비밀번호로 다시 로그인하게 한다.
    if (res.ok) {
      response.cookies.set("pmcs_token", "", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });
    }
    return response;
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 503 });
  }
}
