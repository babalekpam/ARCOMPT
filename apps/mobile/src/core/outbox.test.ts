// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "./api";
import type { CaptureMime } from "./capture";
import { Outbox, type OutboxItem, type OutboxStorage, type UploadResponse } from "./outbox";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

class MemoryStorage implements OutboxStorage {
  index: OutboxItem[] | null = null;
  blobs = new Map<string, Uint8Array>();
  saves = 0;
  async loadIndex() { return this.index ? this.index.map((i) => ({ ...i })) : null; }
  async saveIndex(items: OutboxItem[]) { this.index = items.map((i) => ({ ...i })); this.saves += 1; }
  async putBlob(key: string, bytes: Uint8Array, _m: CaptureMime) { this.blobs.set(key, bytes); }
  async hasBlob(key: string) { return this.blobs.has(key); }
  async deleteBlob(key: string) { this.blobs.delete(key); }
}

/** Serveur simulé : déduplication par empreinte dans le dossier, comme POST /v1/documents. */
class FakeServer {
  docs = new Map<string, string>();
  calls: Array<{ tenantId: string; key: string }> = [];
  failNext: unknown[] = [];
  upload = vi.fn(async (item: OutboxItem): Promise<UploadResponse> => {
    this.calls.push({ tenantId: item.tenantId, key: item.key });
    const failure = this.failNext.shift();
    if (failure) throw failure;
    const k = `${item.tenantId}:${item.key}`;
    const existing = this.docs.get(k);
    if (existing) return { documentId: existing, duplicate: true, manualCapture: false, serverJobQueued: false };
    const id = `doc-${this.docs.size + 1}`;
    this.docs.set(k, id);
    return { documentId: id, duplicate: false, manualCapture: false, serverJobQueued: true };
  });
}

