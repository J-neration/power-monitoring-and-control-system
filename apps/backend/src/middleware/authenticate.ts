import { FastifyRequest, FastifyReply } from "fastify";
import { toUserContext } from "../modules/auth/auth.service.js";
import type { JwtPayload } from "../modules/auth/auth.types.js";
import {
  isSessionValid,
  SESSION_REVOKED_MESSAGE,
} from "../modules/auth/sessionCheck.js";

/**
 * Fastify preHandler: Authorization: Bearer <token> 검증
 * 성공 시 request.user (UserContext) 주입
 */
export const authenticate = async (
  request: FastifyRequest,
  reply: FastifyReply
) => {
  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return reply.status(401).send({ message: "인증이 필요합니다." });
  }
  const token = authHeader.split(" ")[1];
  let payload: JwtPayload;
  try {
    payload = request.server.jwt.verify<JwtPayload>(token);
    request.user = toUserContext(payload);
  } catch {
    return reply.status(401).send({ message: "유효하지 않은 토큰입니다." });
  }
  // 비밀번호를 바꿨거나 계정이 꺼졌으면 그 전 토큰은 거절한다.
  if (!(await isSessionValid(payload))) {
    return reply.status(401).send({ message: SESSION_REVOKED_MESSAGE });
  }
};

/**
 * ADMIN 전용 preHandler
 */
export const requireAdmin = async (
  request: FastifyRequest,
  reply: FastifyReply
) => {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (request.user.role !== "ADMIN") {
    return reply.status(403).send({ message: "관리자 권한이 필요합니다." });
  }
};

/**
 * 장치 Fault 이력 조회 — 관리자·영업 열람·출고검사. 수정·제어는 requireAdmin.
 * 범위(어느 장치까지)는 deviceService.get 이 거른다.
 */
export const requireFaultReader = async (
  request: FastifyRequest,
  reply: FastifyReply
) => {
  await authenticate(request, reply);
  if (reply.sent) return;
  const role = request.user.role;
  if (role !== "ADMIN" && role !== "VIEWER" && role !== "INSPECTOR") {
    return reply.status(403).send({ message: "관리자 권한이 필요합니다." });
  }
};

/**
 * 관제 알람 확인(ack) — 관리자·고객사(CLIENT). 범위(자기 고객사 현장)는 alarmService 가 거른다.
 */
export const requireAlarmAcker = async (
  request: FastifyRequest,
  reply: FastifyReply
) => {
  await authenticate(request, reply);
  if (reply.sent) return;
  const role = request.user.role;
  if (role !== "ADMIN" && role !== "CLIENT") {
    return reply.status(403).send({ message: "알람 확인 권한이 없습니다." });
  }
};

/**
 * 출고검사 API (/inspection/*). 출고검사 계정과 관리자만.
 * 검사 계정은 토큰의 siteId(검사 현장) 하나로 범위가 고정되고,
 * 관리자는 출고검사 현장(검사 계정이 묶인 현장)을 대상으로 같은 기능을 쓴다.
 */
export const requireInspector = async (
  request: FastifyRequest,
  reply: FastifyReply
) => {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (request.user.role !== "INSPECTOR" && request.user.role !== "ADMIN") {
    return reply.status(403).send({ message: "출고검사 권한이 필요합니다." });
  }
};
