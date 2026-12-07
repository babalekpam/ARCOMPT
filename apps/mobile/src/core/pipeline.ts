// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * État d'une pièce dans la chaîne de capture, tel que l'écran l'affiche.
 *
 * L'API n'expose pas de liste des pièces (pas de GET /documents) : comme le web
 * (apps/web/components/documents/queries.ts), la liste est dérivée de la file
 * de revue interrogée sur tous les statuts. Une pièce sans proposition encore
 * (lecture en cours, lecture impossible) n'y figure pas : l'application
 * complète avec les pièces envoyées depuis cet appareil, relues une à une par
 * GET /documents/:id.
 */
import type { OutboxItem } from "./outbox";
import type { DocumentRecord, ProposalRecord, ReviewQueueGroup } from "./types";

export type PipelineState =
  /** Capture encore sur l'appareil (voir l'état de la file). */
  | "ON_DEVICE"
  /** Offre sans lecture automatique : pièce enregistrée, saisie manuelle. */
  | "MANUAL"
  /** Envoyée depuis l'appareil sans file de traitement côté serveur : la lecture se lance depuis l'application, comme le bouton du web. */
  | "TO_READ"
  | "EXTRACTING"
  | "EXTRACTION_FAILED"
  /** Proposition prête, validation en un geste. */
  | "PROPOSAL_READY"
  /** Proposition dans la file de revue (contrôles en alerte ou confiance faible). */
  | "IN_REVIEW"
  /** Relevé lu, aucun rapprochement sûr à proposer. */
  | "NOTHING_TO_MATCH"
  | "VALIDATED"
  | "REJECTED";

export interface PipelineView {
  state: PipelineState;
  /** Motif lisible du serveur (lecture impossible, relevé sans rapprochement). */
  reason: string | null;
  pending: number;
}

export function pipelineState(doc: DocumentRecord, proposals: ProposalRecord[], opts: { manualCapture?: boolean; clientStartsReading?: boolean } = {}): PipelineView {
  const own = proposals;
  const pending = own.filter((p) => p.status === "PENDING");
  if (doc.status === "EXTRACTION_FAILED" || doc.extracted?.failure) {
    return { state: "EXTRACTION_FAILED", reason: doc.extracted?.failure?.message ?? null, pending: 0 };
  }
  if (pending.length > 0) {
    const ready = pending.every((p) => p.route === "ONE_TAP_VALIDATION");
    return { state: ready ? "PROPOSAL_READY" : "IN_REVIEW", reason: null, pending: pending.length };
  }
  if (doc.status === "POSTED" || own.some((p) => p.status === "VALIDATED" || p.status === "CORRECTED")) {
    return { state: "VALIDATED", reason: null, pending: 0 };
  }
  if (doc.status === "REJECTED" || (own.length > 0 && own.every((p) => p.status === "REJECTED"))) {
    return { state: "REJECTED", reason: null, pending: 0 };
  }
  const matching = doc.extracted?.matching;
  if (doc.extracted?.document_type === "BANK_STATEMENT" && matching && matching.proposed === 0 && (doc.status === "EXTRACTED" || doc.status === "PROPOSED")) {
    return { state: "NOTHING_TO_MATCH", reason: matching.reason ?? null, pending: 0 };
  }
  if (doc.status === "UPLOADED" && opts.manualCapture) return { state: "MANUAL", reason: null, pending: 0 };
  if ((doc.status === "UPLOADED" || doc.status === "EXTRACTED") && opts.clientStartsReading) return { state: "TO_READ", reason: null, pending: 0 };
  return { state: "EXTRACTING", reason: null, pending: 0 };
}

export interface DocumentListItem {
  document: DocumentRecord;
  proposals: ProposalRecord[];
  view: PipelineView;
}

/** Groupes de la file de revue (tous statuts) + pièces relues de l'appareil → une ligne par pièce, la plus récente d'abord. */
export function buildDocumentList(groups: ReviewQueueGroup[], localDocuments: DocumentRecord[], outbox: OutboxItem[]): DocumentListItem[] {
  const byId = new Map<string, { document: DocumentRecord; proposals: Map<string, ProposalRecord> }>();
  for (const g of groups) {
    if (!g.document) continue; // dépenses de caisse sans pièce : hors périmètre
    const entry = byId.get(g.document.id) ?? { document: g.document, proposals: new Map() };
    for (const p of g.proposals) entry.proposals.set(p.id, p);
    byId.set(g.document.id, entry);
  }
  for (const d of localDocuments) {
    const entry = byId.get(d.id);
    // La relecture directe est plus fraîche que la copie embarquée dans la file de revue.
    if (entry) entry.document = d;
    else byId.set(d.id, { document: d, proposals: new Map() });
  }
  const manual = new Set(outbox.filter((i) => i.manualCapture && i.documentId).map((i) => i.documentId!));
  const clientReads = new Set(outbox.filter((i) => !i.manualCapture && !i.serverJobQueued && i.documentId).map((i) => i.documentId!));
  return [...byId.values()]
    .map(({ document, proposals }) => {
      const list = [...proposals.values()];
      return { document, proposals: list, view: pipelineState(document, list, { manualCapture: manual.has(document.id), clientStartsReading: clientReads.has(document.id) }) };
    })
    .sort((a, b) => (a.document.createdAt < b.document.createdAt ? 1 : a.document.createdAt > b.document.createdAt ? -1 : 0));
}

/** Pièces envoyées depuis l'appareil à relire : celles qui ne sont pas (encore) dans la file de revue. */
export function documentsToRefresh(groups: ReviewQueueGroup[], outbox: OutboxItem[], tenantId: string): string[] {
  const known = new Set(groups.flatMap((g) => (g.document ? [g.document.id] : [])));
  return [...new Set(outbox.filter((i) => i.tenantId === tenantId && i.state === "UPLOADED" && i.documentId && !known.has(i.documentId)).map((i) => i.documentId!))];
}

/** Une pièce en lecture appelle un nouveau coup d'œil ; les autres états sont stables. */
export function isSettled(view: PipelineView): boolean {
  return view.state !== "EXTRACTING";
}
