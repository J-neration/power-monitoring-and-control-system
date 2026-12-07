import { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { requireInspector } from "../middleware/authenticate.js";
import { deviceService } from "../services/deviceService.js";
import { siteService } from "../services/siteService.js";
import { iccidConflictWhere, normalizeIccid } from "../lib/iccid.js";
import { prisma } from "../lib/prisma.js";
import type { UserContext } from "../modules/auth/auth.types.js";

/**
 * 출고검사 API (출고검사 계정 + 관리자).
 *
 * 검사 계정은 토큰의 siteId(검사 현장) 하나에만 묶여 있고, 관리자는 출고검사 현장을 대상으로 한다.
 * 그 현장 안에서
 * 장비마다 설치지점을 만들고 USIM ICCID 를 등록해 HMI 통신을 확인한다.
 * 목록·상세 조회는 기존 GET /sites/:siteId, /devices/:id 를 그대로 쓴다(범위·ICCID 노출은 서비스 계층 규칙).
 *
 * 검사가 끝나면 ICCID 를 해제(PATCH iccid=null)하고, 관리자가 실제 현장 설치지점에 다시 등록한다.
 */

/** HMI 가 미등록 ICCID 로 접속하면 서버가 자동으로 만드는 현장 (deviceService.ensureInstallationForIccid) */
const UNKNOWN_SITE_ID = "unknown";

/** ICCID: 숫자 18–20자리 (+ 끝 F 허용). 바코드·수기 입력 오타를 걸러낸다. */
const ICCID_RE = /^\d{18,20}F?$/i;

const iccidField = z
  .string()
  .transform((v) => normalizeIccid(v))
  .refine((v) => ICCID_RE.test(v), "ICCID 형식이 올바르지 않습니다. (숫자 18–20자리)");

const createSchema = z.object({
  iccid: iccidField,
  /** 비우면 "ICCID …1234" */
  label: z.string().trim().max(80).optional(),
  moduleName: z.string().trim().max(80, "품목명은 80자 이하여야 합니다.").optional(),
});

const setIccidSchema = z.object({
  /** null 이면 해제 (검사 완료 후 실제 현장으로 옮기기 전) */
  iccid: z.union([iccidField, z.null()]),
});

const firstZodMessage = (error: z.ZodError) =>
  error.issues[0]?.message ?? "입력값이 올바르지 않습니다.";

/**
 * requireInspector 를 통과한 요청에서만 부른다.
 * 검사 계정 → 토큰의 현장, 관리자 → 출고검사 현장 (없으면 null).
 */
const inspectorSiteId = async (user: UserContext): Promise<string | null> => {
  if (user.role === "INSPECTOR") return user.siteId;
  if (user.role === "ADMIN") return siteService.findInspectionSiteId();
  throw new Error("inspection route without INSPECTOR/ADMIN guard");
};

const NO_INSPECTION_SITE = { message: "출고검사 현장이 없습니다. 출고검사 계정을 먼저 만드세요." };

export const inspectionRoutes: FastifyPluginAsync = async (server) => {
  /* ── GET /inspection/site ── 출고검사 화면이 다룰 현장 id (관리자용) */
  server.get("/site", { preHandler: requireInspector }, async (request, reply) => {
    const siteId = await inspectorSiteId(request.user);
    if (!siteId) return reply.status(404).send(NO_INSPECTION_SITE);
    return { siteId };
  });

  /* ── POST /inspection/installations ── 검사 장비 추가 + ICCID 등록 */
  server.post("/installations", { preHandler: requireInspector }, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: firstZodMessage(parsed.error) });
    }
    const { iccid, label, moduleName } = parsed.data;
    const siteId = await inspectorSiteId(request.user);
    if (!siteId) return reply.status(404).send(NO_INSPECTION_SITE);

    const conflicts = await prisma.installation.findMany({
      where: iccidConflictWhere(iccid),
      select: { id: true, siteId: true, iccid: true },
    });
    // Unknown(자동 생성) 은 충돌로 보지 않는다 — 아래에서 검사 현장으로 옮긴다.
    const conflict = conflicts.find((c) => c.siteId !== UNKNOWN_SITE_ID);
    if (conflict) {
      // 다른 현장 설치지점 이름은 알려주지 않는다.
      return reply.status(409).send({
        message:
          conflict.siteId === siteId
            ? "이미 검사 목록에 등록된 ICCID입니다."
            : "이미 다른 현장에 등록된 ICCID입니다. 관리자에게 문의하세요.",
        code: "ICCID_IN_USE",
      });
    }

    // 같은 USIM 을 다시 검사할 수 있으므로 시각을 붙여 id 를 유일하게 만든다.
    const id = `insp-${iccid}-${Date.now().toString(36)}`;

    /*
     * 보드가 켜지자마자 설정값을 보내면, 검사원이 등록하기 전에 서버가 Unknown 현장에
     * lte-{ICCID} 를 자동으로 만든다. 그 장비를 검사 현장으로 옮겨(이미 받은 데이터 유지) 등록한다.
     * id 를 바꿔도 이력·고장·명령 등은 FK ON UPDATE CASCADE 로 함께 따라온다.
     */
    const [auto, ...extra] = conflicts;
    if (auto) {
      const moved = await prisma.$transaction(async (tx) => {
        // 19/20자리 차이로 Unknown 에 같은 USIM 이 두 줄 생긴 경우 — 하나만 남긴다.
        if (extra.length > 0) {
          await tx.installation.deleteMany({ where: { id: { in: extra.map((e) => e.id) } } });
        }
        return tx.installation.update({
          where: { id: auto.id },
          data: {
            id,
            siteId,
            label: label || `ICCID …${iccid.slice(-4)}`,
            moduleName: moduleName || null,
          },
        });
      });
      request.log.info({ from: auto.id, to: id, siteId }, "inspection took over auto-created installation");
      return reply.status(201).send({ installation: { ...moved, iccid: moved.iccid ?? iccid } });
    }
    try {
      const installation = await siteService.createInstallation({
        id,
        siteId,
        label: label || `ICCID …${iccid.slice(-4)}`,
        moduleName: moduleName ?? null,
      });
      const set = await deviceService.setInstallationIccid(id, iccid);
      if (!set.ok) {
        await siteService.deleteInstallation(id);
        return reply.status(409).send({ message: "이미 다른 현장에 등록된 ICCID입니다.", code: set.error });
      }
      return reply.status(201).send({ installation: { ...installation, iccid } });
    } catch (err: unknown) {
      const e = err as { code?: string };
      if (e?.code === "P2003") {
        return reply.status(400).send({ message: "출고검사 현장이 삭제되었습니다. 관리자에게 문의하세요." });
      }
      throw err;
    }
  });

  /* ── PATCH /inspection/installations/:id/iccid ── ICCID 변경·해제 */
  server.patch("/installations/:id/iccid", { preHandler: requireInspector }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const siteId = await inspectorSiteId(request.user);
    if (!siteId || !(await siteService.installationBelongsTo(id, siteId))) {
      return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
    }
    const parsed = setIccidSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: firstZodMessage(parsed.error) });
    }
    const result = await deviceService.setInstallationIccid(id, parsed.data.iccid);
    if (!result.ok) {
      if (result.error === "NOT_FOUND") {
        return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
      }
      return reply.status(409).send({ message: "이미 다른 설치지점에 등록된 ICCID입니다.", code: result.error });
    }
    return reply.send({ ok: true, installationId: id, iccid: parsed.data.iccid });
  });

  /* ── DELETE /inspection/installations/:id ── 검사 장비 삭제 (수신 이력도 함께 삭제) */
  server.delete("/installations/:id", { preHandler: requireInspector }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const siteId = await inspectorSiteId(request.user);
    if (!siteId || !(await siteService.installationBelongsTo(id, siteId))) {
      return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
    }
    await siteService.deleteInstallation(id);
    return reply.status(204).send();
  });
};
