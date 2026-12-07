// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Assemblage d'une capture avant envoi.
 *
 * - Plusieurs pages photographiées : UN seul PDF (pdf-lib), une page par photo,
 *   pour emprunter le chemin de capture PDF du serveur.
 * - Une seule page JPEG : envoyée telle quelle, sans PDF.
 * - PDF choisi sur l'appareil : envoyé tel quel après contrôle du nombre de pages.
 *
 * Le plafond de 10 pages est celui du serveur (packages/documents/src/pdf.ts,
 * DEFAULT_MAX_PDF_PAGES) ; 15 Mo est la taille maximale d'une pièce
 * (DEFAULT_MAX_DOCUMENT_BYTES). Les refuser ici évite de mettre en file une
 * capture que le serveur rejetterait.
 *
 * Aucun traitement d'image hormis la rotation, faite en amont par l'écran.
 * Les métadonnées du PDF sont fixées à partir de l'heure de capture : les mêmes
 * pages donnent les mêmes octets, donc la même empreinte côté serveur.
 */
import { PDFDocument } from "pdf-lib";

export const MAX_CAPTURE_PAGES = 10;
export const MAX_CAPTURE_BYTES = 15 * 1024 * 1024;

export type PageMime = "image/jpeg" | "image/png";
export type CaptureMime = PageMime | "application/pdf";

export interface CapturedPage {
  bytes: Uint8Array;
  mimeType: PageMime;
}

export interface AssembledCapture {
  bytes: Uint8Array;
  mimeType: CaptureMime;
  filename: string;
  pageCount: number;
}

export type CaptureErrorCode = "EMPTY" | "TOO_MANY_PAGES" | "TOO_LARGE" | "UNREADABLE_PDF" | "UNSUPPORTED";

export class CaptureError extends Error {
  override name = "CaptureError";
  constructor(readonly code: CaptureErrorCode, readonly limit?: number) {
    super(code);
  }
}

/** Format A4 en points (72 dpi). */
const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 18;

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function assertSize(bytes: Uint8Array, maxBytes: number): void {
  if (bytes.length > maxBytes) throw new CaptureError("TOO_LARGE", maxBytes);
}

export function assertPageCount(count: number, max = MAX_CAPTURE_PAGES): void {
  if (count <= 0) throw new CaptureError("EMPTY");
  if (count > max) throw new CaptureError("TOO_MANY_PAGES", max);
}

export interface AssembleOptions {
  capturedAt: Date;
  /** Une seule page JPEG part en JPEG (défaut : oui). */
  singlePageAsImage?: boolean;
  maxPages?: number;
  maxBytes?: number;
}

export async function assembleCapture(pages: CapturedPage[], opts: AssembleOptions): Promise<AssembledCapture> {
  const maxPages = opts.maxPages ?? MAX_CAPTURE_PAGES;
  const maxBytes = opts.maxBytes ?? MAX_CAPTURE_BYTES;
  assertPageCount(pages.length, maxPages);
  const base = `capture-${stamp(opts.capturedAt)}`;

  const only = pages[0]!;
  if (pages.length === 1 && (opts.singlePageAsImage ?? true) && only.mimeType === "image/jpeg") {
    assertSize(only.bytes, maxBytes);
    return { bytes: only.bytes, mimeType: "image/jpeg", filename: `${base}.jpg`, pageCount: 1 };
  }

  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(base);
  pdf.setProducer("ARCOMPT mobile");
  pdf.setCreator("ARCOMPT mobile");
  pdf.setCreationDate(opts.capturedAt);
  pdf.setModificationDate(opts.capturedAt);
  for (const page of pages) {
    const image = page.mimeType === "image/png" ? await pdf.embedPng(page.bytes) : await pdf.embedJpg(page.bytes);
    // Orientation de la page selon la photo ; image ajustée dans les marges.
    const landscape = image.width > image.height;
    const pw = landscape ? A4.h : A4.w;
    const ph = landscape ? A4.w : A4.h;
    const scale = Math.min((pw - 2 * MARGIN) / image.width, (ph - 2 * MARGIN) / image.height);
    const w = image.width * scale;
    const h = image.height * scale;
    pdf.addPage([pw, ph]).drawImage(image, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  const bytes = await pdf.save({ useObjectStreams: false });
  assertSize(bytes, maxBytes);
  return { bytes, mimeType: "application/pdf", filename: `${base}.pdf`, pageCount: pages.length };
}

/** PDF choisi sur l'appareil : contrôle du nombre de pages et de la taille, octets inchangés. */
export async function preparePickedPdf(bytes: Uint8Array, filename: string, opts: { maxPages?: number; maxBytes?: number } = {}): Promise<AssembledCapture> {
  assertSize(bytes, opts.maxBytes ?? MAX_CAPTURE_BYTES);
  let count: number;
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    count = doc.getPageCount();
  } catch {
    throw new CaptureError("UNREADABLE_PDF");
  }
  assertPageCount(count, opts.maxPages ?? MAX_CAPTURE_PAGES);
  return { bytes, mimeType: "application/pdf", filename: filename.toLowerCase().endsWith(".pdf") ? filename : `${filename}.pdf`, pageCount: count };
}

/** Type réel d'après les premiers octets (comme le serveur), pour une photo ou un fichier choisi. */
export function sniffMime(b: Uint8Array): CaptureMime | null {
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}
