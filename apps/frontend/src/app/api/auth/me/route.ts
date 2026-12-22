import { NextRequest, NextResponse } from "next/server";
import { serverApiBase } from "../../../../lib/serverApiBase";

const API_BASE = serverApiBase();

/**
 * 로그인이 아직 유효한지. 401 은 "로그인이 끊겼다"는 뜻으로만 돌려준다
 * (SessionValidityGuard 가 401 을 받으면 로그인 화면으로 보낸다).
 * 백엔드가 잠깐 안 되는 것은 502 로 구분해, 그때 사용자를 내보내지 않는다.
 */
export async function GET(request: NextRequest) {
  const token = request.cookies.get("pmcs_token")?.value;
  if (!token) {
    return NextResponse.json({ message: "인증이 필요합니다." }, { status: 401 });
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 502 });
  }

  if (res.status === 401) {
    return NextResponse.json({ message: "인증 실패" }, { status: 401 });
  }
  if (!res.ok) {
    return NextResponse.json({ message: "서버 오류" }, { status: 502 });
  }

  const data = await res.json();
  return NextResponse.json(data);
}
