/**
 * 앱 푸시 알림 (Expo 푸시 서비스 → Android FCM / iOS APNs).
 *
 * - 폰 등록: 앱이 로그인하면 PUT /push/token, 로그아웃하면 DELETE /push/token.
 * - 보내기: 관리자(ADMIN, 사용 중인 계정)의 폰에만. 폰마다 알람·설정 변경을 따로 끌 수 있다.
 * - 운영에서만 보낸다 (관리자 알림 메일과 같은 판단, alertMailer.isDevAlertSite).
 *   dev 에서 시험하려면 PUSH_ON_DEV=1 → 제목 앞에 [DEV]. PUSH_DISABLED=1 이면 어디서든 끈다.
 * - Expo 가 "DeviceNotRegistered"(앱 삭제·토큰 만료)라고 하면 그 토큰을 지운다.
 */
import { prisma } from "../lib/prisma.js";
import type { UserContext } from "../modules/auth/auth.types.js";
import { isDevAlertSite } from "./alertMailer.js";

export type PushKind = "alarms" | "settings";

export type PushMessage = {
  title: string;
  body: string;
  /** 앱이 알림을 눌렀을 때 쓰는 값 (예: installationId) */
  data?: Record<string, string>;
};

/** Expo 푸시 API 에 보내는 한 건 */
export type ExpoMessage = {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
  sound: "default";
  priority: "high";
  /** 앱이 만든 안드로이드 알림 채널 */
  channelId: string;
};

/** Expo 가 돌려주는 결과 (보낸 순서대로) */
export type ExpoTicket = {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
};

export type PushTransport = (messages: ExpoMessage[]) => Promise<ExpoTicket[]>;

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
/** Expo 는 한 번에 100건까지 받는다 */
const CHUNK = 100;
/** 앱(src/push.ts)이 만드는 안드로이드 알림 채널 */
export const PUSH_CHANNEL_ID = "alerts";

const on = (v: string | undefined) => ["1", "true", "yes", "on"].includes((v ?? "").trim().toLowerCase());

/** off: 보내지 않음 · prod: 운영 · dev: 시험 (제목에 [DEV]) */
export const pushMode = (env: NodeJS.ProcessEnv = process.env): "off" | "prod" | "dev" => {
  if (on(env.PUSH_DISABLED)) return "off";
  if (!isDevAlertSite(env)) return "prod";
  return on(env.PUSH_ON_DEV) ? "dev" : "off";
};

export const isExpoPushToken = (token: string) =>
  /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{8,}\]$/.test(token);

const expoTransport: PushTransport = async (messages) => {
  const accessToken = process.env.EXPO_ACCESS_TOKEN?.trim();
  const res = await fetch(EXPO_PUSH_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Expo push HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { data?: ExpoTicket[] };
  return Array.isArray(body.data) ? body.data : [];
};

let transport: PushTransport | null = null;

/** 시험에서 Expo 대신 쓸 전송 함수. null 이면 기본(Expo) */
export const setPushTransport = (next: PushTransport | null) => {
  transport = next;
};

export type PushPrefs = { alarms: boolean; settings: boolean };

export const pushService = {
  /** 이 폰을 로그인한 계정에 등록 (같은 폰에 다른 계정이 있었으면 옮긴다) */
  async register(
    ctx: UserContext,
    input: { token: string; platform: string } & Partial<PushPrefs>,
  ): Promise<PushPrefs> {
    const prefs = {
      ...(input.alarms !== undefined ? { alarms: input.alarms } : {}),
      ...(input.settings !== undefined ? { settings: input.settings } : {}),
    };
    const row = await prisma.pushToken.upsert({
      where: { token: input.token },
      create: { token: input.token, userId: ctx.userId, platform: input.platform, ...prefs },
      update: { userId: ctx.userId, platform: input.platform, ...prefs },
      select: { alarms: true, settings: true },
    });
    return row;
  },

  /** 내 폰이면 지운다 (로그아웃) */
  async unregister(ctx: UserContext, token: string): Promise<void> {
    await prisma.pushToken.deleteMany({ where: { token, userId: ctx.userId } });
  },

  /** 내 폰의 알림 설정 (등록 안 됐으면 null) */
  async get(ctx: UserContext, token: string): Promise<PushPrefs | null> {
    return prisma.pushToken.findFirst({
      where: { token, userId: ctx.userId },
      select: { alarms: true, settings: true },
    });
  },

  /**
   * 관리자 폰으로 보낸다. 보낸 건수를 돌려준다 (꺼져 있으면 0).
   * 실패는 호출자가 로그한다.
   */
  async sendToAdmins(kind: PushKind, message: PushMessage): Promise<number> {
    const mode = pushMode();
    if (mode === "off") return 0;
    // 시험 환경에서는 바깥으로 보내지 않는다 (setPushTransport 로 바꿨을 때만)
    if (!transport && process.env.NODE_ENV === "test") return 0;

    const rows = await prisma.pushToken.findMany({
      where: { [kind]: true, user: { role: "ADMIN", isActive: true } },
      select: { token: true },
    });
    if (rows.length === 0) return 0;

    const title = mode === "dev" ? `[DEV] ${message.title}` : message.title;
    const messages: ExpoMessage[] = rows.map((r) => ({
      to: r.token,
      title,
      body: message.body,
      data: { kind, ...(message.data ?? {}) },
      sound: "default",
      priority: "high",
      channelId: PUSH_CHANNEL_ID,
    }));

    const send = transport ?? expoTransport;
    let sent = 0;
    const dead: string[] = [];
    for (let i = 0; i < messages.length; i += CHUNK) {
      const chunk = messages.slice(i, i + CHUNK);
      const tickets = await send(chunk);
      tickets.forEach((t, j) => {
        if (t.status === "ok") sent++;
        else if (t.details?.error === "DeviceNotRegistered" && chunk[j]) dead.push(chunk[j].to);
      });
    }
    if (dead.length > 0) await prisma.pushToken.deleteMany({ where: { token: { in: dead } } });
    return sent;
  },
};
