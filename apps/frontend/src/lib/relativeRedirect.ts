import { NextResponse } from "next/server";

/**
 * 도메인 없이 경로만 담은 리다이렉트.
 * standalone(ECS) 에서는 request.url 이 서버 내부 주소(ip-10-...compute.internal:3000)가 되어
 * new URL(path, request.url) 로 만든 Location 이 사용자 브라우저에서 열리지 않는다.
 * 상대 Location 은 브라우저가 지금 보고 있는 도메인 기준으로 처리한다.
 */
export function relativeRedirect(pathWithQuery: string, status = 307): NextResponse {
  return new NextResponse(null, { status, headers: { Location: pathWithQuery } });
}
