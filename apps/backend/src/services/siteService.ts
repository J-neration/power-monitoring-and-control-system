import { withLiveDeviceFields } from "./deviceService.js";
import { canSeeIccid, type UserContext } from "../modules/auth/auth.types.js";
import { prisma } from "../lib/prisma.js";

/* ─── 권한별 Site WHERE 필터 ──────────────────────── */
export const siteWhereFilter = (ctx: UserContext) => {
  if (ctx.role === "ADMIN" || ctx.role === "VIEWER" || ctx.role === "INSPECTOR") return {};
  if (ctx.role === "CLIENT") return { client: ctx.clientKey };
  return { id: ctx.siteId }; // SITE
};

/* ─── 권한 검사: 특정 siteId에 접근 가능한지 ─────── */
export const canAccessSite = (ctx: UserContext, siteClient: string, siteId: string) => {
  if (ctx.role === "ADMIN" || ctx.role === "VIEWER" || ctx.role === "INSPECTOR") return true;
  if (ctx.role === "CLIENT") return siteClient === ctx.clientKey;
  return siteId === ctx.siteId;
};

const siteInstallInclude = {
  device: true,
  deviceSettings: { select: { moduleType: true as const, lte: true as const } },
};

const deriveSiteStatus = (devices: { status: string }[]) => {
  if (devices.some((d) => d.status === "fault")) return "fault";
  if (devices.some((d) => d.status === "standby" || d.status === "start"))
    return "standby";
  if (devices.length === 0) return "offline";
  return "running";
};

