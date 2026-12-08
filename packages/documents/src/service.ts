// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { createHash, randomUUID } from "node:crypto";
import { withTenant } from "@arcompt/db";
import {
  AiGateway,
  AiGatewayError,
  DocumentExtractionSchema,
  EntryProposalSchema,
  checkExtractionArithmetic,
  checkProposal,
  duplicateKey,
  routeProposal,
  type DocumentExtraction,
  type GuardIssue,
} from "@arcompt/ai-gateway";
import { Money, type Actor, type JournalEntry, type JournalEntryInput, type Ledger } from "@arcompt/ledger";
import { sanitizeKey, type Storage } from "@arcompt/storage";
import { DEFAULT_MATCH_OPTIONS, matchTransactions, shiftDate, type MatchCandidateLine, type MatchTransaction } from "@arcompt/treasury";
import type { Sql } from "postgres";
import { z } from "zod";
import { categorize, loadChart } from "./categorize.js";
import { DocumentsError } from "./errors.js";
import { DEFAULT_MAX_PDF_PAGES, inspectPdf } from "./pdf.js";
import { CategorizationMemoryStore } from "./memory.js";
import { CAPTURE_PROMPT_VERSION, CAPTURE_SYSTEM } from "./prompts.js";
import { DEFAULT_MAX_DOCUMENT_BYTES, NoopScanner, detectFileType, findSuspiciousOutput, wrapUntrusted, type AntivirusScanner } from "./security.js";
import type {
  ChartAccountInfo,
  DocumentRecord,
  DocumentSource,
  ExtractedData,
  MatchProposal,
  ProposalLine,
  ProposalRecord,
  PurchaseDocumentBridge,
  ProposalRoute,
  ProposalStatus,
  StatementMatchingSummary,
  StoredProposal,
  TenantContext,
} from "./types.js";

/** Contrôles propres au module, en plus des garde-fous de la passerelle. */
export type ProposalIssue = GuardIssue | { code: "SUSPICIOUS_OUTPUT" | "PERIOD_CLOSED" | "PARTNER_UNKNOWN" | "AMOUNTS_UNRECONCILED"; message: string };

/** Codes propres au module : ils orientent vers la revue, jamais vers le rejet automatique. */
const MODULE_ISSUE_CODES = ["SUSPICIOUS_OUTPUT", "PERIOD_CLOSED", "PARTNER_UNKNOWN", "AMOUNTS_UNRECONCILED"];

/**
 * Rapprochement bancaire exécuté à la validation humaine d'une proposition
 * MATCH (TreasuryService.reconcileDocumentLine). L'IA ne rapproche jamais seule.
 */
export interface StatementReconciler {
  reconcileDocumentLine(input: { accountId: string; documentId: string; date: string; amount: string; label: string; reference?: string | null; lineId: string }): Promise<{ entryId: string }>;
}

export interface DocumentsServiceOptions {
  db: Sql;
  ctx: TenantContext;
  storage: Storage;
  gateway: AiGateway;
  ledger: Ledger;
  baseCurrency: string;
  /** Pages maximales d'un PDF envoyé à la capture (défaut 10) ; au-delà, échec explicite. */
  maxPdfPages?: number;
  /** Rapprochement bancaire à la validation d'une proposition MATCH. */
  reconciler?: StatementReconciler;
  /** Pont vers les achats : document d'achat créé à la validation d'une facture fournisseur capturée. */
  purchaseBridge?: PurchaseDocumentBridge;
  scanner?: AntivirusScanner;
  maxBytes?: number;
  now?: () => Date;
}

export interface UploadInput {
  bytes: Uint8Array;
  /** Type déclaré par le client : informatif seulement, le type réel est lu dans les octets. */
  mimeType?: string;
  filename?: string;
  source?: DocumentSource;
}

export interface ExtractResult {
  document: DocumentRecord;
  extraction: DocumentExtraction | null;
  issues: ProposalIssue[];
}

export interface StatementMatchResult {
  document: DocumentRecord;
  proposals: ProposalRecord[];
  summary: StatementMatchingSummary;
}

export interface CashExpenseInput {
  amount: string;
  label: string;
  means: "CASH" | "BANK" | "MOBILE_MONEY";
  date?: string;
  source?: DocumentSource;
  vatAmount?: string;
}

export interface ReviewQueueFilter {
  status?: ProposalStatus;
  route?: ProposalRoute | "ALL";
  source?: DocumentSource;
  limit?: number;
}

export interface ReviewQueueGroup {
  document: DocumentRecord | null;
  proposals: ProposalRecord[];
}

const CorrectedLinesSchema = z
  .array(
    EntryProposalSchema.shape.lines.element.extend({
      partner_id: z.string().uuid().optional(),
      partner_name: z.string().optional(),
    }),
  )
  .min(2);

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MEANS_ACCOUNT: Record<CashExpenseInput["means"], { account: string; journal: string; label: string }> = {
  CASH: { account: "571", journal: "CA", label: "Caisse" },
  BANK: { account: "521", journal: "BQ", label: "Banque" },
  MOBILE_MONEY: { account: "5381", journal: "BQ", label: "Mobile money" },
};

/**
 * Pièces justificatives et capture IA. Le tenant vient du contexte serveur ;
 * toute requête passe par withTenant (RLS). L'IA propose, l'humain valide :
 * seule `validate` / `correct` appelle Ledger.post (source AI).
 */
export class DocumentsService {
  private readonly db: Sql;
  readonly ctx: TenantContext;
  private readonly storage: Storage;
  private readonly gateway: AiGateway;
  private readonly ledger: Ledger;
  private readonly baseCurrency: string;
  private readonly maxPdfPages: number;
  private readonly reconciler: StatementReconciler | null;
  private readonly purchaseBridge: PurchaseDocumentBridge | null;
  private readonly scanner: AntivirusScanner;
  private readonly maxBytes: number;
  private readonly now: () => Date;
  readonly memory: CategorizationMemoryStore;

  constructor(opts: DocumentsServiceOptions) {
    this.db = opts.db;
    this.ctx = opts.ctx;
    this.storage = opts.storage;
    this.gateway = opts.gateway;
    this.ledger = opts.ledger;
    this.baseCurrency = opts.baseCurrency;
    this.maxPdfPages = opts.maxPdfPages ?? DEFAULT_MAX_PDF_PAGES;
    this.reconciler = opts.reconciler ?? null;
    this.purchaseBridge = opts.purchaseBridge ?? null;
    this.scanner = opts.scanner ?? new NoopScanner();
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    this.now = opts.now ?? (() => new Date());
    this.memory = new CategorizationMemoryStore(opts.ctx.tenantId);
  }

