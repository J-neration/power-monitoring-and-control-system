import test from "node:test";
import assert from "node:assert/strict";
import {
  createCommandService,
  CommandError,
  NO_COMMAND,
  type OtaCommandFile,
} from "./commandService.js";
import type { DeviceCommand } from "../../prisma/generated/client/client.js";

class InMemoryRepo {
  commands: DeviceCommand[] = [];
  installations = new Set<string>(["PSVG-RNDTEST5"]);
  moduleTypes = new Map<string, string>();

  async installationExists(installationId: string) {
    return this.installations.has(installationId);
  }

  async getModuleType(installationId: string) {
    return this.moduleTypes.get(installationId) ?? null;
  }

  async expireCommands(now: Date) {
    let n = 0;
    for (const c of this.commands) {
      if (
        (c.status === "pending" || c.status === "sent") &&
        c.expiresAt &&
        c.expiresAt.getTime() < now.getTime()
      ) {
        c.status = "expired";
        c.ackedAt = now;
        c.ackMessage = "expired by server ttl";
        if (c.power === "setPassword") c.fields = null;
        n++;
      }
    }
    return n;
  }

  async clearFields(id: string) {
    const cmd = this.commands.find((c) => c.id === id);
    if (cmd) cmd.fields = null;
  }

  async findActiveByInstallationModule(installationId: string, module: number) {
    return (
      this.commands.find(
        (c) =>
          c.installationId === installationId &&
          c.module === module &&
          (c.status === "pending" || c.status === "sent"),
      ) ?? null
    );
  }

  async createCommand(data: {
    id: string;
    installationId: string;
    module: number;
    power: DeviceCommand["power"];
    requestedBy?: string | null;
    expiresAt?: Date | null;
    fields?: unknown;
  }) {
    const cmd: DeviceCommand = {
      id: data.id,
      installationId: data.installationId,
      module: data.module,
      power: data.power,
      status: "pending",
      requestedBy: data.requestedBy ?? null,
      fields: (data.fields as DeviceCommand["fields"]) ?? null,
      createdAt: new Date(),
      sentAt: null,
      ackedAt: null,
      ackMessage: null,
      expiresAt: data.expiresAt ?? null,
      retryCount: 0,
    };
    this.commands.push(cmd);
    return cmd;
  }

  async findOldestPending(installationId: string, now: Date) {
    const filtered = this.commands
      .filter(
        (c) =>
          c.installationId === installationId &&
          c.status === "pending" &&
          (!c.expiresAt || c.expiresAt.getTime() >= now.getTime()),
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return filtered[0] ?? null;
  }

  async markSent(id: string, sentAt: Date) {
    const cmd = this.commands.find((c) => c.id === id);
    if (!cmd || cmd.status !== "pending") return null;
    cmd.status = "sent";
    cmd.sentAt = sentAt;
    return cmd;
  }

  /** commandIds the HMI sent an OTA status report for */
  otaReports = new Set<string>();

  async requeueUnansweredOta(installationId: string, sentBefore: Date, maxRedeliveries: number) {
    const ids: string[] = [];
    for (const c of this.commands) {
      if (
        c.installationId === installationId &&
        c.power === "ota" &&
        c.status === "sent" &&
        c.sentAt &&
        c.sentAt.getTime() < sentBefore.getTime() &&
        c.retryCount < maxRedeliveries &&
        !this.otaReports.has(c.id)
      ) {
        c.status = "pending";
        c.retryCount++;
        ids.push(c.id);
      }
    }
    return ids;
  }

  async markOtaReported(
    id: string,
    status: "acked" | "failed" | "pending" | "sent" | "expired" | "cancelled",
    at: Date,
    message: string,
  ) {
    const cmd = this.commands.find((c) => c.id === id);
    if (!cmd || cmd.power !== "ota" || (cmd.status !== "pending" && cmd.status !== "sent")) return false;
    cmd.status = status;
    cmd.ackedAt = at;
    cmd.ackMessage = message;
    return true;
  }

  async findById(id: string) {
    return this.commands.find((c) => c.id === id) ?? null;
  }

  async markAck(
    id: string,
    status: "acked" | "failed" | "pending" | "sent" | "expired" | "cancelled",
    ackedAt: Date,
    ackMessage?: string | null,
  ) {
    const cmd = this.commands.find((c) => c.id === id);
    if (!cmd) throw new Error("missing command");
    cmd.status = status;
    cmd.ackedAt = ackedAt;
    cmd.ackMessage = ackMessage ?? null;
    return cmd;
  }

  async listHistory(installationId: string, limit: number, power?: DeviceCommand["power"]) {
    return this.commands
      .filter((c) => c.installationId === installationId && (!power || c.power === power))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async listOtaCommands(installationId: string, limit: number) {
    return this.commands
      .filter((c) => c.installationId === installationId && c.power === "ota")
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async cancelActive(id: string, at: Date, message: string) {
    const cmd = this.commands.find((c) => c.id === id);
    if (!cmd || (cmd.status !== "pending" && cmd.status !== "sent")) return null;
    cmd.status = "cancelled";
    cmd.ackedAt = at;
    cmd.ackMessage = message;
    return cmd;
  }

  otaFiles = new Map<string, OtaCommandFile>();
  /** insertion order = upload order */
  devices = new Map<string, { assetVersion: number | null; assetOta: boolean | null }>();

  async findOtaFile(id: string) {
    return this.otaFiles.get(id) ?? null;
  }

  async findLatestAssetFile(assetVersion: number, productId: number) {
    const all = [...this.otaFiles.values()].filter(
      (f) => f.kind === "asset" && f.assetVersion === assetVersion && f.productId === productId,
    );
    return all[all.length - 1] ?? null;
  }

  async getDeviceAsset(installationId: string) {
    return this.devices.get(installationId) ?? null;
  }
}

test("create -> poll -> ack success flow", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 2,
    power: "off",
    requestedBy: "admin@company.com",
  });
  assert.equal(created.status, "pending");

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.id, created.id);
  assert.equal(polled.module, 2);
  assert.equal(polled.power, "off");

