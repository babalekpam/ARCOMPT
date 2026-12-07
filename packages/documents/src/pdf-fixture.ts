// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { PDFDocument, StandardFonts } from "pdf-lib";

/** PDF de test généré à la volée : une ligne de texte par page (tests uniquement). */
export async function makePdf(pages: number, text = "Facture F-2025-77"): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage().drawText(`${text} page ${i + 1}`, { x: 50, y: 700, size: 12, font });
  return doc.save();
}
