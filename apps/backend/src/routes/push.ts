import { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { authenticate } from "../middleware/authenticate.js";
import { isExpoPushToken, pushService } from "../services/pushService.js";

/**
 * 앱 푸시 알림 받을 폰 (로그인한 계정 기준).
 * PUT    /push/token   { token, platform, alarms?, settings? } → 등록·알림 설정 바꾸기
 * GET    /push/token?token=…                                  → 이 폰의 알림 설정 (등록 안 됐으면 404)
 * DELETE /push/token?token=…                                  → 로그아웃할 때 지우기
 * 지금은 관리자에게만 보낸다 (services/pushService.ts). 다른 역할도 등록은 된다.
 */
const tokenSchema = z.string().max(200).refine(isExpoPushToken, "Expo push token expected");

const putSchema = z.object({
  token: tokenSchema,
  platform: z.enum(["android", "ios"]),
  alarms: z.boolean().optional(),
  settings: z.boolean().optional(),
});

const querySchema = z.object({ token: tokenSchema });

export const pushRoutes: FastifyPluginAsync = async (server) => {
  server.put("/token", { preHandler: authenticate }, async (request, reply) => {
    const parsed = putSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ code: "INVALID_PUSH_TOKEN", message: parsed.error.issues[0]?.message });
    }
    return { ...(await pushService.register(request.user, parsed.data)), admin: request.user.role === "ADMIN" };
  });

  server.get("/token", { preHandler: authenticate }, async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.status(400).send({ code: "INVALID_PUSH_TOKEN", message: "token required" });
    const prefs = await pushService.get(request.user, parsed.data.token);
    if (!prefs) return reply.status(404).send({ code: "NOT_REGISTERED", message: "not registered" });
    return { ...prefs, admin: request.user.role === "ADMIN" };
  });

  server.delete("/token", { preHandler: authenticate }, async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) return reply.status(400).send({ code: "INVALID_PUSH_TOKEN", message: "token required" });
    await pushService.unregister(request.user, parsed.data.token);
    return reply.status(204).send();
  });
};