  const acked = await service.ack({ id: created.id, ok: true, message: "queued" });
  assert.equal(acked.status, "acked");
  assert.equal(acked.ackMessage, "queued");
});

const OTA_PKG: OtaCommandFile = {
  id: "file_pkg",
  kind: "code",
  size: 843872,
  downloadToken: "d5888e466f1564ff9a5445cc498f0b6b",
  version: "2.4.0",
  productId: 1,
  assetVersion: 1,
};

// Screen data packages (HMI repo docs/OTA_ASSET_PLAN.md 11.5): version null, assetVersion = screen number.
const ASSET_1: OtaCommandFile = {
  id: "asset_1",
  kind: "asset",
  size: 2877257,
  downloadToken: "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
  version: null,
  productId: 1,
  assetVersion: 1,
};
const ASSET_2: OtaCommandFile = { ...ASSET_1, id: "asset_2", assetVersion: 2, downloadToken: "a2".repeat(16) };
const PKG_SCREEN_2: OtaCommandFile = { ...OTA_PKG, id: "file_260", version: "2.6.0", assetVersion: 2 };

test("ota command: create with a package, poll returns the download spec", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  assert.equal(created.power, "ota");
  assert.deepEqual(created.fields, { fileId: OTA_PKG.id });

  const polled = await service.poll("PSVG-RNDTEST5", { otaBaseUrl: "https://api-dev.pqms.co.kr" });
  assert.deepEqual(polled, {
    id: created.id,
    module: 0,
    power: "ota",
    ver: "2.4.0",
    pid: 1,
    asset: 1,
    size: 843872,
    url: "https://api-dev.pqms.co.kr/receiver/ota/file/file_pkg?t=d5888e466f1564ff9a5445cc498f0b6b",
  });
  // The HMI reads the command into a 512-byte buffer.
  assert.ok(JSON.stringify(polled).length < 300);
});

test("ota command: bad module, missing file, plain file are rejected", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  repo.otaFiles.set("plain", {
    ...OTA_PKG,
    id: "plain",
    kind: null,
    version: null,
    productId: null,
    assetVersion: null,
  });
  repo.otaFiles.set(ASSET_1.id, ASSET_1);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const base = { installationId: "PSVG-RNDTEST5", power: "ota" };

  const rejects = (input: Parameters<typeof service.create>[0], code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code,
    );
  await rejects({ ...base, module: 1, fields: { fileId: OTA_PKG.id } }, "INVALID_MODULE");
  await rejects({ ...base, module: 0 }, "INVALID_FIELDS");
  await rejects({ ...base, module: 0, fields: { fileId: "nope" } }, "OTA_FILE_NOT_FOUND");
  await rejects({ ...base, module: 0, fields: { fileId: "plain" } }, "OTA_FILE_NOT_PACKAGE");
  await rejects({ ...base, module: 0, fields: { fileId: ASSET_1.id } }, "OTA_FILE_IS_ASSET");
});

