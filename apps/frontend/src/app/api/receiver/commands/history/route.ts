import { NextRequest, NextResponse } from "next/server";
import { serverApiBase } from "../../../../../lib/serverApiBase";

const API_BASE = process.env.COMMAND_API_BASE ?? serverApiBase();

/**
 * GET /api/receiver/commands/history?installationId=&power=&limit=
 * Admin JWT를 쿠키에서 꺼내 백엔드 GET /receiver/commands/history 로 전달.
 * 화면을 다시 열었을 때 마지막 명령(예: HMI 비밀번호 변경)의 상태를 보여 주는 데 쓴다.
 */
export async function GET(request: NextRequest) {
  const token = request.cookies.get("pmcs_token")?.value;
  if (!token) {
    return NextResponse.json({ message: "인증이 필요합니다." }, { status: 401 });
  }

  const query = new URLSearchParams();
  for (const key of ["installationId", "power", "limit"]) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) query.set(key, value);
  }

  let backendRes: Response;
  try {
    backendRes = await fetch(`${API_BASE}/receiver/commands/history?${query.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 503 });
  }

  const data = await backendRes.json().catch(() => ({}));
  return NextResponse.json(data, { status: backendRes.status });
}
