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
    return NextResponse.json(data, {
      status: res.status,
      headers: retryAfter ? { "Retry-After": retryAfter } : undefined,
    });
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 503 });
  }
}
