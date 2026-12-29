"use client";

import { Fragment, useState } from "react";
import type { ClientOptionFromApi, RoleOptionFromApi } from "../../types/admin";
import type { SiteListFromApi } from "../../types/admin";
import { validatePassword } from "../../lib/passwordPolicy";
import { formatKstDate } from "../../lib/kstTime";

type UserRole = "ADMIN" | "CLIENT" | "SITE" | "VIEWER" | "INSPECTOR";

/** 현장 하나를 골라야 하는 역할 (SITE: 접근 현장, INSPECTOR: ICCID 등록할 검사 현장) */
const needsSite = (role: UserRole) => role === "SITE" || role === "INSPECTOR";

/** 계정 탭: 프라임(우리 회사 사람) / 고객사(건설사·현장 담당자) */
type UserTab = "prime" | "client";

const PRIME_ROLES: readonly UserRole[] = ["ADMIN", "VIEWER", "INSPECTOR"];
const tabOfRole = (role: UserRole): UserTab =>
  PRIME_ROLES.includes(role) ? "prime" : "client";

/** 탭을 열고 새 계정을 만들 때 처음 골라 둘 역할 (권한이 가장 좁은 쪽) */
const DEFAULT_ROLE: Record<UserTab, UserRole> = { prime: "VIEWER", client: "CLIENT" };

/** 프라임 역할별로 할 수 있는 일 (서버 권한 검사와 같은 내용) */
const PRIME_ROLE_GUIDE: Array<{ role: UserRole; can: string; cannot?: string }> = [
  {
    role: "ADMIN",
    can: "모든 현장 조회·제어·설정 변경, 펌웨어 업데이트(OTA), 알람 확인, 현장·설치지점·ICCID·계정 관리",
  },
  {
    role: "VIEWER",
    can: "모든 현장과 장기 이력·Fault 이력 조회",
    cannot: "제어·설정 변경·알람 확인·현장/계정 수정 불가",
  },
  {
    role: "INSPECTOR",
    can: "모든 현장 조회, 출고검사 현장에서 설치지점 추가·삭제, ICCID 등록·해제, 통신 확인",
    cannot: "제어·설정 변경·알람 확인 불가",
  },
];

type AdminUser = {
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
  clientKey: string | null;
  siteId: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
};

type Props = {
  initialUsers: AdminUser[];
  sites: SiteListFromApi[];
  clientOptions: ClientOptionFromApi[];
  roleOptions: RoleOptionFromApi[];
};

const ROLE_COLOR: Record<UserRole, string> = {
  ADMIN: "user-role-admin",
  CLIENT: "user-role-client",
  SITE: "user-role-site",
  VIEWER: "user-role-viewer",
  INSPECTOR: "user-role-inspector",
};

function formatDate(iso: string | null) {
  if (!iso) return "-";
  return formatKstDate(iso) || "-";
}

function scopeLabel(
  user: AdminUser,
  sites: SiteListFromApi[],
  clientLabelByKey: Record<string, string>,
) {
  if (user.role === "ADMIN") return "전체";
  if (user.role === "VIEWER") return "전체 (조회만)";
  if (user.role === "INSPECTOR") {
    const site = sites.find((s) => s.siteId === user.siteId);
    return `전체 조회 · ICCID 등록: ${site?.name ?? user.siteId ?? "-"}`;
  }
  if (user.role === "CLIENT") {
    return user.clientKey
      ? (clientLabelByKey[user.clientKey] ?? user.clientKey)
      : "-";
  }
  const site = sites.find((s) => s.siteId === user.siteId);
  return site?.name ?? user.siteId ?? "-";
}

