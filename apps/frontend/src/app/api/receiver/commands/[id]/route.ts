import { NextRequest, NextResponse } from "next/server";
import { serverApiBase } from "../../../../../lib/serverApiBase";

const API_BASE = process.env.COMMAND_API_BASE ?? serverApiBase();

/**
 * GET /api/receiver/commands/:id
 * Admin JWT를 쿠키에서 꺼내 백엔드 GET /receiver/commands/:id 로 전달.
 * ACK 를 기다리는 화면이 실시간 알림을 놓쳤을 때 명령 상태를 직접 확인한다 (lib/commandExpiry).
 */
export async function GET(request: NextRequest, context: { params: { id: string } }) {
  const token = request.cookies.get("pmcs_token")?.value;
  if (!token) {
    return NextResponse.json({ message: "인증이 필요합니다." }, { status: 401 });
  }

  let backendRes: Response;
  try {
    backendRes = await fetch(
      `${API_BASE}/receiver/commands/${encodeURIComponent(context.params.id)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      },
    );
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 503 });
  }

  const data = await backendRes.json().catch(() => ({}));
  return NextResponse.json(data, { status: backendRes.status });
}
