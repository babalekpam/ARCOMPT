// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * File d'envoi des captures (« outbox »).
 *
 * Garanties :
 *   1. Jamais de perte silencieuse. La capture est écrite sur l'appareil AVANT
 *      toute tentative d'envoi, et n'en est retirée qu'après réponse du serveur
 *      donnant l'identifiant de la pièce, ou sur suppression explicite par
 *      l'utilisateur. Chaque état est visible (en attente, envoi, nouvel essai,
 *      échec avec le motif du serveur, envoyée).
 *   2. Jamais deux envois de la même capture.
 *      - Côté appareil : la clé d'une capture est l'empreinte SHA-256 de ses
 *        octets (clé de pièce générée par le client). Mettre deux fois la même
 *        capture en file renvoie l'élément existant ; un seul envoi à la fois.
 *      - Côté serveur : POST /v1/documents déduplique par empreinte SHA-256 dans
 *        le dossier (contrainte UNIQUE (tenant_id, sha256), réponse 200
 *        `duplicate: true` avec la pièce existante). Un envoi interrompu après
 *        réception par le serveur (application tuée, réseau coupé avant la
 *        réponse) est donc rejoué sans créer de doublon : le serveur renvoie la
 *        même pièce. La route n'accepte pas d'en-tête d'idempotence
 *        (`clientId`) ; l'empreinte du contenu en tient lieu, et les octets
 *        conservés sont exactement ceux du premier envoi.
 *   3. Nouvel essai automatique : au retour du réseau, au retour au premier
 *      plan, et selon un délai croissant ; ou à la demande.
 *
 * Le module ne dépend pas de React Native : stockage, transport, empreinte,
 * horloge et état du réseau sont injectés (voir src/native/outbox-native.ts).
 */
import { ApiError, NetworkError } from "./api";
import type { CaptureMime } from "./capture";

export type OutboxState =
  /** En file, envoi dès que possible. */
  | "QUEUED"
  | "UPLOADING"
  /** Échec temporaire (réseau, serveur indisponible, session à renouveler) : nouvel essai prévu. */
  | "RETRY_WAIT"
  /** Refus définitif du serveur (fichier refusé, droits) : motif affiché, l'utilisateur décide. */
  | "FAILED"
  | "UPLOADED";

export interface OutboxItem {
  /** Empreinte SHA-256 (hex) des octets : clé de pièce côté client. */
  key: string;
  tenantId: string;
  filename: string;
  mimeType: CaptureMime;
  sizeBytes: number;
  pageCount: number;
  createdAt: string;
  state: OutboxState;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: { code: string; message: string; status: number | null } | null;
  documentId: string | null;
  /** Le serveur avait déjà cette pièce (même empreinte). */
  duplicate: boolean;
  /** Offre sans lecture automatique : pièce enregistrée, saisie manuelle. */
  manualCapture: boolean;
  /** Un traitement automatique a été mis en file par le serveur. */
  serverJobQueued: boolean;
  uploadedAt: string | null;
}

export interface OutboxStorage {
  loadIndex(): Promise<OutboxItem[] | null>;
  saveIndex(items: OutboxItem[]): Promise<void>;
  putBlob(key: string, bytes: Uint8Array, mimeType: CaptureMime): Promise<void>;
  hasBlob(key: string, mimeType: CaptureMime): Promise<boolean>;
  deleteBlob(key: string, mimeType: CaptureMime): Promise<void>;
}

export interface UploadResponse {
  documentId: string;
  duplicate: boolean;
  manualCapture: boolean;
  serverJobQueued: boolean;
}

/** Envoie la capture conservée (multipart POST /v1/documents avec X-Tenant-Id = item.tenantId). */
export type UploadTransport = (item: OutboxItem) => Promise<UploadResponse>;

export interface OutboxDeps {
  storage: OutboxStorage;
  upload: UploadTransport;
  sha256Hex: (bytes: Uint8Array) => Promise<string>;
  isOnline: () => Promise<boolean>;
  now?: () => Date;
  /** Délai de base entre deux essais (ms) ; doublé à chaque échec, plafonné. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Éléments envoyés conservés pour l'affichage (les plus récents). */
  keepUploaded?: number;
}

