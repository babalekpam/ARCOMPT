// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { AiGateway, MockProvider } from "@arcompt/ai-gateway";
import { seedCompany, withTenant, type Db } from "@arcompt/db";
import { createTestDatabase } from "@arcompt/db/testing";
import { Ledger, PostgresStore } from "@arcompt/ledger";
import { LocalStorage } from "@arcompt/storage";
import { TreasuryService } from "@arcompt/treasury";
import { PgCallLogger } from "./call-log.js";
import { makePdf } from "./pdf-fixture.js";
import { DocumentsService, type DocumentsServiceOptions } from "./service.js";

/**
 * Capture complète : PDF en entrée de première classe, propositions de vente
 * (411 / 7xx / 443) et rapprochements bancaires (MATCH), isolation des dossiers.
 * Base jetable migrée, rôle applicatif (RLS FORCE), passerelle IA simulée.
 */
const env = await createTestDatabase();
const run = env ? describe : describe.skip;

const COMPANY = "Société Alpha";
const extraction = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    document_type: "INVOICE",
    supplier_name: "CIE",
    supplier_tax_id: null,
    customer_name: COMPANY,
    reference: "F-2025-77",
    date: "2025-03-05",
    currency: "XOF",
    amount_excl_tax: "100000",
    vat_amount: "18000",
    amount_incl_tax: "118000",
    lines: [{ description: "Électricité mars 2025", quantity: null, unit_price: null, amount: "100000" }],
    confidence: 0.93,
    notes: null,
    ...over,
  });
const categorization = (account: string, confidence = 0.9) => JSON.stringify({ account_number: account, vat_code: "TVA18", confidence, rationale: "Catégorie" });
const statement = (lines: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) =>
  extraction({
    document_type: "BANK_STATEMENT", supplier_name: null, customer_name: null, reference: "RLV-03-2025", date: "2025-03-31",
    amount_excl_tax: null, vat_amount: null, amount_incl_tax: null, lines: [], bank_name: "SGBCI", bank_account: "CI93 CI008 01113 011342912005 89",
    statement_lines: lines, ...over,
  });

let db: Db;
let appDb: Db;
let dir: string;
let orgId: string;
let userId: string;
let tenantC: string;
let tenantD: string;
let provider: MockProvider;
let gateway: AiGateway;

function ledgerFor(): Ledger {
  return new Ledger(new PostgresStore(appDb as unknown as Sql, { userId, organizationId: orgId }), { baseCurrency: "XOF" });
}
function treasuryFor(tenantId: string): TreasuryService {
  return new TreasuryService({ db: appDb as unknown as Sql, ledger: ledgerFor(), ctx: { tenantId, userId, organizationId: orgId } });
}
function serviceFor(tenantId: string, over: Partial<DocumentsServiceOptions> = {}): DocumentsService {
  return new DocumentsService({
    db: appDb as unknown as Sql, ctx: { tenantId, userId, organizationId: orgId }, storage: new LocalStorage(dir), gateway, ledger: ledgerFor(),
    baseCurrency: "XOF", reconciler: treasuryFor(tenantId), now: () => new Date("2025-03-15T10:00:00Z"), ...over,
  });
}

beforeAll(async () => {
  if (!env) return;
  db = env.db;
  appDb = env.appDb;
  dir = await mkdtemp(join(tmpdir(), "arcompt-capture-"));
  const [org] = await db`INSERT INTO organization (name) VALUES ('Test capture') RETURNING id`;
  orgId = org!.id as string;
  const [u] = await db`INSERT INTO app_user (organization_id, email, display_name) VALUES (${orgId}, 'c@t.t', 'C') RETURNING id`;
  userId = u!.id as string;
  const fy = { code: "2025", startDate: "2025-01-01", endDate: "2025-12-31" };
  tenantC = (await seedCompany(db, { organizationId: orgId, name: COMPANY, countryCode: "CI", currency: "XOF", packVersion: "ci@2025.1", fiscalYear: fy })).companyId;
  tenantD = (await seedCompany(db, { organizationId: orgId, name: "Société Delta", countryCode: "CI", currency: "XOF", packVersion: "ci@2025.1", fiscalYear: fy })).companyId;
  provider = new MockProvider();
  gateway = new AiGateway({ provider, logger: new PgCallLogger(appDb as unknown as Sql) });
});

