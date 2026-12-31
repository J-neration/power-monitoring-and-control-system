import { prisma } from "../lib/prisma.js";
import {
  buildAdminAlertMail,
  isAlertMailExcludedInstallation,
  isAlertMailExcludedSite,
  type AlertLine,
} from "../lib/moduleAlerts.js";
import { changeText, settingsAlarmLine } from "../lib/settingsEvents.js";
import type { SettingChange } from "../lib/settingsChangeDiff.js";
import { displayNamesFor } from "../modules/auth/auth.service.js";
import { isDevAlertSite, sendAlertMail } from "./alertMailer.js";
import { NOT_INSPECTION_SITE } from "./alarmService.js";
import { pushMode, pushService } from "./pushService.js";

export type AdminAlertResult = "sent" | "empty" | "skipped-site" | "skipped-dev" | "skipped-config";

/** 푸시 실패는 메일을 막지 않는다 */
const pushQuietly = async (send: () => Promise<number>): Promise<number> => {
  try {
    return await send();
  } catch (err) {
    console.warn("admin push failed", err);
    return 0;
  }
};

const placeOf = (inst: { label: string; site: { name: string } } | null, installationId: string) =>
  [inst?.site.name.trim(), inst?.label].filter(Boolean).join(" · ") || installationId;

/**
 * 관리자 알림: 메일(운영, SMTP 설정 시) + 관리자 폰 푸시(운영, pushService).
 * push: false 면 메일만 (설정 변경 메일은 mailSettingsAlarm, 푸시는 notifySettingsChanges 가 따로 보낸다).
 */
export const notifyAdminAlerts = async (params: {
  installationId: string;
  lines: AlertLine[];
  at?: Date;
  push?: boolean;
}): Promise<AdminAlertResult> => {
  if (params.lines.length === 0) return "empty";
  const mailOn = !isDevAlertSite();
  const pushOn = params.push !== false && pushMode() !== "off";
  if (!mailOn && !pushOn) return "skipped-dev";

  const inst = await prisma.installation.findUnique({
    where: { id: params.installationId },
    select: { label: true, site: { select: { id: true, name: true, region: true } } },
  });
  if (isAlertMailExcludedSite(inst?.site.id) || isAlertMailExcludedInstallation(params.installationId)) {
    return "skipped-site";
  }

  const pushed = pushOn
    ? await pushQuietly(() =>
        pushService.sendToAdmins("alarms", {
          title: placeOf(inst, params.installationId),
          body:
            params.lines.length === 1
              ? (params.lines[0]?.summary ?? "상태 변경")
              : params.lines.map((l) => l.summary).join(" · "),
          data: { installationId: params.installationId },
        }),
      )
    : 0;

  if (!mailOn) return "skipped-dev";
  const mail = buildAdminAlertMail({
    siteName: inst?.site.name ?? "",
    installationLabel: inst?.label ?? "",
    installationId: params.installationId,
    region: inst?.site.region ?? "",
    at: params.at ?? new Date(),
    lines: params.lines,
  });
  if (await sendAlertMail(mail)) return "sent";
  // 메일 설정이 없어도 푸시가 갔으면 보낸 것으로 본다 (통신 끊김 점검이 같은 알림을 되풀이하지 않게)
  return pushed > 0 ? "sent" : "skipped-config";
};

/**
 * 설정 변경 알람 메일 (푸시는 notifySettingsChanges 가 따로 보낸다).
 * 경로별 한 줄, 관제 명령이면 누가 바꿨는지 붙인다.
 */
export const mailSettingsAlarm = async (params: {
  installationId: string;
  groups: Array<{ source: string; actor?: string | null; changes: SettingChange[] }>;
}): Promise<AdminAlertResult> => {
  if (params.groups.length === 0) return "empty";
  const names = await displayNamesFor(params.groups.flatMap((g) => (g.actor ? [g.actor] : [])));
  const lines = params.groups.map((g) => settingsAlarmLine(g, names));
  return notifyAdminAlerts({ installationId: params.installationId, lines, push: false });
};

/** 경로 이름 (짧게, 푸시용) */
const SOURCE_SHORT: Record<string, string> = {
  screen: "HMI 화면",
  module: "HMI 외부",
  boot: "HMI 외부(재시작 뒤 확인)",
  remote: "관제",
  algo: "HMI 알고리즘",
  outside: "HMI 외부",
};

/**
 * 설정 변경 이력이 새로 생겼을 때 관리자 폰으로 푸시 (모든 경로: HMI 화면·외부·관제 명령 …).
 * 장비 하나당 한 건으로 묶는다. 출고검사·Unknown 현장은 보내지 않는다.
 */
export const notifySettingsChanges = async (params: {
  installationId: string;
  groups: Array<{ source: string; actor?: string | null; changes: SettingChange[] }>;
}): Promise<number> => {
  const changes = params.groups.flatMap((g) => g.changes);
  if (changes.length === 0 || pushMode() === "off") return 0;
  if (isAlertMailExcludedInstallation(params.installationId)) return 0;

  const inst = await prisma.installation.findFirst({
    where: { id: params.installationId, ...NOT_INSPECTION_SITE },
    select: { label: true, site: { select: { id: true, name: true } } },
  });
  if (!inst || isAlertMailExcludedSite(inst.site.id)) return 0;

  const who = [
    ...new Set(
      params.groups.map((g) => {
        const src = SOURCE_SHORT[g.source] ?? g.source;
        return g.actor ? `${src} · ${g.actor}` : src;
      }),
    ),
  ].join(", ");
  const shown = changes.slice(0, 2).map(changeText).join(", ");
  const more = changes.length > 2 ? ` 외 ${changes.length - 2}건` : "";

  return pushQuietly(() =>
    pushService.sendToAdmins("settings", {
      title: `설정 변경 ${changes.length}건 · ${placeOf(inst, params.installationId)}`,
      body: `${shown}${more} (${who})`,
      data: { installationId: params.installationId, tab: "settings" },
    }),
  );
};
