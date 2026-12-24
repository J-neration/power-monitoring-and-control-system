"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { schedulePageRefresh } from "../lib/pageRefresh";
import DeviceHistoryCharts from "./DeviceHistoryCharts";
import DeviceMonitorBoard from "./DeviceMonitorBoard";
import DeviceModulePowerPanel from "./DeviceModulePowerPanel";
import DeviceSettingsPanel from "./DeviceSettingsPanel";
import DeviceFirmwarePanel from "./DeviceFirmwarePanel";
import DeviceSettingsSyncBar from "./DeviceSettingsSyncBar";
import DeviceLteSettingsPanel from "./DeviceLteSettingsPanel";
import DeviceHmiPasswordPanel from "./DeviceHmiPasswordPanel";
import DeviceHarmonicSettingsPanel from "./DeviceHarmonicSettingsPanel";
import DeviceSettingsChangeLogPanel from "./DeviceSettingsChangeLogPanel";
import DeviceDataRefreshButton from "./DeviceDataRefreshButton";
import DeviceFaultHistory from "./DeviceFaultHistory";
import ViewingBanner from "./ViewingBanner";
import DeviceWatchSummaryCard from "./DeviceWatchSummaryCard";
import DeviceSideIdentity from "./DeviceSideIdentity";
import type { DeviceWithInstallation } from "../types/site";
import type { TelemetryReading } from "../types/site";
import type { TimedReading } from "../lib/opsSavings";
import type { FaultEvent } from "../lib/api";
import { facilityCapacity, sumModuleCapacity } from "../lib/ratedKvar";
import {
  DEMO_HISTORY_INSTALLATION_ID,
  buildDemoHistoryReadings,
} from "../lib/demoHistoryReadings";
import { useWsEvents } from "../hooks/useWsEvents";

type Tab = "monitor" | "analytics" | "settings" | "firmware" | "faults";

/** 설정 탭 안의 하위 탭 */
type SettingsSubTab = "module" | "harmonic" | "lte" | "password" | "changes";

const TABS: readonly Tab[] = ["monitor", "analytics", "settings", "firmware", "faults"];

/** URL ?tab= 값을 권한에 맞는 탭으로 변환. 볼 수 없는 탭이면 모니터로. */
function resolveTab(
  value: string | undefined,
  isAdmin: boolean,
  canViewFaults: boolean,
): Tab {
  const tab = TABS.find((t) => t === value);
  if (!tab) return "monitor";
  if ((tab === "settings" || tab === "firmware") && !isAdmin) return "monitor";
  if (tab === "faults" && !canViewFaults) return "monitor";
  return tab;
}

const MonitorIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </svg>
);

const AnalyticsIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M18 20V10M12 20V4M6 20v-6" />
  </svg>
);

const SettingsIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
  </svg>
);

const FirmwareIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="5" y="5" width="14" height="14" rx="2" />
    <path d="M9 9h6v6H9zM9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4" />
  </svg>
);

const FaultIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

type Props = {
  device: DeviceWithInstallation;
  readings: TelemetryReading[];
  /** 절감 카드용 최근 30일 시간 평균. 24시간 차트 이력과 별개다. */
  savingsReadings?: TimedReading[];
  hours: number;
  /** ADMIN만 설정·전원 제어 + Fault 이력 표시 */
  isAdmin?: boolean;
  /** 영업 열람(VIEWER): Fault 이력(확인 버튼 없이)·장기 이력만, 설정·제어 없음 */
  isViewer?: boolean;
  /** 출고검사(INSPECTOR): Fault 이력(확인 버튼 없이)만. 장기 이력은 고객과 같은 규칙, 설정·제어 없음 */
  isInspector?: boolean;
  /** 명령 audit용 (로그인 사용자명) */
  adminUsername?: string;
  /** Admin 전용: fault 이력 */
  faults?: FaultEvent[];
  /** URL ?tab= 값. 새로고침해도 보던 탭을 유지하기 위해 사용 */
  initialTab?: string;
};

