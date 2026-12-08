// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Règles de la revue, identiques au web (apps/web/components/documents/helpers.ts) :
 * au moins deux lignes, compte imputable, un seul montant par ligne, équilibre
 * débit / crédit. Le serveur revalide tout : ces contrôles évitent seulement un
 * aller-retour. Rien n'est comptabilisé sans l'action humaine Valider / Corriger.
 */
import { addAmounts, compareAmounts, normalizeInput } from "./money";
import type { ProposalLine, ProposalRecord } from "./types";

export function proposalTotals(lines: Array<Pick<ProposalLine, "debit" | "credit">>): { debit: string; credit: string; balanced: boolean } {
  let debit = "0";
  let credit = "0";
  for (const l of lines) {
    if (l.debit) debit = addAmounts(debit, l.debit);
    if (l.credit) credit = addAmounts(credit, l.credit);
  }
  return { debit, credit, balanced: compareAmounts(debit, credit) === 0 && debit !== "0.0000" };
}

export interface EditableLine {
  key: string;
  account_number: string;
  label: string;
  debit: string;
  credit: string;
  vat_code: string;
}

export type CorrectionError = "MIN_LINES" | "ACCOUNT" | "AMOUNT" | "UNBALANCED";

export function buildCorrection(lines: EditableLine[]): { ok: true; lines: ProposalLine[] } | { ok: false; error: CorrectionError } {
  if (lines.length < 2) return { ok: false, error: "MIN_LINES" };
  const out: ProposalLine[] = [];
  for (const l of lines) {
    if (!/^[1-9]\d{1,12}$/.test(l.account_number.trim())) return { ok: false, error: "ACCOUNT" };
    const d = normalizeInput(l.debit);
    const c = normalizeInput(l.credit);
    if ((!d && !c) || (d && c)) return { ok: false, error: "AMOUNT" };
    out.push({
      account_number: l.account_number.trim(),
      ...(d ? { debit: d } : {}),
      ...(c ? { credit: c } : {}),
      ...(l.label.trim() ? { label: l.label.trim() } : {}),
      ...(l.vat_code.trim() ? { vat_code: l.vat_code.trim() } : {}),
    });
  }
  if (!proposalTotals(out).balanced) return { ok: false, error: "UNBALANCED" };
  return { ok: true, lines: out };
}

export function toEditableLines(lines: ProposalLine[]): EditableLine[] {
  return lines.map((l, i) => ({
    key: `l${i}-${l.account_number}`,
    account_number: l.account_number,
    label: l.label ?? "",
    debit: l.debit ?? "",
    credit: l.credit ?? "",
    vat_code: l.vat_code ?? "",
  }));
}

/** Mêmes actions que la file de revue web. */
export function availableActions(p: ProposalRecord): { validate: boolean; correct: boolean; reject: boolean } {
  if (p.status !== "PENDING") return { validate: false, correct: false, reject: false };
  return { validate: p.route !== "REJECTED", correct: p.kind !== "MATCH", reject: true };
}

/** Lignes affichées : la correction si elle existe, sinon la proposition. */
export function displayedLines(p: ProposalRecord): ProposalLine[] {
  return p.correction ?? p.proposal.lines;
}