const sha = async (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const bytes = (s: string) => new Uint8Array(Buffer.from(`%PDF-1.7 ${s}`));

function setup(opts: { online?: boolean; storage?: MemoryStorage; server?: FakeServer } = {}) {
  let clock = new Date("2026-12-07T10:00:00Z").getTime();
  const state = { online: opts.online ?? true };
  const storage = opts.storage ?? new MemoryStorage();
  const server = opts.server ?? new FakeServer();
  const outbox = new Outbox({
    storage,
    upload: server.upload,
    sha256Hex: sha,
    isOnline: async () => state.online,
    now: () => new Date(clock),
    baseDelayMs: 10_000,
    maxDelayMs: 60_000,
  });
  return { outbox, storage, server, state, advance: (ms: number) => { clock += ms; } };
}

const input = (tenantId: string, label: string) => ({ tenantId, bytes: bytes(label), mimeType: "application/pdf" as const, filename: `${label}.pdf`, pageCount: 3 });

describe("outbox : jamais de perte silencieuse", () => {
  it("écrit la capture sur l'appareil avant de rendre la main, état visible « en attente »", async () => {
    const { outbox, storage, server } = setup({ online: false });
    const { item } = await outbox.enqueue(input(T1, "facture"));
    expect(storage.blobs.has(item.key)).toBe(true);
    expect(storage.index?.[0]).toMatchObject({ state: "QUEUED", tenantId: T1, pageCount: 3 });
    expect(server.upload).not.toHaveBeenCalled();
  });

  it("hors ligne : aucune tentative ; au retour du réseau, envoi puis suppression de la copie locale", async () => {
    const { outbox, storage, server, state } = setup({ online: false });
    const { item } = await outbox.enqueue(input(T1, "facture"));
    await outbox.drain();
    expect(server.upload).not.toHaveBeenCalled();
    expect(outbox.list()[0]).toMatchObject({ state: "QUEUED", lastError: { code: "OFFLINE" } });
    state.online = true;
    await outbox.drain({ force: true });
    expect(server.upload).toHaveBeenCalledTimes(1);
    expect(outbox.list()[0]).toMatchObject({ state: "UPLOADED", documentId: "doc-1", lastError: null });
    expect(storage.blobs.has(item.key)).toBe(false);
  });

  it("échec réseau pendant l'envoi : nouvel essai prévu avec délai croissant, la capture reste sur l'appareil", async () => {
    const { outbox, storage, server, advance } = setup();
    server.failNext.push(new NetworkError("socket hang up"), new ApiError(503, "UNAVAILABLE", "Indisponible"));
    const { item } = await outbox.enqueue(input(T1, "recu"));
    await outbox.drain();
    let current = outbox.list()[0]!;
    expect(current).toMatchObject({ state: "RETRY_WAIT", attempts: 1, lastError: { code: "OFFLINE" } });
    expect(current.nextAttemptAt).toBe("2026-12-07T10:00:10.000Z");
    expect(storage.blobs.has(item.key)).toBe(true);

    await outbox.drain(); // pas encore dû
    expect(server.upload).toHaveBeenCalledTimes(1);

    advance(10_000);
    await outbox.drain();
    current = outbox.list()[0]!;
    expect(current).toMatchObject({ state: "RETRY_WAIT", attempts: 2, lastError: { code: "UNAVAILABLE", status: 503 } });
    expect(current.nextAttemptAt).toBe("2026-12-07T10:00:30.000Z"); // 20 s après le 2e essai

    advance(20_000);
    await outbox.drain();
    expect(outbox.list()[0]).toMatchObject({ state: "UPLOADED", attempts: 3 });
    expect(server.docs.size).toBe(1);
  });

  it("le délai est plafonné", async () => {
    const { outbox, server, advance } = setup();
    for (let i = 0; i < 6; i++) server.failNext.push(new ApiError(502, "BAD_GATEWAY", ""));
    await outbox.enqueue(input(T1, "x"));
    for (let i = 0; i < 6; i++) { await outbox.drain({ force: true }); advance(1); }
    const it6 = outbox.list()[0]!;
    expect(it6.attempts).toBe(6);
    expect(new Date(it6.nextAttemptAt!).getTime() - new Date("2026-12-07T10:00:00Z").getTime()).toBeLessThanOrEqual(60_000 + 10);
  });

  it("session expirée (401) et second facteur exigé : temporaires, la capture repart ensuite", async () => {
    const { outbox, server } = setup();
    server.failNext.push(new ApiError(401, "UNAUTHORIZED", "Jeton Clerk invalide"), new ApiError(403, "MFA_REQUIRED", "Authentification multifacteur requise"));
    await outbox.enqueue(input(T1, "a"));
    await outbox.drain();
    expect(outbox.list()[0]!.state).toBe("RETRY_WAIT");
    await outbox.drain({ force: true });
    expect(outbox.list()[0]).toMatchObject({ state: "RETRY_WAIT", lastError: { code: "MFA_REQUIRED" } });
    await outbox.drain({ force: true });
    expect(outbox.list()[0]!.state).toBe("UPLOADED");
  });

  it("refus définitif du serveur : motif du serveur conservé et affiché, la capture reste jusqu'à décision de l'utilisateur", async () => {
    const { outbox, storage, server } = setup();
    server.failNext.push(new ApiError(413, "TOO_LARGE", "Fichier trop volumineux (15 Mo max)"));
    const { item } = await outbox.enqueue(input(T1, "gros"));
    await outbox.drain({ force: true });
    expect(outbox.list()[0]).toMatchObject({ state: "FAILED", lastError: { code: "TOO_LARGE", message: "Fichier trop volumineux (15 Mo max)", status: 413 } });
    expect(storage.blobs.has(item.key)).toBe(true);
    await outbox.drain({ force: true }); // un échec définitif ne repart pas tout seul
    expect(server.upload).toHaveBeenCalledTimes(1);
    await outbox.retry(T1, item.key); // « Réessayer »
    expect(outbox.list()[0]!.state).toBe("UPLOADED");
    await outbox.enqueue(input(T1, "autre"));
    server.failNext.push(new ApiError(403, "FORBIDDEN", "Rôle insuffisant"));
    await outbox.drain();
    const failed = outbox.list().find((i) => i.state === "FAILED")!;
    await outbox.discard(T1, failed.key); // suppression explicite seulement
    expect(storage.blobs.has(failed.key)).toBe(false);
    expect(outbox.list().some((i) => i.key === failed.key)).toBe(false);
  });

  it("fichier local disparu : signalé en échec au chargement, jamais ignoré", async () => {
    const storage = new MemoryStorage();
    const first = setup({ storage, online: false });
    const { item } = await first.outbox.enqueue(input(T1, "perdu"));
    storage.blobs.delete(item.key);
    const second = setup({ storage });
    await second.outbox.load();
    expect(second.outbox.list()[0]).toMatchObject({ state: "FAILED", lastError: { code: "LOCAL_FILE_MISSING" } });
  });
});

describe("outbox : jamais deux envois de la même capture", () => {
  it("la même capture mise deux fois en file : un seul élément, un seul envoi", async () => {
    const { outbox, server } = setup({ online: false });
    const a = await outbox.enqueue(input(T1, "facture"));
    const b = await outbox.enqueue(input(T1, "facture"));
    expect(a.deduped).toBe(false);
    expect(b.deduped).toBe(true);
    expect(b.item.key).toBe(a.item.key);
    expect(outbox.list()).toHaveLength(1);
    await outbox.drain();
    expect(server.upload).not.toHaveBeenCalled();
  });

  it("re-capturer une pièce déjà envoyée ne la renvoie pas", async () => {
    const { outbox, server } = setup();
    await outbox.enqueue(input(T1, "facture"));
    await outbox.drain();
    const again = await outbox.enqueue(input(T1, "facture"));
    expect(again).toMatchObject({ deduped: true, item: { state: "UPLOADED", documentId: "doc-1" } });
    await outbox.drain({ force: true });
    expect(server.upload).toHaveBeenCalledTimes(1);
  });

  it("deux cycles simultanés (réseau revenu + premier plan) : un seul envoi", async () => {
    const { outbox, server } = setup();
    await outbox.enqueue(input(T1, "facture"));
    await Promise.all([outbox.drain(), outbox.drain({ force: true }), outbox.drain()]);
    expect(server.upload).toHaveBeenCalledTimes(1);
  });

  it("envoi interrompu après réception par le serveur : le rejeu rend la même pièce, aucun doublon", async () => {
    const storage = new MemoryStorage();
    const server = new FakeServer();
    const first = setup({ storage, server });
    const { item } = await first.outbox.enqueue(input(T1, "facture"));
    // Le serveur a reçu et enregistré la pièce, mais l'application est tuée avant la réponse.
    server.docs.set(`${T1}:${item.key}`, "doc-7");
    storage.index = storage.index!.map((i) => ({ ...i, state: "UPLOADING" as const }));

    const second = setup({ storage, server });
    await second.outbox.load();
    expect(second.outbox.list()[0]!.state).toBe("QUEUED");
    await second.outbox.drain();
    expect(second.outbox.list()[0]).toMatchObject({ state: "UPLOADED", documentId: "doc-7", duplicate: true });
    expect(server.docs.size).toBe(1);
    expect(server.calls[0]!.key).toBe(item.key); // mêmes octets, même empreinte
  });

  it("chaque capture part avec son propre dossier, même après changement de dossier", async () => {
    const { outbox, server, state } = setup({ online: false });
    await outbox.enqueue(input(T1, "facture"));
    await outbox.enqueue(input(T2, "facture"));
    expect(outbox.list()).toHaveLength(2);
    expect(outbox.list(T2)).toHaveLength(1);
    state.online = true;
    await outbox.drain();
    expect(server.calls.map((c) => c.tenantId).sort()).toEqual([T1, T2].sort());
    expect(server.docs.size).toBe(2);
  });
});
