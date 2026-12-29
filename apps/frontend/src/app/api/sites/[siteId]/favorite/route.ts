import { NextRequest } from "next/server";
import { forwardToBackend } from "../../../../../lib/inspectionProxy";

/** 하트 켜기 → 백엔드 PUT /sites/:siteId/favorite (볼 수 있는 현장만, 백엔드가 판단) */
export async function PUT(request: NextRequest, { params }: { params: { siteId: string } }) {
  return forwardToBackend(request, `/sites/${encodeURIComponent(params.siteId)}/favorite`, "PUT");
}

/** 하트 끄기 → 백엔드 DELETE /sites/:siteId/favorite */
export async function DELETE(request: NextRequest, { params }: { params: { siteId: string } }) {
  return forwardToBackend(request, `/sites/${encodeURIComponent(params.siteId)}/favorite`, "DELETE");
}
