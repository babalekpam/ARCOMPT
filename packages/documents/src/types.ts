// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import type { DocumentExtraction, EntryProposal, GuardIssue, StatementLine } from "@arcompt/ai-gateway";
import type { Sql } from "postgres";

export interface TenantContext {
  tenantId: string;
  userId: string;
  organizationId?: string;
}

export type DocumentSource = "UPLOAD" | "WHATSAPP" | "EMAIL" | "BANK";
/** EXTRACTION_FAILED : lecture impossible (PDF illisible, trop de pages, échec du modèle) ; motif dans extracted.failure. */
export type DocumentStatus = "UPLOADED" | "EXTRACTED" | "EXTRACTION_FAILED" | "PROPOSED" | "POSTED" | "REJECTED";
export type ProposalKind = "ENTRY" | "CATEGORIZATION" | "MATCH";
export type ProposalRoute = "ONE_TAP_VALIDATION" | "REVIEW_QUEUE" | "REJECTED";
export type ProposalStatus = "PENDING" | "VALIDATED" | "CORRECTED" | "REJECTED";

/** Données lues par l'IA, enrichies des contrôles ; jamais une vérité comptable. */
export interface ExtractedData extends DocumentExtraction {
  duplicate_key?: string | null;
  duplicate_of?: { document_id?: string; proposal_id?: string } | null;
  issues?: GuardIssue[];
  /** Échec de lecture, affiché à l'utilisateur (statut EXTRACTION_FAILED). */
  failure?: { code: string; message: string } | null;
  /** Relevé bancaire : résultat de la recherche d'appariements. */
  matching?: StatementMatchingSummary | null;
  extracted_at?: string;
  prompt_version?: string;
}

export interface StatementMatchingSummary {
  treasury_account_id: string | null;
  treasury_account_number: string | null;
  lines: number;
  proposed: number;
  already_reconciled: number;
  unmatched: number;
  reason: string | null;
}

/** Appariement proposé entre une ligne de relevé lue sur la pièce et une ligne du grand livre. */
export interface MatchProposal {
  treasury_account_id: string;
  treasury_account_number: string;
  statement_line: StatementLine;
  /** Montant signé du point de vue de l'entreprise (encaissement positif). */
  signed_amount: string;
  ledger_line_id: string;
  entry_id: string;
  entry_number: number | null;
  entry_label: string;
  entry_date: string;
  journal_code: string;
  partner_name: string | null;
  score: number;
  date_delta: number;
  label_similarity: number;
}

export interface DocumentRecord {
  id: string;
  tenantId: string;
  entryId: string | null;
  storageKey: string;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  filename: string | null;
  source: DocumentSource;
  status: DocumentStatus;
  extracted: ExtractedData | null;
  uploadedBy: string;
  createdAt: string;
}

/** Ligne de proposition : EntryProposal + tiers résolu côté serveur. */
export type ProposalLine = EntryProposal["lines"][number] & { partner_id?: string; partner_name?: string; account_label?: string };

export interface StoredProposal extends Omit<EntryProposal, "lines"> {
  lines: ProposalLine[];
  reference?: string | null;
  /** Origine de la catégorisation : règle du dossier, mémoire, modèle. */
  categorized_by?: "RULE" | "MEMORY" | "LLM" | "MANUAL";
  /** Proposition MATCH : appariement à valider (aucune ligne d'écriture). */
  match?: MatchProposal;
}

export interface ProposalRecord {
  id: string;
  tenantId: string;
  documentId: string | null;
  source: DocumentSource;
  kind: ProposalKind;
  extraction: ExtractedData | null;
  proposal: StoredProposal;
  confidence: number;
  guardIssues: GuardIssue[];
  route: ProposalRoute;
  status: ProposalStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  entryId: string | null;
  correction: ProposalLine[] | null;
  createdAt: string;
}

/**
 * Pont capture → achats : à la validation (ou à la correction validée) d'une
 * proposition d'écriture d'achat, le module Achats crée le document d'achat
 * comptabilisé correspondant, rattaché à la pièce et à l'écriture déjà passée
 * par la validation (aucune écriture nouvelle). Sans ce document, aucun
 * règlement fournisseur ne peut être affecté à la facture capturée.
 */
export interface PurchaseBridgeLine {
  accountNumber: string;
  label: string;
  net: string;
  vatCode?: string | null;
}

export interface PurchaseBridgeInput {
  documentId: string;
  entryId: string;
  partnerId: string;
  reference: string | null;
  issueDate: string;
  /** Échéance lue sur la pièce ; null = le pont applique le délai par défaut. */
  dueDate: string | null;
  currency: string;
  totalNet: string;
  totalVat: string;
  totalGross: string;
  lines: PurchaseBridgeLine[];
}

export interface PurchaseDocumentBridge {
  createFromValidatedProposal(tx: Sql, input: PurchaseBridgeInput): Promise<{ purchaseDocumentId: string } | null>;
}

export interface CategorizationInput {
  partnerName: string | null;
  description: string;
  amount?: string | null;
  documentType?: DocumentExtraction["document_type"];
  /** Charge (classe 6, défaut) ou produit (classe 7, facture de vente). */
  side?: "EXPENSE" | "REVENUE";
}

export interface CategorizationResult {
  accountNumber: string;
  vatCode: string | null;
  confidence: number;
  rationale: string;
  by: "RULE" | "MEMORY" | "LLM";
}

export interface ChartAccountInfo {
  number: string;
  label: string;
  postable: boolean;
  lettrable: boolean;
  active: boolean;
}
