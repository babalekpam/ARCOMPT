// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Appels de l'application au module « pièces & IA » de l'API existante.
 * Aucun point d'entrée nouveau : ce sont ceux qu'utilise le web.
 *
 *   POST /v1/documents                      dépôt (multipart, champ « file »)
 *   GET  /v1/documents/:id                  état de la pièce
 *   POST /v1/documents/:id/extract          lecture, si aucun traitement n'a été mis en file
 *   POST /v1/documents/:id/propose          proposition (relevé : rapprochements)
 *   GET  /v1/proposals?status=&route=ALL    liste des pièces (dérivée) et file de revue
 *   POST /v1/proposals/:id/validate|correct|reject   décision humaine
 *   GET  /v1/accounts?q=&postable=true      choix du compte dans la correction
 */
import type { ApiClient } from "./api";
import type { OutboxItem, UploadResponse, UploadTransport } from "./outbox";
import type { Account, DecisionResult, DocumentRecord, ProposalLine, ProposalRecord, ReviewQueueGroup, UploadResult } from "./types";

export const PROPOSAL_STATUSES = ["PENDING", "VALIDATED", "CORRECTED", "REJECTED"] as const;

export function uploadResponseOf(result: UploadResult): UploadResponse {
  return {
    documentId: result.document.id,
    duplicate: result.duplicate,
    manualCapture: result.capture === "MANUAL",
    serverJobQueued: typeof result.jobId === "string" && result.jobId.length > 0,
  };
}

/**
 * Transport de la file d'envoi : multipart POST /v1/documents, dans le dossier
 * de la capture (jamais celui affiché à l'écran au moment de l'envoi).
 * `bodyFor` construit le corps multipart (fichier de l'appareil en React Native,
 * octets en test).
 */
export function documentUploadTransport(api: ApiClient, bodyFor: (item: OutboxItem) => Promise<unknown>): UploadTransport {
  return async (item) => {
    const body = await bodyFor(item);
    const result = await api.request<UploadResult>("/documents", { method: "POST", tenantId: item.tenantId, body });
    return uploadResponseOf(result);
  };
}

export async function listGroups(api: ApiClient, tenantId: string, limit = 200): Promise<ReviewQueueGroup[]> {
  const parts = await Promise.all(PROPOSAL_STATUSES.map((status) => api.request<ReviewQueueGroup[]>("/proposals", { tenantId, query: { status, route: "ALL", limit } })));
  return parts.flat();
}

export async function pendingGroups(api: ApiClient, tenantId: string): Promise<ReviewQueueGroup[]> {
  return api.request<ReviewQueueGroup[]>("/proposals", { tenantId, query: { status: "PENDING", route: "ALL", limit: 200 } });
}

export function getDocument(api: ApiClient, tenantId: string, id: string): Promise<DocumentRecord> {
  return api.request<DocumentRecord>(`/documents/${encodeURIComponent(id)}`, { tenantId });
}

/** Propositions d'une pièce, toutes décisions confondues. */
export async function proposalsForDocument(api: ApiClient, tenantId: string, documentId: string): Promise<ProposalRecord[]> {
  const groups = await listGroups(api, tenantId);
  const seen = new Map<string, ProposalRecord>();
  for (const g of groups) if (g.document?.id === documentId) for (const p of g.proposals) seen.set(p.id, p);
  return [...seen.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/**
 * Lecture à la demande, comme les boutons « Extraire » puis « Proposer » du web,
 * quand le serveur n'a mis aucun traitement en file (API sans file de travaux).
 * Les refus d'offre (403 PLAN_UPGRADE_REQUIRED) remontent tels quels.
 */
export async function startReading(api: ApiClient, tenantId: string, doc: DocumentRecord): Promise<void> {
  if (doc.status === "UPLOADED") await api.request(`/documents/${encodeURIComponent(doc.id)}/extract`, { method: "POST", tenantId });
  const fresh = await getDocument(api, tenantId, doc.id);
  if (fresh.status === "EXTRACTED") await api.request(`/documents/${encodeURIComponent(doc.id)}/propose`, { method: "POST", tenantId });
}

export function validateProposal(api: ApiClient, tenantId: string, id: string): Promise<DecisionResult> {
  return api.request<DecisionResult>(`/proposals/${encodeURIComponent(id)}/validate`, { method: "POST", tenantId });
}

export function correctProposal(api: ApiClient, tenantId: string, id: string, lines: ProposalLine[]): Promise<DecisionResult> {
  return api.request<DecisionResult>(`/proposals/${encodeURIComponent(id)}/correct`, { method: "POST", tenantId, json: { lines } });
}

export function rejectProposal(api: ApiClient, tenantId: string, id: string, reason?: string): Promise<ProposalRecord> {
  return api.request<ProposalRecord>(`/proposals/${encodeURIComponent(id)}/reject`, { method: "POST", tenantId, json: reason?.trim() ? { reason: reason.trim() } : {} });
}

export async function searchAccounts(api: ApiClient, tenantId: string, q: string): Promise<Account[]> {
  const data = await api.request<{ accounts: Account[] }>("/accounts", { tenantId, query: { q: q.trim() || undefined, postable: "true" } });
  return data.accounts.slice(0, 20);
}

/** Les rôles qui peuvent décider d'une proposition côté serveur (requireRole OWNER, ACCOUNTANT). */
export function canDecide(role: string): boolean {
  return role === "OWNER" || role === "ACCOUNTANT";
}

/** Les rôles qui peuvent déposer une pièce (requireRole OWNER, ACCOUNTANT, CASHIER). */
export function canCapture(role: string): boolean {
  return role === "OWNER" || role === "ACCOUNTANT" || role === "CASHIER";
}