function normalizeModuleName(raw: string | null | undefined) {
  if (raw == null) return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

function withModuleTypeOnDevice<
  T extends {
    device: Parameters<typeof withLiveDeviceFields>[0] | null;
    deviceSettings?: { moduleType: string; lte?: unknown } | null;
  },
>(inst: T) {
  return inst.device
    ? withLiveDeviceFields(
        inst.device,
        inst.deviceSettings?.moduleType ?? null,
        inst.deviceSettings?.lte,
      )
    : null;
}

export const siteService = {
  /* ─── 메인페이지용: Site 요약 목록 ───────────────
   * 숨긴 현장은 빠진다. 관리자 현장관리 화면만 includeHidden 으로 전부 받는다 (관리자 토큰일 때만 통함). */
  list: async (ctx: UserContext, opts: { includeHidden?: boolean } = {}) => {
    const includeHidden = opts.includeHidden === true && ctx.role === "ADMIN";
    const sites = await prisma.site.findMany({
      where: { ...siteWhereFilter(ctx), ...(includeHidden ? {} : { hidden: false }) },
      include: {
        installations: {
          include: siteInstallInclude,
        },
        // 출고검사 현장 표시용 (검사 계정이 묶인 현장)
        users: { where: { role: "INSPECTOR" }, select: { id: true }, take: 1 },
      },
      orderBy: { name: "asc" },
    });

    return sites.map((site) => {
      const enrichedInstallations = site.installations.map((inst) => ({
        id: inst.id,
        label: inst.label,
        moduleName: inst.moduleName ?? null,
        historyVisible: inst.historyVisible,
        ...(canSeeIccid(ctx, site.id) ? { iccid: inst.iccid ?? null } : {}),
        device: withModuleTypeOnDevice(inst),
      }));

      const statusInputs = enrichedInstallations
        .map((i) => i.device)
        .filter((d): d is NonNullable<typeof d> => d != null);

      return {
        siteId: site.id,
        name: site.name,
        client: site.client,
        region: site.region,
        address: site.address,
        hidden: site.hidden,
        installationCount: site.installations.length,
        /** 출고검사 현장 — 관리자 현장관리에서 설치지점 일괄 삭제 버튼을 보인다 */
        inspection: site.users.length > 0,
        status: deriveSiteStatus(statusInputs),
        installations: enrichedInstallations,
      };
    });
  },

  /* ─── 현장 생성 ────────────────────────────────── */
  create: async (data: {
    id: string;
    name: string;
    client: string;
    region: string;
    address: string;
  }) => {
    return prisma.site.create({ data });
  },

  /* ─── 현장 수정 ────────────────────────────────── */
  update: async (
    siteId: string,
    data: {
      name: string;
      client: string;
      region: string;
      address: string;
    },
  ) => {
    const site = await prisma.site.findUnique({ where: { id: siteId } });
    if (!site) return null;
    return prisma.site.update({
      where: { id: siteId },
      data,
    });
  },

  /* ─── 고객 계정의 주·월·연 이력 보이기/숨기기. 하루 이력은 항상 열린다. ─ */
  setInstallationHistoryVisible: async (
    installationId: string,
    historyVisible: boolean,
  ) => {
    const inst = await prisma.installation.findUnique({
      where: { id: installationId },
      select: { id: true },
    });
    if (!inst) return null;
    return prisma.installation.update({
      where: { id: installationId },
      data: { historyVisible },
      select: { id: true, historyVisible: true },
    });
  },

  /* ─── 현장 숨기기/다시 보이기 (관리자 전용 — 라우트에서 requireAdmin) ─ */
  setHidden: async (siteId: string, hidden: boolean) => {
    const site = await prisma.site.findUnique({ where: { id: siteId }, select: { id: true } });
    if (!site) return null;
    return prisma.site.update({
      where: { id: siteId },
      data: { hidden },
      select: { id: true, hidden: true },
    });
  },

  /* ─── 현장 삭제 (Installation/Device/Telemetry cascade) ─ */
  delete: async (siteId: string) => {
    const site = await prisma.site.findUnique({ where: { id: siteId } });
    if (!site) return false;
    await prisma.site.delete({ where: { id: siteId } });
    return true;
  },

  /* ─── 설치지점 생성 (빈 Device도 함께 생성) ──────── */
  createInstallation: async (data: {
    id?: string;
    siteId: string;
    label: string;
    moduleName?: string | null;
  }) => {
    const id = data.id?.trim();
    if (!id) throw new Error("Installation id is required");
    const installation = await prisma.installation.create({
      data: {
        id,
        siteId: data.siteId,
        label: data.label,
        moduleName: normalizeModuleName(data.moduleName),
      },
    });
    await prisma.device.create({
      data: {
        installationId: id,
        lastIp: "unknown",
        lastSeenAt: null,
      },
    });
    return installation;
  },

  /* ─── 설치지점 품목명 등록·해제 (빈 값이면 제거) ─── */
  setInstallationModuleName: async (
    installationId: string,
    moduleName: string | null,
  ): Promise<{ ok: true } | { ok: false; error: "NOT_FOUND" }> => {
    const inst = await prisma.installation.findUnique({
      where: { id: installationId },
      select: { id: true },
    });
    if (!inst) return { ok: false, error: "NOT_FOUND" };
    await prisma.installation.update({
      where: { id: installationId },
      data: { moduleName: normalizeModuleName(moduleName) },
    });
    return { ok: true };
  },

  exists: async (siteId: string) =>
    (await prisma.site.count({ where: { id: siteId } })) > 0,

  /** 설치지점이 이 현장 소속인지 — 출고검사 계정이 남의 현장 설치지점을 건드리지 못하게 */
  installationBelongsTo: async (installationId: string, siteId: string) =>
    (await prisma.installation.count({ where: { id: installationId, siteId } })) > 0,

  /* ─── 설치지점 삭제 (Device/Telemetry cascade) ─── */
  deleteInstallation: async (installationId: string) => {
    const inst = await prisma.installation.findUnique({ where: { id: installationId } });
    if (!inst) return false;
    await prisma.installation.delete({ where: { id: installationId } });
    return true;
  },

  /** 출고검사 현장인지 (검사 계정 INSPECTOR 가 묶인 현장) */
  isInspectionSite: async (siteId: string) =>
    (await prisma.user.count({ where: { siteId, role: "INSPECTOR" } })) > 0,

  /**
   * 출고검사 현장 id (관리자가 출고검사 화면을 쓸 때 대상). 운영상 검사 계정은 하나뿐이다.
   * 혹시 여러 개면 가장 먼저 만든 검사 계정의 현장. 없으면 null.
   */
  findInspectionSiteId: async () =>
    (
      await prisma.user.findFirst({
        where: { role: "INSPECTOR", siteId: { not: null } },
        orderBy: { createdAt: "asc" },
        select: { siteId: true },
      })
    )?.siteId ?? null,

  /**
   * 현장의 설치지점 전부 삭제 (Device·이력·알람 cascade). 출고검사 현장 정리용 — 호출 전에 isInspectionSite 확인.
   * @returns 지운 개수
   */
  deleteAllInstallations: async (siteId: string) => {
    const { count } = await prisma.installation.deleteMany({ where: { siteId } });
    return count;
  },

  /* ─── 상세페이지용: Site + Installations + Device ─ */
  get: async (siteId: string, ctx: UserContext) => {
    const site = await prisma.site.findUnique({
      where: { id: siteId },
      include: {
        installations: {
          include: siteInstallInclude,
          orderBy: { label: "asc" },
        },
      },
    });
    if (!site) return null;
    if (!canAccessSite(ctx, site.client, site.id)) return null; // 권한 없음 → null(404)
    if (site.hidden && ctx.role !== "ADMIN") return null; // 숨긴 현장은 관리자만 연다

    return {
      ...site,
      installations: site.installations.map((inst) => {
        const { deviceSettings, device, iccid, ...rest } = inst;
        return {
          ...rest,
          ...(canSeeIccid(ctx, site.id) ? { iccid: iccid ?? null } : {}),
          device: withModuleTypeOnDevice({ device, deviceSettings }),
        };
      }),
    };
  },
};
