import { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { userManagementService } from "../modules/auth/auth.service.js";
import { requireAdmin } from "../middleware/authenticate.js";
import { deviceService } from "../services/deviceService.js";
import { siteService } from "../services/siteService.js";
import { registryService } from "../services/registryService.js";
import { validatePassword } from "../modules/auth/passwordPolicy.js";
import { inspectRetention, purgeIfEnabled, runAggregationPass } from "../services/summaryService.js";
import { receiverLogService } from "../services/receiverLogService.js";
import { retentionConfig } from "../lib/retentionConfig.js";

const firstZodMessage = (error: z.ZodError) =>
  error.issues[0]?.message ?? "입력값이 올바르지 않습니다.";

/** 표시 이름 (실명·직함). 빈 칸이면 null(아이디를 보여 줌) */
const displayNameSchema = z
  .string()
  .trim()
  .max(40, "이름은 40자 이내로 입력해주세요.")
  .transform((v) => (v === "" ? null : v));

const createUserSchema = z
  .object({
    username: z.string().min(2),
    displayName: displayNameSchema.optional(),
    role: z.enum(["ADMIN", "CLIENT", "SITE", "VIEWER", "INSPECTOR"]),
    clientKey: z.string().optional(),
    siteId: z.string().optional(),
    initialPassword: z.string().min(1, "비밀번호를 입력해주세요."),
  })
  .superRefine((data, ctx) => {
    const result = validatePassword(data.initialPassword, {
      username: data.username,
    });
    if (!result.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["initialPassword"],
        message: result.message,
      });
    }
  });

const updateUserSchema = z
  .object({
    displayName: displayNameSchema.nullable().optional(),
    isActive: z.boolean().optional(),
    newPassword: z.string().optional(),
    clientKey: z.string().nullable().optional(),
    siteId: z.string().nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword === undefined) return;
    const result = validatePassword(data.newPassword);
    if (!result.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["newPassword"],
        message: result.message,
      });
    }
  });

const setInstallationIccidSchema = z.object({
  /** null 이면 ICCID 매핑 제거 */
  iccid: z.union([z.string(), z.null()]),
});

const createSiteSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9-]+$/, "소문자·숫자·하이픈만 허용"),
  name: z.string().min(1),
  client: z.string().min(1),
  region: z.string().min(1),
  address: z.string().min(1),
});

const updateSiteSchema = z.object({
  name: z.string().min(1),
  client: z.string().min(1),
  region: z.string().min(1),
  address: z.string().min(1),
});

const setSiteHiddenSchema = z.object({
  hidden: z.boolean(),
});

const setHistoryVisibleSchema = z.object({
  visible: z.boolean(),
});

const moduleNameField = z.union([
  z.string().trim().max(80, "품목명은 80자 이하여야 합니다."),
  z.null(),
]);

const createInstallationSchema = z.object({
  id: z.string().optional(),
  label: z.string().min(1),
  moduleName: moduleNameField.optional(),
});

const setInstallationModuleNameSchema = z.object({
  /** null 또는 빈 문자열이면 품목명 제거 */
  moduleName: moduleNameField,
});

const createClientOptionSchema = z.object({
  key: z.string().min(1).max(32),
  label: z.string().min(1).max(64),
  sortOrder: z.number().int().optional(),
});

