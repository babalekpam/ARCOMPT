// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { Money } from "@arcompt/ledger";
import type { Sql } from "postgres";

/**
 * Forme structurelle du pont attendu par le module Documents
 * (PurchaseDocumentBridge) : définie ici pour garder les modules découplés,
 * la correspondance est vérifiée à l'assemblage côté API.
 */
export interface CapturePurchaseLine {
  accountNumber: string;
  label: string;
  net: string;
  vatCode?: string | null;
}

export interface CapturePurchaseInput {
  documentId: string;
  entryId: string;
  partnerId: string;
  reference: string | null;
  issueDate: string;
  dueDate: string | null;
  currency: string;
  totalNet: string;
  totalVat: string;
  totalGross: string;
  lines: CapturePurchaseLine[];
}

/** Délai de règlement appliqué quand la pièce ne porte pas d'échéance lue. */
const DEFAULT_PAYMENT_TERMS_DAYS = 30;

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Crée, dans la transaction de validation d'une proposition de capture, le
 * document d'achat comptabilisé d'une facture fournisseur. L'écriture existe
 * déjà (passée par la validation de la proposition) : le pont ne fait que
 * rattacher le document d'achat à la pièce et à l'écriture, pour que le
 * règlement fournisseur puisse être affecté et le solde suivi dans les
 * achats, exactement comme une facture saisie à la main puis comptabilisée.
 * Idempotent : une pièce déjà rattachée, ou une facture déjà comptabilisée
 * pour ce tiers sous la même référence fournisseur, ne crée pas de doublon.
 */
export class CapturePurchaseBridge {
  constructor(private readonly ctx: { tenantId: string; userId: string }) {}

  async createFromValidatedProposal(tx: Sql, input: CapturePurchaseInput): Promise<{ purchaseDocumentId: string } | null> {
    const tenantId = this.ctx.tenantId;
    const [byDocument] = await tx`
      SELECT id FROM purchase_document
       WHERE tenant_id = ${tenantId} AND document_id = ${input.documentId} AND status <> 'CANCELLED' LIMIT 1`;
    if (byDocument) return { purchaseDocumentId: byDocument.id as string };
    if (input.reference) {
      const [byReference] = await tx`
        SELECT id FROM purchase_document
         WHERE tenant_id = ${tenantId} AND partner_id = ${input.partnerId} AND kind = 'SUPPLIER_INVOICE'
           AND reference = ${input.reference} AND status IN ('POSTED', 'PARTIALLY_PAID', 'PAID') LIMIT 1`;
      if (byReference) return { purchaseDocumentId: byReference.id as string };
    }
    const year = Number(input.issueDate.slice(0, 4));
    const [seq] = await tx`
      INSERT INTO document_sequence (tenant_id, kind, year, prefix, next_number)
      VALUES (${tenantId}, 'SUPPLIER_INVOICE', ${year}, 'FF', 2)
      ON CONFLICT (tenant_id, kind, year) DO UPDATE SET next_number = document_sequence.next_number + 1
      RETURNING next_number - 1 AS n, prefix`;
    const number = `${seq!.prefix as string}-${year}-${String(seq!.n as number).padStart(4, "0")}`;
    const dueDate = input.dueDate ?? addDays(input.issueDate, DEFAULT_PAYMENT_TERMS_DAYS);
    const [doc] = await tx`
      INSERT INTO purchase_document (tenant_id, kind, status, number, partner_id, reference, issue_date, due_date, currency,
                                     total_net, total_vat, total_gross, entry_id, document_id, created_by)
      VALUES (${tenantId}, 'SUPPLIER_INVOICE', 'POSTED', ${number}, ${input.partnerId}, ${input.reference}, ${input.issueDate}, ${dueDate}, ${input.currency},
              ${input.totalNet}, ${input.totalVat}, ${input.totalGross}, ${input.entryId}, ${input.documentId}, ${this.ctx.userId})
      RETURNING id`;
    const id = doc!.id as string;
    // TVA répartie au prorata du net de chaque ligne ; la dernière ligne
    // absorbe l'arrondi, pour que la somme des lignes égale exactement les
    // totaux du document (ceux de l'écriture validée).
    const totalNet = Money.parse(input.totalNet);
    const totalVat = Money.parse(input.totalVat);
    let allocatedVat = Money.zero();
    for (let i = 0; i < input.lines.length; i++) {
      const l = input.lines[i]!;
      const net = Money.parse(l.net);
      let vat: Money;
      if (i === input.lines.length - 1) vat = totalVat.sub(allocatedVat);
      else if (totalNet.isZero()) vat = Money.zero();
      else vat = totalVat.mulRate(Number(net.toString()) / Number(totalNet.toString()));
      allocatedVat = allocatedVat.add(vat);
      const rate = net.isZero() ? "0" : String(Number(vat.toString()) / Number(net.toString()));
      await tx`
        INSERT INTO purchase_document_line (tenant_id, document_id, line_no, account_number, label, net, vat_code, vat_rate, vat, gross)
        VALUES (${tenantId}, ${id}, ${i + 1}, ${l.accountNumber}, ${l.label}, ${net.toString()}, ${l.vatCode ?? null}, ${rate}, ${vat.toString()}, ${net.add(vat).toString()})`;
    }
    await tx`
      INSERT INTO audit_log (tenant_id, user_id, action, entity, entity_id, before, after, at)
      VALUES (${tenantId}, ${this.ctx.userId}, 'purchase.from_capture', 'purchase_document', ${id}, NULL,
              ${tx.json({ documentId: input.documentId, entryId: input.entryId, reference: input.reference, number } as never)}, ${new Date().toISOString()})`;
    return { purchaseDocumentId: id };
  }
}