export default function DeviceDetailTabs({
  device,
  readings,
  savingsReadings = [],
  hours,
  isAdmin = false,
  isViewer = false,
  isInspector = false,
  adminUsername,
  faults = [],
  initialTab,
}: Props) {
  const canViewFaults = isAdmin || isViewer || isInspector;
  const [tab, setTabState] = useState<Tab>(() =>
    resolveTab(initialTab, isAdmin, canViewFaults),
  );
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>("module");
  const router = useRouter();
  const activeTab: Tab = tab;
  /** 원격 연결 상태·데이터 갱신은 장치 단위라 관리자에게 모든 탭에서 보인다.
   *  보이기만 해서는 원격 연결이 열리지 않는다(버튼·명령으로만 열림). */
  const showRemoteControls = isAdmin;

  /** 탭 전환 시 URL ?tab= 을 갱신(서버 재요청 없이)해 새로고침해도 같은 탭에 머문다 */
  const setTab = (next: Tab) => {
    setTabState(next);
    const url = new URL(window.location.href);
    if (next === "monitor") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url);
  };
  const longRangeHistory = isAdmin || isViewer || device.installation.historyVisible === true;

  useWsEvents((msg) => {
    if (
      (msg.type === "device_updated" || msg.type === "settings_updated") &&
      msg.installationId === device.installationId
    ) {
      schedulePageRefresh(() => router.refresh());
    }
  });

  const activeFaultCount = faults.filter((f) => f.active).length;
  const hasActiveFaults = activeFaultCount > 0;
  const historyReadings = useMemo(
    () =>
      device.installationId === DEMO_HISTORY_INSTALLATION_ID
        ? buildDemoHistoryReadings(device.installationId)
        : readings,
    [device.installationId, readings],
  );

  return (
    <div className="device-detail-tabs">
      <aside className="device-detail-side">
        <DeviceSideIdentity device={device} isAdmin={isAdmin} />
        <DeviceWatchSummaryCard
          device={device}
          readings={readings}
          hours={hours}
          faults={faults}
        />
      </aside>
      <div className="device-detail-workspace">
      <div className="device-remote-chrome">
        <div className="device-tab-bar">
          <div className="device-tab-bar-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "monitor"}
              className={`device-tab-btn${activeTab === "monitor" ? " active" : ""}`}
              onClick={() => setTab("monitor")}
            >
              <span className="device-tab-icon">
                <MonitorIcon />
              </span>
              모니터
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "analytics"}
              className={`device-tab-btn${activeTab === "analytics" ? " active" : ""}`}
              onClick={() => setTab("analytics")}
            >
              <span className="device-tab-icon">
                <AnalyticsIcon />
              </span>
              이력
            </button>
            {isAdmin && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "settings"}
                className={`device-tab-btn${activeTab === "settings" ? " active" : ""}`}
                onClick={() => setTab("settings")}
              >
                <span className="device-tab-icon">
                  <SettingsIcon />
                </span>
                설정
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "firmware"}
                className={`device-tab-btn${activeTab === "firmware" ? " active" : ""}`}
                onClick={() => setTab("firmware")}
              >
                <span className="device-tab-icon">
                  <FirmwareIcon />
                </span>
                펌웨어
              </button>
            )}
            {canViewFaults && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "faults"}
                className={`device-tab-btn${activeTab === "faults" ? " active" : ""}${hasActiveFaults ? " device-tab-btn-fault" : ""}`}
                onClick={() => setTab("faults")}
              >
                <span className="device-tab-icon">
                  <FaultIcon />
                </span>
                장애
                {hasActiveFaults && (
                  <span className="fault-tab-count">{activeFaultCount}</span>
                )}
              </button>
            )}
          </div>
          {showRemoteControls && (
            <div className="device-tab-bar-actions">
              <DeviceDataRefreshButton
                installationId={device.installationId}
                requestedBy={adminUsername}
                compact
              />
              <ViewingBanner installationId={device.installationId} />
            </div>
          )}
        </div>
      </div>

      <div className={`device-detail-tab-body${activeTab === "monitor" || activeTab === "analytics" || activeTab === "settings" ? " device-detail-tab-body--fit" : ""}`}>
      {activeTab === "monitor" && (
        <DeviceMonitorBoard
          device={device}
          readings={readings}
          savingsReadings={savingsReadings}
          isAdmin={isAdmin}
          requestedBy={adminUsername}
        />
      )}

      {activeTab === "analytics" && (
        <DeviceHistoryCharts
          installationId={device.installationId}
          readings={historyReadings}
          hours={hours}
          model={device.model}
          faults={faults}
          longRangeVisible={longRangeHistory}
          fwVersion={device.fwVersion}
          facilityTotal={facilityCapacity(
            device.totalCapacity,
            sumModuleCapacity(
              device.moduleCapacity,
              device.model === "paf" ? "A" : "kvar",
            ),
          )}
        />
      )}

      {activeTab === "settings" && isAdmin && (
        <div className="device-settings-console">
          <div
            className="monitor-view-chips device-settings-subtabs"
            role="tablist"
            aria-label="설정 구분"
          >
            <button
              type="button"
              role="tab"
              aria-selected={settingsSubTab === "module"}
              className={`monitor-view-chip${settingsSubTab === "module" ? " active" : ""}`}
              onClick={() => setSettingsSubTab("module")}
            >
              모듈 기본 설정
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={settingsSubTab === "harmonic"}
              className={`monitor-view-chip${settingsSubTab === "harmonic" ? " active" : ""}`}
              onClick={() => setSettingsSubTab("harmonic")}
            >
              모듈 고조파 설정
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={settingsSubTab === "lte"}
              className={`monitor-view-chip${settingsSubTab === "lte" ? " active" : ""}`}
              onClick={() => setSettingsSubTab("lte")}
            >
              LTE 통신 설정
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={settingsSubTab === "password"}
              className={`monitor-view-chip${settingsSubTab === "password" ? " active" : ""}`}
              onClick={() => setSettingsSubTab("password")}
            >
              HMI 비밀번호
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={settingsSubTab === "changes"}
              className={`monitor-view-chip${settingsSubTab === "changes" ? " active" : ""}`}
              onClick={() => setSettingsSubTab("changes")}
            >
              변경 이력
            </button>
          </div>
          {settingsSubTab === "module" && (
          <>
          <details className="device-settings-help">
            <summary>
              <span className="device-settings-help-chevron" aria-hidden>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <path
                    d="M6 9l6 6 6-6"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="device-settings-help-kicker">NOTE</span>
              <span className="device-settings-help-summary">
                설정·모듈 상태는 자동으로 업데이트 되지 않습니다.
              </span>
            </summary>
            <ol className="device-settings-help-list">
              <li>
                <strong>원격 연결 열기</strong>를 누르거나 명령을 보내면 15분간
                원격 연결이 열립니다. 다시 누르거나 명령을 보내면 그때부터 15분으로
                연장됩니다. 탭을 열어 두기만 해서는 연결되지 않습니다. 작업이 끝나면
                <strong>끄기</strong>로 바로 닫을 수 있습니다(HMI는 다음 정기 보고 때
                명령 조회를 멈춥니다).
              </li>
              <li>
                HMI는 다음 정기 보고 때 연결되므로 첫 명령은 최대 텔레메트리 전송 주기(10·30·60분)만큼,
                연결된 뒤 명령은 약 1분 안에 반영됩니다. 값을 고르기 전에
                원격 연결을 먼저 열어 두면 기다리는 시간이 줄어듭니다.
              </li>
              <li>
                <strong>갱신</strong>을 누르면 HMI가 설정 스냅샷과 모듈 상태를
                한 번 올립니다.
              </li>
              <li>
                모니터 계측값(전압·전류·PF 등)은 이 화면 위쪽의{" "}
                <strong>데이터 갱신</strong>을 누른 뒤 <strong>모니터</strong>{" "}
                탭에서 확인하세요.
              </li>
              <li>
                필드 수정 후 <strong>적용</strong>하면 setBasic 명령이 가고,
                성공 후 스냅샷이 다시 동기화됩니다.
              </li>
            </ol>
          </details>
          <DeviceSettingsSyncBar
            installationId={device.installationId}
            requestedBy={adminUsername}
          />
          <div className="device-settings-layout">
            <DeviceModulePowerPanel
              installationId={device.installationId}
              moduleStatus={device.moduleStatus}
              numOfMods={device.numOfMods}
              moduleCapacity={device.moduleCapacity}
              capUnit={device.model === "paf" ? "A" : "kvar"}
              requestedBy={adminUsername}
            />
            <DeviceSettingsPanel
              installationId={device.installationId}
              requestedBy={adminUsername}
              numOfMods={device.numOfMods}
              moduleStatus={device.moduleStatus}
              moduleCapacity={device.moduleCapacity}
              capUnit={device.model === "paf" ? "A" : "kvar"}
            />
          </div>
          </>
          )}
          {settingsSubTab === "harmonic" && (
          <>
          <DeviceSettingsSyncBar
            installationId={device.installationId}
            requestedBy={adminUsername}
          />
          <div className="device-settings-layout">
            <DeviceHarmonicSettingsPanel
              installationId={device.installationId}
              requestedBy={adminUsername}
              numOfMods={device.numOfMods}
              moduleStatus={device.moduleStatus}
              moduleCapacity={device.moduleCapacity}
              capUnit={device.model === "paf" ? "A" : "kvar"}
            />
          </div>
          </>
          )}
          {settingsSubTab === "lte" && (
          <>
          <DeviceSettingsSyncBar
            installationId={device.installationId}
            requestedBy={adminUsername}
          />
          <div className="device-settings-layout">
            <DeviceLteSettingsPanel
              installationId={device.installationId}
              requestedBy={adminUsername}
            />
          </div>
          </>
          )}
          {settingsSubTab === "changes" && (
          <div className="device-settings-layout">
            <DeviceSettingsChangeLogPanel installationId={device.installationId} />
          </div>
          )}
          {settingsSubTab === "password" && isAdmin && (
          <div className="device-settings-layout">
            <DeviceHmiPasswordPanel
              installationId={device.installationId}
              requestedBy={adminUsername}
            />
          </div>
          )}
        </div>
      )}

      {activeTab === "firmware" && isAdmin && (
        <DeviceFirmwarePanel
          installationId={device.installationId}
          fwVersion={device.fwVersion}
          otaCapable={device.otaCapable}
          otaState={device.otaState}
          assetVersion={device.assetVersion}
          assetOta={device.assetOta}
          requestedBy={adminUsername}
        />
      )}

      {activeTab === "faults" && canViewFaults && (
        <DeviceFaultHistory
          installationId={device.installationId}
          faults={faults}
          canAck={isAdmin}
        />
      )}
      </div>
      </div>
    </div>
  );
}
