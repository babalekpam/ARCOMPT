// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_PDF_PAGES, inspectPdf, maxPdfPagesFromEnv } from "./pdf.js";
import { makePdf } from "./pdf-fixture.js";

describe("inspectPdf", () => {
  it("compte les pages d'un PDF valide", async () => {
    expect(await inspectPdf(await makePdf(1))).toEqual({ ok: true, pages: 1 });
    expect(await inspectPdf(await makePdf(3))).toEqual({ ok: true, pages: 3 });
  });

  it("signale un PDF illisible, tronqué ou sans page", async () => {
    expect(await inspectPdf(new TextEncoder().encode("%PDF-1.4\nceci n'est pas un pdf\n%%EOF"))).toMatchObject({ ok: false });
    expect(await inspectPdf((await makePdf(2)).slice(0, 120))).toMatchObject({ ok: false });
    expect(await inspectPdf(await (await PDFDocument.create()).save({ addDefaultPage: false }))).toEqual({ ok: false, reason: "EMPTY" });
  });

  it("lit le plafond de pages dans l'environnement, borné", () => {
    expect(maxPdfPagesFromEnv({})).toBe(DEFAULT_MAX_PDF_PAGES);
    expect(maxPdfPagesFromEnv({ AI_PDF_MAX_PAGES: "4" })).toBe(4);
    expect(maxPdfPagesFromEnv({ AI_PDF_MAX_PAGES: "0" })).toBe(DEFAULT_MAX_PDF_PAGES);
    expect(maxPdfPagesFromEnv({ AI_PDF_MAX_PAGES: "500" })).toBe(100);
  });
});
