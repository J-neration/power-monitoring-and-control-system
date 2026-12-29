import { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  login,
  toUserContext,
  displayNamesFor,
  changeOwnPassword,
  PasswordChangeError,
  LOGIN_INVALID_MESSAGE,
  CURRENT_PASSWORD_INVALID_MESSAGE,
} from "./auth.service.js";
import type { JwtPayload } from "./auth.types.js";
import { isSessionValid, SESSION_REVOKED_MESSAGE } from "./sessionCheck.js";
import {
  LoginLockedError,
  assertNotLocked,
  clearLoginFailures,
  recordLoginFailure,
} from "./loginThrottle.js";

const loginBodySchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(1).max(256),
});

export const authRoutes: FastifyPluginAsync = async (server) => {
  /* ── POST /auth/login ───────────────────────────── */
  server.post("/login", async (request, reply) => {
    const parsed = loginBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "아이디와 비밀번호를 입력해주세요." });
    }

    const { username, password } = parsed.data;

    try {
      assertNotLocked(username);

      const { payload, user } = await login(username, password);
      clearLoginFailures(username);

      const token = server.jwt.sign(payload, { expiresIn: "8h" });
      return reply.send({ token, user });
    } catch (err: unknown) {
      if (err instanceof LoginLockedError) {
        return reply
          .status(429)
          .header("Retry-After", String(err.retryAfterSec))
          .send({ message: err.message });
      }

      const isInvalidCreds =
        err instanceof Error && err.message === LOGIN_INVALID_MESSAGE;
      if (isInvalidCreds) {
        const lock = recordLoginFailure(username);
        if (lock.locked) {
          const locked = new LoginLockedError(lock.retryAfterSec);
          return reply
            .status(429)
            .header("Retry-After", String(locked.retryAfterSec))
            .send({ message: locked.message });
        }
        return reply.status(401).send({ message: LOGIN_INVALID_MESSAGE });
      }

      request.log.error({ err }, "login failed");
      return reply.status(500).send({ message: "로그인에 실패했습니다." });
    }
  });

  /* ── POST /auth/password (내 비밀번호 변경) ─────────── */
  server.post("/password", async (request, reply) => {
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return reply.status(401).send({ message: "인증이 필요합니다." });
    }
    let payload: JwtPayload;
    try {
      payload = server.jwt.verify<JwtPayload>(authHeader.split(" ")[1]);
    } catch {
      return reply.status(401).send({ message: "유효하지 않은 토큰입니다." });
    }
    if (!(await isSessionValid(payload))) {
      return reply.status(401).send({ message: SESSION_REVOKED_MESSAGE });
    }

    const parsed = changePasswordBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ message: "현재 비밀번호와 새 비밀번호를 입력해주세요." });
    }
    const { currentPassword, newPassword } = parsed.data;

    // 현재 비밀번호를 여러 번 틀리면 잠근다 (로그인 잠금과는 따로 센다).
    const throttleKey = `password-change:${payload.sub}`;
    try {
      assertNotLocked(throttleKey);
      await changeOwnPassword(payload.sub, currentPassword, newPassword);
      clearLoginFailures(throttleKey);
      return reply.send({ ok: true });
    } catch (err: unknown) {
      if (err instanceof LoginLockedError) {
        return reply
          .status(429)
          .header("Retry-After", String(err.retryAfterSec))
          .send({ message: "시도가 너무 많습니다. 잠시 후 다시 시도해 주세요." });
      }
      if (err instanceof PasswordChangeError) {
        if (err.message === CURRENT_PASSWORD_INVALID_MESSAGE) {
          recordLoginFailure(throttleKey);
        }
        return reply.status(400).send({ message: err.message });
      }
      request.log.error({ err }, "password change failed");
      return reply.status(500).send({ message: "비밀번호 변경에 실패했습니다." });
    }
  });

  /* ── GET /auth/me ───────────────────────────────── */
  server.get("/me", async (request, reply) => {
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return reply.status(401).send({ message: "인증이 필요합니다." });
    }
    const token = authHeader.split(" ")[1];
    let payload: JwtPayload;
    try {
      payload = server.jwt.verify<JwtPayload>(token);
    } catch {
      return reply.status(401).send({ message: "유효하지 않은 토큰입니다." });
    }
    if (!(await isSessionValid(payload))) {
      return reply.status(401).send({ message: SESSION_REVOKED_MESSAGE });
    }
    try {
      const user = toUserContext(payload);
      const names = await displayNamesFor([payload.username]);
      return reply.send({ user: { ...user, displayName: names.get(payload.username) ?? null } });
    } catch {
      return reply.status(401).send({ message: "유효하지 않은 토큰입니다." });
    }
  });
};
