// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { describe, expect, it } from "vitest";
import type { OutboxItem } from "./outbox";
import { buildDocumentList, documentsToRefresh, isSettled, pipelineState } from "./pipeline";
import { availableActions, buildCorrection, proposalTotals, toEditableLines } from "./review";
import type { DocumentRecord, ProposalRecord } from "./types";

const T = "11111111-1111-4111-8111-111111111111";
const doc = (over: Partial<DocumentRecord> = {}): DocumentRecord => ({
  id: "d1", tenantId: T, entryId: null, sha256: "a".repeat(64), mimeType: "application/pdf", sizeBytes: 10, filename: "f.pdf",
  source: "UPLOAD", status: "UPLOADED", extracted: null, createdAt: "2026-12-07T10:00:00Z", ...over,
});
const prop = (over: Partial<ProposalRecord> = {}): ProposalRecord => ({
  id: "p1", documentId: "d1", source: "UPLOAD", kind: "ENTRY", extraction: null,
  proposal: { journal_code: "AC", date: "2026-12-01", label: "Achat", lines: [{ account_number: "6057", debit: "100.0000" }, { account_number: "401", credit: "100.0000" }], confidence: 0.9, rationale: "", alternatives: [] },
  confidence: 0.9, guardIssues: [], route: "ONE_TAP_VALIDATION", status: "PENDING", entryId: null, correction: null, createdAt: "2026-12-07T10:01:00Z", ...over,
});

describe("état de la pièce dans la chaîne de capture", () => {
  it("lecture en cours, prête, en revue, validée, rejetée", () => {
    expect(pipelineState(doc(), []).state).toBe("EXTRACTING");
    expect(pipelineState(doc({ status: "PROPOSED" }), [prop()])).toEqual({ state: "PROPOSAL_READY", reason: null, pending: 1 });
    expect(pipelineState(doc({ status: "PROPOSED" }), [prop({ route: "REVIEW_QUEUE" })]).state).toBe("IN_REVIEW");
    expect(pipelineState(doc({ status: "POSTED" }), [prop({ status: "VALIDATED" })]).state).toBe("VALIDATED");
    expect(pipelineState(doc({ status: "PROPOSED" }), [prop({ status: "REJECTED" })]).state).toBe("REJECTED");
  });

  it("lecture impossible : motif lisible du serveur", () => {
    const failed = doc({ status: "EXTRACTION_FAILED", extracted: { failure: { code: "PDF_TOO_MANY_PAGES", message: "Le PDF compte 12 pages ; la lecture automatique est limitée à 10 pages." } } as DocumentRecord["extracted"] });
    expect(pipelineState(failed, [])).toEqual({ state: "EXTRACTION_FAILED", reason: "Le PDF compte 12 pages ; la lecture automatique est limitée à 10 pages.", pending: 0 });
  });

  it("offre sans lecture automatique : saisie manuelle, pas « lecture en cours »", () => {
    expect(pipelineState(doc(), [], { manualCapture: true }).state).toBe("MANUAL");
  });

  it("relevé bancaire : rapprochements en attente, ou aucun rapprochement avec le motif", () => {
    expect(pipelineState(doc({ status: "PROPOSED" }), [prop({ kind: "MATCH", route: "REVIEW_QUEUE" })]).state).toBe("IN_REVIEW");
    const none = doc({ status: "EXTRACTED", extracted: { document_type: "BANK_STATEMENT", matching: { lines: 4, proposed: 0, unmatched: 4, reason: "Compte de trésorerie introuvable" } } as DocumentRecord["extracted"] });
    expect(pipelineState(none, [])).toMatchObject({ state: "NOTHING_TO_MATCH", reason: "Compte de trésorerie introuvable" });
  });

  it("liste : file de revue + pièces envoyées depuis l'appareil, sans doublon, la plus récente d'abord", () => {
    const uploaded = { tenantId: T, state: "UPLOADED", documentId: "d2", manualCapture: true } as OutboxItem;
    const groups = [{ document: doc(), proposals: [prop()] }, { document: null, proposals: [prop({ id: "cash", documentId: null })] }];
    expect(documentsToRefresh(groups, [uploaded, { ...uploaded, documentId: "d1" }], T)).toEqual(["d2"]);
    const list = buildDocumentList(groups, [doc({ id: "d2", createdAt: "2026-12-07T11:00:00Z" })], [uploaded]);
    expect(list.map((i) => [i.document.id, i.view.state])).toEqual([["d2", "MANUAL"], ["d1", "PROPOSAL_READY"]]);
  });

  it("sans file de traitement serveur, une pièce envoyée depuis l'appareil est « à lire », pas « en cours »", () => {
    const sent = { tenantId: T, state: "UPLOADED", documentId: "d3", manualCapture: false, serverJobQueued: false } as OutboxItem;
    const queued = { ...sent, documentId: "d4", serverJobQueued: true };
    const list = buildDocumentList([], [doc({ id: "d3" }), doc({ id: "d4" }), doc({ id: "d5" })], [sent, queued]);
    expect(Object.fromEntries(list.map((i) => [i.document.id, i.view.state]))).toEqual({ d3: "TO_READ", d4: "EXTRACTING", d5: "EXTRACTING" });
    expect(isSettled(list.find((i) => i.document.id === "d3")!.view)).toBe(true);
  });
});

describe("revue : mêmes règles que le web", () => {
  it("actions selon la proposition", () => {
    expect(availableActions(prop())).toEqual({ validate: true, correct: true, reject: true });
    expect(availableActions(prop({ route: "REJECTED" }))).toEqual({ validate: false, correct: true, reject: true });
    expect(availableActions(prop({ kind: "MATCH" }))).toEqual({ validate: true, correct: false, reject: true });
    expect(availableActions(prop({ status: "VALIDATED" }))).toEqual({ validate: false, correct: false, reject: false });
  });

  it("correction : deux lignes, compte imputable, un seul montant, équilibre", () => {
    const lines = toEditableLines(prop().proposal.lines);
    expect(buildCorrection(lines)).toEqual({ ok: true, lines: [{ account_number: "6057", debit: "100.0000" }, { account_number: "401", credit: "100.0000" }] });
    expect(buildCorrection(lines.slice(0, 1))).toEqual({ ok: false, error: "MIN_LINES" });
    expect(buildCorrection([{ ...lines[0]!, account_number: "0" }, lines[1]!])).toEqual({ ok: false, error: "ACCOUNT" });
    expect(buildCorrection([{ ...lines[0]!, credit: "5" }, lines[1]!])).toEqual({ ok: false, error: "AMOUNT" });
    expect(buildCorrection([{ ...lines[0]!, debit: "1 000,5" }, lines[1]!])).toEqual({ ok: false, error: "UNBALANCED" });
    expect(proposalTotals([{ debit: "1000.5" }, { credit: "1000.5000" }])).toEqual({ debit: "1000.5000", credit: "1000.5000", balanced: true });
  });
});
