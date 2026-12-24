/** HMI moduleStatus[] 코드 (deviceService.toStatus 와 동일 스케일) */
const META: Record<number, { label: string; className: string }> = {
  0: { label: "STANDBY", className: "module-chip-standby" },
  1: { label: "START", className: "module-chip-start" },
  2: { label: "RUNNING", className: "module-chip-running" },
  3: { label: "FAULT", className: "module-chip-fault" },
  4: { label: "OFFLINE", className: "module-chip-offline" },
};

export function moduleStatusLabel(code: number | undefined): string {
  if (code === undefined || code === null || Number.isNaN(code)) {
    return "—";
  }
  return META[code]?.label ?? `CODE ${code}`;
}

/** `module-chip` + 상태용 클래스 */
export function moduleChipClassName(code: number | undefined): string {
  if (code === undefined || code === null || Number.isNaN(code)) {
    return "module-chip module-chip-unknown";
  }
  const m = META[code];
  return m ? `module-chip ${m.className}` : "module-chip module-chip-unknown";
}

/** 전원 ON에 가깝다고 볼 수 있는 텔레메트리 (표시용 힌트) */
export function moduleTelemetrySuggestsOn(code: number | undefined): boolean {
  return code === 1 || code === 2;
}

const LABEL_KO: Record<number, string> = {
  0: "대기",
  1: "기동",
  2: "가동중",
  3: "이상",
  4: "오프라인",
};

/** 모듈 상태 한글 표시 (없으면 —) */
export function moduleStatusLabelKo(code: number | undefined): string {
  if (code === undefined || code === null || Number.isNaN(code)) return "—";
  return LABEL_KO[code] ?? `코드 ${code}`;
}

/** 상태별 색 구분용 이름: running · start · standby · fault · offline · unknown */
export function moduleStatusVariant(code: number | undefined): string {
  switch (code) {
    case 0:
      return "standby";
    case 1:
      return "start";
    case 2:
      return "running";
    case 3:
      return "fault";
    case 4:
      return "offline";
    default:
      return "unknown";
  }
}
