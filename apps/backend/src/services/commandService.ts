import { createHash, timingSafeEqual } from "node:crypto";
import { Prisma } from "../../prisma/generated/client/client.js";
import type {
  DeviceCommand,
  DeviceCommandPower,
  DeviceCommandStatus,
} from "../../prisma/generated/client/client.js";
import {
  allowedKeysForModuleType,
  canonicalSettingsKey,
  canonicalizeSettingsValue,
  resolveModuleTypeForSetBasic,
  SETTINGS_READONLY_KEYS,
} from "../lib/deviceSettingsKeys.js";
import { prisma } from "../lib/prisma.js";
import { otaDownloadPath } from "./otaService.js";
import { otaStatusService, type OtaBusy } from "./otaStatusService.js";
import { sanitizeHarmonicFields } from "../lib/harmonicSettingFields.js";
import { isLtePostPeriod } from "./settingsService.js";
import { devicePostPeriodMin, remoteReachMs } from "../lib/remoteReach.js";

export const NO_COMMAND = { id: "", module: -1, power: "" } as const;

/** Poll answer of an ota command (HMI ota_manager.c OtaManager_PrepareCommand). */
type OtaPollPayload = {
  id: string;
  module: number;
  power: string;
  ver: string;
  pid: number | null;
  asset: number | null;
  size: number;
  url: string;
  /** new screen data package (only when the code needs other screen data) */
  aurl?: string;
  asize?: number;
  /** package of the HMI's current screen data (rollback copy) */
  burl?: string;
  bsize?: number;
  /** never: only setBasic / setLte / setHarmonic carry fields */
  fields?: undefined;
};

/** OTA 명령에 필요한 파일 정보. kind 가 null 이면 헤더 없는 일반 파일. */
export type OtaCommandFile = {
  id: string;
  /** "code" | "asset" | null */
  kind: string | null;
  size: number;
  downloadToken: string;
  version: string | null;
  productId: number | null;
  assetVersion: number | null;
};

type CreateInput = {
  installationId: string;
  module: number;
  power: string;
  requestedBy?: string | null;
  expiresAt?: Date | null;
  /** setBasic partial field map; setLte { postPeriodMin }; setPassword { password }; setHarmonic { enN, ordN, ampN, degN, kcmpN } or { reset: 1 } */
  fields?: Record<string, number | string | boolean | null> | null;
  /** Settings form moduleType; used when the stored snapshot type is stale. */
  moduleType?: string | null;
  /** setHarmonic 비밀번호 (저장·로그하지 않는다) */
  password?: string | null;
};

type AckInput = {
  id: string;
  ok: boolean;
  message?: string | null;
};

type HistoryInput = {
  installationId: string;
  limit?: number;
  /** Only this command type (e.g. setPassword: a screen shows its last change after a reload) */
  power?: string | null;
};

type CommandRepository = {
  installationExists(installationId: string): Promise<boolean>;
  /** Latest settings moduleType for setBasic key filtering; null if unknown. */
  getModuleType(installationId: string): Promise<string | null>;
  /**
   * Telemetry POST period the HMI reported (min, default 10). A command must stay
   * valid at least that long plus a margin, or a 30/60-min device never sees it
   * (lib/remoteReach.ts). Optional: test repos without it keep the plain TTL.
   */
  getPostPeriodMin?(installationId: string): Promise<number>;
  /** Also wipes the fields (password) of setPassword commands it expires. */
  expireCommands(now: Date): Promise<number>;
  /** Drop a command's fields: setPassword once the HMI took it or it was cancelled. */
  clearFields(id: string): Promise<void>;
  findActiveByInstallationModule(
    installationId: string,
    module: number,
  ): Promise<DeviceCommand | null>;
  createCommand(data: {
    id: string;
    installationId: string;
    module: number;
    power: DeviceCommandPower;
    requestedBy?: string | null;
    expiresAt?: Date | null;
    fields?: Prisma.InputJsonValue | null;
  }): Promise<DeviceCommand>;
  findOldestPending(installationId: string, now: Date): Promise<DeviceCommand | null>;
  /** pending -> sent. null when the command is no longer pending (cancelled meanwhile). */
  markSent(id: string, sentAt: Date): Promise<DeviceCommand | null>;
  /**
   * ota commands of this installation that the HMI took (sent) before sentBefore
   * but never answered: no ACK and no OTA status report. Back to pending so the
   * next poll hands them out again (retryCount + 1, at most maxRedeliveries).
   */
  requeueUnansweredOta(installationId: string, sentBefore: Date, maxRedeliveries: number): Promise<string[]>;
  /** An OTA status report proves the HMI has the command: pending/sent -> acked or failed. */
  markOtaReported(id: string, status: DeviceCommandStatus, at: Date, message: string): Promise<boolean>;
  findById(id: string): Promise<DeviceCommand | null>;
  markAck(
    id: string,
    status: DeviceCommandStatus,
    ackedAt: Date,
    ackMessage?: string | null,
  ): Promise<DeviceCommand>;
  listHistory(installationId: string, limit: number, power?: DeviceCommandPower): Promise<DeviceCommand[]>;
  /** Latest ota commands of this installation, newest first. */
  listOtaCommands(installationId: string, limit: number): Promise<DeviceCommand[]>;
  /** pending/sent -> cancelled. null when the command is no longer active. */
  cancelActive(id: string, at: Date, message: string): Promise<DeviceCommand | null>;
  findOtaFile(id: string): Promise<OtaCommandFile | null>;
  /** 가장 최근에 올린 화면 데이터 패키지 (그 번호, 그 제품) */
  findLatestAssetFile(assetVersion: number, productId: number): Promise<OtaCommandFile | null>;
  /** 텔레메트리로 받은 화면 데이터 번호와 화면 OTA 지원 여부. 기기 행이 없으면 null */
  getDeviceAsset(installationId: string): Promise<{ assetVersion: number | null; assetOta: boolean | null } | null>;
  /** 펌웨어 업데이트 진행 중인지 (otaStatusService.busy). 테스트 저장소는 없어도 된다. */
  getOtaBusy?(installationId: string, now: Date): Promise<OtaBusy>;
};

