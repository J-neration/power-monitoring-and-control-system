import { NextRequest, NextResponse } from "next/server";
import { serverApiBase } from "../../../../../../lib/serverApiBase";

const API_BASE = serverApiBase();

/** 현장 숨기기/다시 보이기 → 백엔드 PATCH /admin/sites/:siteId/hidden (관리자 전용) */
export async function PATCH(
  request: NextRequest,
  context: { params: { siteId: string } },
) {
  const token = request.cookies.get("pmcs_token")?.value;
  if (!token) return NextResponse.json({ message: "인증이 필요합니다." }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: "잘못된 요청입니다." }, { status: 400 });
  }

  try {
    const res = await fetch(
      `${API_BASE}/admin/sites/${encodeURIComponent(context.params.siteId)}/hidden`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      },
    );
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 503 });
  }
}