test("ota command: code for other screen data carries the screen and the backup package", async () => {
  const repo = new InMemoryRepo();
  for (const f of [ASSET_1, ASSET_2, PKG_SCREEN_2]) repo.otaFiles.set(f.id, f);
  // a newer upload of screen data 1 is the one sent
  const asset1b = { ...ASSET_1, id: "asset_1b", downloadToken: "b1".repeat(16) };
  repo.otaFiles.set(asset1b.id, asset1b);
  repo.devices.set("PSVG-RNDTEST5", { assetVersion: 1, assetOta: true });
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: PKG_SCREEN_2.id },
  });
  assert.deepEqual(created.fields, { fileId: PKG_SCREEN_2.id, assetFileId: ASSET_2.id, backupFileId: asset1b.id });

  const host = "https://api-dev.pqms.co.kr";
  const polled = await service.poll("PSVG-RNDTEST5", { otaBaseUrl: host });
  assert.deepEqual(polled, {
    id: created.id,
    module: 0,
    power: "ota",
    ver: "2.6.0",
    pid: 1,
    asset: 2,
    size: 843872,
    url: `${host}/receiver/ota/file/file_260?t=${OTA_PKG.downloadToken}`,
    aurl: `${host}/receiver/ota/file/asset_2?t=${ASSET_2.downloadToken}`,
    asize: 2877257,
    burl: `${host}/receiver/ota/file/asset_1b?t=${asset1b.downloadToken}`,
    bsize: 2877257,
  });
  // HMI 2.5.0 reads the command into a 1024-byte buffer (modem buffer also 1024 with ~60 B of AT framing).
  // Real ids are cuid (25 chars), longer than these test ids.
  const real = JSON.stringify(polled).replace(/file_260|asset_2|asset_1b/g, "x".repeat(25));
  assert.ok(real.length + 2 < 700, `command is ${real.length} bytes`);
});

test("ota command: same screen data -> plain code command, no screen data needed", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(PKG_SCREEN_2.id, PKG_SCREEN_2);
  repo.devices.set("PSVG-RNDTEST5", { assetVersion: 2, assetOta: true });
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: PKG_SCREEN_2.id },
  });
  assert.deepEqual(created.fields, { fileId: PKG_SCREEN_2.id });
  const polled = await service.poll("PSVG-RNDTEST5", { otaBaseUrl: "https://h" });
  assert.equal("aurl" in polled, false);
  assert.equal("burl" in polled, false);
});

test("ota command: other screen data is refused without support or packages", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(PKG_SCREEN_2.id, PKG_SCREEN_2);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const input = { installationId: "PSVG-RNDTEST5", module: 0, power: "ota", fields: { fileId: PKG_SCREEN_2.id } };
  const rejects = (code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code,
    );

  // 2.4.0: no device fields at all (= screen data 1, no screen data OTA)
  await rejects("OTA_ASSET_NOT_SUPPORTED");
  repo.devices.set("PSVG-RNDTEST5", { assetVersion: 1, assetOta: false });
  await rejects("OTA_ASSET_NOT_SUPPORTED");

  repo.devices.set("PSVG-RNDTEST5", { assetVersion: 1, assetOta: true });
  await rejects("OTA_ASSET_FILE_MISSING");
  repo.otaFiles.set(ASSET_2.id, ASSET_2);
  await rejects("OTA_ASSET_BACKUP_MISSING");
  // a package of another product does not count
  repo.otaFiles.set("asset_1_p2", { ...ASSET_1, id: "asset_1_p2", productId: 2 });
  await rejects("OTA_ASSET_BACKUP_MISSING");
  repo.otaFiles.set(ASSET_1.id, ASSET_1);
  const ok = await service.create(input);
  assert.equal(ok.power, "ota");
});

