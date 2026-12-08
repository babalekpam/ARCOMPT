// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Pont d'authentification : Clerk (même instance que le web, jetons dans
 * SecureStore via le tokenCache) ou, dans un build de développement
 * uniquement, l'identité en en-têtes de l'API locale en AUTH_MODE=dev.
 */
import { useAuth } from "@clerk/expo";
import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AuthMaterial } from "../core/api";
import type { Dossier } from "../core/session";

export interface DevIdentity {
  userId: string;
  /** Dossier : en AUTH_MODE=dev, l'API exige X-Tenant-Id et n'expose pas la liste des adhésions (comme le cookie dev du web). */
  tenantId: string;
  organizationId: string | null;
  roles: string | null;
}

export interface AuthBridge {
  mode: "clerk" | "dev";
  ready: boolean;
  signedIn: boolean;
  /** Matériel d'authentification pour une requête (jeton Clerk frais à chaque appel). */
  material: (mfaProof: string | null) => Promise<AuthMaterial>;
  signOut: () => Promise<void>;
  /** Connexion de développement : dossier saisi à la connexion. */
  devDossier: Dossier | null;
  /** Connexion de développement seulement. */
  devSignIn?: (identity: DevIdentity) => Promise<void>;
}

const AuthContext = createContext<AuthBridge | null>(null);

export function useAuthBridge(): AuthBridge {
  const v = useContext(AuthContext);
  if (!v) throw new Error("AuthBridge missing");
  return v;
}

export function ClerkAuthBridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const value = useMemo<AuthBridge>(() => ({
    mode: "clerk",
    ready: isLoaded,
    signedIn: isLoaded && isSignedIn === true,
    material: async (mfaProof) => ({ mode: "clerk", token: await getToken(), mfaProof }),
    signOut: async () => { await signOut(); },
    devDossier: null,
  }), [isLoaded, isSignedIn, getToken, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

const DEV_KEY = "arcompt.devIdentity";

export function DevAuthBridge({ children }: { children: ReactNode }) {
  const [identity, setIdentity] = useState<DevIdentity | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    SecureStore.getItemAsync(DEV_KEY)
      .then((raw) => {
        const parsed = raw ? (JSON.parse(raw) as Partial<DevIdentity>) : null;
        if (parsed?.userId && parsed.tenantId) setIdentity(parsed as DevIdentity);
      })
      .catch(() => undefined)
      .finally(() => setReady(true));
  }, []);
  const devSignIn = useCallback(async (id: DevIdentity) => {
    await SecureStore.setItemAsync(DEV_KEY, JSON.stringify(id));
    setIdentity(id);
  }, []);
  const value = useMemo<AuthBridge>(() => ({
    mode: "dev",
    ready,
    signedIn: identity !== null,
    material: async () => identity
      ? { mode: "dev", userId: identity.userId, organizationId: identity.organizationId, roles: identity.roles }
      : { mode: "clerk", token: null },
    signOut: async () => { await SecureStore.deleteItemAsync(DEV_KEY); setIdentity(null); },
    devDossier: identity ? { id: identity.tenantId, role: (identity.roles ?? "OWNER").split(",")[0]!.trim().toUpperCase(), name: null } : null,
    devSignIn,
  }), [identity, ready, devSignIn]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