afterAll(async () => {
  await env?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const docStatus = async (tenantId: string, id: string) =>
  (await withTenant(db, { tenantId }, (tx) => tx`SELECT status, extracted FROM document WHERE id = ${id}`))[0] as { status: string; extracted: { failure?: { code: string; message: string } } | null };

run("capture PDF de première classe (PostgreSQL)", () => {
  let pdfDocId: string;

  it("PDF de bout en bout : dépôt, lecture native (bloc document), proposition PENDING", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(1), mimeType: "application/pdf", filename: "facture-cie.pdf", source: "WHATSAPP" });
    expect(up.document.mimeType).toBe("application/pdf");
    expect(up.document.status).toBe("UPLOADED");
    pdfDocId = up.document.id;

    provider.enqueue(extraction());
    const res = await svc.extract(pdfDocId);
    expect(res.document.status).toBe("EXTRACTED");
    expect(res.issues).toEqual([]);
    const call = provider.calls.at(-1)!;
    expect(call.promptVersion).toBe("capture@2");
    expect(call.images).toBeUndefined();
    expect(call.documents).toHaveLength(1);
    expect(call.documents![0]).toMatchObject({ mediaType: "application/pdf", filename: "facture-cie.pdf" });
    expect(call.documents![0]!.data.length).toBeGreaterThan(100);
    expect(call.input).toMatchObject({ company_name: COMPANY, pages: 1 });
    const log = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT input FROM ai_call_log WHERE tenant_id = ${tenantC} ORDER BY at DESC LIMIT 1`);
    expect(JSON.stringify(log[0]!.input)).not.toContain(call.documents![0]!.data.slice(0, 40)); // le PDF n'est pas journalisé

    provider.enqueue(categorization("6052"));
    const p = await svc.propose(pdfDocId);
    expect(p.status).toBe("PENDING");
    expect(p.kind).toBe("ENTRY");
    expect(p.source).toBe("WHATSAPP");
    expect(p.proposal.lines.map((l) => l.account_number)).toEqual(["6052", "445", "401"]);
    expect((await docStatus(tenantC, pdfDocId)).status).toBe("PROPOSED");
    // Aucune écriture tant qu'un humain n'a pas validé.
    const entries = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT count(*)::int AS n FROM journal_entry WHERE tenant_id = ${tenantC}`);
    expect(entries[0]!.n).toBe(0);
  });

  it("PDF de plusieurs pages : envoyé en entier avec son nombre de pages", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(4, "Facture multipage SODECI"), filename: "sodeci.pdf" });
    provider.enqueue(extraction({ supplier_name: "SODECI", reference: "S-88", date: "2025-03-08" }));
    const res = await svc.extract(up.document.id);
    expect(res.document.status).toBe("EXTRACTED");
    expect(provider.calls.at(-1)!.input).toMatchObject({ pages: 4 });
    expect(provider.calls.at(-1)!.documents).toHaveLength(1);
  });

  it("PDF trop long, illisible, protégé ou trop lourd : échec net et visible, sans appel au modèle", async () => {
    const capped = serviceFor(tenantC, { maxPdfPages: 2 });
    const long = await capped.upload({ bytes: await makePdf(3, "Long"), filename: "long.pdf" });
    const calls = provider.calls.length;
    await expect(capped.extract(long.document.id)).rejects.toMatchObject({ code: "PDF_TOO_MANY_PAGES", details: { pages: 3, max: 2 } });
    const failed = await docStatus(tenantC, long.document.id);
    expect(failed.status).toBe("EXTRACTION_FAILED");
    expect(failed.extracted?.failure).toMatchObject({ code: "PDF_TOO_MANY_PAGES" });
    expect(failed.extracted?.failure?.message).toMatch(/limitée à 2 pages/);
    await expect(capped.propose(long.document.id)).rejects.toMatchObject({ code: "EXTRACTION_FAILED" });

    const svc = serviceFor(tenantC);
    const corrupt = await svc.upload({ bytes: new TextEncoder().encode("%PDF-1.7\nceci n'est pas un PDF valide\n%%EOF"), filename: "casse.pdf" });
    expect(corrupt.document.mimeType).toBe("application/pdf"); // type lu dans les octets
    await expect(svc.extract(corrupt.document.id)).rejects.toMatchObject({ code: "PDF_UNREADABLE" });
    expect(await docStatus(tenantC, corrupt.document.id)).toMatchObject({ status: "EXTRACTION_FAILED", extracted: { failure: { code: "PDF_UNREADABLE" } } });
    expect(provider.calls.length).toBe(calls); // jamais envoyé au modèle

    const small = serviceFor(tenantC, { maxBytes: 500 });
    await expect(small.upload({ bytes: await makePdf(2), filename: "lourd.pdf" })).rejects.toMatchObject({ code: "TOO_LARGE" });
  });

  it("échec du modèle : la pièce passe en EXTRACTION_FAILED, puis une nouvelle lecture réussit", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(1, "Orange"), filename: "orange.pdf" });
    provider.enqueue("ceci n'est pas du JSON");
    await expect(svc.extract(up.document.id)).rejects.toMatchObject({ code: "EXTRACTION_FAILED" });
    expect((await docStatus(tenantC, up.document.id)).status).toBe("EXTRACTION_FAILED");
    provider.enqueue(extraction({ supplier_name: "Orange CI", reference: "OR-1", date: "2025-03-09" }));
    const res = await svc.extract(up.document.id);
    expect(res.document.status).toBe("EXTRACTED");
    expect(res.document.extracted?.failure).toBeNull();
  });

  it("isolation : un autre dossier ne lit, n'extrait ni ne propose une pièce PDF de C (404)", async () => {
    const other = serviceFor(tenantD);
    await expect(other.getDocument(pdfDocId)).rejects.toMatchObject({ code: "DOCUMENT_NOT_FOUND" });
    await expect(other.extract(pdfDocId)).rejects.toMatchObject({ code: "DOCUMENT_NOT_FOUND" });
    await expect(other.propose(pdfDocId)).rejects.toMatchObject({ code: "DOCUMENT_NOT_FOUND" });
    const rows = await withTenant(appDb, { tenantId: tenantD }, (tx) => tx`SELECT count(*)::int AS n FROM document`);
    expect(rows[0]!.n).toBe(0);
  });
});