test("ota command: screen data file deleted before the poll -> failed, nothing sent", async () => {
  const repo = new InMemoryRepo();
  for (const f of [ASSET_1, ASSET_2, PKG_SCREEN_2]) repo.otaFiles.set(f.id, f);
  repo.devices.set("PSVG-RNDTEST5", { assetVersion: 1, assetOta: true });
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: PKG_SCREEN_2.id },
  });
  repo.otaFiles.delete(ASSET_2.id);
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
  const cmd = await repo.findById(created.id);
  assert.equal(cmd?.status, "failed");
  assert.equal(cmd?.ackMessage, "ota screen data file missing on server");
});

test("ota command: file deleted before the poll -> failed, nothing sent", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  repo.otaFiles.delete(OTA_PKG.id);

  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
  const cmd = await repo.findById(created.id);
  assert.equal(cmd?.status, "failed");
  assert.equal(cmd?.ackMessage, "ota file missing on server");
});

test("invalid module/power are rejected", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  await assert.rejects(
    () => service.create({ installationId: "PSVG-RNDTEST5", module: 9, power: "off" }),
    (err: unknown) =>
      err instanceof CommandError && err.code === "INVALID_MODULE" && err.httpStatus === 400,
  );
  await assert.rejects(
    () => service.create({ installationId: "PSVG-RNDTEST5", module: 1, power: "toggle" }),
    (err: unknown) =>
      err instanceof CommandError && err.code === "INVALID_POWER" && err.httpStatus === 400,
  );
});

test("refreshHarmonics: module 0 only, refused for a known non-200A device", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const rejects = (input: Parameters<typeof service.create>[0], code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code && err.httpStatus === 400,
    );

  await rejects({ installationId: "PSVG-RNDTEST5", module: 1, power: "refreshHarmonics" }, "INVALID_MODULE");

  repo.moduleTypes.set("PSVG-RNDTEST5", "v5");
  await rejects({ installationId: "PSVG-RNDTEST5", module: 0, power: "refreshHarmonics" }, "NOT_SUPPORTED");

  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  const cmd = await service.create({ installationId: "PSVG-RNDTEST5", module: 0, power: "refreshHarmonics" });
  assert.equal(cmd.power, "refreshHarmonics");
  assert.equal(cmd.fields, null);

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.id, cmd.id);
  assert.equal(polled.power, "refreshHarmonics");
});

test("refreshHarmonicSettings: module 0 only, refused for a known non-200A device, no fields", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const rejects = (input: Parameters<typeof service.create>[0], code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code && err.httpStatus === 400,
    );

  await rejects({ installationId: "PSVG-RNDTEST5", module: 2, power: "refreshHarmonicSettings" }, "INVALID_MODULE");

  repo.moduleTypes.set("PSVG-RNDTEST5", "v1v2");
  await rejects({ installationId: "PSVG-RNDTEST5", module: 0, power: "refreshHarmonicSettings" }, "NOT_SUPPORTED");

  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "refreshHarmonicSettings",
    fields: { ignored: 1 },
  });
  assert.equal(cmd.power, "refreshHarmonicSettings");
  assert.equal(cmd.fields, null);

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.power, "refreshHarmonicSettings");
  assert.equal(polled.fields, undefined);
});

test("setHarmonic: 200A only, target module, checked fields go out in the poll", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const rejects = (input: Parameters<typeof service.create>[0], code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code && err.httpStatus === 400,
    );

  await rejects({ installationId: "PSVG-RNDTEST5", module: 1, power: "setHarmonic", password: "6158" }, "INVALID_FIELDS");
  await rejects(
    { installationId: "PSVG-RNDTEST5", module: 1, power: "setHarmonic", password: "6158", fields: { amp1: 2 } },
    "INVALID_FIELDS",
  );
  await rejects(
    { installationId: "PSVG-RNDTEST5", module: 6, power: "setHarmonic", password: "6158", fields: { amp1: 0.5 } },
    "INVALID_MODULE",
  );

  repo.moduleTypes.set("PSVG-RNDTEST5", "v5");
  await rejects(
    { installationId: "PSVG-RNDTEST5", module: 1, power: "setHarmonic", password: "6158", fields: { amp1: 0.5 } },
    "NOT_SUPPORTED",
  );

  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 1,
    power: "setHarmonic", password: "6158",
    fields: { en2: true, amp3: 0.123456, deg4: -12.5 },
  });
  assert.equal(cmd.power, "setHarmonic");
  assert.equal(cmd.module, 1);
  assert.deepEqual(cmd.fields, { en2: 1, amp3: 0.12, deg4: -12.5 });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.power, "setHarmonic");
  assert.equal(polled.module, 1);
  assert.deepEqual(polled.fields, { en2: 1, amp3: 0.12, deg4: -12.5 });
});

