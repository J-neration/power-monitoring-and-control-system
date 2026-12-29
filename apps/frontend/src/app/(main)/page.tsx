import type { Metadata } from "next";
import { fetchSites } from "../../lib/api";
import { getSessionUser } from "../../lib/auth-server";
import DashboardClient from "../../components/Dashboard/DashboardClient";
import DataClock from "../../components/DataClock";

export const metadata: Metadata = { title: "PrimeSolution" };

export default async function HomePage() {
  const [sites, user] = await Promise.all([
    fetchSites().catch(() => []),
    getSessionUser(),
  ]);
  /** 데이터를 받은 시각: 통신 끊김 판정 기준 (탭을 오래 숨겼다 돌아와도 잘못 끊김으로 보이지 않게) */
  const dataAt = Date.now();
  // 알람 확인은 관리자·고객사만 (백엔드 requireAlarmAcker 와 같은 규칙)
  const canAckAlarms = user?.role === "ADMIN" || user?.role === "CLIENT";

  return (
    <main className="dashboard-full">
      <DataClock at={dataAt}>
        <DashboardClient sites={sites} canAckAlarms={canAckAlarms} />
      </DataClock>
    </main>
  );
}
