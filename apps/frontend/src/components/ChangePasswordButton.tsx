"use client";

import { useEffect, useState, type FormEvent } from "react";
import { validatePassword } from "../lib/passwordPolicy";

type ChangePasswordButtonProps = {
  /** 사이드 메뉴가 닫히면 입력한 내용을 지운다. */
  active?: boolean;
};

const EMPTY = { current: "", next: "", confirm: "" };

export default function ChangePasswordButton({
  active = true,
}: ChangePasswordButtonProps) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (active) return;
    setOpen(false);
    setForm(EMPTY);
    setError(null);
    setDone(false);
  }, [active]);

  function close() {
    setOpen(false);
    setForm(EMPTY);
    setError(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!form.current) {
      setError("현재 비밀번호를 입력해주세요.");
      return;
    }
    const check = validatePassword(form.next);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    if (form.next !== form.confirm) {
      setError("새 비밀번호가 서로 다릅니다.");
      return;
    }
    if (form.next === form.current) {
      setError("새 비밀번호가 현재 비밀번호와 같습니다.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: form.current,
          newPassword: form.next,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? `비밀번호를 바꾸지 못했습니다. (${res.status})`);
        return;
      }
      close();
      setDone(true);
    } catch {
      setError("서버에 연결할 수 없습니다.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="header-side-password">
        <button
          type="button"
          className="header-side-password-btn"
          onClick={() => {
            setDone(false);
            setOpen(true);
          }}
        >
          비밀번호 변경
        </button>
        {done ? (
          <p className="header-side-password-ok" role="status">
            비밀번호가 변경되었습니다.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form className="header-side-password" onSubmit={handleSubmit}>
      <p className="header-side-label">비밀번호 변경</p>
      <input
        type="password"
        className="header-side-password-input"
        placeholder="현재 비밀번호"
        autoComplete="current-password"
        value={form.current}
        onChange={(e) => setForm((p) => ({ ...p, current: e.target.value }))}
        autoFocus
      />
      <input
        type="password"
        className="header-side-password-input"
        placeholder="새 비밀번호 (8자 이상)"
        autoComplete="new-password"
        value={form.next}
        onChange={(e) => setForm((p) => ({ ...p, next: e.target.value }))}
      />
      <input
        type="password"
        className="header-side-password-input"
        placeholder="새 비밀번호 확인"
        autoComplete="new-password"
        value={form.confirm}
        onChange={(e) => setForm((p) => ({ ...p, confirm: e.target.value }))}
      />
      {error ? (
        <p className="header-side-password-err" role="alert">
          {error}
        </p>
      ) : null}
      <div className="logout-popover-actions">
        <button
          type="button"
          className="logout-popover-cancel"
          onClick={close}
          disabled={saving}
        >
          취소
        </button>
        <button
          type="submit"
          className="header-side-password-save"
          disabled={saving}
        >
          {saving ? "변경 중…" : "변경"}
        </button>
      </div>
    </form>
  );
}
