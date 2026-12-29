import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, AppState, Pressable, StyleSheet, Text, View } from "react-native";
import {
  ApiError,
  cancelCommand,
  createCommand,
  deleteOtaFile,
  fetchOtaFiles,
  fetchOtaStatus,
  type OtaCommand,
  type OtaEvent,
  type OtaFile,
  type OtaStatus,
} from "./api";
import { Button, NoticeCard, Note, Panel } from "./controls";
import { formatKstMonthDayTime } from "./shared/lib/kstTime";
import type { DeviceWithInstallation } from "./shared/types/site";
import { colors } from "./theme";
import type { Notice } from "./useCommand";
import { useSignedIn } from "./useSession";

/**
 * 설정 탭 > 펌웨어 (웹 장비 상세의 펌웨어 탭 DeviceFirmwarePanel 과 같은 규칙).
 *
 * - 현재 버전 · 화면 데이터 번호 · OTA 상태
 * - 코드 패키지마다 이 장비에 보낼 수 있는지와 그 까닭, [보내기] (확인 창)
 * - 진행 단계: 서버 명령(대기·전달) → HMI 진행 보고(다운로드 … 새 버전 확인)
 * - 명령 이력 · 진행 이력 · 화면 데이터 패키지(재료)는 접어 둔다
 * 패키지 올리기는 웹(업로드 도구)에서 한다.
 */

const POLL_MS = 15_000;
const POLL_ACTIVE_MS = 5_000;
const COMMAND_TTL_MS = 15 * 60_000;
/** 진행 보고가 이보다 오래 없으면 멈춘 것으로 본다 */
const STALE_MS = 30 * 60_000;
/** 진행 단계에서 이보다 오래 다음 보고가 없으면 경고 */
const SLOW_MS = 10 * 60_000;

type Stage = "queued" | "backup" | "screen" | "downloading" | "verified" | "installing" | "confirming";

const STEPS: { key: Stage; label: string }[] = [
  { key: "queued", label: "명령 전달" },
  { key: "downloading", label: "다운로드" },
  { key: "verified", label: "검사·기록" },
  { key: "installing", label: "설치·재부팅" },
  { key: "confirming", label: "새 버전 확인" },
];
const SCREEN_STEPS: { key: Stage; label: string }[] = [
  { key: "queued", label: "명령 전달" },
  { key: "backup", label: "보관본" },
  { key: "screen", label: "새 화면" },
  { key: "downloading", label: "코드 다운로드" },
  { key: "verified", label: "검사·기록" },
  { key: "installing", label: "설치·재부팅" },
  { key: "confirming", label: "화면 교체·확인" },
];
const STAGE_HINT: Record<Stage, string> = {
  queued: "HMI가 다음 데이터 전송 때 명령을 받습니다(전송 주기에 따라 최대 10·30·60분).",
  backup:
    "되돌리기에 쓸 현재 화면 데이터(보관본)를 받는 중입니다(처음 한 번만, 약 6분). 받는 동안 화면은 정상이고, 외부 플래시에 기록할 때 약 10초 멈춥니다.",
  screen:
    "새 화면 데이터를 받아 검사하는 중입니다(약 6분). 받는 동안 화면은 정상이고, 외부 플래시에 기록할 때 약 10초 멈춥니다.",
  downloading: "LTE로 펌웨어를 받는 중입니다(약 2분).",
  verified: "서명 검사를 통과해 외부 플래시에 기록하는 중입니다.",
  installing: "HMI가 재부팅하며 새 펌웨어를 설치하는 중입니다. 약 15초 동안 화면과 제어가 멈춥니다.",
  confirming: "새 버전이 정상 동작하는지 확인하는 중입니다(약 1~5분). 문제가 있으면 이전 버전으로 자동 복구됩니다.",
};
const SCREEN_CONFIRM_HINT =
  "새 펌웨어가 화면 데이터를 바꾸고(약 2분, 화면에는 진행 막대만 보이며 제어와 통신은 계속됨) 정상 동작을 확인하는 중입니다(약 1~5분). 문제가 있으면 이전 버전과 이전 화면으로 자동 복구됩니다.";
const STAGE_NAME: Record<string, string> = { backup: "보관본", screen: "새 화면", code: "코드" };

