import type { JwtPayload } from "./auth.types.js";

/**
 * 서명·만료가 맞아도 더는 쓰면 안 되는 로그인 토큰을 거른다.
 * - 비밀번호를 바꾼 뒤에는 그 전에 발급된 토큰을 모두 거절한다 (다른 기기도 로그아웃).
 * - 계정이 지워졌거나 비활성화되었으면 거절한다.
 *
 * 요청마다 DB를 읽지 않도록 계정별로 잠깐 기억한다. 비밀번호를 바꾼 서버는 바로 잊으므로
 * 그 서버에서는 즉시, 다른 서버(여러 대일 때)에서는 늦어도 CACHE_MS 안에 반영된다.
 */
export const SESSION_CACHE_MS = 30_000;

export const SESSION_REVOKED_MESSAGE =
  "로그인 정보가 바뀌었습니다. 다시 로그인해 주세요.";

export type SessionAccount = {
  isActive: boolean;
  passwordChangedAt: Date | null;
};

type Entry = { loadedAt: number; account: SessionAccount | null };

type Loader = (userId: string) => Promise<SessionAccount | null>;

const defaultLoader: Loader = async (userId) => {
  const { prisma } = await import("../../lib/prisma.js");
  return prisma.user.findUnique({
    where: { id: userId },
    select: { isActive: true, passwordChangedAt: true },
  });
};

const cache = new Map<string, Entry>();
let loadAccount: Loader = defaultLoader;
let nowFn = () => Date.now();

/** 이 계정의 기억을 지운다. 비밀번호·활성 상태를 바꾼 직후에 부른다. */
export const forgetSession = (userId: string): void => {
  cache.delete(userId);
};

/** 토큰을 아직 써도 되는지. payload 는 서명 검증을 마친 것이어야 한다. */
export const isSessionValid = async (
  payload: JwtPayload & { iat?: number },
): Promise<boolean> => {
  const now = nowFn();
  let entry = cache.get(payload.sub);
  if (!entry || now - entry.loadedAt >= SESSION_CACHE_MS) {
    entry = { loadedAt: now, account: await loadAccount(payload.sub) };
    cache.set(payload.sub, entry);
  }

  const account = entry.account;
  if (!account || !account.isActive) return false;
  if (account.passwordChangedAt) {
    // iat 는 초 단위다. 바꾼 그 초에 발급된 토큰(바꾼 직후 다시 로그인)은 통과시킨다.
    const changedSec = Math.floor(account.passwordChangedAt.getTime() / 1000);
    if (typeof payload.iat !== "number" || payload.iat < changedSec) return false;
  }
  return true;
};

/** 테스트 전용 */
export const __setSessionTestHooks = (hooks: {
  loader?: Loader;
  now?: () => number;
}): void => {
  loadAccount = hooks.loader ?? defaultLoader;
  nowFn = hooks.now ?? (() => Date.now());
  cache.clear();
};
