// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Formes des réponses de l'API « pièces & IA » utilisées par l'application.
 * Sous-ensemble de apps/web/components/documents/types.ts (mêmes noms).
 */
export type DocumentSource = "UPLOAD" | "WHATSAPP" | "EMAIL" | "BANK";
export type DocumentStatus = "UPLOADED" | "EXTRACTED" | "EXTRACTION_FAILED" | "PROPOSED" | "POSTED" | "REJECTED";
export type ProposalRoute = "ONE_TAP_VALIDATION" | "REVIEW_QUEUE" | "REJECTED";
export type ProposalStatus = "PENDING" | "VALIDATED" | "CORRECTED" | "REJECTED";
export type DocumentType = "INVOICE" | "SALES_INVOICE" | "RECEIPT" | "BANK_STATEMENT" | "PAYSLIP" | "OTHER";

export interface GuardIssue {
  code: string;
  message: string;
}

export interface ExtractedData {
  document_type: DocumentType;
  supplier_name: string | null;
  customer_name: string | null;
  reference: string | null;
  date: string | null;
  currency: string | null;
  amount_excl_tax: string | null;
  vat_amount: string | null;
  amount_incl_tax: string | null;
  confidence: number;
  issues?: GuardIssue[];
  failure?: { code: string; message: string } | null;
  matching?: { lines: number; proposed: number; unmatched: number; reason?: string | null } | null;
}

export interface DocumentRecord {
  id: string;
  tenantId: string;
  entryId: string | null;
  sha256: string;
  mimeType: string;
  sizeBytes: number;
  filename: string | null;
  source: DocumentSource;
  status: DocumentStatus;
  extracted: ExtractedData | null;
  createdAt: string;
}

export interface ProposalLine {
  account_number: string;
  debit?: string;
  credit?: string;
  label?: string;
  vat_code?: string;
  partner_id?: string;
  partner_name?: string;
  account_label?: string;
}

export interface MatchProposal {
  treasury_account_number: string;
  statement_line: { date: string; label: string; amount: string; direction: "IN" | "OUT"; reference?: string | null };
  signed_amount: string;
  entry_id: string;
  entry_number: number | null;
  entry_label: string;
  entry_date: string;
  journal_code: string;
  partner_name?: string | null;
}

export interface StoredProposal {
  journal_code: string;
  date: string;
  label: string;
  lines: ProposalLine[];
  confidence: number;
  rationale: string;
  alternatives: Array<{ account_number: string; rationale: string }>;
  reference?: string | null;
  match?: MatchProposal;
}

export interface ProposalRecord {
  id: string;
  documentId: string | null;
  source: DocumentSource;
  kind: "ENTRY" | "CATEGORIZATION" | "MATCH";
  extraction: ExtractedData | null;
  proposal: StoredProposal;
  confidence: number;
  guardIssues: GuardIssue[];
  route: ProposalRoute;
  status: ProposalStatus;
  entryId: string | null;
  correction: ProposalLine[] | null;
  createdAt: string;
}

export interface ReviewQueueGroup {
  document: DocumentRecord | null;
  proposals: ProposalRecord[];
}

export interface UploadResult {
  document: DocumentRecord;
  duplicate: boolean;
  jobId?: string | null;
  /** Offre sans lecture automatique : la pièce est conservée, la saisie est manuelle. */
  capture?: "MANUAL";
}

export interface DecisionResult {
  proposal: ProposalRecord;
  entry: { id: string; number: number | null; journalCode: string } | null;
}

export interface Memberships {
  companies: Array<{ id: string; role: string }>;
  canBootstrap?: boolean;
}

export interface Account {
  number: string;
  label: string;
}