run("propositions de vente (PostgreSQL)", () => {
  let saleProposalId: string;
  let unreconciledId: string;

  it("facture émise par le dossier : 411 client / 7xx / 443, journal des ventes, PENDING", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(1, "FV-12"), filename: "fv-12.pdf" });
    // Le modèle la lit comme une facture reçue : l'émetteur étant le dossier, c'est une vente.
    provider.enqueue(extraction({ supplier_name: COMPANY, customer_name: "Koné Distribution", reference: "FV-12", date: "2025-03-10", lines: [{ description: "Prestation de conseil mars", quantity: "1", unit_price: "100000", amount: "100000" }] }));
    const res = await svc.extract(up.document.id);
    expect(res.extraction?.document_type).toBe("SALES_INVOICE");
    expect(res.document.extracted?.duplicate_key).toBe("ve|koné distribution|118000.0000|2025-03-10");

    provider.enqueue(categorization("706", 0.92));
    const p = await svc.propose(up.document.id);
    saleProposalId = p.id;
    expect(p.status).toBe("PENDING");
    expect(p.route).toBe("ONE_TAP_VALIDATION");
    expect(p.proposal.journal_code).toBe("VT");
    expect(p.proposal.lines.map((l) => [l.account_number, l.debit ?? null, l.credit ?? null])).toEqual([
      ["411", "118000.0000", null],
      ["706", null, "100000.0000"],
      ["443", null, "18000.0000"],
    ]);
    expect(p.proposal.lines[0]?.partner_name).toBe("Koné Distribution");
    const partner = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT type, collective_account FROM partner WHERE id = ${p.proposal.lines[0]!.partner_id!}`);
    expect(partner[0]).toMatchObject({ type: "CUSTOMER", collective_account: "411" });
    // Catégorisation côté produits : seuls des comptes de classe 7 sont proposés au modèle.
    const call = provider.calls.at(-1)!;
    const input = call.input as { expected_class: number; accounts: Array<{ number: string }>; customer: string };
    expect(input.expected_class).toBe(7);
    expect(input.customer).toBe("Koné Distribution");
    expect(input.accounts.length).toBeGreaterThan(0);
    expect(input.accounts.every((a) => a.number.startsWith("7"))).toBe(true);
  });

  it("validation humaine : écriture de vente au grand livre (source AI), mémoire au nom du client", async () => {
    const { proposal, entry } = await serviceFor(tenantC).validate(saleProposalId);
    expect(proposal.status).toBe("VALIDATED");
    expect(entry).toMatchObject({ source: "AI", journalCode: "VT", status: "VALIDATED" });
    const memory = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT partner_name, account_number FROM categorization_memory WHERE tenant_id = ${tenantC} AND account_number = '706'`);
    expect(memory[0]).toMatchObject({ partner_name: "Koné Distribution" });
  });

  it("montants non concordants : revue avec anomalie, chiffres lus conservés, validation refusée, correction possible", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(1, "FV-13"), filename: "fv-13.pdf" });
    provider.enqueue(extraction({ document_type: "SALES_INVOICE", supplier_name: COMPANY, customer_name: "Bamba & Fils", reference: "FV-13", date: "2025-03-11", amount_incl_tax: "120000" }));
    const res = await svc.extract(up.document.id);
    expect(res.issues.map((i) => i.code)).toContain("HT_TVA_TTC");
    provider.enqueue(categorization("706", 0.95));
    const p = await svc.propose(up.document.id);
    unreconciledId = p.id;
    expect(p.status).toBe("PENDING");
    expect(p.route).toBe("REVIEW_QUEUE"); // jamais forcée, jamais rejetée en silence
    expect(p.guardIssues.map((i) => i.code)).toEqual(expect.arrayContaining(["HT_TVA_TTC", "UNBALANCED", "AMOUNTS_UNRECONCILED"]));
    expect(p.proposal.lines.map((l) => l.debit ?? l.credit)).toEqual(["120000.0000", "100000.0000", "18000.0000"]);
    const queue = await svc.reviewQueue();
    expect(queue.flatMap((g) => g.proposals.map((x) => x.id))).toContain(unreconciledId);

    await expect(svc.validate(unreconciledId)).rejects.toMatchObject({ code: "PROPOSAL_REJECTED_BY_GUARD" });
    await expect(svc.bulkValidate([unreconciledId])).resolves.toEqual([expect.objectContaining({ ok: false, error: expect.objectContaining({ code: "PROPOSAL_REJECTED_BY_GUARD" }) })]);
    const { proposal, entry } = await svc.correct(unreconciledId, [
      { account_number: "411", debit: "118000" },
      { account_number: "706", credit: "100000" },
      { account_number: "443", credit: "18000" },
    ]);
    expect(proposal.status).toBe("CORRECTED");
    expect(entry).toMatchObject({ source: "AI", journalCode: "VT" });
  });

  it("isolation : un autre dossier ne voit ni ne valide la vente de C (404)", async () => {
    const other = serviceFor(tenantD);
    await expect(other.getProposal(saleProposalId)).rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND" });
    await expect(other.validate(unreconciledId)).rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND" });
    await expect(other.correct(unreconciledId, [{ account_number: "411", debit: "1" }, { account_number: "706", credit: "1" }])).rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND" });
  });
});