  private tx<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
    return withTenant(this.db, this.ctx, fn);
  }

  private get actor(): Actor {
    return { userId: this.ctx.userId, tenantId: this.ctx.tenantId };
  }

  // -------------------------------------------------------------------------
  // Pièces
  // -------------------------------------------------------------------------

  /** Hash SHA-256, doublon par hash (renvoie l'existant), type réel, taille, antivirus, stockage, insertion. */
  async upload(input: UploadInput): Promise<{ document: DocumentRecord; duplicate: boolean }> {
    if (input.bytes.length === 0) throw new DocumentsError("EMPTY_FILE", "Fichier vide");
    if (input.bytes.length > this.maxBytes) {
      throw new DocumentsError("TOO_LARGE", `Fichier trop volumineux (${input.bytes.length} octets, maximum ${this.maxBytes})`, { max: this.maxBytes });
    }
    const type = detectFileType(input.bytes);
    if (!type) throw new DocumentsError("UNSUPPORTED_MIME", "Type de fichier non reconnu : PDF, JPEG, PNG ou WebP attendu", { declared: input.mimeType ?? null });
    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const existing = await this.tx(async (tx) => {
      const rows = await tx`SELECT * FROM document WHERE tenant_id = ${this.ctx.tenantId} AND sha256 = ${sha256}`;
      return rows[0] ? mapDocument(rows[0]) : null;
    });
    if (existing) return { document: existing, duplicate: true };

    const scan = await this.scanner.scan(input.bytes);
    if (!scan.clean) throw new DocumentsError("INFECTED", `Fichier refusé par l'antivirus (${scan.signature ?? "signature inconnue"})`);

    const id = randomUUID();
    const baseName = (input.filename ?? `piece.${type.ext}`).replace(/\.[^.]*$/, "") || "piece";
    const storageKey = sanitizeKey(`${this.ctx.tenantId}/documents/${id}/${baseName}.${type.ext}`);
    await this.storage.put(storageKey, input.bytes, { contentType: type.mime });
    const document = await this.tx(async (tx) => {
      const [row] = await tx`
        INSERT INTO document (id, tenant_id, storage_key, sha256, mime_type, size_bytes, filename, source, status, uploaded_by)
        VALUES (${id}, ${this.ctx.tenantId}, ${storageKey}, ${sha256}, ${type.mime}, ${input.bytes.length}, ${input.filename ?? null}, ${input.source ?? "UPLOAD"}, 'UPLOADED', ${this.ctx.userId})
        RETURNING *`;
      await this.audit(tx, "document.upload", "document", id, { sha256, mime: type.mime, size: input.bytes.length, source: input.source ?? "UPLOAD" });
      return mapDocument(row!);
    });
    return { document, duplicate: false };
  }

  async getDocument(id: string): Promise<DocumentRecord> {
    const doc = await this.tx(async (tx) => {
      const rows = await tx`SELECT * FROM document WHERE tenant_id = ${this.ctx.tenantId} AND id = ${id}`;
      return rows[0] ? mapDocument(rows[0]) : null;
    });
    if (!doc) throw new DocumentsError("DOCUMENT_NOT_FOUND", `Pièce ${id} introuvable`);
    return doc;
  }

  /** Octets de la pièce (servis par l'API, jamais depuis l'origine de l'application). */
  async downloadBytes(id: string): Promise<{ document: DocumentRecord; bytes: Uint8Array; contentType: string }> {
    const document = await this.getDocument(id);
    const obj = await this.storage.get(document.storageKey);
    if (!obj) throw new DocumentsError("DOCUMENT_NOT_FOUND", `Fichier de la pièce ${id} absent du stockage`);
    return { document, bytes: obj.bytes, contentType: obj.contentType };
  }

  async downloadUrl(id: string, ttlSeconds = 300): Promise<{ document: DocumentRecord; url: string }> {
    const document = await this.getDocument(id);
    return { document, url: await this.storage.signedUrl(document.storageKey, ttlSeconds) };
  }

  // -------------------------------------------------------------------------
  // Extraction
  // -------------------------------------------------------------------------

  /**
   * Lecture de la pièce par le modèle (image ou PDF natif), contrôle HT + TVA = TTC,
   * doublon (tiers, montant, date), filtre d'injection. Un PDF illisible, protégé
   * ou trop long, ou un échec du modèle, laisse la pièce en EXTRACTION_FAILED
   * avec un motif lisible : jamais d'impasse silencieuse.
   */
  async extract(documentId: string): Promise<ExtractResult> {
    const document = await this.getDocument(documentId);
    const obj = await this.storage.get(document.storageKey);
    if (!obj) throw new DocumentsError("DOCUMENT_NOT_FOUND", `Fichier de la pièce ${documentId} absent du stockage`);
    const mime = document.mimeType;
    const isImage = IMAGE_MIMES.has(mime);
    const isPdf = mime === "application/pdf";
    if (!isImage && !isPdf) throw new DocumentsError("UNSUPPORTED_MIME", `Type ${mime} non pris en charge par la capture`);

    let pages: number | null = null;
    if (isPdf) {
      const inspection = await inspectPdf(obj.bytes);
      if (!inspection.ok) {
        const message = inspection.reason === "ENCRYPTED"
          ? "PDF protégé par mot de passe : déposez une version non protégée ou saisissez la pièce à la main"
          : "PDF illisible ou endommagé : déposez une autre copie ou saisissez la pièce à la main";
        await this.markExtractionFailed(documentId, "PDF_UNREADABLE", message);
        throw new DocumentsError("PDF_UNREADABLE", message, { reason: inspection.reason });
      }
      if (inspection.pages > this.maxPdfPages) {
        const message = `PDF de ${inspection.pages} pages : la lecture automatique est limitée à ${this.maxPdfPages} pages. Déposez seulement les pages utiles ou saisissez la pièce à la main`;
        await this.markExtractionFailed(documentId, "PDF_TOO_MANY_PAGES", message);
        throw new DocumentsError("PDF_TOO_MANY_PAGES", message, { pages: inspection.pages, max: this.maxPdfPages });
      }
      pages = inspection.pages;
    }

    const companyName = await this.companyName();
    const hint = document.filename ? wrapUntrusted(`Nom du fichier : ${document.filename}`) : null;
    const data64 = Buffer.from(obj.bytes).toString("base64");
    let raw: Omit<DocumentExtraction, "lines"> & { lines?: DocumentExtraction["lines"] | undefined };
    try {
      ({ data: raw } = await this.gateway.callJson(
        { tenantId: this.ctx.tenantId, userId: this.ctx.userId },
        {
          capability: "capture",
          promptVersion: CAPTURE_PROMPT_VERSION,
          system: CAPTURE_SYSTEM,
          input: { task: isPdf ? "Extrais les données du PDF joint." : "Extrais les données de la pièce jointe.", document: hint, mime, company_name: companyName, ...(pages ? { pages } : {}) },
          ...(isPdf
            ? { documents: [{ mediaType: "application/pdf" as const, data: data64, filename: document.filename ?? "piece.pdf" }] }
            : { images: [{ mediaType: mime, data: data64 }] }),
          maxTokens: isPdf ? 4096 : 2048,
        },
        DocumentExtractionSchema,
      ));
    } catch (e) {
      // Le quota reste une erreur de la passerelle (réessayable plus tard) ; tout autre échec est montré sur la pièce.
      if (e instanceof AiGatewayError && e.code !== "QUOTA_EXCEEDED") {
        const message = "La lecture automatique de la pièce a échoué : relancez la lecture ou saisissez la pièce à la main";
        await this.markExtractionFailed(documentId, "EXTRACTION_FAILED", message);
        throw new DocumentsError("EXTRACTION_FAILED", message, { cause: e.code });
      }
      throw e;
    }
    const data = normalizeDocumentType({ ...raw, lines: raw.lines ?? [] }, companyName);
    const isStatement = data.document_type === "BANK_STATEMENT";

    const issues: ProposalIssue[] = isStatement
      ? (data.statement_lines?.length ? [] : [{ code: "MISSING_AMOUNT", message: "Aucune opération lisible sur le relevé : import CSV ou saisie manuelle" }])
      : [...checkExtractionArithmetic(data)];
    // Relevé : l'IBAN ou le numéro mobile money des comptes de trésorerie du dossier sont des données connues, pas une fuite.
    const known = isStatement ? await this.treasuryIdentifiers() : [];
    const suspicion = findSuspiciousOutput(data, [document.filename ?? "", ...known]);
    if (suspicion.suspicious) {
      issues.push({ code: "SUSPICIOUS_OUTPUT", message: `Sortie suspecte (coordonnées absentes de l'entrée : ${suspicion.patterns.join(", ")}) : revue humaine` });
    }
    const key = isStatement ? null : extractionDuplicateKey(data);
    const duplicateOf = key ? await this.findDuplicate(key, documentId) : null;
    if (duplicateOf) issues.push({ code: "DUPLICATE", message: `Pièce probablement déjà saisie (même tiers, montant et date)` });

    const extracted: ExtractedData = {
      ...data,
      duplicate_key: key,
      duplicate_of: duplicateOf,
      issues: issues as GuardIssue[],
      failure: null,
      extracted_at: this.now().toISOString(),
      prompt_version: CAPTURE_PROMPT_VERSION,
    };
    const updated = await this.tx(async (tx) => {
      const [row] = await tx`UPDATE document SET extracted = ${tx.json(extracted as never)}, status = 'EXTRACTED' WHERE tenant_id = ${this.ctx.tenantId} AND id = ${documentId} RETURNING *`;
      return mapDocument(row!);
    });
    return { document: updated, extraction: data, issues };
  }

  /** État d'échec visible : statut EXTRACTION_FAILED et motif dans extracted.failure. */
  private async markExtractionFailed(documentId: string, code: string, message: string): Promise<void> {
    const extracted: ExtractedData = { ...emptyExtraction(), failure: { code, message }, extracted_at: this.now().toISOString(), prompt_version: CAPTURE_PROMPT_VERSION };
    await this.tx(async (tx) => {
      await tx`UPDATE document SET extracted = ${tx.json(extracted as never)}, status = 'EXTRACTION_FAILED' WHERE tenant_id = ${this.ctx.tenantId} AND id = ${documentId}`;
      await this.audit(tx, "document.extract_failed", "document", documentId, { code });
    });
  }

  private treasuryIdentifiers(): Promise<string[]> {
    return this.tx(async (tx) => {
      const rows = await tx`SELECT iban, mm_phone FROM treasury_account WHERE tenant_id = ${this.ctx.tenantId}`;
      return rows.flatMap((r) => [r.iban as string | null, r.mm_phone as string | null]).filter((v): v is string => !!v);
    });
  }

  private companyName(): Promise<string | null> {
    return this.tx(async (tx) => {
      const rows = await tx`SELECT name FROM company WHERE id = ${this.ctx.tenantId}`;
      return (rows[0]?.name as string | undefined) ?? null;
    });
  }

  private findDuplicate(key: string, excludeDocumentId: string | null): Promise<{ document_id?: string; proposal_id?: string } | null> {
    return this.tx(async (tx) => {
      const docs = await tx`
        SELECT id FROM document WHERE tenant_id = ${this.ctx.tenantId} AND extracted->>'duplicate_key' = ${key} AND id <> ${excludeDocumentId ?? "00000000-0000-0000-0000-000000000000"} LIMIT 1`;
      if (docs[0]) return { document_id: docs[0].id as string };
      const props = await tx`
        SELECT id FROM ai_proposal WHERE tenant_id = ${this.ctx.tenantId} AND extraction->>'duplicate_key' = ${key} AND status <> 'REJECTED'
           AND (document_id IS NULL OR document_id <> ${excludeDocumentId ?? "00000000-0000-0000-0000-000000000000"}) LIMIT 1`;
      if (props[0]) return { proposal_id: props[0].id as string };
      return null;
    });
  }

  // -------------------------------------------------------------------------
  // Proposition
  // -------------------------------------------------------------------------

  /** Point d'entrée commun (tâche de fond, WhatsApp) : écriture pour une facture ou un reçu, rapprochements pour un relevé. */
  async proposeAuto(documentId: string): Promise<ProposalRecord[]> {
    const document = await this.getDocument(documentId);
    if (document.extracted?.document_type === "BANK_STATEMENT" && !document.extracted.failure) return (await this.proposeMatches(documentId)).proposals;
    return [await this.propose(documentId)];
  }

  /**
   * Catégorisation (règles → mémoire → modèle) puis proposition d'écriture,
   * contrôlée et routée : achat (6xx / 445 / 401 ou 571) ou vente (411 / 7xx / 443).
   */
  async propose(documentId: string): Promise<ProposalRecord> {
    const document = await this.getDocument(documentId);
    const x = readableExtraction(document);
    if (x.document_type === "BANK_STATEMENT") throw new DocumentsError("STATEMENT_DOCUMENT", "Relevé bancaire : les rapprochements se proposent ligne par ligne");
    if (x.document_type === "SALES_INVOICE") return this.proposeSale(document, x);
    const amounts = resolveAmounts(x);
    if (!amounts) throw new DocumentsError("NO_AMOUNT", "Aucun montant lisible : saisie manuelle requise");

    const description = [x.lines.map((l) => l.description).join(" ; "), x.notes ?? "", x.reference ?? ""].filter(Boolean).join(" | ");
    const supplierName = x.supplier_name?.trim() || null;

    return this.tx(async (tx) => {
      const chart = await loadChart(tx, this.ctx.tenantId);
      const cat = await categorize(tx, { ctx: this.ctx, gateway: this.gateway, memory: this.memory }, { partnerName: supplierName, description: wrapUntrusted(description), amount: amounts.ttc.toString(), documentType: x.document_type }, chart);

      const issues: ProposalIssue[] = [...(x.issues ?? [])];
      const date = x.date ?? this.now().toISOString().slice(0, 10);
      const isReceipt = x.document_type === "RECEIPT";
      const lines: ProposalLine[] = [{ account_number: cat.accountNumber, debit: amounts.ht.toString(), label: supplierName ? `${supplierName} – ${x.reference ?? description.slice(0, 60)}` : description.slice(0, 80), ...accountLabel(chart, cat.accountNumber) }];
      if (!amounts.vat.isZero()) lines.push({ account_number: "445", debit: amounts.vat.toString(), label: "TVA récupérable", ...(cat.vatCode ? { vat_code: cat.vatCode } : {}) });
      if (isReceipt) {
        lines.push({ account_number: "571", credit: amounts.ttc.toString(), label: "Caisse" });
      } else {
        const partner = await this.resolvePartner(tx, supplierName);
        if (!supplierName) issues.push({ code: "PARTNER_UNKNOWN", message: "Fournisseur non identifié sur la pièce : tiers provisoire" });
        lines.push({ account_number: "401", credit: amounts.ttc.toString(), partner_id: partner.id, partner_name: partner.name, label: partner.name });
      }
      const confidence = Math.min(x.confidence, cat.confidence, supplierName || isReceipt ? 1 : 0.6);
      const proposal: StoredProposal = {
        journal_code: isReceipt ? "CA" : "AC",
        date,
        label: `${isReceipt ? "Reçu" : "Facture"} ${supplierName ?? "fournisseur"}${x.reference ? ` ${x.reference}` : ""}`.trim(),
        reference: x.reference ?? null,
        lines,
        confidence,
        rationale: cat.rationale,
        alternatives: [],
        categorized_by: cat.by,
      };
      return this.storeProposal(tx, { documentId, source: document.source, extraction: x, proposal, issues, chart });
    });
  }

  /**
   * Facture de vente : débit 411 client (TTC), crédit 7xx (HT, catégorisation
   * règles → mémoire → modèle côté produits), crédit 443 TVA facturée. Les montants
   * lus sont repris tels quels : s'ils ne concordent pas, la proposition part en
   * revue avec l'anomalie signalée et ne peut être comptabilisée qu'après correction.
   */
  private async proposeSale(document: DocumentRecord, x: ExtractedData): Promise<ProposalRecord> {
    const amounts = resolveAmounts(x);
    if (!amounts) throw new DocumentsError("NO_AMOUNT", "Aucun montant lisible : saisie manuelle requise");
    const description = [x.lines.map((l) => l.description).join(" ; "), x.notes ?? "", x.reference ?? ""].filter(Boolean).join(" | ");
    const customerName = x.customer_name?.trim() || null;

    return this.tx(async (tx) => {
      const chart = await loadChart(tx, this.ctx.tenantId);
      const cat = await categorize(
        tx,
        { ctx: this.ctx, gateway: this.gateway, memory: this.memory },
        { partnerName: customerName, description: wrapUntrusted(description), amount: amounts.ttc.toString(), documentType: x.document_type, side: "REVENUE" },
        chart,
      );
      const issues: ProposalIssue[] = [...(x.issues ?? [])];
      const partner = await this.resolvePartner(tx, customerName, "CUSTOMER");
      if (!customerName) issues.push({ code: "PARTNER_UNKNOWN", message: "Client non identifié sur la pièce : tiers provisoire" });
      const lines: ProposalLine[] = [
        { account_number: "411", debit: amounts.ttc.toString(), partner_id: partner.id, partner_name: partner.name, label: partner.name },
        { account_number: cat.accountNumber, credit: amounts.ht.toString(), label: `${partner.name} – ${x.reference ?? description.slice(0, 60)}`, ...accountLabel(chart, cat.accountNumber) },
      ];
      if (!amounts.vat.isZero()) lines.push({ account_number: "443", credit: amounts.vat.toString(), label: "TVA facturée", ...(cat.vatCode ? { vat_code: cat.vatCode } : {}) });
      if (!amounts.ht.add(amounts.vat).eq(amounts.ttc)) {
        if (!issues.some((i) => i.code === "HT_TVA_TTC")) issues.push({ code: "HT_TVA_TTC", message: `HT (${amounts.ht}) + TVA (${amounts.vat}) ≠ TTC (${amounts.ttc})` });
        issues.push({ code: "AMOUNTS_UNRECONCILED", message: "Montants de la facture non concordants : corrigez la proposition avant de la comptabiliser" });
      }
      const confidence = Math.min(x.confidence, cat.confidence, customerName ? 1 : 0.6);
      const proposal: StoredProposal = {
        journal_code: await this.salesJournal(tx),
        date: x.date ?? this.now().toISOString().slice(0, 10),
        label: `Facture de vente ${customerName ?? "client"}${x.reference ? ` ${x.reference}` : ""}`.trim(),
        reference: x.reference ?? null,
        lines,
        confidence,
        rationale: cat.rationale,
        alternatives: [],
        categorized_by: cat.by,
      };
      return this.storeProposal(tx, { documentId: document.id, source: document.source, extraction: x, proposal, issues, chart, reviewUnreconciled: true });
    });
  }

  /** Journal des ventes du dossier (type VENTES, VT par défaut). */
  private async salesJournal(tx: Sql): Promise<string> {
    const rows = await tx`SELECT code FROM journal WHERE tenant_id = ${this.ctx.tenantId} AND type = 'VENTES' ORDER BY (code = 'VT') DESC, code LIMIT 1`;
    return (rows[0]?.code as string | undefined) ?? "VT";
  }

  /**
   * Relevé bancaire : pour chaque opération lue, cherche une ligne du grand
   * livre ouverte sur le compte de trésorerie (montant identique, date proche,
   * libellés et tiers similaires). Une proposition MATCH n'est créée que si
   * l'appariement est sûr et sans ambiguïté ; sinon rien pour cette ligne.
   * Rien n'est écrit en trésorerie ni au grand livre à ce stade.
   */
  async proposeMatches(documentId: string): Promise<StatementMatchResult> {
    const document = await this.getDocument(documentId);
    const x = readableExtraction(document);
    if (x.document_type !== "BANK_STATEMENT") throw new DocumentsError("NOT_A_STATEMENT", "Cette pièce n'est pas un relevé bancaire");
    const statementLines = x.statement_lines ?? [];
    if (statementLines.length === 0) throw new DocumentsError("NO_AMOUNT", "Aucune opération lisible sur le relevé : import CSV ou saisie manuelle");

    return this.tx(async (tx) => {
      const pending = await tx`SELECT * FROM ai_proposal WHERE tenant_id = ${this.ctx.tenantId} AND document_id = ${documentId} AND kind = 'MATCH' AND status = 'PENDING' ORDER BY created_at`;
      if (pending.length > 0) {
        // Déjà proposé : on renvoie l'existant plutôt que de dupliquer.
        const summary = x.matching ?? emptyMatchingSummary(statementLines.length, null, "Rapprochements déjà proposés");
        return { document, proposals: pending.map(mapProposal), summary };
      }
      const account = await this.resolveTreasuryAccount(tx, x);
      if (!account) {
        const summary = emptyMatchingSummary(statementLines.length, null, "Compte bancaire du relevé non identifié parmi les comptes de trésorerie : rapprochement manuel");
        return { document: await this.saveMatchingSummary(tx, document, x, summary, 0), proposals: [], summary };
      }

      const window = DEFAULT_MATCH_OPTIONS.dateWindowDays;
      const dates = statementLines.map((l) => l.date).sort();
      const from = shiftDate(dates[0]!, -window);
      const to = shiftDate(dates[dates.length - 1]!, window);
      const candidateRows = await tx`
        SELECT l.id AS line_id, e.id AS entry_id, e.number AS entry_number, j.code AS journal_code, e.entry_date::text AS entry_date,
               coalesce(l.label, '') AS label, e.label AS entry_label, e.reference, l.debit::text AS debit, l.credit::text AS credit, p.name AS partner_name
          FROM journal_line l
          JOIN journal_entry e ON e.id = l.entry_id
          JOIN journal j ON j.id = e.journal_id
          JOIN account a ON a.id = l.account_id
          LEFT JOIN partner p ON p.id = l.partner_id
          LEFT JOIN bank_transaction bt ON bt.matched_line_id = l.id AND bt.status = 'MATCHED'
         WHERE l.tenant_id = ${this.ctx.tenantId} AND a.number = ${account.accountNumber} AND e.status = 'VALIDATED'
           AND e.entry_date BETWEEN ${from} AND ${to} AND bt.id IS NULL
           AND NOT EXISTS (SELECT 1 FROM ai_proposal ap WHERE ap.tenant_id = l.tenant_id AND ap.kind = 'MATCH' AND ap.status = 'PENDING'
                            AND ap.proposal->'match'->>'ledger_line_id' = l.id::text)
         ORDER BY e.entry_date, e.number`;
      const byLine = new Map(candidateRows.map((r) => [r.line_id as string, r]));
      // Le tiers de l'écriture compte dans la similarité des libellés.
      const candidates: MatchCandidateLine[] = candidateRows.map((r) => ({
        lineId: r.line_id as string,
        date: r.entry_date as string,
        amount: Money.parse(r.debit as string).sub(Money.parse(r.credit as string)),
        label: [r.label as string, (r.partner_name as string | null) ?? ""].join(" ").trim(),
        entryLabel: r.entry_label as string,
        reference: (r.reference as string | null) ?? null,
      }));

      const reconciled = await tx`
        SELECT tx_date::text AS d, amount::text AS a, lower(label) AS label FROM bank_transaction
         WHERE tenant_id = ${this.ctx.tenantId} AND treasury_account_id = ${account.id} AND status = 'MATCHED' AND tx_date BETWEEN ${dates[0]!} AND ${dates[dates.length - 1]!}`;
      const reconciledKeys = new Set(reconciled.map((r) => `${r.d}|${Money.parse(r.a as string).toString()}|${(r.label as string).trim()}`));
      let alreadyReconciled = 0;
      const transactions: MatchTransaction[] = [];
      statementLines.forEach((l, i) => {
        const signed = l.direction === "IN" ? Money.parse(l.amount) : Money.parse(l.amount).neg();
        if (reconciledKeys.has(`${l.date}|${signed.toString()}|${l.label.trim().toLowerCase()}`)) {
          alreadyReconciled++;
          return;
        }
        transactions.push({ id: String(i), date: l.date, amount: signed, label: l.label, reference: l.reference ?? null });
      });

      const decisions = matchTransactions(transactions, candidates);
      const proposals: ProposalRecord[] = [];
      for (const d of decisions) {
        if (!d.autoMatch || !d.best) continue;
        const line = statementLines[Number(d.transactionId)]!;
        const row = byLine.get(d.best.lineId)!;
        const signed = transactions.find((t) => t.id === d.transactionId)!.amount;
        const confidence = Math.min(x.confidence, d.best.score);
        const match: MatchProposal = {
          treasury_account_id: account.id,
          treasury_account_number: account.accountNumber,
          statement_line: line,
          signed_amount: signed.toString(),
          ledger_line_id: d.best.lineId,
          entry_id: row.entry_id as string,
          entry_number: row.entry_number === null ? null : Number(row.entry_number),
          entry_label: row.entry_label as string,
          entry_date: row.entry_date as string,
          journal_code: row.journal_code as string,
          partner_name: (row.partner_name as string | null) ?? null,
          score: d.best.score,
          date_delta: d.best.dateDelta,
          label_similarity: d.best.labelSimilarity,
        };
        const proposal: StoredProposal = {
          journal_code: match.journal_code,
          date: line.date,
          label: `Rapprochement : ${line.label}`.slice(0, 200),
          reference: line.reference ?? null,
          lines: [],
          confidence,
          rationale: `Montant identique (${signed.toString()}), écart de ${d.best.dateDelta} jour(s), similarité des libellés ${Math.round(d.best.labelSimilarity * 100)} %`,
          alternatives: [],
          match,
        };
        // Les signaux de l'extraction (sortie suspecte, etc.) suivent chaque appariement vers la revue.
        const issues: ProposalIssue[] = [...(x.issues ?? [])];
        if (confidence < 0.85) issues.push({ code: "LOW_CONFIDENCE", message: `Confiance ${confidence} < 0.85 : file de revue du comptable` });
        const extraction: ExtractedData = { ...x, statement_lines: [line] };
        delete extraction.matching;
        const [inserted] = await tx`
          INSERT INTO ai_proposal (tenant_id, document_id, source, kind, extraction, proposal, confidence, guard_issues, route, status, created_by)
          VALUES (${this.ctx.tenantId}, ${documentId}, ${document.source}, 'MATCH', ${tx.json(extraction as never)}, ${tx.json(proposal as never)}, ${confidence},
                  ${tx.json(issues as never)}, ${routeIssues(issues)}, 'PENDING', ${this.ctx.userId})
          RETURNING *`;
        proposals.push(mapProposal(inserted!));
      }
      const summary: StatementMatchingSummary = {
        treasury_account_id: account.id,
        treasury_account_number: account.accountNumber,
        lines: statementLines.length,
        proposed: proposals.length,
        already_reconciled: alreadyReconciled,
        unmatched: statementLines.length - proposals.length - alreadyReconciled,
        reason: proposals.length === 0 ? "Aucun appariement sûr : rapprochement manuel depuis la trésorerie" : null,
      };
      return { document: await this.saveMatchingSummary(tx, document, x, summary, proposals.length), proposals, summary };
    });
  }

  private async saveMatchingSummary(tx: Sql, document: DocumentRecord, x: ExtractedData, summary: StatementMatchingSummary, proposed: number): Promise<DocumentRecord> {
    const extracted: ExtractedData = { ...x, matching: summary };
    const [row] = await tx`
      UPDATE document SET extracted = ${tx.json(extracted as never)}, status = ${proposed > 0 ? "PROPOSED" : document.status}
       WHERE tenant_id = ${this.ctx.tenantId} AND id = ${document.id} RETURNING *`;
    await this.audit(tx, "document.statement_matching", "document", document.id, { proposed, unmatched: summary.unmatched, accountId: summary.treasury_account_id });
    return mapDocument(row!);
  }

  /** Compte de trésorerie du relevé : numéro ou IBAN lu, sinon banque, sinon l'unique compte bancaire actif. */
  private async resolveTreasuryAccount(tx: Sql, x: ExtractedData): Promise<{ id: string; accountNumber: string } | null> {
    const rows = await tx`SELECT id, account_number, label, bank_name, iban FROM treasury_account WHERE tenant_id = ${this.ctx.tenantId} AND active AND kind <> 'CASH' ORDER BY created_at`;
    const accounts = rows.map((r) => ({ id: r.id as string, accountNumber: r.account_number as string, label: compact(r.label as string), bank: compact(r.bank_name as string | null), iban: compact(r.iban as string | null) }));
    const pick = (list: typeof accounts) => (list.length === 1 ? { id: list[0]!.id, accountNumber: list[0]!.accountNumber } : null);
    const number = compact(x.bank_account ?? null);
    if (number.length >= 6) {
      const hit = pick(accounts.filter((a) => (a.iban && (a.iban.includes(number) || number.includes(a.iban))) || a.label.includes(number)));
      if (hit) return hit;
    }
    const bank = compact(x.bank_name ?? null);
    if (bank.length >= 3) {
      const hit = pick(accounts.filter((a) => (a.bank && (a.bank.includes(bank) || bank.includes(a.bank))) || a.label.includes(bank)));
      if (hit) return hit;
    }
    return pick(accounts);
  }

  /** Dépense saisie en texte (WhatsApp : « j'ai payé 50 000 de carburant en espèces ») → 6xx / 571. */
  async proposeCashExpense(input: CashExpenseInput): Promise<ProposalRecord> {
    const ttc = Money.parse(input.amount);
    const vat = Money.parse(input.vatAmount ?? "0");
    const ht = ttc.sub(vat);
    if (!ttc.isPositive()) throw new DocumentsError("NO_AMOUNT", "Montant nul ou négatif");
    const means = MEANS_ACCOUNT[input.means];
    return this.tx(async (tx) => {
      const chart = await loadChart(tx, this.ctx.tenantId);
      const cat = await categorize(tx, { ctx: this.ctx, gateway: this.gateway, memory: this.memory }, { partnerName: null, description: wrapUntrusted(input.label), amount: ttc.toString(), documentType: "RECEIPT" }, chart);
      const lines: ProposalLine[] = [{ account_number: cat.accountNumber, debit: ht.toString(), label: input.label, ...accountLabel(chart, cat.accountNumber) }];
      if (!vat.isZero()) lines.push({ account_number: "445", debit: vat.toString(), label: "TVA récupérable", ...(cat.vatCode ? { vat_code: cat.vatCode } : {}) });
      lines.push({ account_number: means.account, credit: ttc.toString(), label: means.label });
      const extraction: ExtractedData = {
        ...emptyExtraction(),
        document_type: "RECEIPT",
        date: input.date ?? this.now().toISOString().slice(0, 10),
        currency: this.baseCurrency,
        amount_excl_tax: ht.toString(),
        vat_amount: vat.toString(),
        amount_incl_tax: ttc.toString(),
        lines: [{ description: input.label, quantity: null, unit_price: null, amount: ttc.toString() }],
        confidence: 1,
        notes: "Saisie texte",
        duplicate_key: duplicateKey({ supplier_name: input.label, amount_incl_tax: ttc.toString(), date: input.date ?? this.now().toISOString().slice(0, 10) }),
      };
      const proposal: StoredProposal = {
        journal_code: means.journal,
        date: extraction.date!,
        label: input.label,
        lines,
        confidence: cat.confidence,
        rationale: cat.rationale,
        alternatives: [],
        categorized_by: cat.by,
      };
      return this.storeProposal(tx, { documentId: null, source: input.source ?? "WHATSAPP", extraction, proposal, issues: [], chart });
    });
  }

  private async storeProposal(
    tx: Sql,
    p: {
      documentId: string | null;
      source: DocumentSource;
      extraction: ExtractedData;
      proposal: StoredProposal;
      issues: ProposalIssue[];
      chart: Map<string, ChartAccountInfo>;
      /** Vente : des montants non concordants vont en revue (validation refusée tant qu'ils ne sont pas corrigés) au lieu du rejet. */
      reviewUnreconciled?: boolean;
    },
  ): Promise<ProposalRecord> {
    // Idempotence : au plus une proposition d'écriture vivante par pièce.
    // La tâche d'extraction (proposeAuto) et l'action manuelle « Proposer une
    // écriture » peuvent toutes deux aboutir pour la même pièce ; sans ce
    // garde-fou, deux propositions identiques en attente permettaient une
    // double comptabilisation. Une proposition REJECTED n'empêche pas de
    // reproposer. L'index unique partiel (migration 0043) ferme la course.
    if (p.documentId) {
      const existing = await tx`
        SELECT * FROM ai_proposal
         WHERE tenant_id = ${this.ctx.tenantId} AND document_id = ${p.documentId} AND kind = 'ENTRY'
           AND status IN ('PENDING', 'VALIDATED', 'CORRECTED')
         ORDER BY created_at ASC LIMIT 1`;
      if (existing[0]) return mapProposal(existing[0]);
    }
    const issues = [...p.issues];
    const guard = checkProposal(p.proposal, (n) => {
      const a = p.chart.get(n);
      return a && a.active ? { postable: a.postable } : null;
    });
    issues.push(...guard);
    const period = await tx`SELECT status FROM period WHERE tenant_id = ${this.ctx.tenantId} AND ${p.proposal.date}::date BETWEEN start_date AND end_date`;
    const periodStatus = (period[0]?.status as string | undefined) ?? null;
    if (periodStatus !== "OPEN") {
      issues.push({ code: "PERIOD_CLOSED", message: periodStatus ? `Période de la date ${p.proposal.date} ${periodStatus === "CLOSED" ? "clôturée" : "verrouillée"} : proposition rejetée` : `Aucune période ouverte pour la date ${p.proposal.date}` });
    }
    const autoReject = issues.some((i) => i.code === "PERIOD_CLOSED");
    let route = routeIssues(issues);
    if (route === "REJECTED" && p.reviewUnreconciled && !autoReject && !issues.some((i) => i.code === "UNKNOWN_ACCOUNT")) route = "REVIEW_QUEUE";
    const [row] = await tx`
      INSERT INTO ai_proposal (tenant_id, document_id, source, kind, extraction, proposal, confidence, guard_issues, route, status, decided_at, created_by)
      VALUES (${this.ctx.tenantId}, ${p.documentId}, ${p.source}, 'ENTRY', ${tx.json(p.extraction as never)}, ${tx.json(p.proposal as never)}, ${p.proposal.confidence},
              ${tx.json(issues as never)}, ${route}, ${autoReject ? "REJECTED" : "PENDING"}, ${autoReject ? this.now().toISOString() : null}, ${this.ctx.userId})
      RETURNING *`;
    if (p.documentId) await tx`UPDATE document SET status = ${autoReject ? "REJECTED" : "PROPOSED"} WHERE tenant_id = ${this.ctx.tenantId} AND id = ${p.documentId}`;
    return mapProposal(row!);
  }

  private async resolvePartner(tx: Sql, name: string | null, type: "SUPPLIER" | "CUSTOMER" = "SUPPLIER"): Promise<{ id: string; name: string }> {
    const label = name ?? (type === "CUSTOMER" ? "Client à identifier" : "Fournisseur à identifier");
    const collective = type === "CUSTOMER" ? "411" : "401";
    const rows = await tx`SELECT id, name FROM partner WHERE tenant_id = ${this.ctx.tenantId} AND type = ${type} AND lower(name) = lower(${label}) LIMIT 1`;
    if (rows[0]) return { id: rows[0].id as string, name: rows[0].name as string };
    const [row] = await tx`INSERT INTO partner (tenant_id, type, name, collective_account) VALUES (${this.ctx.tenantId}, ${type}, ${label}, ${collective}) RETURNING id, name`;
    return { id: row!.id as string, name: row!.name as string };
  }

  // -------------------------------------------------------------------------
  // Décision humaine
  // -------------------------------------------------------------------------

  async getProposal(id: string): Promise<ProposalRecord> {
    const p = await this.tx(async (tx) => {
      const rows = await tx`SELECT * FROM ai_proposal WHERE tenant_id = ${this.ctx.tenantId} AND id = ${id}`;
      return rows[0] ? mapProposal(rows[0]) : null;
    });
    if (!p) throw new DocumentsError("PROPOSAL_NOT_FOUND", `Proposition ${id} introuvable`);
    return p;
  }

  /**
   * Comptabilise la proposition telle quelle (source AI) et mémorise la validation.
   * Proposition MATCH : exécute le rapprochement bancaire existant (aucune écriture
   * nouvelle) ; `entry` vaut alors null et `proposal.entryId` l'écriture rapprochée.
   */
  async validate(proposalId: string, actor: Actor = this.actor): Promise<{ proposal: ProposalRecord; entry: JournalEntry | null }> {
    const p = await this.getProposal(proposalId);
    if (p.status !== "PENDING") throw new DocumentsError("PROPOSAL_NOT_PENDING", `Proposition déjà ${labelStatus(p.status)}`);
    if (p.kind === "MATCH") return this.validateMatch(p, actor);
    if (p.route === "REJECTED") throw new DocumentsError("PROPOSAL_REJECTED_BY_GUARD", "Proposition rejetée par les contrôles : corrigez-la avant de la comptabiliser", { issues: p.guardIssues });
    if (p.guardIssues.some((i) => i.code === "UNBALANCED" || i.code === "HT_TVA_TTC")) {
      throw new DocumentsError("PROPOSAL_REJECTED_BY_GUARD", "Montants non concordants (HT + TVA ≠ TTC) : corrigez la proposition avant de la comptabiliser", { issues: p.guardIssues });
    }
    const entry = await this.ledger.post(actor, toEntryInput(p.proposal, p.proposal.lines));
    const updated = await this.decide(p, "VALIDATED", entry, null, actor);
    return { proposal: updated, entry };
  }

  private async validateMatch(p: ProposalRecord, actor: Actor): Promise<{ proposal: ProposalRecord; entry: null }> {
    const m = p.proposal.match;
    if (!m || !p.documentId) throw new DocumentsError("RECONCILIATION_FAILED", "Proposition de rapprochement incomplète");
    if (!this.reconciler) throw new DocumentsError("RECONCILIATION_FAILED", "Rapprochement bancaire indisponible pour ce dossier");
    let entryId: string;
    try {
      ({ entryId } = await this.reconciler.reconcileDocumentLine({
        accountId: m.treasury_account_id,
        documentId: p.documentId,
        date: m.statement_line.date,
        amount: m.signed_amount,
        label: m.statement_line.label,
        reference: m.statement_line.reference ?? null,
        lineId: m.ledger_line_id,
      }));
    } catch (e) {
      if (e instanceof DocumentsError) throw e;
      const err = e as { code?: string; message?: string };
      if (err.code && err.message) throw new DocumentsError("RECONCILIATION_FAILED", `Rapprochement impossible : ${err.message}`, { cause: err.code });
      throw e;
    }
    const documentId = p.documentId;
    const proposal = await this.tx(async (tx) => {
      const at = this.now().toISOString();
      const [row] = await tx`
        UPDATE ai_proposal SET status = 'VALIDATED', decided_by = ${actor.userId}, decided_at = ${at}, entry_id = ${entryId}
         WHERE tenant_id = ${this.ctx.tenantId} AND id = ${p.id} AND status = 'PENDING' RETURNING *`;
      if (!row) throw new DocumentsError("PROPOSAL_NOT_PENDING", "Proposition déjà traitée");
      await this.settleDocument(tx, documentId);
      await this.audit(tx, "proposal.validate", "ai_proposal", p.id, { match: true, entryId, ledgerLineId: m.ledger_line_id, accountId: m.treasury_account_id }, actor.userId, at);
      return mapProposal(row);
    });
    return { proposal, entry: null };
  }

  /** Statut de la pièce une fois ses propositions traitées : en attente tant qu'il en reste, sinon comptabilisée ou rejetée. */
  private async settleDocument(tx: Sql, documentId: string): Promise<void> {
    const rows = await tx`SELECT status FROM ai_proposal WHERE tenant_id = ${this.ctx.tenantId} AND document_id = ${documentId}`;
    if (rows.some((r) => r.status === "PENDING")) return;
    const status = rows.some((r) => r.status === "VALIDATED" || r.status === "CORRECTED") ? "POSTED" : "REJECTED";
    await tx`UPDATE document SET status = ${status} WHERE tenant_id = ${this.ctx.tenantId} AND id = ${documentId} AND status = 'PROPOSED'`;
  }

  /** Comptabilise des lignes corrigées par l'humain et mémorise la correction pour les prochaines propositions. */
  async correct(proposalId: string, correctedLines: ProposalLine[], actor: Actor = this.actor): Promise<{ proposal: ProposalRecord; entry: JournalEntry }> {
    const p = await this.getProposal(proposalId);
    if (p.status !== "PENDING") throw new DocumentsError("PROPOSAL_NOT_PENDING", `Proposition déjà ${labelStatus(p.status)}`);
    if (p.kind === "MATCH") throw new DocumentsError("MATCH_NOT_CORRECTABLE", "Un rapprochement ne se corrige pas : rejetez-le puis rapprochez la ligne depuis la trésorerie");
    const parsed = CorrectedLinesSchema.safeParse(correctedLines);
    if (!parsed.success) throw new DocumentsError("INVALID_LINES", "Lignes corrigées invalides", { issues: parsed.error.issues });
    // Un compte lettrable garde le tiers de la proposition d'origine si la correction n'en précise pas.
    const lines: ProposalLine[] = parsed.data.map((l) => {
      const original = p.proposal.lines.find((o) => o.account_number === l.account_number && o.partner_id);
      const clean = Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined)) as ProposalLine;
      return original?.partner_id && !clean.partner_id ? { ...clean, partner_id: original.partner_id } : clean;
    });
    const entry = await this.ledger.post(actor, toEntryInput(p.proposal, lines));
    const updated = await this.decide(p, "CORRECTED", entry, lines, actor);
    return { proposal: updated, entry };
  }

  async reject(proposalId: string, reason?: string, actor: Actor = this.actor): Promise<ProposalRecord> {
    const p = await this.getProposal(proposalId);
    if (p.status !== "PENDING") throw new DocumentsError("PROPOSAL_NOT_PENDING", `Proposition déjà ${labelStatus(p.status)}`);
    return this.tx(async (tx) => {
      const at = this.now().toISOString();
      const [row] = await tx`
        UPDATE ai_proposal SET status = 'REJECTED', decided_by = ${actor.userId}, decided_at = ${at}, correction = ${reason ? tx.json({ reason }) : null}
         WHERE tenant_id = ${this.ctx.tenantId} AND id = ${proposalId} RETURNING *`;
      if (p.documentId) await this.settleDocument(tx, p.documentId);
      await this.audit(tx, "proposal.reject", "ai_proposal", proposalId, { reason: reason ?? null }, actor.userId, at);
      return mapProposal(row!);
    });
  }

  private decide(p: ProposalRecord, status: "VALIDATED" | "CORRECTED", entry: JournalEntry, correction: ProposalLine[] | null, actor: Actor): Promise<ProposalRecord> {
    return this.tx(async (tx) => {
      const at = this.now().toISOString();
      const [row] = await tx`
        UPDATE ai_proposal SET status = ${status}, decided_by = ${actor.userId}, decided_at = ${at}, entry_id = ${entry.id}, correction = ${correction ? tx.json(correction as never) : null}
         WHERE tenant_id = ${this.ctx.tenantId} AND id = ${p.id} RETURNING *`;
      if (p.documentId) await tx`UPDATE document SET status = 'POSTED', entry_id = ${entry.id} WHERE tenant_id = ${this.ctx.tenantId} AND id = ${p.documentId}`;
      const lines = correction ?? p.proposal.lines;
      const categorized = lines.find((l) => /^[67]/.test(l.account_number)) ?? lines.find((l) => !/^(401|445|411|443|5)/.test(l.account_number));
      if (categorized) {
        const partyName = p.extraction?.document_type === "SALES_INVOICE" ? p.extraction.customer_name : p.extraction?.supplier_name;
        const partnerName = partyName ?? lines.find((l) => l.partner_name)?.partner_name ?? null;
        const description = p.extraction?.lines.map((l) => l.description).join(" ; ") || p.proposal.label;
        await this.memory.record(tx, {
          partnerName,
          description,
          accountNumber: categorized.account_number,
          vatCode: lines.find((l) => l.vat_code)?.vat_code ?? null,
          source: status === "CORRECTED" ? "HUMAN_CORRECTION" : "HUMAN_VALIDATION",
        });
      }
      await this.bridgePurchase(tx, p, entry, lines);
      await this.audit(tx, status === "CORRECTED" ? "proposal.correct" : "proposal.validate", "ai_proposal", p.id, { entryId: entry.id, number: entry.number, journal: entry.journalCode }, actor.userId, at);
      return mapProposal(row!);
    });
  }

  /**
   * Pont vers les achats : une facture fournisseur capturée puis validée doit
   * aussi exister comme document d'achat comptabilisé, sinon aucun règlement
   * ne peut lui être affecté (l'écran de règlement cherche les documents
   * ouverts du tiers). Le pont rattache le document à la pièce et à l'écriture
   * que la validation vient de passer ; il ne crée aucune écriture.
   * Configuration incomplète (pas de ligne 401 lettrable avec tiers, totaux
   * HT + TVA ≠ TTC) : aucun document, et la validation n'échoue jamais pour
   * ce document annexe.
   */
  private async bridgePurchase(tx: Sql, p: ProposalRecord, entry: JournalEntry, lines: ProposalLine[]): Promise<void> {
    if (!this.purchaseBridge || !p.documentId) return;
    const supplier = lines.find((l) => l.account_number.startsWith("401") && l.credit && l.partner_id);
    if (!supplier) return;
    if (p.extraction?.document_type !== "INVOICE" && p.proposal.journal_code !== "AC") return;
    const expenseLines = lines.filter((l) => l.debit && !l.account_number.startsWith("44") && !l.account_number.startsWith("401") && !l.account_number.startsWith("5"));
    if (expenseLines.length === 0) return;
    const totalNet = expenseLines.reduce((acc, l) => acc.add(Money.parse(l.debit!)), Money.zero());
    const totalVat = lines.filter((l) => l.debit && l.account_number.startsWith("44")).reduce((acc, l) => acc.add(Money.parse(l.debit!)), Money.zero());
    const totalGross = Money.parse(supplier.credit!);
    if (totalNet.add(totalVat).cmp(totalGross) !== 0) return;
    const vatCode = lines.find((l) => l.vat_code)?.vat_code ?? null;
    await this.purchaseBridge.createFromValidatedProposal(tx, {
      documentId: p.documentId,
      entryId: entry.id,
      partnerId: supplier.partner_id!,
      reference: p.extraction?.reference ?? null,
      issueDate: p.proposal.date,
      dueDate: null,
      currency: p.extraction?.currency ?? this.baseCurrency,
      totalNet: totalNet.toString(),
      totalVat: totalVat.toString(),
      totalGross: totalGross.toString(),
      lines: expenseLines.map((l) => ({
        accountNumber: l.account_number,
        label: l.label ?? p.proposal.label,
        net: Money.parse(l.debit!).toString(),
        vatCode: l.vat_code ?? vatCode,
      })),
    });
  }

  /** File de revue du comptable : propositions en attente, groupées par pièce. */
  async reviewQueue(filter: ReviewQueueFilter = {}): Promise<ReviewQueueGroup[]> {
    const status = filter.status ?? "PENDING";
    const route = filter.route ?? "REVIEW_QUEUE";
    const limit = Math.min(filter.limit ?? 100, 500);
    return this.tx(async (tx) => {
      const rows = await tx`
        SELECT * FROM ai_proposal
         WHERE tenant_id = ${this.ctx.tenantId} AND status = ${status}
           ${route === "ALL" ? tx`` : tx`AND route = ${route}`}
           ${filter.source ? tx`AND source = ${filter.source}` : tx``}
         ORDER BY created_at DESC LIMIT ${limit}`;
      const proposals = rows.map(mapProposal);
      const docIds = [...new Set(proposals.map((p) => p.documentId).filter((d): d is string => d !== null))];
      const docs = docIds.length ? (await tx`SELECT * FROM document WHERE tenant_id = ${this.ctx.tenantId} AND id IN ${tx(docIds)}`).map(mapDocument) : [];
      const byDoc = new Map(docs.map((d) => [d.id, d]));
      const groups = new Map<string, ReviewQueueGroup>();
      for (const p of proposals) {
        const key = p.documentId ?? `proposal:${p.id}`;
        const g = groups.get(key) ?? { document: p.documentId ? (byDoc.get(p.documentId) ?? null) : null, proposals: [] };
        g.proposals.push(p);
        groups.set(key, g);
      }
      return [...groups.values()];
    });
  }

  async bulkValidate(ids: string[], actor: Actor = this.actor): Promise<Array<{ id: string; ok: boolean; entryId?: string; error?: { code: string; message: string } }>> {
    const out: Array<{ id: string; ok: boolean; entryId?: string; error?: { code: string; message: string } }> = [];
    for (const id of ids) {
      try {
        const { proposal, entry } = await this.validate(id, actor);
        const entryId = entry?.id ?? proposal.entryId;
        out.push({ id, ok: true, ...(entryId ? { entryId } : {}) });
      } catch (e) {
        const err = e as { code?: string; message?: string };
        out.push({ id, ok: false, error: { code: err.code ?? "INTERNAL", message: err.message ?? String(e) } });
      }
    }
    return out;
  }

  private async audit(tx: Sql, action: string, entity: string, entityId: string, after: unknown, userId = this.ctx.userId, at = this.now().toISOString()): Promise<void> {
    await tx`INSERT INTO audit_log (tenant_id, user_id, action, entity, entity_id, after, at) VALUES (${this.ctx.tenantId}, ${userId}, ${action}, ${entity}, ${entityId}, ${tx.json(after as never)}, ${at})`;
  }
}

