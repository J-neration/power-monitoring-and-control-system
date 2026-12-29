import { NextRequest } from "next/server";
import { forwardToBackend } from "../../../../lib/inspectionProxy";

export const dynamic = "force-dynamic";

/** 내가 하트(즐겨찾기)한 현장 id → 백엔드 GET /sites/favorites */
export async function GET(request: NextRequest) {
  return forwardToBackend(request, "/sites/favorites", "GET");
}