const OTA_FILE_SELECT = {
  id: true,
  kind: true,
  size: true,
  downloadToken: true,
  version: true,
  productId: true,
  assetVersion: true,
} as const;

class PrismaCommandRepository implements CommandRepository {
  async installationExists(installationId: string): Promise<boolean> {
    const row = await prisma.installation.findUnique({
      where: { id: installationId },
      select: { id: true },
    });
    return !!row;
  }

  async getModuleType(installationId: string): Promise<string | null> {
    const row = await prisma.installationDeviceSettings.findUnique({
      where: { installationId },
      select: { moduleType: true },
    });
    return row?.moduleType ?? null;
  }

  getPostPeriodMin(installationId: string): Promise<number> {
    return devicePostPeriodMin(installationId);
  }

  getOtaBusy(installationId: string, now: Date): Promise<OtaBusy> {
    return otaStatusService.busy(installationId, now);
  }

  async expireCommands(now: Date): Promise<number> {
    // HMI 비밀번호 명령은 만료와 함께 비밀번호도 지운다
    const secret = await prisma.deviceCommand.updateMany({
      where: {
        power: "setPassword",
        status: { in: ["pending", "sent"] },
        expiresAt: { lt: now },
      },
      data: {
        status: "expired",
        ackedAt: now,
        ackMessage: "expired by server ttl",
        fields: Prisma.DbNull,
      },
    });
    const result = await prisma.deviceCommand.updateMany({
      where: {
        status: { in: ["pending", "sent"] },
        expiresAt: { lt: now },
      },
      data: {
        status: "expired",
        ackedAt: now,
        ackMessage: "expired by server ttl",
      },
    });
    return secret.count + result.count;
  }

  async clearFields(id: string): Promise<void> {
    await prisma.deviceCommand.updateMany({ where: { id }, data: { fields: Prisma.DbNull } });
  }

  async findActiveByInstallationModule(
    installationId: string,
    module: number,
  ): Promise<DeviceCommand | null> {
    return prisma.deviceCommand.findFirst({
      where: {
        installationId,
        module,
        status: { in: ["pending", "sent"] },
      },
      orderBy: { createdAt: "asc" },
    });
  }

  async createCommand(data: {
    id: string;
    installationId: string;
    module: number;
    power: DeviceCommandPower;
    requestedBy?: string | null;
    expiresAt?: Date | null;
    fields?: Prisma.InputJsonValue | null;
  }): Promise<DeviceCommand> {
    return prisma.deviceCommand.create({
      data: {
        id: data.id,
        installationId: data.installationId,
        module: data.module,
        power: data.power,
        requestedBy: data.requestedBy ?? null,
        expiresAt: data.expiresAt ?? null,
        fields: data.fields ?? undefined,
      },
    });
  }

