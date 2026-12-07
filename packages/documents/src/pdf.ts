// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { EncryptedPDFError, PDFDocument } from "pdf-lib";

/** Nombre maximal de pages d'un PDF envoyé à la capture (défaut). */
export const DEFAULT_MAX_PDF_PAGES = 10;

export type PdfInspection =
  | { ok: true; pages: number }
  | { ok: false; reason: "CORRUPT" | "ENCRYPTED" | "EMPTY" };

/**
 * Lecture structurelle d'un PDF avant capture : nombre de pages, chiffrement,
 * fichier illisible. Aucune exécution de contenu (pdf-lib analyse la structure
 * seulement) ; le PDF lui-même est transmis tel quel au modèle.
 */
export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    const pages = doc.getPageCount();
    return pages > 0 ? { ok: true, pages } : { ok: false, reason: "EMPTY" };
  } catch (e) {
    if (e instanceof EncryptedPDFError) return { ok: false, reason: "ENCRYPTED" };
    return { ok: false, reason: "CORRUPT" };
  }
}

/** Plafond de pages configurable (AI_PDF_MAX_PAGES), borné entre 1 et 100. */
export function maxPdfPagesFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = Number(env.AI_PDF_MAX_PAGES);
  if (!Number.isInteger(raw) || raw <= 0) return DEFAULT_MAX_PDF_PAGES;
  return Math.min(raw, 100);
}