export default function AdminUsersPanel({
  initialUsers,
  sites,
  clientOptions,
  roleOptions,
}: Props) {
  const [users, setUsers] = useState<AdminUser[]>(initialUsers);
  const [tab, setTab] = useState<UserTab>("prime");
  const [flash, setFlash] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  // 생성 폼
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    username: "",
    displayName: "",
    password: "",
    role: DEFAULT_ROLE.prime,
    clientKey: "",
    siteId: "",
  });
  const [creating, setCreating] = useState(false);
  const [createdPassword, setCreatedPassword] = useState<string | null>(null);

  // 이름 변경
  const [nameEditId, setNameEditId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);

  // 비밀번호 변경
  const [pwEditId, setPwEditId] = useState<string | null>(null);
  const [newPw, setNewPw] = useState("");
  const [savingPw, setSavingPw] = useState(false);

  // 삭제/비활성화
  const [actionId, setActionId] = useState<string | null>(null);

  function showFlash(type: "ok" | "err", text: string) {
    setFlash({ type, text });
    setTimeout(() => setFlash(null), 4000);
  }

  const safeClientOptions = clientOptions ?? [];
  const safeRoleOptions = roleOptions ?? [];
  const safeSites = sites ?? [];
  const clientLabelByKey = Object.fromEntries(
    safeClientOptions.map((c) => [c.key, c.label]),
  );
  const activeClientOptions = safeClientOptions.filter((c) => c.isActive);
  const assignableRoles = safeRoleOptions.filter(
    (r) => r.isAssignable && tabOfRole(r.key as UserRole) === tab,
  );
  const tabUsers = users.filter((u) => tabOfRole(u.role) === tab);
  const tabCount = (t: UserTab) => users.filter((u) => tabOfRole(u.role) === t).length;

  function switchTab(next: UserTab) {
    if (next === tab) return;
    setTab(next);
    setShowCreate(false);
    setCreatedPassword(null);
    setNameEditId(null);
    setPwEditId(null);
    setForm((p) => ({ ...p, role: DEFAULT_ROLE[next], clientKey: "", siteId: "" }));
  }
  const roleLabelByKey = Object.fromEntries(
    safeRoleOptions.map((r) => [r.key, r.label]),
  );

  // ── 생성 ──────────────────────────────────────────
  async function handleCreate() {
    if (!form.username.trim() || !form.password.trim()) {
      showFlash("err", "아이디와 비밀번호는 필수입니다.");
      return;
    }
    const createdPw = validatePassword(form.password, {
      username: form.username,
    });
    if (!createdPw.ok) {
      showFlash("err", createdPw.message);
      return;
    }
    if (form.role === "CLIENT" && !form.clientKey) {
      showFlash("err", "건설사를 선택해주세요.");
      return;
    }
    if (form.role === "SITE" && !form.siteId) {
      showFlash("err", "현장을 선택해주세요.");
      return;
    }
    if (form.role === "INSPECTOR" && !form.siteId) {
      showFlash("err", "출고검사 현장을 선택해주세요.");
      return;
    }
    setCreating(true);
    try {
      const body: Record<string, unknown> = {
        username: form.username.trim(),
        role: form.role,
        initialPassword: form.password,
      };
      if (form.displayName.trim()) body.displayName = form.displayName.trim();
      if (form.role === "CLIENT") body.clientKey = form.clientKey;
      if (needsSite(form.role)) body.siteId = form.siteId;

      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        user?: AdminUser;
      };
      if (!res.ok) {
        showFlash("err", data.message ?? `오류 (${res.status})`);
        return;
      }
      if (!data.user) {
        showFlash("err", "응답에 계정 정보가 없습니다.");
        return;
      }

      setUsers((prev) => [data.user!, ...prev]);
      setCreatedPassword(form.password);
      setForm({
        username: "",
        displayName: "",
        password: "",
        role: DEFAULT_ROLE[tab],
        clientKey: "",
        siteId: "",
      });
      setShowCreate(false);
    } catch {
      showFlash("err", "네트워크 오류");
    } finally {
      setCreating(false);
    }
  }

  // ── 이름 변경 ─────────────────────────────────────
  async function handleSaveName(userId: string) {
    setSavingName(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: nameDraft.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        user?: AdminUser;
      };
      if (!res.ok || !data.user) {
        showFlash("err", data.message ?? `오류 (${res.status})`);
        return;
      }
      setUsers((prev) => prev.map((u) => (u.id === userId ? data.user! : u)));
      showFlash("ok", "이름이 변경되었습니다.");
      setNameEditId(null);
      setNameDraft("");
    } catch {
      showFlash("err", "네트워크 오류");
    } finally {
      setSavingName(false);
    }
  }

  // ── 비밀번호 변경 ─────────────────────────────────
  async function handleSavePw(userId: string) {
    const pwCheck = validatePassword(newPw);
    if (!pwCheck.ok) {
      showFlash("err", pwCheck.message);
      return;
    }
    setSavingPw(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: newPw }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        showFlash("err", data.message ?? `오류 (${res.status})`);
        return;
      }
      showFlash("ok", "비밀번호가 변경되었습니다.");
      setPwEditId(null);
      setNewPw("");
    } catch {
      showFlash("err", "네트워크 오류");
    } finally {
      setSavingPw(false);
    }
  }

  // ── 활성/비활성 토글 ──────────────────────────────
  async function handleToggleActive(user: AdminUser) {
    setActionId(user.id);
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !user.isActive }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        user?: AdminUser;
      };
      if (!res.ok) {
        showFlash("err", data.message ?? `오류 (${res.status})`);
        return;
      }
      if (!data.user) {
        showFlash("err", "응답에 계정 정보가 없습니다.");
        return;
      }
      setUsers((prev) => prev.map((u) => (u.id === user.id ? data.user! : u)));
      showFlash(
        "ok",
        `계정이 ${!user.isActive ? "활성화" : "비활성화"}되었습니다.`,
      );
    } catch {
      showFlash("err", "네트워크 오류");
    } finally {
      setActionId(null);
    }
  }

  // ── 삭제 ─────────────────────────────────────────
  async function handleDelete(user: AdminUser) {
    if (
      !confirm(
        `"${user.username}" 계정을 삭제하시겠습니까?\n이 작업은 되돌릴 수 없습니다.`,
      )
    )
      return;
    setActionId(user.id);
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: "DELETE",
      });
      if (res.status !== 204 && !res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        showFlash("err", data.message ?? `오류 (${res.status})`);
        return;
      }
      setUsers((prev) => prev.filter((u) => u.id !== user.id));
      showFlash("ok", "계정이 삭제되었습니다.");
    } catch {
      showFlash("err", "네트워크 오류");
    } finally {
      setActionId(null);
    }
  }

  return (
    <div className="admin-users-wrap">
      {flash && (
        <p className={`admin-iccid-flash ${flash.type}`} role="status">
          {flash.text}
        </p>
      )}

      {/* 생성 완료 알림 */}
      {createdPassword && (
        <div className="user-created-banner">
          <div className="user-created-banner-title">
            계정이 생성되었습니다.
          </div>
          <div className="user-created-banner-body">
            아래 정보를 담당자에게 전달하세요. 이 창을 닫으면 비밀번호를 다시
            확인할 수 없습니다.
          </div>
          <div className="user-created-creds">
            <span className="user-created-label">아이디</span>
            <code className="admin-iccid-code">{users[0]?.username}</code>
            <span className="user-created-label" style={{ marginLeft: 16 }}>
              비밀번호
            </span>
            <code className="admin-iccid-code">{createdPassword}</code>
          </div>
          <button
            type="button"
            className="admin-sites-cancel-btn"
            onClick={() => setCreatedPassword(null)}
          >
            닫기
          </button>
        </div>
      )}

      {/* 탭: 프라임 / 고객사 */}
      <div className="admin-users-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "prime"}
          className={tab === "prime" ? "active" : ""}
          onClick={() => switchTab("prime")}
        >
          프라임 <span className="admin-users-tab-count">{tabCount("prime")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "client"}
          className={tab === "client" ? "active" : ""}
          onClick={() => switchTab("client")}
        >
          고객사 <span className="admin-users-tab-count">{tabCount("client")}</span>
        </button>
      </div>

      {tab === "prime" && (
        <div className="admin-users-role-guide">
          <p className="admin-users-role-guide-title">역할별 권한</p>
          <ul>
            {PRIME_ROLE_GUIDE.map((g) => (
              <li key={g.role}>
                <span className={`user-role-badge ${ROLE_COLOR[g.role]}`}>
                  {roleLabelByKey[g.role] ?? g.role}
                </span>
                <span className="admin-users-role-guide-can">{g.can}</span>
                {g.cannot && (
                  <span className="admin-users-role-guide-cannot">{g.cannot}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 상단 */}
      <div className="admin-sites-top">
        <button
          type="button"
          className="admin-sites-add-btn"
          onClick={() => {
            setShowCreate((v) => !v);
            setCreatedPassword(null);
          }}
        >
          {showCreate
            ? "취소"
            : tab === "prime"
              ? "+ 새 프라임 계정 추가"
              : "+ 새 고객사 계정 추가"}
        </button>
      </div>

      {/* 생성 폼 */}
      {showCreate && (
        <div className="admin-sites-form-card">
          <p className="admin-sites-form-title">새 계정 등록</p>
          <div className="admin-sites-form-grid">
            <label className="admin-sites-form-label">
              아이디{" "}
              <span className="admin-sites-form-hint">
                (영문·숫자, 2자 이상)
              </span>
              <input
                className="admin-sites-input"
                placeholder={tab === "prime" ? "hong_gildong" : "lotte_manager"}
                value={form.username}
                onChange={(e) =>
                  setForm((p) => ({ ...p, username: e.target.value }))
                }
              />
            </label>
            <label className="admin-sites-form-label">
              이름{" "}
              <span className="admin-sites-form-hint">(선택, 예: 홍길동 사원)</span>
              <input
                className="admin-sites-input"
                placeholder="홍길동 사원"
                maxLength={40}
                value={form.displayName}
                onChange={(e) =>
                  setForm((p) => ({ ...p, displayName: e.target.value }))
                }
              />
            </label>
            <label className="admin-sites-form-label">
              초기 비밀번호{" "}
              <span className="admin-sites-form-hint">
                (8자 이상, 흔한 비밀번호 불가)
              </span>
              <input
                className="admin-sites-input"
                type="text"
                placeholder="8자 이상"
                value={form.password}
                onChange={(e) =>
                  setForm((p) => ({ ...p, password: e.target.value }))
                }
              />
            </label>
            <label className="admin-sites-form-label">
              역할
              <select
                className="admin-sites-input"
                value={form.role}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    role: e.target.value as UserRole,
                    clientKey: "",
                    siteId: "",
                  }))
                }
              >
                {assignableRoles.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.label}
                    {r.description ? ` — ${r.description}` : ""}
                  </option>
                ))}
              </select>
            </label>

            {form.role === "CLIENT" && (
              <label className="admin-sites-form-label">
                접근 건설사
                <select
                  className="admin-sites-input"
                  value={form.clientKey}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, clientKey: e.target.value }))
                  }
                >
                  <option value="">선택하세요</option>
                  {activeClientOptions.map((c) => (
                    <option key={c.id} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {needsSite(form.role) && (
              <label className="admin-sites-form-label">
                {form.role === "INSPECTOR" ? (
                  <>
                    출고검사 현장{" "}
                    <span className="admin-sites-form-hint">
                      (ICCID 등록은 이 현장 안에서만)
                    </span>
                  </>
                ) : (
                  "접근 현장"
                )}
                <select
                  className="admin-sites-input"
                  value={form.siteId}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, siteId: e.target.value }))
                  }
                >
                  <option value="">선택하세요</option>
                  {safeSites.map((s) => (
                    <option key={s.siteId} value={s.siteId}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="admin-sites-form-actions">
            <button
              type="button"
              className="admin-iccid-save"
              onClick={handleCreate}
              disabled={creating}
            >
              {creating ? "생성 중…" : "계정 생성"}
            </button>
          </div>
        </div>
      )}

      {/* 유저 테이블 */}
      {tabUsers.length === 0 ? (
        <p className="admin-iccid-empty">
          {tab === "prime" ? "등록된 프라임 계정이 없습니다." : "등록된 고객사 계정이 없습니다."}
        </p>
      ) : (
        <div className="admin-iccid-table-wrap">
          <table className="admin-iccid-table">
            <thead>
              <tr>
                <th>아이디</th>
                <th>이름</th>
                <th>역할</th>
                <th>접근 범위</th>
                <th>상태</th>
                <th>마지막 로그인</th>
                <th>생성일</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {tabUsers.map((user) => (
                <Fragment key={user.id}>
                  <tr className={!user.isActive ? "user-row-inactive" : ""}>
                    <td>
                      <code className="admin-iccid-code">{user.username}</code>
                    </td>
                    <td>
                      {user.displayName ?? (
                        <span style={{ color: "rgba(255,255,255,0.35)" }}>—</span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`user-role-badge ${ROLE_COLOR[user.role] ?? ""}`}
                      >
                        {roleLabelByKey[user.role] ?? user.role}
                      </span>
                    </td>
                    <td className="user-scope">
                      {scopeLabel(user, safeSites, clientLabelByKey)}
                    </td>
                    <td>
                      {user.isActive ? (
                        <span className="user-status-active">활성</span>
                      ) : (
                        <span className="user-status-inactive">비활성</span>
                      )}
                    </td>
                    <td
                      style={{ color: "rgba(255,255,255,0.4)", fontSize: 12 }}
                    >
                      {formatDate(user.lastLoginAt)}
                    </td>
                    <td
                      style={{ color: "rgba(255,255,255,0.4)", fontSize: 12 }}
                    >
                      {formatDate(user.createdAt)}
                    </td>
                    <td>
                      <div className="user-actions">
                        <button
                          type="button"
                          className="user-action-btn"
                          onClick={() => {
                            setPwEditId(null);
                            setNameEditId(nameEditId === user.id ? null : user.id);
                            setNameDraft(user.displayName ?? "");
                          }}
                        >
                          이름 변경
                        </button>
                        <button
                          type="button"
                          className="user-action-btn"
                          onClick={() => {
                            setNameEditId(null);
                            setPwEditId(pwEditId === user.id ? null : user.id);
                            setNewPw("");
                          }}
                        >
                          비밀번호 변경
                        </button>
                        <button
                          type="button"
                          className={`user-action-btn ${user.isActive ? "warn" : "ok"}`}
                          disabled={actionId === user.id}
                          onClick={() => handleToggleActive(user)}
                        >
                          {actionId === user.id
                            ? "…"
                            : user.isActive
                              ? "비활성화"
                              : "활성화"}
                        </button>
                        <button
                          type="button"
                          className="admin-sites-del-btn"
                          disabled={actionId === user.id}
                          onClick={() => handleDelete(user)}
                        >
                          삭제
                        </button>
                      </div>
                    </td>
                  </tr>

                  {/* 이름 변경 인라인 */}
                  {nameEditId === user.id && (
                    <tr className="user-pw-row">
                      <td colSpan={8}>
                        <div className="user-pw-form">
                          <span className="user-pw-label">이름</span>
                          <input
                            type="text"
                            className="admin-sites-input"
                            style={{ width: 200 }}
                            placeholder="비우면 아이디로 표시"
                            maxLength={40}
                            value={nameDraft}
                            onChange={(e) => setNameDraft(e.target.value)}
                            autoFocus
                          />
                          <button
                            type="button"
                            className="admin-iccid-save"
                            disabled={savingName}
                            onClick={() => handleSaveName(user.id)}
                          >
                            {savingName ? "저장 중…" : "저장"}
                          </button>
                          <button
                            type="button"
                            className="admin-sites-cancel-btn"
                            onClick={() => {
                              setNameEditId(null);
                              setNameDraft("");
                            }}
                          >
                            취소
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}

                  {/* 비밀번호 변경 인라인 */}
                  {pwEditId === user.id && (
                    <tr className="user-pw-row">
                      <td colSpan={8}>
                        <div className="user-pw-form">
                          <span className="user-pw-label">새 비밀번호</span>
                          <input
                            type="text"
                            className="admin-sites-input"
                            style={{ width: 200 }}
                            placeholder="8자 이상"
                            value={newPw}
                            onChange={(e) => setNewPw(e.target.value)}
                            autoFocus
                          />
                          <button
                            type="button"
                            className="admin-iccid-save"
                            disabled={savingPw}
                            onClick={() => handleSavePw(user.id)}
                          >
                            {savingPw ? "저장 중…" : "변경"}
                          </button>
                          <button
                            type="button"
                            className="admin-sites-cancel-btn"
                            onClick={() => {
                              setPwEditId(null);
                              setNewPw("");
                            }}
                          >
                            취소
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