test("setHarmonic: reset goes alone", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  await assert.rejects(
    () =>
      service.create({
        installationId: "PSVG-RNDTEST5",
        module: 0,
        power: "setHarmonic", password: "6158",
        fields: { reset: 1, ord1: 3 },
      }),
    (err: unknown) => err instanceof CommandError && err.code === "INVALID_FIELDS",
  );
  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setHarmonic", password: "6158",
    fields: { reset: 1 },
  });
  assert.deepEqual(cmd.fields, { reset: 1 });
});

test("setHarmonic: refused without the right password, nothing is stored", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60, harmonicPassword: "6158" });
  const badPassword = (password: string | null | undefined, fields: Record<string, number>) =>
    assert.rejects(
      () => service.create({ installationId: "PSVG-RNDTEST5", module: 1, power: "setHarmonic", fields, password }),
      (err: unknown) => err instanceof CommandError && err.code === "INVALID_PASSWORD" && err.httpStatus === 403,
    );
  await badPassword(undefined, { amp1: 0.5 });
  await badPassword(null, { amp1: 0.5 });
  await badPassword("", { amp1: 0.5 });
  await badPassword("1234", { amp1: 0.5 });
  await badPassword("61580", { reset: 1 });
  assert.equal(repo.commands.length, 0);

  // 읽기(불러오기)는 비밀번호가 필요 없다
  const load = await service.create({ installationId: "PSVG-RNDTEST5", module: 0, power: "refreshHarmonicSettings" });
  assert.equal(load.power, "refreshHarmonicSettings");

  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 1,
    power: "setHarmonic",
    fields: { amp1: 0.5 },
    password: "6158",
  });
  assert.deepEqual(cmd.fields, { amp1: 0.5 });
  assert.equal(JSON.stringify(cmd).includes("6158"), false);
});

test("harmonic settings commands are refused during a firmware update, other commands are not", async () => {
  const repo = new InMemoryRepo() as InMemoryRepo & {
    otaBusy: boolean;
    getOtaBusy(installationId: string, now: Date): Promise<{ busy: false } | { busy: true; state: string; since: Date }>;
  };
  repo.otaBusy = true;
  repo.getOtaBusy = async () =>
    repo.otaBusy ? { busy: true, state: "downloading", since: new Date() } : { busy: false };
  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const otaRejects = (input: Parameters<typeof service.create>[0]) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === "OTA_IN_PROGRESS" && err.httpStatus === 409,
    );

  await otaRejects({ installationId: "PSVG-RNDTEST5", module: 0, power: "refreshHarmonicSettings" });
  await otaRejects({ installationId: "PSVG-RNDTEST5", module: 2, power: "setHarmonic", password: "6158", fields: { amp1: 0.5 } });
  await otaRejects({ installationId: "PSVG-RNDTEST5", module: 2, power: "setHarmonic", password: "6158", fields: { reset: 1 } });
  // 고조파 설정만 막는다
  const other = await service.create({ installationId: "PSVG-RNDTEST5", module: 3, power: "refresh" });
  assert.equal(other.power, "refresh");

  repo.otaBusy = false;
  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 2,
    power: "setHarmonic", password: "6158",
    fields: { amp1: 0.5 },
  });
  assert.equal(cmd.power, "setHarmonic");
});

test("refreshHarmonics: unknown device type is let through (the HMI answers)", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const cmd = await service.create({ installationId: "PSVG-RNDTEST5", module: 0, power: "refreshHarmonics" });
  assert.equal(cmd.power, "refreshHarmonics");
});

test("setLte: module 0 only, postPeriodMin 10/30/60, fields go out in the poll", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const rejects = (input: Parameters<typeof service.create>[0], code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code && err.httpStatus === 400,
    );

  await rejects(
    { installationId: "PSVG-RNDTEST5", module: 1, power: "setLte", fields: { postPeriodMin: 10 } },
    "INVALID_MODULE",
  );
  await rejects(
    { installationId: "PSVG-RNDTEST5", module: 0, power: "setLte", fields: { postPeriodMin: 20 } },
    "INVALID_FIELDS",
  );
  await rejects({ installationId: "PSVG-RNDTEST5", module: 0, power: "setLte" }, "INVALID_FIELDS");

  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setLte",
    fields: { postPeriodMin: 60, extra: 1 },
  });
  assert.equal(cmd.power, "setLte");
  assert.deepEqual(cmd.fields, { postPeriodMin: 60 });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.id, cmd.id);
  assert.equal(polled.power, "setLte");
  assert.deepEqual(polled.fields, { postPeriodMin: 60 });
});