  async findOldestPending(
    installationId: string,
    now: Date,
  ): Promise<DeviceCommand | null> {
    return prisma.deviceCommand.findFirst({
      where: {
        installationId,
        status: "pending",
        OR: [{ expiresAt: null }, { expiresAt: { gte: now } }],
      },
      orderBy: { createdAt: "asc" },
    });
  }

  async markSent(id: string, sentAt: Date): Promise<DeviceCommand | null> {
    const res = await prisma.deviceCommand.updateMany({
      where: { id, status: "pending" },
      data: {
        status: "sent",
        sentAt,
      },
    });
    return res.count === 1 ? prisma.deviceCommand.findUnique({ where: { id } }) : null;
  }

  async requeueUnansweredOta(
    installationId: string,
    sentBefore: Date,
    maxRedeliveries: number,
  ): Promise<string[]> {
    const stale = await prisma.deviceCommand.findMany({
      where: {
        installationId,
        power: "ota",
        status: "sent",
        sentAt: { lt: sentBefore },
        retryCount: { lt: maxRedeliveries },
      },
      select: { id: true },
    });
    const requeued: string[] = [];
    for (const { id } of stale) {
      // A status report without an ACK still means the HMI has it.
      if ((await prisma.otaStatusEvent.count({ where: { commandId: id } })) > 0) continue;
      const res = await prisma.deviceCommand.updateMany({
        where: { id, status: "sent" },
        data: { status: "pending", retryCount: { increment: 1 } },
      });
      if (res.count === 1) requeued.push(id);
    }
    return requeued;
  }

  async markOtaReported(
    id: string,
    status: DeviceCommandStatus,
    at: Date,
    message: string,
  ): Promise<boolean> {
    const res = await prisma.deviceCommand.updateMany({
      where: { id, power: "ota", status: { in: ["pending", "sent"] } },
      data: { status, ackedAt: at, ackMessage: message },
    });
    return res.count === 1;
  }

  async findById(id: string): Promise<DeviceCommand | null> {
    return prisma.deviceCommand.findUnique({ where: { id } });
  }

  async markAck(
    id: string,
    status: DeviceCommandStatus,
    ackedAt: Date,
    ackMessage?: string | null,
  ): Promise<DeviceCommand> {
    return prisma.deviceCommand.update({
      where: { id },
      data: {
        status,
        ackedAt,
        ackMessage: ackMessage ?? null,
      },
    });
  }