export interface EnqueueInput {
  tenantId: string;
  bytes: Uint8Array;
  mimeType: CaptureMime;
  filename: string;
  pageCount: number;
}

export type Listener = (items: OutboxItem[]) => void;

/** Codes temporaires : la capture reste en file et repart seule. */
function isRetryable(e: unknown): boolean {
  if (e instanceof NetworkError) return true;
  if (!(e instanceof ApiError)) return true; // erreur inattendue : on garde la capture
  if (e.status === 401) return true; // jeton expiré : repart après reconnexion
  if (e.code === "MFA_REQUIRED") return true; // repart après vérification du second facteur
  if (e.code === "IDENTITY_PROVIDER_UNAVAILABLE" || e.code === "MFA_UNAVAILABLE") return true;
  return e.status === 408 || e.status === 429 || e.status >= 500;
}

function errorOf(e: unknown): OutboxItem["lastError"] {
  if (e instanceof ApiError) return { code: e.code, message: e.message, status: e.status };
  if (e instanceof NetworkError) return { code: "OFFLINE", message: "", status: null };
  return { code: "UNKNOWN", message: e instanceof Error ? e.message : String(e), status: null };
}

export class Outbox {
  private items: OutboxItem[] = [];
  private loaded = false;
  private draining: Promise<void> | null = null;
  private listeners = new Set<Listener>();
  /** Sérialise les écritures de l'index. */
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly deps: OutboxDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const stored = (await this.deps.storage.loadIndex()) ?? [];
    // Un envoi interrompu (application fermée pendant l'envoi) repart en file :
    // la déduplication du serveur rend le rejeu sans danger.
    this.items = stored.map((i) => (i.state === "UPLOADING" ? { ...i, state: "QUEUED" as const } : i));
    // Une capture sans fichier sur l'appareil ne peut pas partir : signalée, jamais ignorée.
    for (const item of this.items) {
      if (item.state === "UPLOADED") continue;
      if (!(await this.deps.storage.hasBlob(item.key, item.mimeType))) {
        item.state = "FAILED";
        item.lastError = { code: "LOCAL_FILE_MISSING", message: "", status: null };
      }
    }
    this.loaded = true;
    await this.persist();
  }

  list(tenantId?: string): OutboxItem[] {
    const all = [...this.items].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return tenantId ? all.filter((i) => i.tenantId === tenantId) : all;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.list());
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snapshot = this.list();
    for (const fn of this.listeners) fn(snapshot);
  }

  private persist(): Promise<void> {
    const snapshot = this.items.map((i) => ({ ...i }));
    this.writes = this.writes.then(() => this.deps.storage.saveIndex(snapshot));
    this.emit();
    return this.writes;
  }

  private find(tenantId: string, key: string): OutboxItem | undefined {
    return this.items.find((i) => i.tenantId === tenantId && i.key === key);
  }

  /**
   * Met une capture en file. La capture est écrite sur l'appareil avant que la
   * fonction ne rende la main. Même capture déjà en file : élément existant
   * (`deduped: true`), rien n'est écrit ni envoyé une deuxième fois.
   */
  async enqueue(input: EnqueueInput): Promise<{ item: OutboxItem; deduped: boolean }> {
    await this.load();
    const key = await this.deps.sha256Hex(input.bytes);
    const existing = this.find(input.tenantId, key);
    if (existing) {
      if (existing.state === "FAILED" && (await this.deps.storage.hasBlob(existing.key, existing.mimeType)) === false) {
        await this.deps.storage.putBlob(key, input.bytes, input.mimeType);
        existing.state = "QUEUED";
        existing.lastError = null;
        await this.persist();
      }
      return { item: { ...existing }, deduped: true };
    }
    await this.deps.storage.putBlob(key, input.bytes, input.mimeType);
    const item: OutboxItem = {
      key,
      tenantId: input.tenantId,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.bytes.length,
      pageCount: input.pageCount,
      createdAt: this.now().toISOString(),
      state: "QUEUED",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      documentId: null,
      duplicate: false,
      manualCapture: false,
      serverJobQueued: false,
      uploadedAt: null,
    };
    this.items.push(item);
    await this.persist();
    return { item: { ...item }, deduped: false };
  }

  private delayFor(attempts: number): number {
    const base = this.deps.baseDelayMs ?? 15_000;
    const max = this.deps.maxDelayMs ?? 15 * 60_000;
    return Math.min(max, base * 2 ** Math.max(0, attempts - 1));
  }

  private due(item: OutboxItem, force: boolean): boolean {
    if (item.state === "QUEUED") return true;
    if (item.state !== "RETRY_WAIT") return false;
    return force || !item.nextAttemptAt || new Date(item.nextAttemptAt).getTime() <= this.now().getTime();
  }

  /**
   * Envoie les captures dues, une à la fois. `force` ignore le délai d'attente
   * (retour du réseau, action de l'utilisateur). Un seul cycle à la fois : un
   * appel pendant un cycle attend ce cycle.
   */
  drain(opts: { force?: boolean } = {}): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = this.runDrain(opts.force ?? false).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async runDrain(force: boolean): Promise<void> {
    await this.load();
    // Chaque capture est tentée au plus une fois par cycle : un échec temporaire ne boucle pas.
    const tried = new Set<string>();
    for (;;) {
      const next = this.list().reverse().find((i) => !tried.has(`${i.tenantId}:${i.key}`) && this.due(i, force));
      if (!next) return;
      if (!(await this.deps.isOnline())) {
        // Hors ligne : rien n'est tenté ; les captures restent visibles « en attente de réseau ».
        for (const i of this.items) if (this.due(i, force) && i.state === "QUEUED") i.lastError = { code: "OFFLINE", message: "", status: null };
        await this.persist();
        return;
      }
      const item = this.find(next.tenantId, next.key)!;
      tried.add(`${item.tenantId}:${item.key}`);
      item.state = "UPLOADING";
      item.attempts += 1;
      await this.persist(); // l'état « envoi » est écrit avant l'appel réseau
      try {
        const res = await this.deps.upload({ ...item });
        item.state = "UPLOADED";
        item.documentId = res.documentId;
        item.duplicate = res.duplicate;
        item.manualCapture = res.manualCapture;
        item.serverJobQueued = res.serverJobQueued;
        item.lastError = null;
        item.nextAttemptAt = null;
        item.uploadedAt = this.now().toISOString();
        await this.persist();
        // Le serveur a la pièce : la copie locale peut partir.
        await this.deps.storage.deleteBlob(item.key, item.mimeType).catch(() => undefined);
      } catch (e) {
        item.lastError = errorOf(e);
        if (isRetryable(e)) {
          item.state = "RETRY_WAIT";
          item.nextAttemptAt = new Date(this.now().getTime() + this.delayFor(item.attempts)).toISOString();
        } else {
          item.state = "FAILED";
          item.nextAttemptAt = null;
        }
        await this.persist();
      }
      this.prune();
    }
  }

  private prune(): void {
    const keep = this.deps.keepUploaded ?? 100;
    const uploaded = this.list().filter((i) => i.state === "UPLOADED");
    if (uploaded.length <= keep) return;
    const drop = new Set(uploaded.slice(keep).map((i) => `${i.tenantId}:${i.key}`));
    this.items = this.items.filter((i) => !drop.has(`${i.tenantId}:${i.key}`));
    void this.persist();
  }

  /** Remet en file une capture en échec ou en attente (action « Réessayer »). */
  async retry(tenantId: string, key: string): Promise<void> {
    await this.load();
    const item = this.find(tenantId, key);
    if (!item || (item.state !== "FAILED" && item.state !== "RETRY_WAIT")) return;
    if (!(await this.deps.storage.hasBlob(item.key, item.mimeType))) return;
    item.state = "QUEUED";
    item.nextAttemptAt = null;
    await this.persist();
    await this.drain({ force: true });
  }

  /** Suppression explicite par l'utilisateur (après confirmation à l'écran). Jamais automatique. */
  async discard(tenantId: string, key: string): Promise<void> {
    await this.load();
    const item = this.find(tenantId, key);
    if (!item || item.state === "UPLOADING") return;
    await this.deps.storage.deleteBlob(item.key, item.mimeType).catch(() => undefined);
    this.items = this.items.filter((i) => i !== item);
    await this.persist();
  }

  /** Captures non encore confirmées par le serveur. */
  pendingCount(tenantId?: string): number {
    return this.list(tenantId).filter((i) => i.state !== "UPLOADED").length;
  }
}