test("setPassword: module 0 only, 4 digits, sent to the HMI once and never shown back", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const rejects = (input: Parameters<typeof service.create>[0], code: string) =>
    assert.rejects(
      () => service.create(input),
      (err: unknown) => err instanceof CommandError && err.code === code && err.httpStatus === 400,
    );

  await rejects(
    { installationId: "PSVG-RNDTEST5", module: 1, power: "setPassword", fields: { password: "1234" } },
    "INVALID_MODULE",
  );
  for (const bad of ["123", "12345", "12a4", " 1234", 1234, null]) {
    await rejects(
      { installationId: "PSVG-RNDTEST5", module: 0, power: "setPassword", fields: { password: bad } },
      "INVALID_FIELDS",
    );
  }
  await rejects({ installationId: "PSVG-RNDTEST5", module: 0, power: "setPassword" }, "INVALID_FIELDS");

  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setPassword",
    fields: { password: "0420", extra: 1 },
  });
  assert.equal(cmd.power, "setPassword");
  assert.equal(cmd.fields, null, "create answer must not carry the password");
  assert.equal((await service.history({ installationId: "PSVG-RNDTEST5" }))[0].fields, null);

  // Only the HMI gets it, leading zero kept, extra keys dropped
  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.id, cmd.id);
  assert.equal(polled.power, "setPassword");
  assert.deepEqual(polled.fields, { password: "0420" });
  // ...and the server forgets it once the HMI took it
  assert.equal(repo.commands[0].fields, null);

  const acked = await service.ack({ id: cmd.id, ok: true, message: "setPassword applied" });
  assert.equal(acked.status, "acked");
  assert.equal(acked.fields, null);
});

test("history by power: a reloaded screen finds its last setPassword among other commands", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const pw = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setPassword",
    fields: { password: "1357" },
  });
  await service.create({ installationId: "PSVG-RNDTEST5", module: 1, power: "refresh" });

  const rows = await service.history({ installationId: "PSVG-RNDTEST5", power: "setPassword", limit: 1 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, pw.id);
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[0].fields, null, "history never shows the password");

  await assert.rejects(
    () => service.history({ installationId: "PSVG-RNDTEST5", power: "nope" }),
    (err: unknown) => err instanceof CommandError && err.code === "INVALID_POWER",
  );
});

test("setPassword: password is wiped when the command expires or is cancelled", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setPassword",
    fields: { password: "1111" },
    expiresAt: new Date(Date.now() - 1000),
  });
  assert.deepEqual(repo.commands[0].fields, { password: "1111" });
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
  assert.equal(repo.commands[0].status, "expired");
  assert.equal(repo.commands[0].fields, null);

  const cmd = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setPassword",
    fields: { password: "2222" },
  });
  const cancelled = await service.cancel({ id: cmd.id, by: "admin" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.fields, null);
  assert.equal(repo.commands[1].fields, null);
});

test("hasPending is true only until the HMI polls an unexpired command", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  assert.equal(await service.hasPending("PSVG-RNDTEST5"), false);

  await service.create({ installationId: "PSVG-RNDTEST5", module: 0, power: "refresh" });
  assert.equal(await service.hasPending("PSVG-RNDTEST5"), true);

  await service.poll("PSVG-RNDTEST5");
  assert.equal(await service.hasPending("PSVG-RNDTEST5"), false);

  await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 1,
    power: "refresh",
    expiresAt: new Date(Date.now() - 1000),
  });
  assert.equal(await service.hasPending("PSVG-RNDTEST5"), false);
});

test("no pending command returns sentinel payload", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });
  const none = await service.poll("PSVG-RNDTEST5");
  assert.deepEqual(none, NO_COMMAND);
});

test("duplicate ack is idempotent", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 3,
    power: "on",
  });
  await service.poll("PSVG-RNDTEST5");
  const first = await service.ack({ id: created.id, ok: true, message: "queued" });
  assert.equal(first.idempotent, false);
  const second = await service.ack({ id: created.id, ok: true, message: "queued" });
  assert.equal(second.idempotent, true);
  assert.equal(second.status, "acked");
});

