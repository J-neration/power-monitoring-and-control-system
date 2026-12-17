import { API_BASE } from "./config";
import type { Site } from "./shared/types/site";

export type Role = "ADMIN" | "CLIENT" | "SITE" | "VIEWER" | "INSPECTOR";

export type User = {
  username: string;
  role: Role;
  clientKey?: string | null;
  siteId?: string | null;
};

/** status 0 = 서버에 닿지 못함(꺼짐·네트워크·시간 초과) */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 15_000;

async function request<T>(
  path: string,
  options: { method?: "GET" | "POST"; token?: string; body?: unknown } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      headers: {
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(res.status, data?.message ?? "요청을 처리하지 못했습니다.");
    }
    return data as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(0, "서버에 연결할 수 없습니다.");
  } finally {
    clearTimeout(timer);
  }
}

export const login = (username: string, password: string) =>
  request<{ token: string; user: User }>("/auth/login", {
    method: "POST",
    body: { username, password },
  });

export const fetchMe = (token: string) => request<{ user: User }>("/auth/me", { token });

export const fetchSites = async (token: string): Promise<Site[]> => {
  const { sites } = await request<{ sites: (Omit<Site, "id"> & { siteId: string })[] }>("/sites", {
    token,
  });
  return sites.map(({ siteId, ...site }) => ({ ...site, id: siteId }));
};
