// types/site.ts

export type DeviceStatus =
  | "standby"
  | "start"
  | "running"
  | "fault"
  | "offline";

export type Device = {
  installationId: string;
  status: DeviceStatus;
  /** 마지막 수신 후 전송 주기 × 2 + 10분 (기본 30분) 이상 미수신. 모듈 status와 별개 */
  commLost?: boolean;
  /** HMI 가 보고한 텔레메트리 전송 주기(분): 10 | 30 | 60. 보고 전이면 null (= 10분) */
  postPeriodMin?: number | null;
  /** HMI 모듈 버전: v1v2 | v3v4 | v5 */
  moduleType?: string | null;
  model?: string;
  capacity?: number;
  lastSeenAt: string | null;
  lastValue?: number | null;
  lastIp?: string | null;

  /** LTE AT+CSQ (0–31) */
  csq?: number | null;
  /** LTE RSRP (dBm) */
  rsrp?: number | null;

  /** HMI 펌웨어 버전 (텔레메트리 fw). OTA 이전 펌웨어는 null */
  fwVersion?: string | null;
  /** OTA 지원 펌웨어면 true */
  otaCapable?: boolean | null;
  /** HMI OTA 레코드 상태: idle | installing | pending_confirm | confirmed | rollback | failed */
  otaState?: string | null;
  /** 화면 데이터(TouchGFX) 번호 (텔레메트리 assetVersion). 2.4.0 은 보내지 않아 null */
  assetVersion?: number | null;
  /** 화면 데이터 OTA 지원 펌웨어면 true (HMI 2.5.0~) */
  assetOta?: boolean | null;

  moduleStatus?: number[];
  numOfMods?: number;
  /** Per-module rated capacity. Length = numOfMods, index 0 = M1 */
  moduleCapacity?: number[];

  vL1?: number;
  vL2?: number;
  vL3?: number;

  gridCurrentL1?: number;
  gridCurrentL2?: number;
  gridCurrentL3?: number;

  loadCurrentL1?: number;
  loadCurrentL2?: number;
  loadCurrentL3?: number;

  /** N상 전류 (A). 200A(v3v4) HMI만 보낸다. 다른 모델은 null */
  gridCurrentN?: number | null;
  loadCurrentN?: number | null;

  loadCurrentTHDL1?: number;
  loadCurrentTHDL2?: number;
  loadCurrentTHDL3?: number;

  uncompS?: number;
  uncompP?: number;
  uncompQ?: number;
  uncompH?: number;

  compS?: number;
  compP?: number;
  compQ?: number;
  compH?: number;

  tpf1?: number;
  tpf2?: number;
  dpf1?: number;
  dpf2?: number;

  gridCurrentTHDL1?: number;
  gridCurrentTHDL2?: number;
  gridCurrentTHDL3?: number;

  areaTemp?: number[];
  moduleTemp?: number[];
  fanSpeed?: number[];

  totalCapacity?: number | null;
  operatingCapacity?: number | null;
  reactivePowerCapacity?: number | null;
  availableMargin?: number | null;
};

export type Installation = {
  id: string;
  label: string;
  device: Device | null;
  /** 고객 계정에 주·월·연 이력을 연다. 하루 이력은 항상 보인다. */
  historyVisible?: boolean;
};


export type Site = {
    id: string;       // e.g. "lotte-songdo-xi"
    name: string;     // e.g. "송도 크리스탈자이"
    client: string;   // e.g. "lotte" (건설사)
    region: string;   // e.g. "인천"
    address: string;
    /** 출고검사 현장 (검사 계정이 묶인 현장) — 대시보드 첫 선택에서 뒤로 미룬다 */
    inspection?: boolean;
    installations: Array<{
      id: string;         // installationId (device_id)
      label: string;      // 변전실
      device: Device | null;
      coordinates?: [number, number]; // [lng, lat] — optional, for map markers
    }>;
};

export type DeviceWithInstallation = Device & {
    installation: {
      id: string;
      label: string;
      /** 선택 품목명. 예: PAF 400Y-100C */
      moduleName?: string | null;
      /** 고객 계정에 주·월·연 이력을 연다. 하루 이력은 항상 보인다. */
      historyVisible?: boolean;
      site: {
        id: string;
        name: string;
        client: string;
        region: string;
        address: string;
      };
    };
  };

export type TelemetryReading = {
  id: string;
  installationId: string;
  recordedAt: string;

  moduleStatus?: number[];
  numOfMods?: number | null;

  vL1?: number | null;
  vL2?: number | null;
  vL3?: number | null;

  gridCurrentL1?: number | null;
  gridCurrentL2?: number | null;
  gridCurrentL3?: number | null;
  loadCurrentL1?: number | null;
  loadCurrentL2?: number | null;
  loadCurrentL3?: number | null;
  gridCurrentN?: number | null;
  loadCurrentN?: number | null;

  loadCurrentTHDL1?: number | null;
  loadCurrentTHDL2?: number | null;
  loadCurrentTHDL3?: number | null;
  gridCurrentTHDL1?: number | null;
  gridCurrentTHDL2?: number | null;
  gridCurrentTHDL3?: number | null;

  uncompS?: number | null;
  compS?: number | null;
  uncompP?: number | null;
  compP?: number | null;
  uncompQ?: number | null;
  compQ?: number | null;
  uncompH?: number | null;
  compH?: number | null;

  tpf1?: number | null;
  tpf2?: number | null;
  dpf1?: number | null;
  dpf2?: number | null;

  areaTemp?: number[] | null;
  moduleTemp?: number[] | null;
  fanSpeed?: number[] | null;

  totalCapacity?: number | null;
  operatingCapacity?: number | null;
  reactivePowerCapacity?: number | null;
  availableMargin?: number | null;
};
  