const updateClientOptionSchema = z.object({
  label: z.string().min(1).max(64).optional(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
});

const updateRoleOptionSchema = z.object({
  label: z.string().min(1).max(64).optional(),
  description: z.string().max(200).nullable().optional(),
  sortOrder: z.number().int().optional(),
  isAssignable: z.boolean().optional(),
});

export const adminRoutes: FastifyPluginAsync = async (server) => {
  /* ── GET /admin/users ──────────────────────────── */
  server.get("/users", { preHandler: requireAdmin }, async () => {
    return { users: await userManagementService.list() };
  });

  /* ── POST /admin/users ─────────────────────────── */
  server.post("/users", { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = createUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        message: firstZodMessage(parsed.error),
        errors: parsed.error.flatten(),
      });
    }
    if (!(await registryService.isAssignableRole(parsed.data.role))) {
      return reply.status(400).send({ message: "사용할 수 없는 역할입니다." });
    }
    if (parsed.data.role === "CLIENT") {
      if (
        !parsed.data.clientKey ||
        !(await registryService.isActiveClientKey(parsed.data.clientKey))
      ) {
        return reply.status(400).send({ message: "유효한 건설사를 선택해주세요." });
      }
    }
    if (parsed.data.role === "INSPECTOR") {
      // 검사 현장이 없으면 로그인 토큰을 만들 수 없다 (toUserContext 가 거부).
      if (!parsed.data.siteId || !(await siteService.exists(parsed.data.siteId))) {
        return reply.status(400).send({ message: "출고검사 현장을 선택해주세요." });
      }
    }
    try {
      const user = await userManagementService.create(parsed.data);
      return reply.status(201).send({ user });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("비밀번호")) {
        return reply.status(400).send({ message: err.message });
      }
      throw err;
    }
  });

  /* ── PATCH /admin/users/:id ────────────────────── */
  server.patch("/users/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateUserSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        message: firstZodMessage(parsed.error),
        errors: parsed.error.flatten(),
      });
    }
    try {
      const user = await userManagementService.update(id, parsed.data);
      return reply.send({ user });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("비밀번호")) {
        return reply.status(400).send({ message: err.message });
      }
      return reply.status(404).send({ message: "사용자를 찾을 수 없습니다." });
    }
  });

  /* ── DELETE /admin/users/:id ───────────────────── */
  server.delete("/users/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      await userManagementService.delete(id);
      return reply.status(204).send();
    } catch {
      return reply.status(404).send({ message: "사용자를 찾을 수 없습니다." });
    }
  });

  /* ── POST /admin/sites ─────────────────────────────── 현장 생성 */
  server.post("/sites", { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = createSiteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다.", errors: parsed.error.flatten() });
    }
    try {
      const site = await siteService.create(parsed.data);
      return reply.status(201).send({ site });
    } catch (err: unknown) {
      const e = err as { code?: string };
      if (e?.code === "P2002") {
        return reply.status(409).send({ message: "이미 존재하는 현장 ID입니다." });
      }
      return reply.status(500).send({ message: "현장 생성에 실패했습니다." });
    }
  });

  /* ── PATCH /admin/sites/:siteId ──────────────────── 현장 수정 */
  server.patch("/sites/:siteId", { preHandler: requireAdmin }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    const parsed = updateSiteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다.", errors: parsed.error.flatten() });
    }
    const site = await siteService.update(siteId, parsed.data);
    if (!site) return reply.status(404).send({ message: "현장을 찾을 수 없습니다." });
    return reply.send({ site });
  });

  /* ── PATCH /admin/sites/:siteId/hidden ──────────── 현장 숨기기/다시 보이기 (관리자 전용) */
  server.patch("/sites/:siteId/hidden", { preHandler: requireAdmin }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    const parsed = setSiteHiddenSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다." });
    }
    const site = await siteService.setHidden(siteId, parsed.data.hidden);
    if (!site) return reply.status(404).send({ message: "현장을 찾을 수 없습니다." });
    return reply.send({ site });
  });

  /* ── DELETE /admin/sites/:siteId ──────────────────── 현장 삭제 */
  server.delete("/sites/:siteId", { preHandler: requireAdmin }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    const ok = await siteService.delete(siteId);
    if (!ok) return reply.status(404).send({ message: "현장을 찾을 수 없습니다." });
    return reply.status(204).send();
  });

  /* ── POST /admin/sites/:siteId/installations ───────── 설치지점 생성 */
  server.post("/sites/:siteId/installations", { preHandler: requireAdmin }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    const parsed = createInstallationSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다.", errors: parsed.error.flatten() });
    }
    try {
      const installation = await siteService.createInstallation({
        id: parsed.data.id,
        siteId,
        label: parsed.data.label,
        moduleName: parsed.data.moduleName,
      });
      return reply.status(201).send({ installation });
    } catch (err: unknown) {
      const e = err as { code?: string; message?: string };
      if (e?.code === "P2002") {
        return reply.status(409).send({ message: "이미 존재하는 설치지점 ID입니다." });
      }
      if (e?.code === "P2003" || e?.message?.includes("Foreign key")) {
        return reply.status(404).send({ message: "현장을 찾을 수 없습니다." });
      }
      return reply.status(500).send({ message: "설치지점 생성에 실패했습니다." });
    }
  });

  /* ── DELETE /admin/sites/:siteId/installations ─── 출고검사 현장 설치지점 일괄 삭제 */
  // 검사가 끝난 장비를 한 번에 정리한다. 실수로 고객 현장을 비우지 않도록 출고검사 현장만 허용.
  server.delete("/sites/:siteId/installations", { preHandler: requireAdmin }, async (request, reply) => {
    const { siteId } = request.params as { siteId: string };
    if (!(await siteService.exists(siteId))) {
      return reply.status(404).send({ message: "현장을 찾을 수 없습니다." });
    }
    if (!(await siteService.isInspectionSite(siteId))) {
      return reply
        .status(409)
        .send({ message: "출고검사 현장만 설치지점을 일괄 삭제할 수 있습니다." });
    }
    const deleted = await siteService.deleteAllInstallations(siteId);
    request.log.info({ siteId, deleted, by: request.user.username }, "inspection installations cleared");
    return reply.send({ deleted });
  });

  /* ── DELETE /admin/installations/:installationId ───── 설치지점 삭제 */
  server.delete("/installations/:installationId", { preHandler: requireAdmin }, async (request, reply) => {
    const { installationId } = request.params as { installationId: string };
    const ok = await siteService.deleteInstallation(installationId);
    if (!ok) return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
    return reply.status(204).send();
  });

  /* ── PATCH /admin/installations/:installationId/module-name ── 품목명 */
  server.patch(
    "/installations/:installationId/module-name",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { installationId } = request.params as { installationId: string };
      const parsed = setInstallationModuleNameSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          message: firstZodMessage(parsed.error),
          errors: parsed.error.flatten(),
        });
      }
      const result = await siteService.setInstallationModuleName(
        installationId,
        parsed.data.moduleName,
      );
      if (!result.ok) {
        return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
      }
      return reply.send({
        ok: true,
        installationId,
        moduleName: parsed.data.moduleName?.trim() || null,
      });
    },
  );

  /* ── PATCH /admin/installations/:installationId/history-visible ── 고객 계정의 주·월·연 이력 */
  server.patch(
    "/installations/:installationId/history-visible",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { installationId } = request.params as { installationId: string };
      const parsed = setHistoryVisibleSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ message: "입력값이 올바르지 않습니다." });
      }
      const installation = await siteService.setInstallationHistoryVisible(
        installationId,
        parsed.data.visible,
      );
      if (!installation) {
        return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
      }
      return reply.send({ installation });
    },
  );

  /* ── PATCH /admin/installations/:installationId/iccid ── USIM ↔ 설치지점 */
  server.patch(
    "/installations/:installationId/iccid",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const { installationId } = request.params as { installationId: string };
      const parsed = setInstallationIccidSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          message: "입력값이 올바르지 않습니다.",
          errors: parsed.error.flatten(),
        });
      }
      const result = await deviceService.setInstallationIccid(
        installationId,
        parsed.data.iccid,
      );
      if (!result.ok) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({ message: "설치지점을 찾을 수 없습니다." });
        }
        return reply.status(409).send({
          message: "이미 다른 설치지점에 등록된 ICCID입니다.",
          code: result.error,
        });
      }
      return reply.send({ ok: true, installationId });
    },
  );

  /* ── Registry: 건설사 옵션 ───────────────────────── */
  server.get("/registry/clients", { preHandler: requireAdmin }, async (request) => {
    const includeInactive =
      (request.query as { includeInactive?: string }).includeInactive === "1";
    const { rows, source } = await registryService.listClients({ includeInactive });
    return { clients: rows, source };
  });

  server.post("/registry/clients", { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = createClientOptionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다.", errors: parsed.error.flatten() });
    }
    try {
      const client = await registryService.createClient(parsed.data);
      return reply.status(201).send({ client, source: "db" });
    } catch (err: unknown) {
      const e = err as { message?: string; code?: string };
      if (e?.message === "REGISTRY_NOT_READY") {
        return reply.status(503).send({
          message: "마스터 데이터 테이블이 없습니다. 백엔드에서 prisma migrate deploy 를 실행하세요.",
        });
      }
      if (e?.message === "INVALID_KEY") {
        return reply.status(400).send({ message: "키는 영문 소문자로 시작하고, 영문·숫자·_- 만 사용할 수 있습니다." });
      }
      if (e?.code === "P2002") {
        return reply.status(409).send({ message: "이미 존재하는 건설사 키입니다." });
      }
      return reply.status(500).send({ message: "건설사 등록에 실패했습니다." });
    }
  });

  server.patch("/registry/clients/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateClientOptionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다.", errors: parsed.error.flatten() });
    }
    try {
      const client = await registryService.updateClient(id, parsed.data);
      return reply.send({ client });
    } catch {
      return reply.status(404).send({ message: "건설사를 찾을 수 없습니다." });
    }
  });

  server.delete("/registry/clients/:id", { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      await registryService.deleteClient(id);
      return reply.status(204).send();
    } catch (err: unknown) {
      const e = err as { message?: string };
      if (e?.message === "IN_USE") {
        return reply.status(409).send({ message: "현장 또는 계정에서 사용 중인 건설사는 삭제할 수 없습니다." });
      }
      return reply.status(404).send({ message: "건설사를 찾을 수 없습니다." });
    }
  });

  /** 원본 삭제 대상 행 수. 삭제하지 않는다. */
  server.get("/retention/plan", { preHandler: requireAdmin }, async () => {
    return inspectRetention();
  });

  /**
   * RAW_PURGE_ENABLED=true 일 때만 삭제한다.
   * 기본값은 꺼짐이라 이 호출은 계획만 반환하고 409 가 된다.
   */
  server.post("/retention/purge", { preHandler: requireAdmin }, async (_request, reply) => {
    const plan = await inspectRetention();
    if (!plan.rawPurgeEnabled && !plan.summaryPurgeEnabled) {
      return reply.status(409).send({
        message: "자동 삭제가 꺼져 있습니다. RAW_PURGE_ENABLED 를 켠 뒤에만 삭제됩니다.",
        plan,
      });
    }
    const result = await purgeIfEnabled();
    return reply.send(result);
  });

  /** 닫힌 구간 재집계와 과거 구간 backfill 을 한 번 실행한다. */
  server.post("/aggregation/run", { preHandler: requireAdmin }, async (_request, reply) => {
    const result = await runAggregationPass();
    if (result.message === "SUMMARY_SCHEMA_MISSING") {
      return reply.status(503).send({
        message: "요약 테이블이 없습니다. prisma migrate deploy 를 먼저 실행하세요.",
      });
    }
    if (!result.ok) {
      return reply.status(500).send({ message: result.message });
    }
    return reply.send(result);
  });

  /**
   * HMI 통신 로그 (관리자만). 최신순, beforeId 로 다음 페이지.
   * ?installationId= | ?iccid=  &path=/receiver/commands  &q=검색어  &errorsOnly=1  &limit=50
   */
  server.get("/receiver-logs", { preHandler: requireAdmin }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const beforeId = q.beforeId ? Number.parseInt(q.beforeId, 10) : undefined;
    const limit = q.limit ? Number.parseInt(q.limit, 10) : undefined;
    try {
      const result = await receiverLogService.list({
        installationId: q.installationId?.trim() || undefined,
        iccid: q.iccid?.trim() || undefined,
        path: q.path?.trim() || undefined,
        q: q.q?.trim().slice(0, 100) || undefined,
        errorsOnly: q.errorsOnly === "1" || q.errorsOnly === "true",
        beforeId: Number.isFinite(beforeId) ? beforeId : undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      const cfg = retentionConfig();
      return reply.send({
        ...result,
        enabled: cfg.receiverLogEnabled,
        retentionDays: cfg.receiverLogDays,
      });
    } catch (error) {
      request.log.error({ error }, "receiver log list failed");
      return reply.status(503).send({
        message: "통신 로그 테이블이 없습니다. prisma migrate deploy 를 먼저 실행하세요.",
      });
    }
  });

  /* ── Registry: 역할 옵션 ─────────────────────────── */
  server.get("/registry/roles", { preHandler: requireAdmin }, async () => {
    const { rows, source } = await registryService.listRoles();
    return { roles: rows, source };
  });

  server.patch("/registry/roles/:key", { preHandler: requireAdmin }, async (request, reply) => {
    const { key } = request.params as { key: string };
    const parsed = updateRoleOptionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ message: "입력값이 올바르지 않습니다.", errors: parsed.error.flatten() });
    }
    try {
      const role = await registryService.updateRole(key, parsed.data);
      return reply.send({ role, source: "db" });
    } catch (err: unknown) {
      const e = err as { message?: string };
      if (e?.message === "REGISTRY_NOT_READY") {
        return reply.status(503).send({
          message: "마스터 데이터 테이블이 없습니다. 백엔드에서 prisma migrate deploy 를 실행하세요.",
        });
      }
      if (e?.message === "INVALID_ROLE") {
        return reply.status(400).send({ message: "지원하지 않는 역할 키입니다." });
      }
      return reply.status(404).send({ message: "역할을 찾을 수 없습니다." });
    }
  });
};