// ---------------------------------------------------------------------------
// Aides
// ---------------------------------------------------------------------------

/** Routage : rejet sur les contrôles bloquants, revue sur tout autre signal, sinon validation en un geste. */
export function routeIssues(issues: ProposalIssue[]): ProposalRoute {
  if (issues.some((i) => i.code === "PERIOD_CLOSED")) return "REJECTED";
  const guard = issues.filter((i): i is GuardIssue => !MODULE_ISSUE_CODES.includes(i.code));
  const base = routeProposal(guard);
  if (base === "REJECTED") return "REJECTED";
  return issues.length > 0 ? "REVIEW_QUEUE" : "ONE_TAP_VALIDATION";
}

/** Extraction exploitable : refuse une pièce non lue ou en échec de lecture, avec le motif affiché. */
function readableExtraction(document: DocumentRecord): ExtractedData {
  const x = document.extracted;
  if (x?.failure || document.status === "EXTRACTION_FAILED") {
    throw new DocumentsError("EXTRACTION_FAILED", x?.failure?.message ?? "Lecture de la pièce en échec : relancez la lecture ou saisissez la pièce à la main");
  }
  if (!x) throw new DocumentsError("NOT_EXTRACTED", "Pièce non lue : lancez l'extraction d'abord");
  return x;
}

