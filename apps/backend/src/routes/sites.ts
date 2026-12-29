import { FastifyPluginAsync } from "fastify";
import { siteService } from "../services/siteService.js";
import { favoriteService } from "../services/favoriteService.js";
import { authenticate } from "../middleware/authenticate.js";

export const siteRoutes: FastifyPluginAsync = async (server) => {
  // 전체 사이트 목록 (메인페이지)
  // ?includeHidden=1 — 관리자 현장관리 화면용. 관리자 토큰이 아니면 무시된다.
  server.get("/", { preHandler: authenticate }, async (request) => {
    const { includeHidden } = request.query as { includeHidden?: string };
    return {
      sites: await siteService.list(request.user, { includeHidden: includeHidden === "1" }),
    };
  });

  // 내가 하트(즐겨찾기)한 현장 id. 지금 볼 수 있는 현장만 준다
  server.get("/favorites", { preHandler: authenticate }, async (request) => {
    return { siteIds: await favoriteService.list(request.user) };
  });

  // 하트 켜기 / 끄기 (볼 수 있는 현장만)
  server.put("/:siteId/favorite", { preHandler: authenticate }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    if (!(await favoriteService.set(request.user, siteId, true))) {
      return reply.status(404).send({ message: "Site not found" });
    }
    return { siteId, favorite: true };
  });
  server.delete("/:siteId/favorite", { preHandler: authenticate }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    if (!(await favoriteService.set(request.user, siteId, false))) {
      return reply.status(404).send({ message: "Site not found" });
    }
    return { siteId, favorite: false };
  });

  // 사이트 상세 (설치 위치 카드뷰)
  server.get("/:siteId", { preHandler: authenticate }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    const site = await siteService.get(siteId, request.user);
    if (!site) {
      return reply.status(404).send({ message: "Site not found" });
    }
    return { site };
  });
};
