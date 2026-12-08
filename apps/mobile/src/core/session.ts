// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Choix du dossier après connexion, sur le modèle de la page d'arrivée web
 * (apps/web/app/api/session/landing/route.ts) :
 *   GET /v1/session/memberships avec X-Tenant-Id vide ;
 *   compte suspendu, second facteur exigé, session invalide : le message du
 *     serveur est affiché, jamais un plantage ;
 *   aucun dossier : création du premier dossier sur le web (`canBootstrap`) ou
 *     attente d'une invitation ;
 *   un seul dossier, ou le dernier choisi encore autorisé : sélection directe.
 * Toute autorisation vient de l'API : le choix local n'est qu'une préférence.
 */
import type { ApiClient } from "./api";
import { describeError, type Notice, type Translate } from "./errors";
import type { Memberships } from "./types";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Dossier {
  id: string;
  role: string;
  name: string | null;
}

export type SessionDecision =
  | { kind: "selected"; dossier: Dossier; dossiers: Dossier[] }
  | { kind: "pick"; dossiers: Dossier[] }
  /** Aucun dossier. `canBootstrap` : l'utilisateur peut créer son premier dossier sur le web. */
  | { kind: "no-dossier"; canBootstrap: boolean }
  | { kind: "blocked"; notice: Notice };

export function decide(memberships: Memberships, names: Map<string, string>, remembered: string | null): SessionDecision {
  const dossiers = memberships.companies
    .filter((c) => UUID_RE.test(c.id))
    .map((c) => ({ id: c.id, role: c.role, name: names.get(c.id) ?? null }));
  if (dossiers.length === 0) return { kind: "no-dossier", canBootstrap: memberships.canBootstrap === true };
  const keep = dossiers.find((d) => d.id === remembered) ?? (dossiers.length === 1 ? dossiers[0] : undefined);
  return keep ? { kind: "selected", dossier: keep, dossiers } : { kind: "pick", dossiers };
}

/**
 * Noms lisibles des dossiers : GET /v1/portal/org/companies, réservé aux rôles
 * d'organisation. En cas de refus, les dossiers restent identifiés par leur
 * identifiant abrégé et leur rôle : ce n'est pas une erreur.
 */
export async function loadDossierNames(api: ApiClient, tenantId: string): Promise<Map<string, string>> {
  try {
    const data = await api.request<{ companies?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>>("/portal/org/companies", { tenantId });
    const list = Array.isArray(data) ? data : (data.companies ?? []);
    return new Map(list.filter((c) => c && typeof c.id === "string" && typeof c.name === "string").map((c) => [c.id, c.name]));
  } catch {
    return new Map();
  }
}

export async function resolveSession(api: ApiClient, t: Translate, remembered: string | null): Promise<SessionDecision> {
  let memberships: Memberships;
  try {
    memberships = await api.request<Memberships>("/session/memberships", { tenantId: null });
  } catch (e) {
    return { kind: "blocked", notice: describeError(e, t) };
  }
  const first = memberships.companies.find((c) => UUID_RE.test(c.id));
  const names = first ? await loadDossierNames(api, remembered && memberships.companies.some((c) => c.id === remembered) ? remembered : first.id) : new Map<string, string>();
  return decide(memberships, names, remembered);
}

export function dossierLabel(d: Dossier): string {
  return d.name ?? `${d.id.slice(0, 8)}…`;
}
