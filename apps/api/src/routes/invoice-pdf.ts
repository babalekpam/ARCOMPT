import { renderInvoice, renderPdf } from "@arcompt/render";
import type { CompanyHeader, InvoiceView, PartyView } from "@arcompt/render";
/**
 * Données de facture lues par le rendu PDF (forme de InvoicingService.getPdfData,
 * plus le logo ajouté par la route). Seuls les champs lus sont décrits ; leurs
 * valeurs restent `unknown` et passent par str()/String() comme avant.
 */
type PdfContact = { address?: unknown; city?: unknown; country?: unknown; phone?: unknown; email?: unknown };
type PdfLine = { label?: unknown; quantity?: unknown; unitPrice?: unknown; vatRate?: unknown; net?: unknown; vat?: unknown; gross?: unknown };
type PdfVatRow = { rate?: unknown; base?: unknown; amount?: unknown };
export type PdfDocument = {
  kind?: unknown; number?: unknown; issueDate?: unknown; currency?: unknown; partnerName?: unknown; lines?: unknown;
  totalNet?: unknown; totalVat?: unknown; totalGross?: unknown; dueDate?: unknown; notes?: unknown;
};
export type PdfCompany = {
  name?: unknown; countryCode?: unknown; currency?: unknown; taxIds?: unknown; address?: unknown; city?: unknown; phone?: unknown; email?: unknown;
  logoKey?: string; logoMime?: string; logoDataUri?: string;
};
export type PdfData = {
  document: PdfDocument;
  company: PdfCompany;
  partner?: { name?: unknown; taxId?: unknown; email?: unknown; contact?: unknown } | null;
  vatSummary?: unknown;
};
function str(v: unknown): string | undefined { const s = typeof v === "string" ? v.trim() : ""; return s ? s : undefined; }
function opt(o: Record<string, string | undefined>): Record<string, string> { const r: Record<string, string> = {}; for (const k of Object.keys(o)) { const v = o[k]; if (v) r[k] = v; } return r; }
export function kindLabel(kind: string): string { if (kind === "CREDIT_NOTE") return "Avoir"; if (kind === "QUOTE") return "Devis"; return "Facture"; }
export function salesPdfFilename(doc: PdfDocument): string { const num = str(doc.number) ?? "sans-numero"; const safe = num.replace(/[^A-Za-z0-9-_]+/g, "-"); return kindLabel(String(doc.kind ?? "INVOICE")) + "-" + safe + ".pdf"; }
export function partnerEmailOf(data: PdfData): string | null { const c = (data.partner?.contact ?? {}) as PdfContact; return str(c.email) ?? str(data.partner?.email) ?? null; }
function idsOf(taxIds: unknown): { label: string; value: string }[] { if (!taxIds || typeof taxIds !== "object") return []; return Object.entries(taxIds as Record<string, unknown>).filter((e) => typeof e[1] === "string" && e[1].trim()).map((e) => ({ label: e[0], value: String(e[1]) })); }
export function toInvoiceView(data: PdfData): InvoiceView { const doc = data.document; const company = data.company; const partner = data.partner ?? {}; const contact = (partner.contact ?? {}) as PdfContact;
const seller: PartyView = { name: str(company.name) ?? "Entreprise", identifiers: idsOf(company.taxIds), ...opt({ address: str(company.address), city: str(company.city), country: str(company.countryCode), phone: str(company.phone), email: str(company.email) }) };
const buyer: PartyView = { name: str(partner.name) ?? str(doc.partnerName) ?? "Client", identifiers: partner.taxId ? [{ label: "NIF", value: String(partner.taxId) }] : [], ...opt({ address: str(contact.address), city: str(contact.city), country: str(contact.country), phone: str(contact.phone), email: str(contact.email) ?? str(partner.email) }) };
const raw = String(doc.kind ?? "INVOICE"); const kind: InvoiceView["kind"] = raw === "CREDIT_NOTE" ? "CREDIT_NOTE" : raw === "QUOTE" ? "PROFORMA" : "INVOICE";
const view: InvoiceView = { kind, number: str(doc.number) ?? "Sans numero", issueDate: String(doc.issueDate ?? ""), currency: String(doc.currency ?? company.currency ?? "XOF"), seller, buyer,
lines: (Array.isArray(doc.lines) ? doc.lines : []).map((l: PdfLine) => ({ description: String(l.label ?? ""), quantity: String(l.quantity ?? "1"), unitPrice: String(l.unitPrice ?? "0"), vatRate: String(l.vatRate ?? "0"), totalHt: String(l.net ?? "0"), vatAmount: String(l.vat ?? "0"), totalTtc: String(l.gross ?? "0") })),
totalHt: String(doc.totalNet ?? "0"), totalVat: String(doc.totalVat ?? "0"), totalTtc: String(doc.totalGross ?? "0"), ...opt({ dueDate: str(doc.dueDate), notes: str(doc.notes) }) };
if (Array.isArray(data.vatSummary)) (view as InvoiceView & { vatSummary?: unknown }).vatSummary = data.vatSummary.map((v: PdfVatRow) => ({ rate: String(v.rate ?? "0"), base: String(v.base ?? "0"), amount: String(v.amount ?? "0") })); return view; }
export async function renderSalesPdf(data: PdfData): Promise<Buffer> { const company = data.company; const header: CompanyHeader = { name: str(company.name) ?? "Entreprise", identifiers: idsOf(company.taxIds), ...opt({ address: str(company.address), city: str(company.city), country: str(company.countryCode), phone: str(company.phone), email: str(company.email), logoDataUri: str(company.logoDataUri) }) }; const html = renderInvoice(toInvoiceView(data), { company: header, locale: "fr" }); return renderPdf(html, { locale: "fr" }); }
export function salesEmail(data: PdfData): { subject: string; text: string } { const doc = data.document; const company = data.company; const label = kindLabel(String(doc.kind ?? "INVOICE")); const num = str(doc.number) ?? "sans numero"; const amount = String(doc.totalGross ?? "0"); const cur = String(doc.currency ?? company.currency ?? "XOF"); const issuer = str(company.name) ?? ""; const subject = label + " " + num + (issuer ? " - " + issuer : ""); const text = "Bonjour,\n\nVeuillez trouver en piece jointe : " + label.toLowerCase() + " " + num + " d un montant de " + amount + " " + cur + ".\n\nCordialement,\n" + issuer; return { subject, text }; }
