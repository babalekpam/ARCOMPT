// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_PDF_PAGES, inspectPdf } from "../../../../packages/documents/src/pdf.js";
import { assembleCapture, CaptureError, MAX_CAPTURE_PAGES, preparePickedPdf, sniffMime, type CapturedPage } from "./capture";
import { LANDSCAPE_JPEG_B64, PAGE2_JPEG_B64, PAGE3_JPEG_B64, PORTRAIT_JPEG_B64, PORTRAIT_PNG_B64, bytesOf } from "./test-fixtures";

const at = new Date("2026-12-07T09:30:00");
const jpeg = (b64 = PORTRAIT_JPEG_B64): CapturedPage => ({ bytes: bytesOf(b64), mimeType: "image/jpeg" });
const pages = (n: number) => Array.from({ length: n }, (_, i) => jpeg([PORTRAIT_JPEG_B64, PAGE2_JPEG_B64, PAGE3_JPEG_B64][i % 3]));

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(CaptureError);
  await expect(p).rejects.toMatchObject({ code });
}

describe("assemblage d'une capture multipage", () => {
  it("le plafond est celui du serveur : 10 pages", () => {
    expect(MAX_CAPTURE_PAGES).toBe(DEFAULT_MAX_PDF_PAGES);
  });

  it("3 pages → un seul PDF de 3 pages, accepté par l'inspection PDF du serveur", async () => {
    const out = await assembleCapture(pages(3), { capturedAt: at });
    expect(out).toMatchObject({ mimeType: "application/pdf", pageCount: 3, filename: "capture-20261207-093000.pdf" });
    expect(sniffMime(out.bytes)).toBe("application/pdf");
    expect(await inspectPdf(out.bytes)).toEqual({ ok: true, pages: 3 });
  });

  it("10 pages exactement : acceptées", async () => {
    const out = await assembleCapture(pages(10), { capturedAt: at });
    expect((await PDFDocument.load(out.bytes)).getPageCount()).toBe(10);
  });

  it("11 pages : refusées avant toute mise en file", async () => {
    await expectCode(assembleCapture(pages(11), { capturedAt: at }), "TOO_MANY_PAGES");
  });

  it("aucune page : refus", async () => {
    await expectCode(assembleCapture([], { capturedAt: at }), "EMPTY");
  });

  it("une seule page JPEG : envoyée en JPEG, octets inchangés", async () => {
    const page = jpeg();
    const out = await assembleCapture([page], { capturedAt: at });
    expect(out).toMatchObject({ mimeType: "image/jpeg", pageCount: 1, filename: "capture-20261207-093000.jpg" });
    expect(out.bytes).toBe(page.bytes);
  });

  it("une seule page PNG, ou JPEG sur demande : en PDF", async () => {
    expect((await assembleCapture([{ bytes: bytesOf(PORTRAIT_PNG_B64), mimeType: "image/png" }], { capturedAt: at })).mimeType).toBe("application/pdf");
    expect((await assembleCapture([jpeg()], { capturedAt: at, singlePageAsImage: false })).mimeType).toBe("application/pdf");
  });

  it("mêmes pages, même heure : mêmes octets (même empreinte, donc dédupliquée)", async () => {
    const a = await assembleCapture(pages(3), { capturedAt: at });
    const b = await assembleCapture(pages(3), { capturedAt: at });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
  });

  it("une photo en paysage donne une page en paysage", async () => {
    const out = await assembleCapture([jpeg(), jpeg(LANDSCAPE_JPEG_B64)], { capturedAt: at });
    const doc = await PDFDocument.load(out.bytes);
    const [p1, p2] = doc.getPages();
    expect(p1!.getWidth()).toBeLessThan(p1!.getHeight());
    expect(p2!.getWidth()).toBeGreaterThan(p2!.getHeight());
  });

  it("taille maximale : refus si le PDF dépasse le plafond", async () => {
    await expectCode(assembleCapture(pages(3), { capturedAt: at, maxBytes: 1000 }), "TOO_LARGE");
  });
});

describe("PDF choisi sur l'appareil", () => {
  const pdfOf = async (n: number) => {
    const d = await PDFDocument.create();
    for (let i = 0; i < n; i++) d.addPage();
    return d.save();
  };

  it("10 pages : accepté tel quel", async () => {
    const b = await pdfOf(10);
    const out = await preparePickedPdf(b, "releve");
    expect(out).toMatchObject({ pageCount: 10, filename: "releve.pdf", mimeType: "application/pdf" });
    expect(out.bytes).toBe(b);
  });

  it("11 pages : refusé", async () => {
    await expectCode(preparePickedPdf(await pdfOf(11), "long.pdf"), "TOO_MANY_PAGES");
  });

  it("fichier illisible : refusé", async () => {
    await expectCode(preparePickedPdf(new Uint8Array([1, 2, 3, 4]), "x.pdf"), "UNREADABLE_PDF");
  });
});
