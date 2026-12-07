// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Session : client API, dossier actif (X-Tenant-Id sur chaque appel), preuve
 * de double authentification. Même parcours que le web :
 * GET /v1/session/memberships, puis choix du dossier ; compte suspendu,
 * double authentification exigée et absence de dossier affichent le message
 * du serveur, jamais un plantage.
 */
import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiClient, type FetchLike } from "../core/api";
import { describeError, type Notice } from "../core/errors";
import { resolveSession, type Dossier, type SessionDecision } from "../core/session";
import { API_URL } from "../native/config";
import { useAuthBridge } from "./auth";
import { useI18n } from "./i18n";

const DOSSIER_KEY = "arcompt.dossier";
const MFA_KEY = "arcompt.mfaProof";

export type SessionStatus =
  | { kind: "signed-out" }
  | { kind: "loading" }
  | SessionDecision;

interface SessionValue {
  api: ApiClient;
  status: SessionStatus;
  dossier: Dossier | null;
  dossiers: Dossier[];
  refresh: () => Promise<void>;
  select: (d: Dossier) => Promise<void>;
  verifyMfa: (code: string) => Promise<Notice | null>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error("Session missing");
  return v;
}

const nativeFetch: FetchLike = (url, init) => fetch(url, init as RequestInit);

async function loadProof(): Promise<string | null> {
  try {
    const raw = await SecureStore.getItemAsync(MFA_KEY);
    if (!raw) return null;
    const { proof, expiresAt } = JSON.parse(raw) as { proof: string; expiresAt: string };
    return Date.parse(expiresAt) > Date.now() ? proof : null;
  } catch {
    return null;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const bridge = useAuthBridge();
  const { t } = useI18n();
  const proofRef = useRef<string | null>(null);
  const bridgeRef = useRef(bridge);
  bridgeRef.current = bridge;
  const [status, setStatus] = useState<SessionStatus>({ kind: "loading" });

  const api = useMemo(() => new ApiClient({
    baseUrl: API_URL,
    fetch: nativeFetch,
    auth: () => bridgeRef.current.material(proofRef.current),
  }), []);

  const refresh = useCallback(async () => {
    if (!bridgeRef.current.signedIn) {
      setStatus({ kind: "signed-out" });
      return;
    }
    setStatus({ kind: "loading" });
    const dev = bridgeRef.current.devDossier;
    if (dev) {
      setStatus({ kind: "selected", dossier: dev, dossiers: [dev] });
      return;
    }
    proofRef.current = await loadProof();
    const remembered = await SecureStore.getItemAsync(DOSSIER_KEY).catch(() => null);
    setStatus(await resolveSession(api, t, remembered));
  }, [api, t]);

  useEffect(() => {
    if (!bridge.ready) return;
    void refresh();
  }, [bridge.ready, bridge.signedIn, bridge.devDossier?.id, refresh]);

  const select = useCallback(async (d: Dossier) => {
    await SecureStore.setItemAsync(DOSSIER_KEY, d.id);
    setStatus((s) => {
      const dossiers = s.kind === "selected" || s.kind === "pick" ? s.dossiers : [d];
      return { kind: "selected", dossier: d, dossiers };
    });
  }, []);

  const verifyMfa = useCallback(async (code: string): Promise<Notice | null> => {
    try {
      const r = await api.request<{ proof: string; expiresAt: string }>("/security/mfa/verify", { method: "POST", tenantId: null, json: { code: code.trim() } });
      await SecureStore.setItemAsync(MFA_KEY, JSON.stringify({ proof: r.proof, expiresAt: r.expiresAt }));
      proofRef.current = r.proof;
      await refresh();
      return null;
    } catch (e) {
      return describeError(e, t);
    }
  }, [api, refresh, t]);

  const signOut = useCallback(async () => {
    proofRef.current = null;
    await SecureStore.deleteItemAsync(MFA_KEY).catch(() => undefined);
    await SecureStore.deleteItemAsync(DOSSIER_KEY).catch(() => undefined);
    await bridgeRef.current.signOut();
    setStatus({ kind: "signed-out" });
  }, []);

  const value = useMemo<SessionValue>(() => ({
    api,
    status,
    dossier: status.kind === "selected" ? status.dossier : null,
    dossiers: status.kind === "selected" || status.kind === "pick" ? status.dossiers : [],
    refresh,
    select,
    verifyMfa,
    signOut,
  }), [api, status, refresh, select, verifyMfa, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
