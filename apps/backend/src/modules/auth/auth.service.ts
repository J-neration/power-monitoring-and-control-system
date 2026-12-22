import bcrypt from "bcryptjs";
import type { JwtPayload, UserContext } from "./auth.types.js";
import { assertValidPassword } from "./passwordPolicy.js";
import { prisma } from "../../lib/prisma.js";
import { forgetSession } from "./sessionCheck.js";

export const LOGIN_INVALID_MESSAGE =
  "아이디 또는 비밀번호가 올바르지 않습니다.";

/* ─── 비밀번호 유틸 ─────────────────────────────── */
export const hashPassword = (plain: string) => bcrypt.hash(plain, 12);
export const verifyPassword = (plain: string, hash: string) =>
  bcrypt.compare(plain, hash);

/* ─── 로그인 ─────────────────────────────────────── */
export const login = async (username: string, password: string) => {
  const user = await prisma.user.findUnique({ where: { username } });

  // 사용자 미존재 / 비활성화 / 비밀번호 불일치 모두 동일 메시지 (정보 노출 방지)
  const INVALID_MSG = LOGIN_INVALID_MESSAGE;

  if (!user || !user.isActive) throw new Error(INVALID_MSG);

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) throw new Error(INVALID_MSG);

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });

  const payload: JwtPayload = {
    sub: user.id,
    username: user.username,
    role: user.role,
    ...(user.clientKey ? { clientKey: user.clientKey } : {}),
    ...(user.siteId ? { siteId: user.siteId } : {}),
  };

  const safeUser = {
    id: user.id,
    username: user.username,
    role: user.role,
    clientKey: user.clientKey,
    siteId: user.siteId,
  };

  return { payload, user: safeUser };
};

/* ─── 내 비밀번호 변경 (로그인한 본인) ──────────────── */
export const CURRENT_PASSWORD_INVALID_MESSAGE =
  "현재 비밀번호가 올바르지 않습니다.";

export class PasswordChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordChangeError";
  }
}

export const changeOwnPassword = async (
  userId: string,
  currentPassword: string,
  newPassword: string,
) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) {
    throw new PasswordChangeError("계정을 찾을 수 없습니다.");
  }

  const valid = await verifyPassword(currentPassword, user.passwordHash);
  if (!valid) throw new PasswordChangeError(CURRENT_PASSWORD_INVALID_MESSAGE);

  if (currentPassword === newPassword) {
    throw new PasswordChangeError("새 비밀번호가 현재 비밀번호와 같습니다.");
  }

  try {
    assertValidPassword(newPassword, { username: user.username });
  } catch (err) {
    throw new PasswordChangeError(
      err instanceof Error ? err.message : "비밀번호가 올바르지 않습니다.",
    );
  }

  // 바꾼 시각보다 먼저 발급된 토큰은 모두 거절된다 (이 기기·다른 기기 모두 로그아웃).
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash: await hashPassword(newPassword),
      passwordChangedAt: new Date(),
    },
  });
  forgetSession(user.id);
};

/* ─── JWT payload → UserContext 변환 ─────────────── */
export const toUserContext = (payload: JwtPayload): UserContext => {
  if (payload.role === "ADMIN") {
    return { role: "ADMIN", userId: payload.sub, username: payload.username };
  }
  if (payload.role === "VIEWER") {
    return { role: "VIEWER", userId: payload.sub, username: payload.username };
  }
  if (payload.role === "CLIENT") {
    if (!payload.clientKey)
      throw new Error("CLIENT 토큰에 clientKey가 없습니다.");
    return {
      role: "CLIENT",
      userId: payload.sub,
      username: payload.username,
      clientKey: payload.clientKey,
    };
  }
  if (payload.role === "INSPECTOR") {
    if (!payload.siteId) throw new Error("INSPECTOR 토큰에 siteId가 없습니다.");
    return {
      role: "INSPECTOR",
      userId: payload.sub,
      username: payload.username,
      siteId: payload.siteId,
    };
  }
  // SITE
  if (!payload.siteId) throw new Error("SITE 토큰에 siteId가 없습니다.");
  return {
    role: "SITE",
    userId: payload.sub,
    username: payload.username,
    siteId: payload.siteId,
  };
};

/* ─── 계정 관리 (ADMIN 전용) ─────────────────────── */
export const userManagementService = {
  list: () =>
    prisma.user.findMany({
      select: {
        id: true,
        username: true,
        role: true,
        clientKey: true,
        siteId: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    }),

  create: async (data: {
    username: string;
    role: "ADMIN" | "CLIENT" | "SITE" | "VIEWER" | "INSPECTOR";
    clientKey?: string;
    siteId?: string;
    initialPassword: string;
  }) => {
    assertValidPassword(data.initialPassword, { username: data.username });
    const passwordHash = await hashPassword(data.initialPassword);
    return prisma.user.create({
      data: {
        username: data.username,
        passwordHash,
        role: data.role,
        clientKey: data.clientKey ?? null,
        siteId: data.siteId ?? null,
      },
      select: {
        id: true,
        username: true,
        role: true,
        clientKey: true,
        siteId: true,
        isActive: true,
        createdAt: true,
      },
    });
  },

  update: async (
    id: string,
    data: {
      isActive?: boolean;
      newPassword?: string;
      clientKey?: string | null;
      siteId?: string | null;
    }
  ) => {
    if (data.newPassword) {
      assertValidPassword(data.newPassword);
    }
    const updated = await prisma.user.update({
      where: { id },
      data: {
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        // 관리자가 비밀번호를 바꿔도 그 계정의 기존 로그인은 모두 끊는다.
        ...(data.newPassword
          ? {
              passwordHash: await hashPassword(data.newPassword),
              passwordChangedAt: new Date(),
            }
          : {}),
        ...(data.clientKey !== undefined ? { clientKey: data.clientKey } : {}),
        ...(data.siteId !== undefined ? { siteId: data.siteId } : {}),
      },
      select: {
        id: true,
        username: true,
        role: true,
        clientKey: true,
        siteId: true,
        isActive: true,
        updatedAt: true,
      },
    });
    forgetSession(id);
    return updated;
  },

  delete: async (id: string) => {
    const deleted = await prisma.user.delete({ where: { id } });
    forgetSession(id);
    return deleted;
  },
};