/** HMI 진행/결과 보고 */
const STATE_LABEL: Record<string, string> = {
  downloading: "다운로드 중",
  verified: "검사 완료",
  installing: "설치 중(재부팅)",
  confirmed: "업데이트 완료",
  rolled_back: "이전 버전으로 복구",
  failed: "실패",
};
/** HMI 저장 상태 (텔레메트리 otaState) */
const RECORD_LABEL: Record<string, string> = {
  idle: "대기",
  installing: "설치 중",
  pending_confirm: "새 버전 확인 중",
  confirmed: "정상 동작",
  rollback: "복구 중",
  failed: "실패",
};
const ERROR_LABEL: Record<string, string> = {
  download: "다운로드 실패",
  interrupted: "다운로드 중 전원이 꺼지거나 재시작됨(다시 보내 주세요)",
  backup: "백업 생성 실패",
  slot: "외부 플래시 기록 실패",
  record: "상태 기록 실패",
  rollback: "새 버전이 정상 동작하지 않아 이전 버전으로 복구",
  no_backup: "복구할 백업이 없음",
  backup_failed: "복구한 버전도 확인되지 않음",
  signature: "서명 불일치",
  sha256: "파일 손상(SHA-256)",
  "image crc": "파일 손상(CRC)",
  product: "다른 제품용 펌웨어(거부)",
  asset: "화면 데이터 세대가 다름(거부)",
  size: "패키지 크기 이상(거부)",
  not_newer: "현재보다 높은 버전이 아님(거부)",
  install_pending: "이전 설치가 끝나지 않음(거부)",
  bad_command: "명령 형식 오류(거부)",
  busy: "다른 업데이트가 진행 중(거부)",
  "body crc": "파일 손상(CRC)",
  "raw sha256": "화면 데이터 손상(SHA-256)",
  inflate: "압축 해제 실패(파일 손상)",
  "block table": "패키지 형식 오류",
  layout: "패키지 형식 오류",
  "header crc": "패키지 헤더 손상",
  "header format": "패키지 헤더 형식 오류",
  magic: "패키지 종류가 다름",
  "product id": "다른 제품용 패키지(거부)",
  not_live: "보관본이 현재 화면 데이터와 다름",
  no_screen: "검증된 새 화면 데이터가 없어 코드를 받지 않음",
  asset_unsupported: "이 펌웨어는 화면 데이터 교체를 지원하지 않음(거부)",
  live_state: "지난 화면 교체가 아직 끝나지 않음(재부팅 뒤 다시 보내 주세요)",
  no_backup_url: "보관본 주소가 명령에 없음(거부)",
};
const FINAL_STATES = new Set(["confirmed", "rolled_back", "failed"]);
const ACTIVE_COMMAND = new Set(["pending", "sent"]);
const ENDED_COMMAND = new Set(["failed", "expired", "cancelled"]);
const COMMAND_LABEL: Record<string, string> = {
  pending: "대기",
  sent: "전달됨",
  acked: "수락",
  failed: "거부·실패",
  expired: "만료",
  cancelled: "취소",
};
const REJECT_TEXT: [string, string][] = [
  ["ota: ver must be newer", "현재보다 높은 버전이 아님(HMI가 거부)"],
  ["ota: product mismatch", "다른 제품용 펌웨어(HMI가 거부)"],
  ["ota: asset mismatch", "화면 데이터 번호가 맞지 않음(HMI가 거부)"],
  ["ota: screen data size", "화면 데이터 패키지 크기 이상(HMI가 거부)"],
  ["ota: size", "패키지 크기 이상(HMI가 거부)"],
  ["ota: install pending", "이전 설치가 끝나지 않음(HMI가 거부)"],
  ["ota: bad", "명령 형식 오류(HMI가 거부)"],
  ["ota: missing", "명령 형식 오류(HMI가 거부)"],
];

type Tone = "ok" | "screen" | "no" | "err";
const TONE_COLOR: Record<Tone, string> = {
  ok: "#34c759",
  screen: "#fbbf24",
  no: colors.textMuted,
  err: "#f87171",
};
const COMMAND_TONE: Record<string, Tone> = {
  pending: "screen",
  sent: "screen",
  acked: "ok",
  failed: "err",
  expired: "err",
  cancelled: "no",
};

const fmtTime = (iso: string) => formatKstMonthDayTime(iso) ?? iso;
const kb = (f: OtaFile) => `${Math.round(f.size / 1024).toLocaleString("ko-KR")} KB`;

function commandTtlMs(c: Pick<OtaCommand, "createdAt" | "expiresAt"> | null | undefined): number {
  if (!c?.expiresAt) return COMMAND_TTL_MS;
  const ms = Date.parse(c.expiresAt) - Date.parse(c.createdAt);
  return Number.isFinite(ms) && ms > 0 ? ms : COMMAND_TTL_MS;
}
const ttlMinText = (c: Pick<OtaCommand, "createdAt" | "expiresAt"> | null | undefined) =>
  `${Math.round(commandTtlMs(c) / 60_000)}분`;

