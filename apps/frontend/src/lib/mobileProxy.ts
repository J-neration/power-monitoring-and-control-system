import { NextRequest, NextResponse } from "next/server";
import { serverApiBase } from "./serverApiBase";
import { mobileBackendPath } from "./mobileProxyPath";

/**
 * 모바일 앱 → 백엔드 중계 (/api/m/...).
 *
 * 운영 백엔드는 밖에 열려 있지 않으므로(api 도메인은 /receiver 만) 앱은 웹 서버를 거친다.
 * 앱이 보낸 Authorization: Bearer <토큰> 을 그대로 백엔드에 넘기고, 무엇을 할 수 있는지는
 * 웹과 똑같이 백엔드가 역할별로 판단한다.
 * 막는 경로는 lib/mobileProxyPath.ts.
 */

/**
 * 백엔드 응답에서 앱에 그대로 돌려줄 헤더.
 * content-length 는 넘기지 않는다 — fetch 가 압축을 풀면 길이가 달라진다.
 */
const PASS_RESPONSE_HEADERS = ["content-type", "content-disposition", "retry-after"];

export async function forwardMobileRequest(
  request: NextRequest,
  segments: string[],
): Promise<NextResponse> {
  const path = mobileBackendPath(segments, request.method);
  if (!path) return NextResponse.json({ message: "찾을 수 없는 경로입니다." }, { status: 404 });

  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return NextResponse.json({ message: "인증이 필요합니다." }, { status: 401 });
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && method !== "DELETE";
  const headers: Record<string, string> = { Authorization: authorization };
  const contentType = request.headers.get("content-type");
  if (hasBody && contentType) headers["Content-Type"] = contentType;

  let res: Response;
  try {
    res = await fetch(`${serverApiBase()}${path}${request.nextUrl.search}`, {
      method,
      headers,
      body: hasBody ? await request.arrayBuffer() : undefined,
      cache: "no-store",
    });
  } catch {
    return NextResponse.json({ message: "서버에 연결할 수 없습니다." }, { status: 503 });
  }

  const outHeaders = new Headers();
  for (const name of PASS_RESPONSE_HEADERS) {
    const value = res.headers.get(name);
    if (value) outHeaders.set(name, value);
  }
  outHeaders.set("Cache-Control", "no-store");
  if (res.status === 204 || res.status === 304) {
    return new NextResponse(null, { status: res.status, headers: outHeaders });
  }
  return new NextResponse(res.body, { status: res.status, headers: outHeaders });
}
