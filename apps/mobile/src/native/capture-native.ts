// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Pages photographiées ou choisies. Seule transformation en v1 : la rotation
 * (et la conversion en JPEG d'une photo choisie, pour un format accepté par
 * l'API). Rien n'est enregistré dans la galerie : les fichiers restent dans le
 * cache privé de l'application et sont supprimés après mise en file.
 */
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { assembleCapture, CaptureError, preparePickedPdf, sniffMime, type AssembledCapture, type CapturedPage } from "../core/capture";
import { readUri } from "./outbox-native";

/** Qualité JPEG des pages : lisible pour la lecture automatique, légère pour l'envoi (15 Mo au plus par pièce). */
export const PAGE_QUALITY = 0.5;

async function saveJpeg(uri: string, rotate = 0): Promise<string> {
  const ctx = ImageManipulator.manipulate(uri);
  if (rotate) ctx.rotate(rotate);
  const image = await ctx.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: PAGE_QUALITY });
  return saved.uri;
}

/** Pivote une page d'un quart de tour (sens horaire) et renvoie le nouveau fichier. */
export async function rotatePage(uri: string): Promise<string> {
  const next = await saveJpeg(uri, 90);
  discardTemp(uri);
  return next;
}

export function discardTemp(uri: string): void {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // fichier déjà supprimé ou hors du cache : rien à faire
  }
}

export async function readPages(uris: string[]): Promise<CapturedPage[]> {
  return Promise.all(uris.map(async (uri) => ({ bytes: await readUri(uri), mimeType: "image/jpeg" as const })));
}

/** Pages de la caméra : un JPEG si une seule page, sinon un PDF multipage. */
export async function assemblePages(uris: string[], capturedAt: Date): Promise<AssembledCapture> {
  return assembleCapture(await readPages(uris), { capturedAt, singlePageAsImage: true });
}

/** Photo existante de la photothèque. `null` si l'utilisateur annule. */
export async function pickPhoto(capturedAt: Date): Promise<AssembledCapture | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: false, quality: 1 });
  const asset = r.canceled ? undefined : r.assets[0];
  if (!asset) return null;
  const jpeg = await saveJpeg(asset.uri);
  try {
    return await assemblePages([jpeg], capturedAt);
  } finally {
    discardTemp(jpeg);
  }
}

/** Fichier existant (PDF ou image). `null` si l'utilisateur annule. */
export async function pickFile(capturedAt: Date): Promise<AssembledCapture | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/jpeg", "image/png"], copyToCacheDirectory: true, multiple: false });
  const asset = r.canceled ? undefined : r.assets[0];
  if (!asset) return null;
  try {
    const bytes = await readUri(asset.uri);
    const mime = sniffMime(bytes);
    if (mime === "application/pdf") return await preparePickedPdf(bytes, asset.name || "piece.pdf");
    if (mime === "image/jpeg" || mime === "image/png") {
      const jpeg = await saveJpeg(asset.uri);
      try {
        return await assemblePages([jpeg], capturedAt);
      } finally {
        discardTemp(jpeg);
      }
    }
    throw new CaptureError("UNSUPPORTED");
  } finally {
    discardTemp(asset.uri);
  }
}