test("setBasic create -> poll includes fields", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: { ectrs: 1200, pcs: 55.5, reactiveSwitch: 1 },
  });
  assert.equal(created.power, "setBasic");

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.id, created.id);
  assert.equal(polled.power, "setBasic");
  assert.deepEqual(polled.fields, {
    ectrs: 1200,
    pcs: 55.5,
    reactiveSwitch: 1,
  });
});

test("setBasic filters to v3v4 allowed keys and renames tc→tpf", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v3v4");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: {
      reactiveSwitch: 1,
      k0: 100,
      tc: 0.98,
      ectrs: 1200, // 200A 외부 CT비 (허용)
      thdup: 5, // 200A THDuP 값 (허용)
      pcs: 55.5, // 150A 전용: not allowed
      ictrs: 100, // 150A 전용: not allowed
    },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(polled.id, created.id);
  // poll()은 NO_COMMAND(fields 없음) | 명령 payload 유니온을 반환한다.
  // "fields" in 으로 좁혀야 아래에서 polled.fields 에 접근할 수 있다.
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, {
    reactiveSwitch: 1,
    k0: 100,
    tpf: 0.98,
    ectrs: 1200,
    thdup: 5,
  });
});

test("setBasic drops moduleCapacity (settings snapshot only)", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v1v2");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: { ectrs: 1200, moduleCapacity: 50 },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, { ectrs: 1200 });
  assert.equal(created.power, "setBasic");
});

test("setBasic filters to v5 keys, stores enum strings, and leaves wiring 0/1 alone", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v5");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: {
      tpf: 0.98,
      compMode: 3,
      startupMethod: "auto",
      wiring: 0,
      ictrs: 100, // v1v2-only
      reactiveSwitch: 1, // not on v5
      k0: 10, // v3v4-only
    },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(created.power, "setBasic");
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, {
    tpf: 0.98,
    compMode: "Harm+Reactive",
    startupMethod: "Auto",
    wiring: 0,
  });
});

test("setBasic v5 accepts HMI string enums as-is", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v5");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: {
      compMode: "Harm+Reactive",
      harmonicMode: "Selective",
      phaseAdaption: "On",
      wiring: "3P4L",
      priorityMode: "Harm",
    },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, {
    compMode: "Harm+Reactive",
    harmonicMode: "Selective",
    phaseAdaption: "On",
    wiring: "3P4L",
    priorityMode: "Harm",
  });
});

test("setBasic v1v2 rejects v5-only keys", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v1v2");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: {
      ectrs: 1000,
      pcs: 55.5,
      compMode: "Harmonic",
      wiring: "3P4L",
    },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(created.power, "setBasic");
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, {
    ectrs: 1000,
    pcs: 55.5,
  });
});

test("setBasic v5-only keys succeed even if stored moduleType is stale v1v2", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v1v2");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    moduleType: "v5",
    fields: {
      startupMethod: "Manual",
      harmonicMode: "Selective",
      reactiveRatio: 100,
      wiring: "3P4L",
    },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.equal(created.power, "setBasic");
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, {
    startupMethod: "Manual",
    harmonicMode: "Selective",
    reactiveRatio: 100,
    wiring: "3P4L",
  });
});

test("setBasic infers v5 when only v5-only keys are sent against stale v1v2", async () => {
  const repo = new InMemoryRepo();
  repo.moduleTypes.set("PSVG-RNDTEST5", "v1v2");
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 60 });

  await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "setBasic",
    fields: { startupMethod: "Auto", priorityMode: "Harm" },
  });

  const polled = await service.poll("PSVG-RNDTEST5");
  assert.ok("fields" in polled);
  assert.deepEqual(polled.fields, {
    startupMethod: "Auto",
    priorityMode: "Harm",
  });
});