/** "2.3.10" > "2.3.9" */
function versionNewer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}분 ${s % 60}초` : `${s}초`;
}

/** 올린 사람: 업로드 도구가 파일 이름 끝에 붙인 "_by-이름". 없으면 로그인 계정 */
function uploaderOf(f: OtaFile): string {
  const m = /_by-([A-Za-z0-9_-]{1,20})(?:\.[A-Za-z0-9]+)?$/.exec(f.name);
  return m?.[1] ?? f.uploadedBy ?? "—";
}

function errorText(e: Pick<OtaEvent, "error" | "stage">): string {
  if (!e.error) return "";
  const label = ERROR_LABEL[e.error] ?? e.error;
  return e.stage && e.stage !== "code" && STAGE_NAME[e.stage] ? `${STAGE_NAME[e.stage]}: ${label}` : label;
}

/** 명령이 지금 어떤 상태인지, 끝났으면 왜 끝났는지 */
function commandReason(c: OtaCommand): string {
  const msg = c.ackMessage ?? "";
  const redelivered =
    c.retryCount > 0 ? ` · 응답이 없어 다시 내려줌 ${c.retryCount}/${c.maxRedeliveries ?? 3}회` : "";
  switch (c.status) {
    case "pending":
      return `HMI가 가져가기를 기다리는 중(다음 데이터 전송 때)${redelivered}`;
    case "sent":
      return `HMI가 ${c.sentAt ? fmtTime(c.sentAt) : "?"}에 가져감, 응답을 기다리는 중${redelivered}`;
    case "acked": {
      if (msg === "ota download started") return "HMI가 받아 업데이트를 시작함";
      if (msg === "duplicate ignored") return "HMI가 이미 받은 명령(중복이라 무시)";
      const m = /^ota status (\w+)$/.exec(msg);
      if (m) return `HMI 진행 보고로 확인(${STATE_LABEL[m[1]] ?? m[1]})`;
      return msg || "HMI가 받음";
    }
    case "failed": {
      const r = REJECT_TEXT.find(([k]) => msg.startsWith(k));
      if (r) return r[1];
      if (msg === "ota file missing on server") return "서버에 코드 패키지가 없음(삭제됨)";
      if (msg === "ota screen data file missing on server") return "서버에 화면 데이터 패키지가 없음(삭제됨)";
      if (msg.startsWith("ota status failed")) return "HMI가 업데이트 실패를 보고함(진행 이력 참고)";
      return msg || "실패";
    }
    case "expired":
      return c.sentAt
        ? `HMI가 가져갔지만 응답이 없어 ${ttlMinText(c)} 뒤 만료됨`
        : `${ttlMinText(c)} 안에 HMI가 가져가지 않아 만료됨(HMI 통신·LTE 확인)`;
    case "cancelled": {
      const who = /^cancelled by (.+)$/.exec(msg)?.[1];
      return `${who ? `${who}이(가) ` : ""}취소함${c.sentAt ? " (HMI가 이미 가져간 뒤)" : ""}`;
    }
    default:
      return msg;
  }
}

type Sent = { commandId: string | null; version: string; at: number; withScreen: boolean };

export default function FirmwareSettings({ device }: { device: DeviceWithInstallation }) {
  const { token, expire } = useSignedIn();
  const installationId = device.installationId;
  const [status, setStatus] = useState<OtaStatus | null>(null);
  const [files, setFiles] = useState<OtaFile[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [open, setOpen] = useState<{ commands: boolean; events: boolean; materials: boolean }>({
    commands: false,
    events: false,
    materials: false,
  });

  const onError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) expire();
    },
    [expire],
  );

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await fetchOtaStatus(token, installationId));
      setNow(Date.now());
    } catch (err) {
      onError(err);
    }
  }, [token, installationId, onError]);

  const loadFiles = useCallback(async () => {
    try {
      setFiles(await fetchOtaFiles(token));
    } catch (err) {
      onError(err);
    }
  }, [token, onError]);

  const current = status?.device?.fwVersion ?? device.fwVersion ?? null;
  const capable = (status?.device?.otaCapable ?? device.otaCapable) === true;
  const recordState = status?.device?.otaState ?? device.otaState ?? null;
  /** 화면 데이터 번호. 이를 보내지 않는 OTA 펌웨어(2.4.0)는 1번이다 */
  const reportedAsset = status?.device?.assetVersion ?? device.assetVersion ?? null;
  const assetNo = reportedAsset ?? (capable ? 1 : null);
  const assetRemote = (status?.device?.assetOta ?? device.assetOta) === true;
  const events = useMemo(() => status?.events ?? [], [status]);
  const commands = useMemo(() => status?.commands ?? [], [status]);
  const latest = events[0];
  const latestAt = latest ? Date.parse(latest.createdAt) : 0;

  // ── 진행 단계 (웹과 같은 판단) ──
  const installedByFw =
    latest?.state === "installing" &&
    !!latest.target &&
    current === latest.target &&
    recordState !== "pending_confirm" &&
    recordState !== "rollback";
  const inProgress = latest ? !FINAL_STATES.has(latest.state) && !installedByFw && now - latestAt < STALE_MS : false;
  const activeCmd = commands.find((c) => ACTIVE_COMMAND.has(c.status)) ?? null;
  const activeCmdHasEvent = activeCmd ? events.some((e) => e.commandId === activeCmd.id) : false;
  const sentCmd = sent?.commandId ? (commands.find((c) => c.id === sent.commandId) ?? null) : null;
  const sentEnded = sentCmd !== null && ENDED_COMMAND.has(sentCmd.status);
  const sentHasEvent = sent
    ? events.some((e) => (sent.commandId ? e.commandId === sent.commandId : Date.parse(e.createdAt) >= sent.at))
    : false;
  const queuedBySent =
    sent !== null && !sentHasEvent && !sentEnded && now - sent.at < commandTtlMs(sentCmd) + SLOW_MS;
  const queuedByServer = activeCmd !== null && !activeCmdHasEvent;
  const queued = queuedByServer || queuedBySent;
  const queuedCmd = queuedByServer ? activeCmd : sentCmd;
  const withScreen =
    (queued && (queuedByServer ? activeCmd?.withScreen === true : sent?.withScreen === true)) ||
    (!!latest &&
      events.some(
        (e) => e.commandId && e.commandId === latest.commandId && (e.stage === "backup" || e.stage === "screen"),
      ));
  const stage: Stage | null = queued
    ? "queued"
    : inProgress && latest
      ? latest.stage === "backup"
        ? "backup"
        : latest.stage === "screen"
          ? "screen"
          : latest.state === "downloading"
            ? "downloading"
            : latest.state === "verified"
              ? "verified"
              : recordState === "pending_confirm" || recordState === "rollback"
                ? "confirming"
                : "installing"
      : null;
  const stageSince =
    queuedByServer && activeCmd ? Date.parse(activeCmd.createdAt) : queued && sent ? sent.at : latestAt;
  const stageVersion =
    queuedByServer && activeCmd ? activeCmd.version : queued && sent ? sent.version : (latest?.target ?? null);
  const stageNote =
    stage === "confirming" && recordState === "rollback"
      ? "이전 버전으로 복구 중"
      : (stage === "backup" || stage === "screen" || stage === "downloading") &&
          !queued &&
          typeof latest?.percent === "number" &&
          latest.percent > 0
        ? `${latest.percent}%`
        : undefined;
  const active = stage !== null;

  // 화면이 보이는 동안 상태를 받는다 (진행 중이면 5초, 아니면 15초)
  useFocusEffect(
    useCallback(() => {
      void loadStatus();
      void loadFiles();
      const timer = setInterval(
        () => {
          if (AppState.currentState === "active") void loadStatus();
        },
        active ? POLL_ACTIVE_MS : POLL_MS,
      );
      return () => clearInterval(timer);
    }, [loadStatus, loadFiles, active]),
  );

  useEffect(() => {
    if (!active) return;
    setOpen((o) => ({ ...o, events: true }));
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  // 보낸 명령이 HMI 보고 없이 끝나면(만료, 거부) 그 이유를 알린다
  useEffect(() => {
    if (!sent || !sentCmd || !ENDED_COMMAND.has(sentCmd.status) || sentHasEvent) return;
    setSent(null);
    if (sentCmd.status === "cancelled") return;
    setNotice({
      tone: "err",
      title: sentCmd.status === "expired" ? `v${sent.version} 명령 만료` : `v${sent.version} 명령 거부·실패`,
      detail: commandReason(sentCmd),
    });
  }, [sent, sentCmd, sentHasEvent]);

  // 보낸 명령의 최종 결과
  useEffect(() => {
    if (!sent || !latest || !FINAL_STATES.has(latest.state)) return;
    const mine = sent.commandId ? latest.commandId === sent.commandId : latestAt >= sent.at;
    if (!mine) return;
    setSent(null);
    if (latest.state === "confirmed") {
      setNotice({ tone: "ok", title: `v${latest.target ?? sent.version} 업데이트 완료` });
    } else {
      setNotice({
        tone: "err",
        title:
          latest.state === "rolled_back"
            ? `v${sent.version} 적용 실패, v${latest.fw ?? "?"}(으)로 자동 복구`
            : `v${sent.version} 업데이트 실패`,
        detail: latest.error ? errorText(latest) : undefined,
      });
    }
  }, [sent, latest, latestAt]);

  /** 복구 보고는 복구된 버전을 target 으로 싣는다 → 같은 명령의 앞선 보고에서 시도한 버전을 찾는다 */
  const attemptedTarget = (e: OtaEvent): string | null => {
    if (e.state !== "rolled_back") return e.target;
    const tried = events.find(
      (x) => x.commandId && x.commandId === e.commandId && x.state !== "rolled_back" && x.target,
    );
    return tried?.target ?? null;
  };

  const stateText = (() => {
    if (!latest) return RECORD_LABEL[recordState ?? "idle"] ?? recordState ?? "대기";
    const label = STATE_LABEL[latest.state] ?? latest.state;
    if (latest.state === "rolled_back") {
      const tried = attemptedTarget(latest);
      return `${label}${tried ? ` (v${tried} → v${latest.fw ?? "?"})` : ""}`;
    }
    return `${label}${latest.target ? ` (v${latest.target})` : ""}`;
  })();

  // ── 패키지 ──
  const codeFiles = useMemo(() => files.filter((f) => f.kind !== "asset" && f.version), [files]);
  /** 화면 데이터 패키지: 번호마다 가장 최근 것 (서버가 명령에 넣는 것과 같음) */
  const assetFiles = useMemo(() => {
    const byNo = new Map<number, OtaFile>();
    for (const f of files) {
      if (f.kind !== "asset" || f.assetVersion == null) continue;
      const prev = byNo.get(f.assetVersion);
      if (!prev || f.createdAt > prev.createdAt) byNo.set(f.assetVersion, f);
    }
    return [...byNo.values()];
  }, [files]);
  const hasAsset = (no: number) => assetFiles.some((f) => f.assetVersion === no);
  const assetCount = useMemo(() => {
    const n = new Map<number, number>();
    for (const f of files) {
      if (f.kind === "asset" && f.assetVersion != null) n.set(f.assetVersion, (n.get(f.assetVersion) ?? 0) + 1);
    }
    return n;
  }, [files]);
  const lastOfItsNumber = (f: OtaFile) =>
    f.kind === "asset" && f.assetVersion != null && (assetCount.get(f.assetVersion) ?? 0) <= 1;
  const newestFirst = (a: OtaFile, b: OtaFile) => (a.createdAt < b.createdAt ? 1 : -1);
  const codeRows = useMemo(
    () =>
      [...codeFiles].sort((a, b) =>
        a.version === b.version ? newestFirst(a, b) : versionNewer(a.version ?? "", b.version ?? "") ? -1 : 1,
      ),
    [codeFiles],
  );
  const materialRows = useMemo(
    () =>
      files
        .filter((f) => f.kind === "asset" || !f.version)
        .sort((a, b) =>
          (a.assetVersion ?? -1) === (b.assetVersion ?? -1)
            ? newestFirst(a, b)
            : (b.assetVersion ?? -1) - (a.assetVersion ?? -1),
        ),
    [files],
  );

  const blockedReason = (f: OtaFile): string | null => {
    const need = f.assetVersion ?? 1;
    if (assetNo === null || need === assetNo) return null;
    if (!assetRemote) return `화면 ${need}번 필요, 이 장비는 화면 원격 교체 미지원(2.5.0 이상 필요)`;
    if (!hasAsset(need)) return `서버에 화면 ${need}번 패키지 없음`;
    if (!hasAsset(assetNo)) return `서버에 보관본(화면 ${assetNo}번) 패키지 없음`;
    return null;
  };
  const changesScreen = (f: OtaFile) => assetNo !== null && (f.assetVersion ?? 1) !== assetNo;
  const rowState = (f: OtaFile): { text: string; tone: Tone; canSend: boolean } => {
    const v = f.version ?? "";
    if (!capable) return { text: "보낼 수 없음: OTA 미지원 펌웨어", tone: "no", canSend: false };
    if (current && v === current) return { text: "현재 버전", tone: "no", canSend: false };
    if (current && !versionNewer(v, current))
      return { text: "보낼 수 없음: 현재보다 낮은 버전(장비가 거절)", tone: "no", canSend: false };
    const blocked = blockedReason(f);
    if (blocked) return { text: `보낼 수 없음: ${blocked}`, tone: "no", canSend: false };
    if (changesScreen(f))
      return { text: `화면도 바뀜 (화면 ${assetNo}번 → ${f.assetVersion ?? 1}번, 약 15분)`, tone: "screen", canSend: true };
    return { text: "보낼 수 있음 (약 3분)", tone: "ok", canSend: true };
  };
  const materialUse = (f: OtaFile): string => {
    if (f.kind !== "asset") return "헤더 없는 파일(보낼 수 없음)";
    if (!assetFiles.some((x) => x.id === f.id)) return "예전 패키지(명령에 쓰이지 않음)";
    if (f.assetVersion === assetNo) return "이 장비의 현재 화면(되돌리기용 보관본)";
    if (codeFiles.some((c) => c.assetVersion === f.assetVersion)) return "코드 패키지가 쓰는 화면";
    return "—";
  };

  // ── 동작 ──
  const where = `${device.installation.site.name} · ${device.installation.label}`;

  const send = async (f: OtaFile) => {
    const screen = changesScreen(f) && !blockedReason(f);
    setSending(true);
    setNotice({ tone: "pending", title: `v${f.version} 업데이트 명령을 보내는 중…` });
    try {
      const cmd = await createCommand(token, {
        installationId,
        module: 0,
        power: "ota",
        fields: { fileId: f.id },
      });
      setNotice(null);
      setNow(Date.now());
      setSent({ commandId: cmd?.id ?? null, version: f.version ?? "?", at: Date.now(), withScreen: screen });
      void loadStatus();
    } catch (err) {
      onError(err);
      const code = err instanceof ApiError ? err.code : undefined;
      setNotice({
        tone: "err",
        title: "업데이트 명령을 보내지 못했습니다",
        detail:
          code === "ACTIVE_COMMAND_EXISTS"
            ? "이미 대기 중인 명령이 있습니다. 진행 카드의 「명령 취소」로 취소한 뒤 다시 보내세요."
            : code === "OTA_ASSET_NOT_SUPPORTED"
              ? "이 장비는 화면 데이터 원격 교체를 지원하지 않습니다."
              : code === "OTA_ASSET_FILE_MISSING" || code === "OTA_ASSET_BACKUP_MISSING"
                ? "필요한 화면 데이터 패키지가 서버에 없습니다."
                : err instanceof Error
                  ? err.message
                  : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  const confirmSend = (f: OtaFile) => {
    const screen = changesScreen(f) && !blockedReason(f);
    const from = `v${current ?? "?"}${assetNo !== null ? ` · 화면 ${assetNo}번` : ""}`;
    const to = `v${f.version} · 화면 ${f.assetVersion ?? 1}번`;
    Alert.alert(
      "펌웨어를 업데이트할까요?",
      `${where}\n${from} → ${to}\n\n${
        screen
          ? `화면 데이터도 ${assetNo}번에서 ${f.assetVersion ?? 1}번으로 바뀝니다. HMI가 명령을 받으면 사람 확인 없이 보관본·새 화면·코드를 차례로 받아(약 15분) 자동으로 적용합니다. 설치할 때 약 15초 동안 화면과 제어가 멈추고, 이어서 약 2분 동안 화면을 바꿉니다(제어와 통신은 계속됨).`
          : "HMI가 명령을 받으면 사람 확인 없이 내려받은 뒤 자동으로 적용합니다. 적용하는 동안 약 15초 동안 화면과 제어가 멈추고 재부팅됩니다."
      }`,
      [
        { text: "취소", style: "cancel" },
        { text: "업데이트 보내기", style: "destructive", onPress: () => void send(f) },
      ],
    );
  };

  const confirmCancel = (c: OtaCommand) => {
    Alert.alert(
      `v${c.version ?? "?"} 업데이트 명령을 취소할까요?`,
      c.status === "sent"
        ? `HMI가 ${c.sentAt ? fmtTime(c.sentAt) : "이미"}에 가져갔지만 아직 응답이 없습니다. 취소하면 서버가 다시 내려주지 않습니다. 다만 HMI가 이미 받았다면 업데이트가 그대로 진행될 수 있고, 그러면 진행 보고가 이 화면에 나타납니다.`
        : "HMI가 아직 가져가지 않은 명령입니다. 취소하면 HMI에 전달되지 않습니다.",
      [
        { text: "그대로 두기", style: "cancel" },
        {
          text: "명령 취소",
          style: "destructive",
          onPress: () =>
            void (async () => {
              setBusy(true);
              try {
                const res = (await cancelCommand(token, c.id)) as { command?: { wasSent?: boolean } } | null;
                if (sent?.commandId === c.id) setSent(null);
                setNotice({
                  tone: "ok",
                  title: `v${c.version ?? "?"} 명령 취소됨`,
                  detail: res?.command?.wasSent
                    ? "HMI가 이미 가져간 뒤였습니다. HMI가 받았다면 업데이트가 그대로 진행될 수 있고, 그러면 진행 보고가 여기에 나타납니다."
                    : "HMI에 전달되지 않습니다.",
                });
              } catch (err) {
                onError(err);
                setNotice({
                  tone: "err",
                  title: "명령을 취소하지 못했습니다",
                  detail:
                    err instanceof ApiError && err.code === "COMMAND_NOT_ACTIVE"
                      ? "HMI가 이미 응답했거나 끝난 명령입니다. 명령 이력을 확인하세요."
                      : err instanceof Error
                        ? err.message
                        : undefined,
                });
              } finally {
                setBusy(false);
                void loadStatus();
              }
            })(),
        },
      ],
    );
  };

  const confirmDelete = (f: OtaFile) => {
    const kind =
      f.kind === "asset" ? `화면 데이터 ${f.assetVersion}번` : f.version ? `코드 v${f.version}` : "일반 파일";
    Alert.alert(
      "패키지를 삭제할까요?",
      `${f.name}\n${kind} · ${kb(f)} · ${fmtTime(f.createdAt)}\n\n서버에서 삭제되며 되돌릴 수 없습니다. 모든 장비의 목록에서 사라집니다.`,
      [
        { text: "취소", style: "cancel" },
        {
          text: "삭제",
          style: "destructive",
          onPress: () =>
            void (async () => {
              setBusy(true);
              try {
                await deleteOtaFile(token, f.id);
                setNotice({ tone: "ok", title: "패키지를 삭제했습니다", detail: f.name });
              } catch (err) {
                onError(err);
                if (err instanceof ApiError && err.status === 404) {
                  setNotice({ tone: "ok", title: "패키지를 삭제했습니다", detail: f.name });
                } else {
                  setNotice({
                    tone: "err",
                    title: "패키지를 삭제하지 못했습니다",
                    detail: err instanceof Error ? err.message : undefined,
                  });
                }
              } finally {
                setBusy(false);
                void loadFiles();
              }
            })(),
        },
      ],
    );
  };

  const toggle = (key: keyof typeof open) => setOpen((o) => ({ ...o, [key]: !o[key] }));

  return (
    <>
      {notice ? <NoticeCard notice={notice} /> : null}

      <Panel title="펌웨어">
        <Fact label="현재 버전" value={`${current ? `v${current}` : "알 수 없음"}${assetNo !== null ? ` · 화면 ${assetNo}번` : ""}`} />
        <Fact
          label="화면 원격 교체"
          value={assetNo === null ? "알 수 없음" : assetRemote ? "가능" : "미지원(2.5.0 이상 필요)"}
        />
        <Fact label="OTA 상태" value={!capable ? "OTA 미지원 펌웨어" : stateText} />
      </Panel>

      {stage ? (
        <ProgressCard
          stage={stage}
          version={stageVersion}
          since={stageSince}
          now={now}
          note={stageNote}
          withScreen={withScreen}
          command={stage === "queued" ? queuedCmd : null}
          onCancel={queuedCmd && ACTIVE_COMMAND.has(queuedCmd.status) ? () => confirmCancel(queuedCmd) : undefined}
          cancelBusy={busy}
        />
      ) : null}

      <Panel title="코드 패키지">
        <Note>
          {!capable
            ? "이 장비는 OTA를 지원하지 않는 펌웨어입니다. 현장에서 ST-Link로 OTA 펌웨어를 먼저 설치해야 합니다."
            : active
              ? "업데이트가 진행 중입니다. 끝난 뒤 다시 보낼 수 있습니다."
              : "버전을 골라 「보내기」를 누르면 명령 하나로 다운로드 → 서명 검사 → 자동 적용까지 진행합니다. 문제가 있으면 이전 버전(과 이전 화면)으로 자동 복구됩니다."}
        </Note>
        {codeRows.length === 0 ? <Note>서버에 코드 패키지가 없습니다.</Note> : null}
        {codeRows.map((f) => {
          const st = rowState(f);
          return (
            <View key={f.id} style={styles.row}>
              <View style={styles.rowHead}>
                <Text style={styles.version}>
                  v{f.version} <Text style={styles.sub}>· 화면 {f.assetVersion ?? 1}번</Text>
                </Text>
                <Button
                  label="삭제"
                  kind="ghost"
                  disabled={busy || active}
                  onPress={() => confirmDelete(f)}
                />
                <Button
                  label="보내기"
                  disabled={!st.canSend || sending || active}
                  onPress={() => confirmSend(f)}
                />
              </View>
              <Text style={[styles.state, { color: TONE_COLOR[st.tone] }]}>{st.text}</Text>
              <Text style={styles.meta}>
                {kb(f)} · {uploaderOf(f)} · {fmtTime(f.createdAt)}
              </Text>
            </View>
          );
        })}
      </Panel>

      <Fold title={`명령 이력 · ${commands.length}건`} open={open.commands} onToggle={() => toggle("commands")}>
        {commands.length === 0 ? <Note>보낸 OTA 명령이 없습니다.</Note> : null}
        {commands.map((c) => (
          <View key={c.id} style={styles.row}>
            <View style={styles.rowHead}>
              <Text style={styles.version}>
                v{c.version ?? "?"} <Text style={styles.sub}>· 화면 {c.assetVersion ?? 1}번{c.withScreen ? " (화면도)" : ""}</Text>
              </Text>
              <Text style={[styles.badge, { color: TONE_COLOR[COMMAND_TONE[c.status] ?? "no"] }]}>
                {COMMAND_LABEL[c.status] ?? c.status}
              </Text>
              {ACTIVE_COMMAND.has(c.status) ? (
                <Button label="취소" kind="ghost" disabled={busy} onPress={() => confirmCancel(c)} />
              ) : null}
            </View>
            <Text style={styles.detail}>{commandReason(c)}</Text>
            <Text style={styles.meta}>
              {fmtTime(c.createdAt)}
              {c.requestedBy ? ` · 보낸 사람 ${c.requestedBy}` : ""}
            </Text>
          </View>
        ))}
      </Fold>

      <Fold
        title={`진행 이력 · ${events.length}건`}
        note={latest ? `마지막: ${stateText}` : undefined}
        open={open.events}
        onToggle={() => toggle("events")}
      >
        {events.length === 0 ? <Note>아직 기록이 없습니다.</Note> : null}
        {events.map((e) => {
          const target = attemptedTarget(e);
          return (
            <View key={e.id} style={styles.row}>
              <Text style={styles.version}>
                {STATE_LABEL[e.state] ?? e.state}
                {e.stage && e.stage !== "code" && STAGE_NAME[e.stage] ? ` · ${STAGE_NAME[e.stage]}` : ""}
                {e.state === "downloading" && typeof e.percent === "number" && e.percent > 0 ? ` ${e.percent}%` : ""}
              </Text>
              <Text style={styles.meta}>
                {fmtTime(e.createdAt)} · 실행 {e.fw ? `v${e.fw}` : "—"} · 대상 {target ? `v${target}` : "—"}
              </Text>
              {e.error ? <Text style={[styles.detail, styles.err]}>{errorText(e)}</Text> : null}
            </View>
          );
        })}
      </Fold>

      <Fold
        title={`화면 데이터 패키지 · ${materialRows.length}개`}
        note="직접 보내지 않습니다. 코드가 필요로 하면 장비가 함께 받습니다."
        open={open.materials}
        onToggle={() => toggle("materials")}
      >
        {materialRows.length === 0 ? (
          <Note>
            서버에 화면 데이터 패키지가 없습니다. 화면 데이터가 바뀌는 버전을 보내려면 새 화면과 이 장비의 현재 화면
            패키지(보관본)가 모두 있어야 합니다.
          </Note>
        ) : null}
        {materialRows.map((f) => {
          const locked = lastOfItsNumber(f);
          return (
            <View key={f.id} style={styles.row}>
              <View style={styles.rowHead}>
                <Text style={styles.version}>{f.kind === "asset" ? `화면 ${f.assetVersion}번` : "일반 파일"}</Text>
                <Button
                  label={locked ? "보관본" : "삭제"}
                  kind="ghost"
                  disabled={locked || busy || active}
                  onPress={() => confirmDelete(f)}
                />
              </View>
              <Text style={styles.detail}>{materialUse(f)}</Text>
              <Text style={styles.meta}>
                {kb(f)} · {uploaderOf(f)} · {fmtTime(f.createdAt)}
              </Text>
            </View>
          );
        })}
      </Fold>
      <Note>패키지 올리기는 웹(업로드 도구)에서 합니다.</Note>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue}>{value}</Text>
    </View>
  );
}

function Fold({
  title,
  note,
  open,
  onToggle,
  children,
}: {
  title: string;
  note?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <View style={styles.fold}>
      <Pressable
        style={({ pressed }) => [styles.foldHead, pressed && styles.pressed]}
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <View style={styles.flex}>
          <Text style={styles.foldTitle}>{title}</Text>
          {note ? <Text style={styles.meta}>{note}</Text> : null}
        </View>
        <Text style={styles.chevron}>{open ? "▾" : "▸"}</Text>
      </Pressable>
      {open ? <View style={styles.foldBody}>{children}</View> : null}
    </View>
  );
}

function ProgressCard({
  stage,
  version,
  since,
  now,
  note,
  withScreen,
  command,
  onCancel,
  cancelBusy,
}: {
  stage: Stage;
  version: string | null;
  since: number;
  now: number;
  note?: string;
  withScreen: boolean;
  command?: OtaCommand | null;
  onCancel?: () => void;
  cancelBusy?: boolean;
}) {
  const steps = withScreen ? SCREEN_STEPS : STEPS;
  const idx = steps.findIndex((s) => s.key === stage);
  const elapsed = now - since;
  const slow = elapsed > (stage === "queued" ? commandTtlMs(command) : SLOW_MS);
  return (
    <View style={styles.progress} accessibilityLiveRegion="polite">
      <View style={styles.rowHead}>
        <ActivityIndicator color={colors.accent} />
        <Text style={[styles.progressTitle, styles.flex]}>
          {version ? `v${version} ` : ""}업데이트 진행 중 · {steps[idx]?.label}
          {note ? ` (${note})` : ""}
        </Text>
        <Text style={styles.meta}>{fmtElapsed(elapsed)}</Text>
      </View>
      {stage === "queued" && command ? (
        <Text style={styles.detail}>
          명령 상태: {COMMAND_LABEL[command.status] ?? command.status} · {commandReason(command)}
          {command.requestedBy ? ` · 보낸 사람 ${command.requestedBy}` : ""}
        </Text>
      ) : null}
      <View style={styles.steps}>
        {steps.map((s, i) => (
          <View key={s.key} style={styles.step}>
            <View style={[styles.dot, i < idx && styles.dotDone, i === idx && styles.dotActive]}>
              <Text style={[styles.dotText, i <= idx && styles.dotTextOn]}>{i < idx ? "✓" : i + 1}</Text>
            </View>
            <Text style={[styles.stepLabel, i === idx && styles.stepLabelActive]}>{s.label}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.detail}>
        {slow
          ? stage === "queued"
            ? `${ttlMinText(command)} 동안 HMI가 명령을 받지 않았습니다. 명령이 만료되었을 수 있으니 HMI 통신 상태를 확인한 뒤 다시 보내세요.`
            : "10분 넘게 새 보고가 없습니다. HMI 통신 상태를 확인하세요."
          : withScreen && stage === "confirming"
            ? SCREEN_CONFIRM_HINT
            : STAGE_HINT[stage]}
      </Text>
      {onCancel ? <Button label="명령 취소" kind="danger" disabled={cancelBusy} onPress={onCancel} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  fact: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  factLabel: { color: colors.textMuted, fontSize: 14 },
  factValue: { flexShrink: 1, color: colors.text, fontSize: 14, fontWeight: "600", textAlign: "right" },

  row: { gap: 4, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.line },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  version: { flex: 1, color: colors.textStrong, fontSize: 16, fontWeight: "700" },
  sub: { color: colors.textMuted, fontSize: 13, fontWeight: "500" },
  state: { fontSize: 13, fontWeight: "600" },
  badge: { fontSize: 13, fontWeight: "700" },
  meta: { color: colors.textFaint, fontSize: 12 },
  detail: { color: colors.textMuted, fontSize: 13, lineHeight: 19 },
  err: { color: "#fca5a5" },

  fold: { borderWidth: 1, borderColor: colors.panelBorder, borderRadius: 3, backgroundColor: colors.inset },
  foldHead: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 52, paddingHorizontal: 14, paddingVertical: 8 },
  foldTitle: { color: "rgba(226,232,240,0.78)", fontSize: 15, fontWeight: "700" },
  foldBody: { paddingHorizontal: 14, paddingBottom: 8 },
  chevron: { color: colors.textMuted, fontSize: 16 },

  progress: {
    gap: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 3,
    backgroundColor: colors.accentDim,
  },
  progressTitle: { color: colors.textStrong, fontSize: 15, fontWeight: "700" },
  steps: { gap: 6 },
  step: { flexDirection: "row", alignItems: "center", gap: 10 },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.chipBorder,
  },
  dotDone: { backgroundColor: colors.accentDim, borderColor: colors.accentBorder },
  dotActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  dotText: { color: colors.textFaint, fontSize: 12, fontWeight: "700" },
  dotTextOn: { color: colors.textStrong },
  stepLabel: { color: colors.textMuted, fontSize: 14 },
  stepLabelActive: { color: colors.textStrong, fontWeight: "700" },
});
