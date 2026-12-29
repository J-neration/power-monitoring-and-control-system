import { prisma } from "../lib/prisma.js";
import type { UserContext } from "../modules/auth/auth.types.js";
import { canAccessSite, siteWhereFilter } from "./siteService.js";

/** 계정별 즐겨찾기(하트) 현장. 웹·앱 현장 목록이 맨 위에 보여 준다 */
export const favoriteService = {
  /** 하트한 현장 id (하트한 순서). 권한이 바뀌어 못 보게 된 현장·숨긴 현장은 뺀다 */
  list: async (ctx: UserContext): Promise<string[]> => {
    const rows = await prisma.favoriteSite.findMany({
      where: {
        userId: ctx.userId,
        site: { ...siteWhereFilter(ctx), ...(ctx.role === "ADMIN" ? {} : { hidden: false }) },
      },
      select: { siteId: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => r.siteId);
  },

  /** 하트 켜기/끄기. 볼 수 없는 현장이면 false (라우트가 404) */
  set: async (ctx: UserContext, siteId: string, on: boolean): Promise<boolean> => {
    const site = await prisma.site.findUnique({
      where: { id: siteId },
      select: { id: true, client: true, hidden: true },
    });
    if (!site || !canAccessSite(ctx, site.client, site.id)) return false;
    if (site.hidden && ctx.role !== "ADMIN") return false;
    const key = { userId_siteId: { userId: ctx.userId, siteId } };
    if (on) {
      await prisma.favoriteSite.upsert({ where: key, create: { userId: ctx.userId, siteId }, update: {} });
    } else {
      await prisma.favoriteSite.deleteMany({ where: { userId: ctx.userId, siteId } });
    }
    return true;
  },
};
