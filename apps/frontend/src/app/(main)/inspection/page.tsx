import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import InspectionPanel from "../../../components/Inspection/InspectionPanel";
import { getSessionUser } from "../../../lib/auth-server";
import { serverApiBase } from "../../../lib/serverApiBase";

/** 관리자: 출고검사 현장 id 를 백엔드에서 받아온다 (검사 계정은 하나뿐). 없으면 null. */
async function fetchInspectionSiteId(): Promise<string | null> {
  const token = cookies().get("pmcs_token")?.value;
  if (!token) return null;
  try {
    const res = await fetch(`${serverApiBase()}/inspection/site`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return ((await res.json()) as { siteId?: string }).siteId ?? null;
  } catch {
    return null;
  }
}

export default async function InspectionPage() {
  const user = await getSessionUser();
  // 출고검사 계정 + 관리자(관리자는 모든 기능을 쓸 수 있다).
  const isAdmin = user?.role === "ADMIN";
  if (!isAdmin && (user?.role !== "INSPECTOR" || !user.siteId)) redirect("/");

  const siteId = isAdmin ? await fetchInspectionSiteId() : user!.siteId!;

  return (
    <main className="admin-iccid-page">
      <div className="admin-iccid-header">
        <h1 className="admin-iccid-title">출고검사 · ICCID 등록</h1>
        <p className="admin-iccid-sub">
          검사 현장 안에서만 등록·해제할 수 있습니다. 장비 제어·설정은 할 수 없습니다.
        </p>
      </div>
      {siteId ? (
        <InspectionPanel siteId={siteId} />
      ) : (
        <p className="admin-iccid-sub">
          출고검사 현장이 없습니다. 유저 관리에서 출고검사 계정을 먼저 만드세요.
        </p>
      )}
    </main>
  );
}