// The poll answer can be lost on the LTE link after the server marked the command
// sent (field 2026-11-13: sent, then no ACK and no report for 15 minutes).
test("ota command: handed out again when the HMI never answered", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, {
    maxModules: 6,
    ttlSeconds: 900,
    otaAckTimeoutSeconds: 180,
    otaMaxRedeliveries: 2,
  });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  const cmd = repo.commands[0];

  assert.equal((await service.poll("PSVG-RNDTEST5")).id, created.id);
  // within the ACK timeout: not again
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);

  // no answer for 3 minutes: the telemetry ACK keeps the HMI polling, the poll hands it out again
  cmd.sentAt = new Date(Date.now() - 181_000);
  assert.equal(await service.hasPending("PSVG-RNDTEST5"), true);
  assert.equal((await service.poll("PSVG-RNDTEST5")).id, created.id);
  assert.equal(cmd.retryCount, 1);

  cmd.sentAt = new Date(Date.now() - 181_000);
  assert.equal((await service.poll("PSVG-RNDTEST5")).id, created.id);
  assert.equal(cmd.retryCount, 2);

  // limit reached: stays sent until the TTL expires it
  cmd.sentAt = new Date(Date.now() - 181_000);
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
  assert.equal(cmd.status, "sent");
});

test("ota command: a status report closes it even without an ACK", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 900, otaAckTimeoutSeconds: 180 });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  await service.poll("PSVG-RNDTEST5");

  assert.equal(await service.noteOtaReport(created.id, "downloading"), true);
  const cmd = repo.commands[0];
  assert.equal(cmd.status, "acked");
  assert.equal(cmd.ackMessage, "ota status downloading");

  cmd.sentAt = new Date(Date.now() - 181_000);
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
  // a later report or the late ACK changes nothing
  assert.equal(await service.noteOtaReport(created.id, "failed"), false);
  assert.equal(await service.noteOtaReport("", "failed"), false);
});

test("cancel: a pending ota command is never handed out and frees the slot", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 900 });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });

  const cancelled = await service.cancel({ id: created.id, by: "JL" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.ackMessage, "cancelled by JL");
  assert.equal(cancelled.wasSent, false);
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
  assert.equal(await service.hasPending("PSVG-RNDTEST5"), false);

  // a new command can be sent right away
  const again = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  assert.equal(again.status, "pending");
});

test("cancel: a sent ota command is not handed out again; a finished one is refused", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 900, otaAckTimeoutSeconds: 180 });
  const created = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  await service.poll("PSVG-RNDTEST5");

  const cancelled = await service.cancel({ id: created.id });
  assert.equal(cancelled.wasSent, true);
  assert.equal(cancelled.ackMessage, "cancelled by admin");
  repo.commands[0].sentAt = new Date(Date.now() - 181_000);
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);

  await assert.rejects(
    () => service.cancel({ id: created.id }),
    (e: unknown) => e instanceof CommandError && e.httpStatus === 409 && e.code === "COMMAND_NOT_ACTIVE",
  );
  await assert.rejects(
    () => service.cancel({ id: "nope" }),
    (e: unknown) => e instanceof CommandError && e.httpStatus === 404,
  );
});

test("otaCommands: newest first with version, screen flag and redelivery limit", async () => {
  const repo = new InMemoryRepo();
  repo.otaFiles.set(OTA_PKG.id, OTA_PKG);
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 900, otaMaxRedeliveries: 3 });
  const first = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });
  await service.cancel({ id: first.id, by: "JL" });
  await service.create({ installationId: "PSVG-RNDTEST5", module: 1, power: "off" });
  repo.commands[0].createdAt = new Date(Date.now() - 60_000);
  const second = await service.create({
    installationId: "PSVG-RNDTEST5",
    module: 0,
    power: "ota",
    fields: { fileId: OTA_PKG.id },
  });

  const list = await service.otaCommands("PSVG-RNDTEST5");
  assert.deepEqual(
    list.map((c) => [c.id, c.status]),
    [
      [second.id, "pending"],
      [first.id, "cancelled"],
    ],
    "ota commands only, newest first",
  );
  assert.equal(list[0].version, OTA_PKG.version);
  assert.equal(list[0].withScreen, false);
  assert.equal(list[0].maxRedeliveries, 3);
  assert.deepEqual(await service.otaCommands(""), []);
});

test("non-ota command: never handed out again", async () => {
  const repo = new InMemoryRepo();
  const service = createCommandService(repo, { maxModules: 6, ttlSeconds: 900, otaAckTimeoutSeconds: 180 });
  await service.create({ installationId: "PSVG-RNDTEST5", module: 1, power: "off" });
  await service.poll("PSVG-RNDTEST5");
  repo.commands[0].sentAt = new Date(Date.now() - 181_000);
  assert.deepEqual(await service.poll("PSVG-RNDTEST5"), NO_COMMAND);
});
