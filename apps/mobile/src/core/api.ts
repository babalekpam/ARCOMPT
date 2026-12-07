// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Client HTTP de l'API ARCOMPT, sans dépendance React Native : `fetch` et la
 * source du jeton sont injectés, ce qui permet de le tester contre l'API réelle
 * en processus (voir apps/api/src/mobile-capture-flow.integration.test.ts).
 *
 * En-têtes, comme l'application web (apps/web/lib/auth.ts, buildHeaders) :
 *   Authorization: Bearer <jeton de session Clerk>
 *   X-Tenant-Id: <dossier choisi>       (vide pour /session/memberships)
 *   X-Arcompt-Mfa: <preuve MFA>         (si l'utilisateur a vérifié son second facteur)
 * En mode dev (API locale AUTH_MODE=dev, build de développement seulement) :
 *   X-User-Id / X-Organization-Id / X-Roles à la place du jeton.
 */

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

/** Erreur renvoyée par l'API : statut HTTP, code et message lisible du serveur. */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(readonly status: number, readonly code: string, message: string, readonly details: unknown = null) {
    super(message);
  }
}

/** Échec réseau (hors ligne, DNS, coupure) : la requête n'a pas reçu de réponse. */
export class NetworkError extends Error {
  override name = "NetworkError";
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export type AuthMaterial =
  | { mode: "clerk"; token: string | null; mfaProof?: string | null }
  | { mode: "dev"; userId: string; organizationId?: string | null; roles?: string | null };

export interface ApiClientOptions {
  /** Base de l'API, par exemple https://api.arcompt.com/v1 ou http://10.0.2.2:3001/v1. */
  baseUrl: string;
  fetch: FetchLike;
  /** Lue à chaque requête : le jeton Clerk expire toutes les minutes. */
  auth: () => Promise<AuthMaterial>;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "DELETE";
  /** Dossier (X-Tenant-Id). `null` envoie un en-tête vide, comme le web pour /session/memberships. */
  tenantId: string | null;
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  /** Corps déjà construit (multipart). */
  body?: unknown;
}

export function buildHeaders(auth: AuthMaterial, tenantId: string | null): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json", "x-tenant-id": tenantId ?? "" };
  if (auth.mode === "dev") {
    h["x-user-id"] = auth.userId;
    if (auth.organizationId) h["x-organization-id"] = auth.organizationId;
    if (auth.roles) h["x-roles"] = auth.roles;
  } else {
    if (auth.token) h.authorization = `Bearer ${auth.token}`;
    if (auth.mfaProof) h["x-arcompt-mfa"] = auth.mfaProof;
  }
  return h;
}

export function joinUrl(base: string, path: string, query?: RequestOptions["query"]): string {
  const url = `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  const qs = Object.entries(query ?? {})
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  return qs ? `${url}?${qs}` : url;
}

export class ApiClient {
  constructor(private readonly opts: ApiClientOptions) {}

  get baseUrl(): string {
    return this.opts.baseUrl;
  }

  async request<T>(path: string, options: RequestOptions): Promise<T> {
    const auth = await this.opts.auth();
    const headers = buildHeaders(auth, options.tenantId);
    let body: unknown;
    if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.json);
    } else if (options.body !== undefined) {
      body = options.body; // multipart : fetch pose lui-même la frontière
    }
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.opts.fetch(joinUrl(this.opts.baseUrl, path, options.query), { method: options.method ?? "GET", headers, ...(body !== undefined ? { body } : {}) });
    } catch (e) {
      throw new NetworkError(e instanceof Error ? e.message : String(e));
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const err = (parsed as { error?: Partial<ApiErrorBody> } | null)?.error;
      throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? "", err?.details ?? null);
    }
    return parsed as T;
  }
}