  async listHistory(
    installationId: string,
    limit: number,
    power?: DeviceCommandPower,
  ): Promise<DeviceCommand[]> {
    return prisma.deviceCommand.findMany({
      where: power ? { installationId, power } : { installationId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async listOtaCommands(installationId: string, limit: number): Promise<DeviceCommand[]> {
    return prisma.deviceCommand.findMany({
      where: { installationId, power: "ota" },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async cancelActive(id: string, at: Date, message: string): Promise<DeviceCommand | null> {
    const res = await prisma.deviceCommand.updateMany({
      where: { id, status: { in: ["pending", "sent"] } },
      data: { status: "cancelled", ackedAt: at, ackMessage: message },
    });
    return res.count === 1 ? prisma.deviceCommand.findUnique({ where: { id } }) : null;
  }

  async findOtaFile(id: string): Promise<OtaCommandFile | null> {
    return prisma.otaFile.findUnique({ where: { id }, select: OTA_FILE_SELECT });
  }

  async findLatestAssetFile(assetVersion: number, productId: number): Promise<OtaCommandFile | null> {
    return prisma.otaFile.findFirst({
      where: { kind: "asset", assetVersion, productId },
      select: OTA_FILE_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }

  async getDeviceAsset(installationId: string) {
    return prisma.device.findUnique({
      where: { installationId },
      select: { assetVersion: true, assetOta: true },
    });
  }
}

export const makeCommandId = () => {
  const d = new Date();
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  const rand = Math.random().toString(36).slice(2, 8);
  return `cmd_${y}${mo}${day}_${h}${mi}${s}_${rand}`;
};

const parsePower = (power: string): DeviceCommandPower | null => {
  const normalized = power.trim();
  // camelCase commands
  if (normalized === "setBasic") return "setBasic";
  if (normalized === "refreshSettings") return "refreshSettings";
  if (normalized === "refreshHarmonics") return "refreshHarmonics";
  if (normalized === "refreshHarmonicSettings") return "refreshHarmonicSettings";
  if (normalized === "setHarmonic") return "setHarmonic";
  if (normalized === "setLte") return "setLte";
  if (normalized === "setPassword") return "setPassword";
  const lower = normalized.toLowerCase() as DeviceCommandPower;
  if (lower === "on" || lower === "off" || lower === "refresh" || lower === "ota") return lower;
  return null;
};

const sanitizeFields = (
  fields: CreateInput["fields"],
  moduleType?: string | null,
): Prisma.InputJsonValue | null => {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  const allowed = allowedKeysForModuleType(moduleType);
  const out: Record<string, number | string | boolean | null> = {};
  for (const [rawKey, value] of Object.entries(fields)) {
    if (rawKey === "mod") continue; // module comes from command.module
    const key = canonicalSettingsKey(rawKey);
    if (!allowed.has(key) || SETTINGS_READONLY_KEYS.has(key)) continue;
    const canonical = canonicalizeSettingsValue(moduleType, key, value);
    if (
      canonical === null ||
      typeof canonical === "number" ||
      typeof canonical === "string" ||
      typeof canonical === "boolean"
    ) {
      out[key] = canonical;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
};

/** 길이가 달라도 시간 차이로 새지 않게 해시끼리 비교한다 */
const passwordMatches = (given: string | null | undefined, expected: string): boolean => {
  if (typeof given !== "string" || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
};

/** HMI 화면 비밀번호: 숫자 4자리 (HMI new_password 화면과 같은 규칙) */
export const isHmiPassword = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9]{4}$/.test(v);

/**
 * setPassword 명령의 비밀번호는 HMI 에게만 간다. 화면·API 응답에는 내보내지 않는다.
 * (HMI 가 가져가기 전 대기 중인 명령은 DB 에 아직 비밀번호가 있다)
 */
export const redactCommand = <T extends { power: DeviceCommandPower | string; fields: unknown }>(
  cmd: T,
): T => (cmd.power === "setPassword" && cmd.fields != null ? { ...cmd, fields: null } : cmd);

export class CommandError extends Error {
  httpStatus: number;
  code: string;
  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export const createCommandService = (
  repo: CommandRepository,
  cfg?: {
    maxModules?: number;
    ttlSeconds?: number;
    otaAckTimeoutSeconds?: number;
    otaMaxRedeliveries?: number;
    harmonicPassword?: string;
  },
) => {
  const maxModules = cfg?.maxModules ?? Number(process.env.COMMAND_MAX_MODULES ?? 6);
  // HMI only starts polling after its next telemetry ACK (~10 min cycle).
  const ttlSeconds = cfg?.ttlSeconds ?? Number(process.env.COMMAND_TTL_SECONDS ?? 900);
  // An ota command the HMI took but never answered (no ACK, no status report) is
  // handed out again after this long: the poll answer can be lost on the LTE link
  // after the server already marked it sent. The HMI ACKs within seconds and
  // ignores a command id it already took ("duplicate ignored").
  const otaAckTimeoutSeconds =
    cfg?.otaAckTimeoutSeconds ?? Number(process.env.OTA_ACK_TIMEOUT_SECONDS ?? 180);
  const otaMaxRedeliveries =
    cfg?.otaMaxRedeliveries ?? Number(process.env.OTA_MAX_REDELIVERIES ?? 3);
  // 고조파 설정 쓰기(적용·초기값 복원) 비밀번호. 잘못 바꾸면 현장 공진·모듈 파손 위험이 있어
  // 관리자 허가를 받은 사람만 쓰게 한다. 브라우저 코드에 두지 않고 서버에서만 확인한다.
  const harmonicPassword =
    cfg?.harmonicPassword ?? process.env.HARMONIC_SETTINGS_PASSWORD ?? "6158";

  return {
    policy: {
      maxModules,
      ttlSeconds,
      activeStatuses: ["pending", "sent"] as DeviceCommandStatus[],
      noCommandPayload: NO_COMMAND,
    },

    async create(input: CreateInput) {
      const installationId = input.installationId?.trim();
      if (!installationId) {
        throw new CommandError(400, "INVALID_INSTALLATION_ID", "installationId is required");
      }
      if (!Number.isInteger(input.module) || input.module < 0 || input.module >= maxModules) {
        throw new CommandError(
          400,
          "INVALID_MODULE",
          `module must be integer between 0 and ${maxModules - 1}`,
        );
      }

      const power = parsePower(input.power);
      if (!power) {
        throw new CommandError(
          400,
          "INVALID_POWER",
          "power must be 'on', 'off', 'refresh', 'refreshSettings', 'setBasic', 'refreshHarmonics', 'refreshHarmonicSettings', 'setHarmonic', 'setLte', 'setPassword', or 'ota'",
        );
      }

      // setHarmonic: harm_setting_200 values of one 200A module (input.module = target
      // module). HMI applies, posts /receiver/settings with settings.harmonic, then ACKs.
      let harmonicFields: Prisma.InputJsonValue | null = null;
      if (power === "setHarmonic") {
        if (!passwordMatches(input.password, harmonicPassword)) {
          throw new CommandError(
            403,
            "INVALID_PASSWORD",
            "setHarmonic requires the harmonic settings password",
          );
        }
        const checked = sanitizeHarmonicFields(input.fields ?? null);
        if (!checked.ok) {
          throw new CommandError(400, "INVALID_FIELDS", checked.error);
        }
        harmonicFields = checked.fields;
      }

      // refreshHarmonics: the HMI itself (module 0) posts /receiver/harmonics, 200A only.
      if (power === "refreshHarmonics" && input.module !== 0) {
        throw new CommandError(400, "INVALID_MODULE", "refreshHarmonics uses module 0 (the HMI itself)");
      }
      // refreshHarmonicSettings: the HMI itself (module 0) reads every module's harmonic
      // setting registers and posts /receiver/settings with settings.harmonic, 200A only.
      if (power === "refreshHarmonicSettings" && input.module !== 0) {
        throw new CommandError(
          400,
          "INVALID_MODULE",
          "refreshHarmonicSettings uses module 0 (the HMI itself)",
        );
      }

      // setLte: the HMI itself (module 0) changes its LTE telemetry POST period,
      // then posts /receiver/settings (with lte) and ACKs.
      let lteFields: Prisma.InputJsonValue | null = null;
      if (power === "setLte") {
        if (input.module !== 0) {
          throw new CommandError(400, "INVALID_MODULE", "setLte uses module 0 (the HMI itself)");
        }
        const period = input.fields?.postPeriodMin;
        if (!isLtePostPeriod(period)) {
          throw new CommandError(
            400,
            "INVALID_FIELDS",
            "setLte requires fields.postPeriodMin of 10, 30 or 60",
          );
        }
        lteFields = { postPeriodMin: period };
      }

      // setPassword: the HMI itself (module 0) saves its screen password (4 digits) to
      // EEPROM, applies it at once and ACKs. Only admins reach here (route requireAdmin).
      let passwordFields: Prisma.InputJsonValue | null = null;
      if (power === "setPassword") {
        if (input.module !== 0) {
          throw new CommandError(400, "INVALID_MODULE", "setPassword uses module 0 (the HMI itself)");
        }
        const pw = input.fields?.password;
        if (!isHmiPassword(pw)) {
          throw new CommandError(400, "INVALID_FIELDS", "setPassword requires fields.password of 4 digits");
        }
        passwordFields = { password: pw };
      }

      // ota: HMI itself (module 0), fields = { fileId } of an uploaded code package.
      // If the package needs other screen data than the HMI has (HMI repo
      // docs/OTA_ASSET_PLAN.md 11.5), the command also carries the new screen
      // data package and the package of the HMI's current screen data (the
      // rollback copy; the HMI skips it when it already keeps one):
      //   fields = { fileId, assetFileId, backupFileId }
      let otaFields: Prisma.InputJsonValue | null = null;
      if (power === "ota") {
        if (input.module !== 0) {
          throw new CommandError(400, "INVALID_MODULE", "ota uses module 0 (the HMI itself)");
        }
        const fileId = input.fields?.fileId;
        if (typeof fileId !== "string" || !fileId.trim()) {
          throw new CommandError(400, "INVALID_FIELDS", "ota requires fields.fileId");
        }
        const file = await repo.findOtaFile(fileId.trim());
        if (!file) {
          throw new CommandError(404, "OTA_FILE_NOT_FOUND", "ota file not found");
        }
        if (file.kind === "asset") {
          throw new CommandError(
            400,
            "OTA_FILE_IS_ASSET",
            "pick a code package: screen data packages are sent along with the code package that needs them",
          );
        }
        if (!file.version) {
          throw new CommandError(
            400,
            "OTA_FILE_NOT_PACKAGE",
            "ota file has no package header (upload a file made by tools/ota_pack.py)",
          );
        }
        otaFields = { fileId: file.id };

        const device = await repo.getDeviceAsset(installationId);
        // 2.4.0 does not report it: screen data 1, no screen data OTA (docs 7.1).
        const deviceAsset = device?.assetVersion ?? 1;
        const needAsset = file.assetVersion ?? 1;
        if (needAsset !== deviceAsset) {
          if (device?.assetOta !== true) {
            throw new CommandError(
              400,
              "OTA_ASSET_NOT_SUPPORTED",
              `package needs screen data ${needAsset}, the HMI has ${deviceAsset} and cannot take screen data packages (firmware 2.5.0 or later)`,
            );
          }
          const pid = file.productId ?? 1;
          const screen = await repo.findLatestAssetFile(needAsset, pid);
          if (!screen) {
            throw new CommandError(
              400,
              "OTA_ASSET_FILE_MISSING",
              `upload the screen data ${needAsset} package first (tools/ota_pack.py --asset)`,
            );
          }
          const backup = await repo.findLatestAssetFile(deviceAsset, pid);
          if (!backup) {
            throw new CommandError(
              400,
              "OTA_ASSET_BACKUP_MISSING",
              `upload the screen data ${deviceAsset} package (the HMI's current screen data, kept for rollback)`,
            );
          }
          otaFields = { fileId: file.id, assetFileId: screen.id, backupFileId: backup.id };
        }
      }

      const exists = await repo.installationExists(installationId);
      if (!exists) {
        throw new CommandError(404, "INSTALLATION_NOT_FOUND", "installationId not found");
      }

      if (
        power === "refreshHarmonics" ||
        power === "refreshHarmonicSettings" ||
        power === "setHarmonic"
      ) {
        // Unknown type (settings never fetched) is let through; the HMI ACKs "not supported".
        const storedType = await repo.getModuleType(installationId);
        if (storedType && storedType !== "v3v4") {
          throw new CommandError(
            400,
            "NOT_SUPPORTED",
            `${power} is only for 200A (v3v4), this device is ${storedType}`,
          );
        }
      }

      // 고조파 설정 읽기·쓰기는 펌웨어 업데이트 중에 막는다. HMI 는 업데이트 중 명령을 가져가지 않고,
      // 재부팅 뒤 새 펌웨어(자체 점검 중일 수 있음)가 늦게 실행하게 된다 (otaStatusService.busy).
      if ((power === "refreshHarmonicSettings" || power === "setHarmonic") && repo.getOtaBusy) {
        const ota = await repo.getOtaBusy(installationId, new Date());
        if (ota.busy) {
          throw new CommandError(
            409,
            "OTA_IN_PROGRESS",
            `firmware update in progress (state=${ota.state}); ${power} is blocked until it ends`,
          );
        }
      }

      let moduleType: string | null = null;
      if (power === "setBasic") {
        const storedType = await repo.getModuleType(installationId);
        moduleType = resolveModuleTypeForSetBasic(
          storedType,
          input.moduleType,
          Object.keys(input.fields ?? {}),
        );
      }

      const fields =
        power === "setBasic"
          ? sanitizeFields(input.fields ?? null, moduleType)
          : power === "setLte"
            ? lteFields
            : power === "setHarmonic"
              ? harmonicFields
              : power === "setPassword"
                ? passwordFields
                : otaFields;
      if (power === "setBasic" && !fields) {
        const submitted = Object.keys(input.fields ?? {}).filter(
          (key) => key !== "mod",
        );
        throw new CommandError(
          400,
          "INVALID_FIELDS",
          submitted.length === 0
            ? "setBasic requires a non-empty fields object with keys allowed for this moduleType"
            : `setBasic fields [${submitted.join(", ")}] are not allowed for moduleType=${moduleType ?? "unknown"}`,
        );
      }

      await repo.expireCommands(new Date());

      const active = await repo.findActiveByInstallationModule(installationId, input.module);
      if (active) {
        throw new CommandError(
          409,
          "ACTIVE_COMMAND_EXISTS",
          `active command already exists for installation=${installationId}, module=${input.module}`,
        );
      }

      const now = new Date();
      // At least one telemetry period of this device + margin (lib/remoteReach.ts)
      const reachMs = repo.getPostPeriodMin
        ? remoteReachMs(await repo.getPostPeriodMin(installationId))
        : 0;
      const expiresAt =
        input.expiresAt ?? new Date(now.getTime() + Math.max(ttlSeconds * 1000, reachMs));
      const created = await repo.createCommand({
        id: makeCommandId(),
        installationId,
        module: input.module,
        power,
        requestedBy: input.requestedBy?.trim() || null,
        expiresAt,
        fields,
      });
      return redactCommand(created);
    },

    /**
     * Oldest pending command for the HMI. opts.otaBaseUrl ("https://<api host>") is
     * prefixed to the OTA download path so DEV and PROD hand out their own host.
     */
    async poll(installationIdRaw: string, opts?: { otaBaseUrl?: string }) {
      const installationId = installationIdRaw?.trim();
      if (!installationId) {
        throw new CommandError(400, "INVALID_INSTALLATION_ID", "installationId is required");
      }

      await repo.expireCommands(new Date());
      await repo.requeueUnansweredOta(
        installationId,
        new Date(Date.now() - otaAckTimeoutSeconds * 1000),
        otaMaxRedeliveries,
      );
      const cmd = await repo.findOldestPending(installationId, new Date());
      if (!cmd) {
        return NO_COMMAND;
      }
      const sent = await repo.markSent(cmd.id, new Date());
      if (!sent) {
        return NO_COMMAND;
      }

      if (sent.power === "ota") {
        // Short keys: the HMI reads the command into a 1024-byte buffer
        // (2.5.0+; 512 before). A code-only command is ~220 B, one with the
        // two screen data URLs ~500 B.
        const f =
          sent.fields && typeof sent.fields === "object" && !Array.isArray(sent.fields)
            ? (sent.fields as Record<string, unknown>)
            : {};
        const load = async (id: unknown) => (typeof id === "string" ? await repo.findOtaFile(id) : null);
        const file = await load(f.fileId);
        if (!file || !file.version) {
          await repo.markAck(sent.id, "failed", new Date(), "ota file missing on server");
          return NO_COMMAND;
        }
        const base = opts?.otaBaseUrl ?? "";
        const payload: OtaPollPayload = {
          id: sent.id,
          module: sent.module,
          power: sent.power,
          ver: file.version,
          pid: file.productId,
          asset: file.assetVersion,
          size: file.size,
          url: `${base}${otaDownloadPath(file)}`,
        };
        if (f.assetFileId !== undefined || f.backupFileId !== undefined) {
          const screen = await load(f.assetFileId);
          const backup = await load(f.backupFileId);
          if (!screen || screen.kind !== "asset" || !backup || backup.kind !== "asset") {
            await repo.markAck(sent.id, "failed", new Date(), "ota screen data file missing on server");
            return NO_COMMAND;
          }
          payload.aurl = `${base}${otaDownloadPath(screen)}`;
          payload.asize = screen.size;
          payload.burl = `${base}${otaDownloadPath(backup)}`;
          payload.bsize = backup.size;
        }
        return payload;
      }

      const payload: {
        id: string;
        module: number;
        power: string;
        fields?: Record<string, unknown>;
      } = {
        id: sent.id,
        module: sent.module,
        power: sent.power,
      };
      if (
        (sent.power === "setBasic" ||
          sent.power === "setLte" ||
          sent.power === "setHarmonic" ||
          sent.power === "setPassword") &&
        sent.fields &&
        typeof sent.fields === "object" &&
        !Array.isArray(sent.fields)
      ) {
        payload.fields = sent.fields as Record<string, unknown>;
      }
      // The HMI has the password now: do not keep it on the server. A sent
      // non-ota command is never handed out again, so nothing needs it later.
      if (sent.power === "setPassword") {
        await repo.clearFields(sent.id);
      }
      return payload;
    },

    /**
     * The HMI sent an OTA status report for this command: it has the command even
     * if its ACK was lost. Closes the command so it is not handed out again.
     */
    async noteOtaReport(commandId: string | null | undefined, state: string): Promise<boolean> {
      const id = commandId?.trim();
      if (!id) return false;
      return repo.markOtaReported(
        id,
        state === "failed" ? "failed" : "acked",
        new Date(),
        `ota status ${state}`,
      );
    },

    /** Unexpired command still waiting for the HMI to poll it. */
    async hasPending(installationIdRaw: string): Promise<boolean> {
      const installationId = installationIdRaw?.trim();
      if (!installationId) return false;
      // Keep the HMI polling while an unanswered ota command waits to be handed out again.
      await repo.requeueUnansweredOta(
        installationId,
        new Date(Date.now() - otaAckTimeoutSeconds * 1000),
        otaMaxRedeliveries,
      );
      return (await repo.findOldestPending(installationId, new Date())) !== null;
    },

    async ack(input: AckInput) {
      const id = input.id?.trim();
      if (!id) {
        throw new CommandError(400, "INVALID_COMMAND_ID", "id is required");
      }
      const cmd = await repo.findById(id);
      if (!cmd) {
        throw new CommandError(404, "COMMAND_NOT_FOUND", "command not found");
      }

      if (cmd.status === "acked" || cmd.status === "failed") {
        return { ...redactCommand(cmd), idempotent: true };
      }

      const status: DeviceCommandStatus = input.ok ? "acked" : "failed";
      const updated = await repo.markAck(id, status, new Date(), input.message ?? null);
      return { ...redactCommand(updated), idempotent: false };
    },

    async history(input: HistoryInput) {
      const installationId = input.installationId?.trim();
      if (!installationId) {
        throw new CommandError(400, "INVALID_INSTALLATION_ID", "installationId is required");
      }
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
      let power: DeviceCommandPower | undefined;
      if (input.power) {
        const parsed = parsePower(input.power);
        if (!parsed) {
          throw new CommandError(400, "INVALID_POWER", `unknown power '${input.power}'`);
        }
        power = parsed;
      }
      // Expired commands are settled first, so a reloaded screen does not show
      // a command as still waiting after its time ran out.
      await repo.expireCommands(new Date());
      return (await repo.listHistory(installationId, limit, power)).map(redactCommand);
    },

    /**
     * One command's state for a screen waiting on it. The live command_acked event
     * comes only from the server that got the ACK (and is lost while the tab's
     * socket is down), so screens also ask here. Expired commands are settled first.
     */
    async get(idRaw: string) {
      const id = idRaw?.trim();
      if (!id) {
        throw new CommandError(400, "INVALID_COMMAND_ID", "id is required");
      }
      await repo.expireCommands(new Date());
      const cmd = await repo.findById(id);
      if (!cmd) {
        throw new CommandError(404, "COMMAND_NOT_FOUND", "command not found");
      }
      return {
        id: cmd.id,
        installationId: cmd.installationId,
        module: cmd.module,
        power: cmd.power,
        status: cmd.status,
        createdAt: cmd.createdAt,
        sentAt: cmd.sentAt,
        ackedAt: cmd.ackedAt,
        ackMessage: cmd.ackMessage,
        expiresAt: cmd.expiresAt,
      };
    },

    /**
     * Admin cancels a command the HMI has not answered yet: pending (not taken)
     * or sent (taken, no ACK and no status report yet; #171 would hand it out
     * again). A sent command may already be on the HMI, which then still runs it.
     */
    async cancel(input: { id: string; by?: string | null }) {
      const id = input.id?.trim();
      if (!id) {
        throw new CommandError(400, "INVALID_COMMAND_ID", "id is required");
      }
      await repo.expireCommands(new Date());
      const before = await repo.findById(id);
      if (!before) {
        throw new CommandError(404, "COMMAND_NOT_FOUND", "command not found");
      }
      const wasSent = before.status === "sent";
      const by = input.by?.trim() || "admin";
      const cancelled = await repo.cancelActive(id, new Date(), `cancelled by ${by}`.slice(0, 120));
      if (!cancelled) {
        const now = (await repo.findById(id)) ?? before;
        throw new CommandError(409, "COMMAND_NOT_ACTIVE", `command is already ${now.status}`);
      }
      if (cancelled.power === "setPassword") {
        await repo.clearFields(cancelled.id);
      }
      return { ...redactCommand(cancelled), wasSent };
    },

    /**
     * Latest ota commands for the firmware tab: command state, why it ended
     * (ackMessage) and the package it carries. Lets the tab show a waiting
     * command after a page reload, before the HMI has reported anything.
     */
    async otaCommands(installationIdRaw: string, limit = 10) {
      const installationId = installationIdRaw?.trim();
      if (!installationId) return [];
      await repo.expireCommands(new Date());
      const rows = await repo.listOtaCommands(installationId, Math.min(Math.max(limit, 1), 50));
      const files = new Map<string, OtaCommandFile | null>();
      const file = async (id: unknown) => {
        if (typeof id !== "string") return null;
        if (!files.has(id)) files.set(id, await repo.findOtaFile(id));
        return files.get(id) ?? null;
      };
      return Promise.all(
        rows.map(async (c) => {
          const f =
            c.fields && typeof c.fields === "object" && !Array.isArray(c.fields)
              ? (c.fields as Record<string, unknown>)
              : {};
          const code = await file(f.fileId);
          return {
            id: c.id,
            status: c.status,
            requestedBy: c.requestedBy,
            createdAt: c.createdAt,
            sentAt: c.sentAt,
            ackedAt: c.ackedAt,
            ackMessage: c.ackMessage,
            expiresAt: c.expiresAt,
            retryCount: c.retryCount,
            maxRedeliveries: otaMaxRedeliveries,
            version: code?.version ?? null,
            assetVersion: code?.assetVersion ?? null,
            withScreen: f.assetFileId !== undefined,
          };
        }),
      );
    },
  };
};

export const commandService = createCommandService(new PrismaCommandRepository());
