/**
 * HMI 설정 변경 이벤트 저장 (POST /receiver/settings-events) 과 텔레메트리 setSeq 처리.
 * 규칙은 lib/settingsEvents.ts.
 */
import { type Prisma } from "../../prisma/generated/client/client.js";
import { prisma } from "../lib/prisma.js";
import type { SettingChange } from "../lib/settingsChangeDiff.js";
import {
  ALARM_SOURCES,
  applyEvents,
  groupEvents,
  planEventSeq,
  planTelemetrySeq,
  type SettingsEvent,
} from "../lib/settingsEvents.js";
import { NOT_INSPECTION_SITE } from "./alarmService.js";
import { getInstallationIdByIccid } from "./deviceService.js";
import {
  migrateStoredBasic,
  normalizeHarmonicRows,
  readStoredLte,
  SettingsError,
  type BasicSettingRow,
} from "./settingsService.js";

/** 설정 변경 알람 종류 (Alarm.kind). 순간 사건이라 발생과 동시에 해제된 상태로 넣고 확인만 기다린다. */
export const SETTINGS_ALARM_KIND = "settings";

/** 알람·메일에 쓰는 경로 이름 */
export const SOURCE_TEXT: Record<string, string> = {
  screen: "HMI 화면에서 변경",
  module: "HMI 외부 변경 (모듈 자체 또는 다른 장비로 직접 변경)",
  boot: "HMI 외부 변경 (HMI가 꺼져 있던 동안, 켜진 뒤 확인)",
  remote: "관제 명령",
  algo: "HMI 알고리즘",
};

export type ReceivedEvents = {
  installationId: string;
  lastSeq: number;
  /** 새로 남긴 이력 줄 수 */
  logged: number;
  /** 알람을 올렸으면 메일에 쓸 묶음 */
  alarmed: Array<{ source: string; changes: SettingChange[] }>;
  /** 새로 남긴 값 변경 전부 (관리자 푸시용, 경로·누가 포함) */
  changed: Array<{ source: string; actor: string | null; changes: SettingChange[] }>;
};

const toChange = (e: SettingsEvent): SettingChange => ({
  group: e.group,
  mod: e.mod,
  key: e.key,
  from: e.from,
  to: e.to,
});

