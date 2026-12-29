import { NextRequest } from "next/server";
import { forwardMobileRequest } from "../../../../lib/mobileProxy";

/** 모바일 앱 → 백엔드 중계. 규칙은 lib/mobileProxy.ts */
type Context = { params: { path: string[] } };

const handle = (request: NextRequest, context: Context) =>
  forwardMobileRequest(request, context.params.path ?? []);

export const dynamic = "force-dynamic";
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
