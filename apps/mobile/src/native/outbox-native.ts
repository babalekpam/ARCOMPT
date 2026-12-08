// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Adaptateurs React Native de la file d'envoi : stockage dans le répertoire
 * privé de l'application (jamais la galerie photo), empreinte SHA-256,
 * état du réseau, corps multipart.
 */
import NetInfo from "@react-native-community/netinfo";
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import type { CaptureMime } from "../core/capture";
import type { OutboxItem, OutboxStorage } from "../core/outbox";

const EXT: Record<CaptureMime, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

function outboxDir(): Directory {
  const dir = new Directory(Paths.document, "outbox");
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

export function blobFile(key: string, mimeType: CaptureMime): File {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("invalid outbox key");
  return new File(outboxDir(), `${key}.${EXT[mimeType]}`);
}

export const fileOutboxStorage: OutboxStorage = {
  async loadIndex() {
    const index = new File(outboxDir(), "index.json");
    if (!index.exists) return null;
    try {
      const parsed = JSON.parse(await index.text()) as unknown;
      return Array.isArray(parsed) ? (parsed as OutboxItem[]) : null;
    } catch {
      return null;
    }
  },
  async saveIndex(items) {
    // Écriture dans un fichier temporaire puis déplacement : un index à moitié écrit ne remplace jamais le bon.
    const dir = outboxDir();
    const tmp = new File(dir, "index.json.tmp");
    if (tmp.exists) tmp.delete();
    tmp.create();
    await tmp.write(JSON.stringify(items));
    await tmp.move(new File(dir, "index.json"), { overwrite: true });
  },
  async putBlob(key, bytes, mimeType) {
    const f = blobFile(key, mimeType);
    if (f.exists) return;
    // Fichier temporaire puis déplacement : une écriture interrompue ne laisse jamais un fichier tronqué sous la clé.
    const tmp = new File(outboxDir(), `${key}.part`);
    if (tmp.exists) tmp.delete();
    tmp.create();
    await tmp.write(bytes);
    await tmp.move(f, { overwrite: true });
  },
  async hasBlob(key, mimeType) {
    return blobFile(key, mimeType).exists;
  },
  async deleteBlob(key, mimeType) {
    const f = blobFile(key, mimeType);
    if (f.exists) f.delete();
  },
};

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function isOnline(): Promise<boolean> {
  const state = await NetInfo.fetch();
  // `isInternetReachable` vaut null tant qu'il n'est pas connu : on tente l'envoi.
  return state.isConnected !== false && state.isInternetReachable !== false;
}

/** Corps multipart : champ `file`, le fichier est lu par la pile réseau depuis le répertoire privé. */
export async function multipartBody(item: OutboxItem): Promise<FormData> {
  const form = new FormData();
  const file = blobFile(item.key, item.mimeType);
  form.append("file", { uri: file.uri, name: item.filename, type: item.mimeType } as unknown as Blob);
  return form;
}

/** Lecture d'un fichier choisi ou photographié (URI file:// ou content://). */
export async function readUri(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