export const settingsEventService = {
  async receive(input: { iccid: string; events: SettingsEvent[] }): Promise<ReceivedEvents> {
    const installationId = await getInstallationIdByIccid(input.iccid);
    if (!installationId) {
      throw new SettingsError(404, "UNKNOWN_ICCID", "iccid is not registered");
    }
    const receivedAt = new Date();

    return prisma.$transaction(async (tx) => {
      const inst = await tx.installation.findUniqueOrThrow({
        where: { id: installationId },
        select: { settingsEventSeq: true },
      });
      const plan = planEventSeq(inst.settingsEventSeq, input.events);

      const logs: Prisma.SettingsChangeLogCreateManyInput[] = [];
      if (plan.missed) {
        logs.push({
          installationId,
          detectedAt: receivedAt,
          source: "missed",
          changes: [],
          note: `HMI 설정 변경 기록 ${plan.missed.from}~${plan.missed.to}번을 받지 못했습니다 (HMI가 보내기 전에 꺼졌거나 통신 실패).`,
        });
      }

      const groups = groupEvents(plan.fresh);
      const commandIds = groups.flatMap((g) => (g.commandId ? [g.commandId] : []));
      const commands = commandIds.length
        ? await tx.deviceCommand.findMany({
            where: { id: { in: commandIds }, installationId },
            select: { id: true, requestedBy: true },
          })
        : [];
      const actorOf = new Map(commands.map((c) => [c.id, c.requestedBy]));
      const changed: ReceivedEvents["changed"] = [];
      for (const g of groups) {
        changed.push({
          source: g.source,
          actor: g.commandId ? (actorOf.get(g.commandId) ?? null) : null,
          changes: g.events.map(toChange),
        });
        logs.push({
          installationId,
          detectedAt: receivedAt,
          changedAt: new Date(receivedAt.getTime() - g.agoSec * 1000),
          source: g.source,
          actor: g.commandId ? (actorOf.get(g.commandId) ?? null) : null,
          commandId: g.commandId,
          changes: g.events.map(toChange) as unknown as Prisma.InputJsonValue,
        });
      }
      if (logs.length > 0) await tx.settingsChangeLog.createMany({ data: logs });

      // 웹 설정 화면이 다음 스냅샷을 기다리지 않게 저장된 값에도 반영한다
      const stored = plan.fresh.length
        ? await tx.installationDeviceSettings.findUnique({ where: { installationId } })
        : null;
      if (stored) {
        const { next, changed } = applyEvents(
          {
            moduleType: stored.moduleType,
            basic: migrateStoredBasic(
              Array.isArray(stored.basic) ? (stored.basic as BasicSettingRow[]) : [],
              stored.moduleType,
            ),
            lte: readStoredLte(stored.lte),
            harmonic: stored.harmonic == null ? null : normalizeHarmonicRows(stored.harmonic),
            hmiPassword: stored.hmiPassword,
          },
          plan.fresh.map(toChange),
        );
        if (changed.basic || changed.lte || changed.harmonic || changed.hmi) {
          await tx.installationDeviceSettings.update({
            where: { installationId },
            data: {
              ...(changed.basic ? { basic: next.basic as Prisma.InputJsonValue } : {}),
              ...(changed.lte && next.lte ? { lte: next.lte as Prisma.InputJsonValue } : {}),
              ...(changed.harmonic && next.harmonic
                ? { harmonic: next.harmonic as unknown as Prisma.InputJsonValue }
                : {}),
              ...(changed.hmi ? { hmiPassword: next.hmiPassword } : {}),
            },
          });
        }
      }

      if (plan.lastSeq !== inst.settingsEventSeq) {
        await tx.installation.update({
          where: { id: installationId },
          data: { settingsEventSeq: plan.lastSeq },
        });
      }

      // 관제가 하지 않은 변경은 알람 (출고검사 현장은 제외: 검사 중 설정을 계속 바꾼다)
      const alarmed = groups
        .filter((g) => ALARM_SOURCES.has(g.source))
        .map((g) => ({ source: g.source, changes: g.events.map(toChange) }));
      if (alarmed.length > 0) {
        const alarmable = await tx.installation.count({
          where: { id: installationId, ...NOT_INSPECTION_SITE },
        });
        if (alarmable > 0) {
          await tx.alarm.create({
            data: {
              installationId,
              kind: SETTINGS_ALARM_KIND,
              raisedAt: receivedAt,
              clearedAt: receivedAt,
            },
          });
        } else {
          alarmed.length = 0;
        }
      }

      return { installationId, lastSeq: plan.lastSeq, logged: logs.length, alarmed, changed };
    });
  },

  /**
   * 텔레메트리마다: setSeq 가 있으면 이벤트를 보내는 펌웨어, 없으면 옛 펌웨어(되돌린 경우 포함).
   * HMI 번호가 다시 시작됐으면 이력에 남긴다.
   */
  async noteTelemetrySeq(installationId: string, setSeq: number | null): Promise<void> {
    const inst = await prisma.installation.findUnique({
      where: { id: installationId },
      select: { settingsEventSeq: true },
    });
    if (!inst) return;
    if (setSeq === null) {
      if (inst.settingsEventSeq !== null) {
        await prisma.installation.update({
          where: { id: installationId },
          data: { settingsEventSeq: null },
        });
      }
      return;
    }
    const plan = planTelemetrySeq(inst.settingsEventSeq, setSeq);
    if (!plan) return;
    await prisma.$transaction([
      prisma.installation.update({
        where: { id: installationId },
        data: { settingsEventSeq: plan.next },
      }),
      ...(plan.reset
        ? [
            prisma.settingsChangeLog.create({
              data: {
                installationId,
                source: "seq_reset",
                changes: [],
                note: `HMI 설정 변경 기록 번호가 처음부터 다시 시작됐습니다 (이전 ${inst.settingsEventSeq}번 → 지금 ${setSeq}번). HMI 저장 메모리(EEPROM)가 초기화됐을 수 있습니다.`,
              },
            }),
          ]
        : []),
    ]);
  },
};