run("rapprochements proposés depuis un relevé (PostgreSQL)", () => {
  let accountId: string;
  let receiptEntryId: string;
  let statementDocId: string;
  let matchProposalId: string;

  beforeAll(async () => {
    if (!env) return;
    const account = await treasuryFor(tenantC).createAccount({ kind: "BANK", label: "SGBCI courant", accountNumber: "521", currency: "XOF", bankName: "SGBCI", iban: "CI93CI0080111301134291200589" });
    accountId = account.id;
    const actor = { userId, tenantId: tenantC };
    const receipt = await ledgerFor().post(actor, {
      journalCode: "BQ", date: "2025-03-10", label: "Encaissement Koné Distribution facture FV-12", source: "MANUAL",
      lines: [{ accountNumber: "521", debit: "118000", label: "Koné Distribution FV-12" }, { accountNumber: "706", credit: "118000" }],
    });
    receiptEntryId = receipt.id;
    // Deux décaissements identiques le même jour : un appariement ambigu ne doit rien proposer.
    for (const ref of ["A", "B"]) {
      await ledgerFor().post(actor, {
        journalCode: "BQ", date: "2025-03-12", label: `Retrait espèces ${ref}`, source: "MANUAL",
        lines: [{ accountNumber: "571", debit: "50000" }, { accountNumber: "521", credit: "50000", label: "Retrait" }],
      });
    }
  });

  it("relevé PDF : MATCH proposé seulement pour la ligne sûre, rien pour les autres, rien écrit en trésorerie", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(2, "Relevé SGBCI mars"), filename: "releve-mars.pdf" });
    statementDocId = up.document.id;
    provider.enqueue(statement([
      { date: "2025-03-11", label: "VIR RECU KONE DISTRIBUTION FV-12", amount: "118000", direction: "IN", reference: null },
      { date: "2025-03-12", label: "RETRAIT GAB", amount: "50000", direction: "OUT" },
      { date: "2025-03-14", label: "FRAIS TENUE DE COMPTE", amount: "2500", direction: "OUT" },
    ]));
    const res = await svc.extract(statementDocId);
    expect(res.extraction?.document_type).toBe("BANK_STATEMENT");
    expect(res.issues).toEqual([]);
    expect(res.document.extracted?.duplicate_key).toBeNull();
    await expect(svc.propose(statementDocId)).rejects.toMatchObject({ code: "STATEMENT_DOCUMENT" });

    const calls = provider.calls.length;
    const result = await svc.proposeMatches(statementDocId);
    expect(provider.calls.length).toBe(calls); // appariement déterministe, sans modèle
    expect(result.proposals).toHaveLength(1);
    const p = result.proposals[0]!;
    matchProposalId = p.id;
    expect(p).toMatchObject({ kind: "MATCH", status: "PENDING", route: "ONE_TAP_VALIDATION", entryId: null });
    expect(p.proposal.lines).toEqual([]);
    expect(p.proposal.match).toMatchObject({ treasury_account_id: accountId, treasury_account_number: "521", signed_amount: "118000.0000", entry_id: receiptEntryId, date_delta: 1 });
    expect(p.proposal.match!.score).toBeGreaterThanOrEqual(0.9);
    expect(result.summary).toMatchObject({ lines: 3, proposed: 1, already_reconciled: 0, unmatched: 2, treasury_account_id: accountId });
    expect(result.document.status).toBe("PROPOSED");
    // L'IA ne rapproche jamais seule : aucune ligne de relevé tant qu'un humain n'a pas validé.
    const bt = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT count(*)::int AS n FROM bank_transaction WHERE tenant_id = ${tenantC}`);
    expect(bt[0]!.n).toBe(0);
    // Relancer ne duplique pas les propositions.
    expect((await svc.proposeAuto(statementDocId)).map((x) => x.id)).toEqual([matchProposalId]);
  });

  it("validation humaine : le rapprochement existant est exécuté (méthode MANUAL), pièce comptabilisée", async () => {
    const svc = serviceFor(tenantC);
    await expect(svc.correct(matchProposalId, [{ account_number: "521", debit: "1" }, { account_number: "706", credit: "1" }])).rejects.toMatchObject({ code: "MATCH_NOT_CORRECTABLE" });
    const { proposal, entry } = await svc.validate(matchProposalId);
    expect(entry).toBeNull(); // aucune écriture nouvelle
    expect(proposal).toMatchObject({ status: "VALIDATED", entryId: receiptEntryId });
    const bt = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT status, match_method, amount::text AS amount, matched_line_id FROM bank_transaction WHERE tenant_id = ${tenantC}`);
    expect(bt).toHaveLength(1);
    expect(bt[0]).toMatchObject({ status: "MATCHED", match_method: "MANUAL", amount: "118000.0000", matched_line_id: proposal.proposal.match!.ledger_line_id });
    const st = await withTenant(db, { tenantId: tenantC }, (tx) => tx`SELECT source, document_id FROM bank_statement WHERE tenant_id = ${tenantC}`);
    expect(st[0]).toMatchObject({ source: "PDF", document_id: statementDocId });
    expect((await docStatus(tenantC, statementDocId)).status).toBe("POSTED");
    await expect(svc.validate(matchProposalId)).rejects.toMatchObject({ code: "PROPOSAL_NOT_PENDING" });
  });

  it("relevé relu après rapprochement : la ligne déjà rapprochée n'est pas reproposée", async () => {
    const svc = serviceFor(tenantC);
    const up = await svc.upload({ bytes: await makePdf(1, "Relevé SGBCI copie"), filename: "releve-copie.pdf" });
    provider.enqueue(statement([{ date: "2025-03-11", label: "VIR RECU KONE DISTRIBUTION FV-12", amount: "118000", direction: "IN" }]));
    await svc.extract(up.document.id);
    const result = await svc.proposeMatches(up.document.id);
    expect(result.proposals).toEqual([]);
    expect(result.summary).toMatchObject({ already_reconciled: 1, unmatched: 0, proposed: 0 });
    expect(result.document.status).toBe("EXTRACTED");
  });

  it("isolation : un autre dossier ne voit ni ne valide le MATCH de C, et n'apparie jamais avec le grand livre de C", async () => {
    const other = serviceFor(tenantD);
    await expect(other.getProposal(matchProposalId)).rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND" });
    await expect(other.validate(matchProposalId)).rejects.toMatchObject({ code: "PROPOSAL_NOT_FOUND" });
    await expect(other.proposeMatches(statementDocId)).rejects.toMatchObject({ code: "DOCUMENT_NOT_FOUND" });

    await treasuryFor(tenantD).createAccount({ kind: "BANK", label: "SGBCI Delta", accountNumber: "521", currency: "XOF", bankName: "SGBCI" });
    const up = await other.upload({ bytes: await makePdf(1, "Relevé Delta"), filename: "releve-delta.pdf" });
    provider.enqueue(statement([{ date: "2025-03-11", label: "VIR RECU KONE DISTRIBUTION FV-12", amount: "118000", direction: "IN" }]));
    await other.extract(up.document.id);
    const result = await other.proposeMatches(up.document.id);
    expect(result.proposals).toEqual([]);
    expect(result.summary).toMatchObject({ proposed: 0, unmatched: 1 });
  });
});