/** Majuscules sans accents ni séparateurs, pour comparer noms, banques et numéros de compte. */
function compact(v: string | null): string {
  return (v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Sens de la facture vu du dossier : une « facture reçue » émise au nom du
 * dossier est une vente, une « facture émise » adressée au dossier est un achat.
 */
export function normalizeDocumentType(x: DocumentExtraction, companyName: string | null): DocumentExtraction {
  const company = compact(companyName);
  if (!company) return x;
  const isCompany = (name: string | null) => compact(name) === company;
  if (x.document_type === "INVOICE" && isCompany(x.supplier_name) && !isCompany(x.customer_name)) return { ...x, document_type: "SALES_INVOICE" };
  if (x.document_type === "SALES_INVOICE" && isCompany(x.customer_name) && !isCompany(x.supplier_name)) return { ...x, document_type: "INVOICE" };
  return x;
}

/** Clé de doublon : le tiers est le client pour une vente, le fournisseur sinon. */
function extractionDuplicateKey(x: DocumentExtraction): string | null {
  if (x.document_type !== "SALES_INVOICE") return duplicateKey(x);
  const key = duplicateKey({ supplier_name: x.customer_name, amount_incl_tax: x.amount_incl_tax, date: x.date });
  return key ? `ve|${key}` : null;
}

function emptyMatchingSummary(lines: number, accountId: string | null, reason: string): StatementMatchingSummary {
  return { treasury_account_id: accountId, treasury_account_number: null, lines, proposed: 0, already_reconciled: 0, unmatched: lines, reason };
}

function resolveAmounts(x: ExtractedData): { ht: Money; vat: Money; ttc: Money } | null {
  const vat = Money.parse(x.vat_amount ?? "0");
  if (x.amount_incl_tax && x.amount_excl_tax) return { ht: Money.parse(x.amount_excl_tax), vat, ttc: Money.parse(x.amount_incl_tax) };
  if (x.amount_incl_tax) {
    const ttc = Money.parse(x.amount_incl_tax);
    return { ht: ttc.sub(vat), vat, ttc };
  }
  if (x.amount_excl_tax) {
    const ht = Money.parse(x.amount_excl_tax);
    return { ht, vat, ttc: ht.add(vat) };
  }
  return null;
}

function toEntryInput(p: StoredProposal, lines: ProposalLine[]): JournalEntryInput {
  return {
    journalCode: p.journal_code,
    date: p.date,
    label: p.label,
    source: "AI",
    ...(p.reference ? { reference: p.reference } : {}),
    lines: lines.map((l) => ({
      accountNumber: l.account_number,
      ...(l.debit ? { debit: l.debit } : {}),
      ...(l.credit ? { credit: l.credit } : {}),
      ...(l.partner_id ? { partnerId: l.partner_id } : {}),
      ...(l.label ? { label: l.label } : {}),
      ...(l.vat_code ? { vatCode: l.vat_code } : {}),
    })),
  };
}

function accountLabel(chart: Map<string, ChartAccountInfo>, number: string): { account_label?: string } {
  const label = chart.get(number)?.label;
  return label ? { account_label: label } : {};
}

function emptyExtraction(): DocumentExtraction {
  return { document_type: "OTHER", supplier_name: null, supplier_tax_id: null, customer_name: null, reference: null, date: null, currency: null, amount_excl_tax: null, vat_amount: null, amount_incl_tax: null, lines: [], confidence: 0, notes: null };
}

function labelStatus(s: ProposalStatus): string {
  return s === "VALIDATED" ? "validée" : s === "CORRECTED" ? "corrigée" : s === "REJECTED" ? "rejetée" : "en attente";
}

function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

export function mapDocument(r: Record<string, unknown>): DocumentRecord {
  return {
    id: r.id as string,
    tenantId: r.tenant_id as string,
    entryId: (r.entry_id as string | null) ?? null,
    storageKey: r.storage_key as string,
    sha256: r.sha256 as string,
    mimeType: r.mime_type as string,
    sizeBytes: Number(r.size_bytes),
    filename: (r.filename as string | null) ?? null,
    source: r.source as DocumentSource,
    status: r.status as DocumentRecord["status"],
    extracted: (r.extracted as ExtractedData | null) ?? null,
    uploadedBy: r.uploaded_by as string,
    createdAt: toIso(r.created_at)!,
  };
}

export function mapProposal(r: Record<string, unknown>): ProposalRecord {
  return {
    id: r.id as string,
    tenantId: r.tenant_id as string,
    documentId: (r.document_id as string | null) ?? null,
    source: r.source as DocumentSource,
    kind: r.kind as ProposalRecord["kind"],
    extraction: (r.extraction as ExtractedData | null) ?? null,
    proposal: r.proposal as StoredProposal,
    confidence: Number(r.confidence),
    guardIssues: (r.guard_issues as GuardIssue[]) ?? [],
    route: r.route as ProposalRoute,
    status: r.status as ProposalStatus,
    decidedBy: (r.decided_by as string | null) ?? null,
    decidedAt: toIso(r.decided_at),
    entryId: (r.entry_id as string | null) ?? null,
    correction: Array.isArray(r.correction) ? (r.correction as ProposalLine[]) : null,
    createdAt: toIso(r.created_at)!,
  };
}
