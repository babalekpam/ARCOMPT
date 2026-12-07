// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Parcours de bout en bout du noyau mobile contre l'API réelle, en processus
 * (base de test PostgreSQL, AUTH_MODE=dev, lecture hors ligne simulée de
 * l'API locale) : 3 pages photographiées → un PDF → file d'envoi → pièce →
 * lecture → proposition → validation humaine → écriture retrouvée par l'API.
 * Puis l'offre Gratuit : dépôt accepté, lecture refusée avec le message de
 * montée en gamme.
 *
 * Seule l'interface React Native n'est pas couverte ici : ce sont les mêmes
 * modules (ApiClient, Outbox, assembleCapture, documents.ts) que l'application.
 */
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { seedCompany } from "@arcompt/db";
import { Ledger, PostgresStore } from "@arcompt/ledger";
import { createTestDatabase } from "../../../packages/db/src/testing.js";
import { createApp } from "./app.js";
import { translator } from "../../mobile/src/i18n/index";
import { ApiClient, type FetchLike } from "../../mobile/src/core/api";
import { assembleCapture } from "../../mobile/src/core/capture";
import { getDocument, documentUploadTransport, listGroups, proposalsForDocument, startReading, validateProposal } from "../../mobile/src/core/documents";
import { describeError, uploadPlanNotice } from "../../mobile/src/core/errors";
import { Outbox, type OutboxItem, type OutboxStorage } from "../../mobile/src/core/outbox";
import { buildDocumentList, documentsToRefresh } from "../../mobile/src/core/pipeline";
import { PAGE2_JPEG_B64, PAGE3_JPEG_B64, PORTRAIT_JPEG_B64, bytesOf } from "../../mobile/src/core/test-fixtures";

const env = await createTestDatabase();
const run = env ? describe : describe.skip;
const t = translator("fr");

let app: ReturnType<typeof createApp>;
let tenantId: string;
let userId: string;
let orgId: string;
let freeTenant: string;
let freeUser: string;
let freeOrg: string;
let capturedDocumentId: string;

class MemoryStorage implements OutboxStorage {
  index: OutboxItem[] | null = null;
  blobs = new Map<string, Uint8Array>();
  async loadIndex() { return this.index; }
  async saveIndex(items: OutboxItem[]) { this.index = items; }
  async putBlob(key: string, bytes: Uint8Array) { this.blobs.set(key, bytes); }
  async hasBlob(key: string) { return this.blobs.has(key); }
  async deleteBlob(key: string) { this.blobs.delete(key); }
}

function clientFor(user: () => { userId: string; organizationId: string; roles: string }) {
  const fetch: FetchLike = async (url, init) => {
    const res = await app.request(url, { method: init.method, headers: init.headers, ...(init.body !== undefined ? { body: init.body as NonNullable<RequestInit["body"]> } : {}) });
    return res;
  };
  return new ApiClient({ baseUrl: "http://api.local/v1", fetch, auth: async () => ({ mode: "dev", ...user() }) });
}

function outboxFor(api: ApiClient, storage: MemoryStorage) {
  return new Outbox({
    storage,
    upload: documentUploadTransport(api, async (item) => {
      const fd = new FormData();
      fd.append("file", new Blob([Buffer.from(storage.blobs.get(item.key)!)], { type: item.mimeType }), item.filename);
      return fd;
    }),
    sha256Hex: async (b) => createHash("sha256").update(b).digest("hex"),
    isOnline: async () => true,
  });
}

beforeAll(async () => {
  if (!env) return;
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "arcompt-mobile-flow-"));
  process.env.ALLOW_INSECURE_STORAGE = "1";
  const db = env.db;
  const appDb = env.appDb as unknown as Sql;
  const year = String(new Date().getFullYear());
  const fiscalYear = { code: year, startDate: `${year}-01-01`, endDate: `${year}-12-31` };

  const [org] = await db`INSERT INTO organization (name) VALUES ('Mobile') RETURNING id`;
  orgId = org!.id as string;
  const [u] = await db`INSERT INTO app_user (organization_id, email, display_name) VALUES (${orgId}, 'mobile@t.t', 'M') RETURNING id`;
  userId = u!.id as string;
  tenantId = (await seedCompany(db, { organizationId: orgId, name: "Capture mobile", countryCode: "CI", currency: "XOF", packVersion: "ci@2025.1", fiscalYear })).companyId;

  const [fo] = await db`INSERT INTO organization (name, plan) VALUES ('Gratuit mobile', 'GRATUIT') RETURNING id`;
  freeOrg = fo!.id as string;
  await db`INSERT INTO organization_subscription (organization_id, plan_code, started_at) VALUES (${freeOrg}, 'GRATUIT', current_date)`;
  const [fu] = await db`INSERT INTO app_user (organization_id, email, display_name) VALUES (${freeOrg}, 'free-mobile@t.t', 'F') RETURNING id`;
  freeUser = fu!.id as string;
  freeTenant = (await seedCompany(db, { organizationId: freeOrg, name: "Libre mobile", countryCode: "CI", currency: "XOF", packVersion: "ci@2025.1", fiscalYear })).companyId;

  app = createApp({
    quiet: true,
    auth: { mode: "dev" },
    db: appDb,
    ledgerFor: (ctx) => new Ledger(new PostgresStore(appDb, { userId: ctx.userId, organizationId: ctx.organizationId ?? "" }), { baseCurrency: "XOF" }),
  });
});

afterAll(async () => {
  await env?.drop();
});

run("application mobile : capture → proposition → validation, contre l'API locale", () => {
  it("3 pages, un PDF, un seul envoi, proposition, validation humaine, écriture retrouvée", async () => {
    const api = clientFor(() => ({ userId, organizationId: orgId, roles: "OWNER" }));

    // 1. Capture : 3 photos → un seul PDF.
    const pages = [PORTRAIT_JPEG_B64, PAGE2_JPEG_B64, PAGE3_JPEG_B64].map((b) => ({ bytes: bytesOf(b), mimeType: "image/jpeg" as const }));
    const capture = await assembleCapture(pages, { capturedAt: new Date() });
    expect(capture).toMatchObject({ mimeType: "application/pdf", pageCount: 3 });

    // 2. File d'envoi, deux fois la même capture : un seul élément, un seul envoi.
    const storage = new MemoryStorage();
    const outbox = outboxFor(api, storage);
    await outbox.enqueue({ tenantId, ...capture });
    expect((await outbox.enqueue({ tenantId, ...capture })).deduped).toBe(true);
    await outbox.drain();
    const [item] = outbox.list(tenantId);
    expect(item).toMatchObject({ state: "UPLOADED", duplicate: false, manualCapture: false, pageCount: 3 });
    const documentId = item!.documentId!;
    capturedDocumentId = documentId;

    // Rejeu forcé des mêmes octets (envoi interrompu) : le serveur rend la même pièce.
    const again = await documentUploadTransport(api, async () => {
      const fd = new FormData();
      fd.append("file", new Blob([Buffer.from(capture.bytes)], { type: "application/pdf" }), capture.filename);
      return fd;
    })({ ...item!, state: "QUEUED" });
    expect(again).toMatchObject({ documentId, duplicate: true });

    // 3. La pièce apparaît dans la liste (relue depuis l'appareil : pas encore de proposition).
    let groups = await listGroups(api, tenantId);
    expect(documentsToRefresh(groups, outbox.list(), tenantId)).toEqual([documentId]);
    let doc = await getDocument(api, tenantId, documentId);
    expect(doc).toMatchObject({ status: "UPLOADED", mimeType: "application/pdf" });
    // Sans file de travaux côté serveur, la pièce attend que l'application lance la lecture.
    expect(outbox.list()[0]).toMatchObject({ serverJobQueued: false });
    expect(buildDocumentList(groups, [doc], outbox.list())[0]!.view.state).toBe("TO_READ");

    // 4. Pas de file de travaux sur cette API : lecture à la demande, comme le web.
    await startReading(api, tenantId, doc);
    doc = await getDocument(api, tenantId, documentId);
    expect(doc.status).toBe("PROPOSED");
    groups = await listGroups(api, tenantId);
    const listed = buildDocumentList(groups, [doc], outbox.list()).find((i) => i.document.id === documentId)!;
    expect(["PROPOSAL_READY", "IN_REVIEW"]).toContain(listed.view.state);

    // 5. La proposition est en attente : rien n'est comptabilisé avant la validation humaine.
    const [proposal] = await proposalsForDocument(api, tenantId, documentId);
    expect(proposal).toMatchObject({ status: "PENDING", entryId: null, kind: "ENTRY" });
    const year = String(new Date().getFullYear());
    const before = await api.request<{ entries: Array<{ id: string }> }>("/entries", { tenantId, query: { fiscalYear: year } });
    expect(before.entries).toHaveLength(0);

    // 6. Validation humaine → écriture.
    const decision = await validateProposal(api, tenantId, proposal!.id);
    expect(decision.entry).not.toBeNull();

    // 7. L'écriture est retrouvée par l'API.
    const after = await api.request<{ entries: Array<{ id: string; status: string; source: string; lines: unknown[] }> }>("/entries", { tenantId, query: { fiscalYear: year } });
    const entry = after.entries.find((e) => e.id === decision.entry!.id);
    expect(entry).toMatchObject({ status: "VALIDATED", source: "AI" });
    doc = await getDocument(api, tenantId, documentId);
    expect(doc.status).toBe("POSTED");
    groups = await listGroups(api, tenantId);
    expect(buildDocumentList(groups, [doc], outbox.list()).find((i) => i.document.id === documentId)!.view.state).toBe("VALIDATED");
  });

  it("une pièce d'un autre dossier est introuvable (404), affichée comme telle, sans plantage", async () => {
    const other = clientFor(() => ({ userId: freeUser, organizationId: freeOrg, roles: "OWNER" }));
    const err = await getDocument(other, freeTenant, capturedDocumentId).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 404 });
    expect(describeError(err, t)).toMatchObject({ kind: "invalid" });
  });

  it("offre Gratuit : dépôt enregistré, lecture refusée avec le message de montée en gamme, sans plantage", async () => {
    const api = clientFor(() => ({ userId: freeUser, organizationId: freeOrg, roles: "OWNER" }));
    const storage = new MemoryStorage();
    const outbox = outboxFor(api, storage);
    const capture = await assembleCapture([{ bytes: bytesOf(PORTRAIT_JPEG_B64), mimeType: "image/jpeg" }], { capturedAt: new Date() });
    expect(capture.mimeType).toBe("image/jpeg");
    await outbox.enqueue({ tenantId: freeTenant, ...capture });
    await outbox.drain();
    const [item] = outbox.list(freeTenant);
    expect(item).toMatchObject({ state: "UPLOADED", manualCapture: true });
    expect(uploadPlanNotice({ capture: item!.manualCapture ? "MANUAL" : undefined }, t)?.kind).toBe("upgrade");

    const doc = await getDocument(api, freeTenant, item!.documentId!);
    expect(buildDocumentList([], [doc], outbox.list())[0]!.view.state).toBe("MANUAL");
    const err = await startReading(api, freeTenant, doc).catch((e: unknown) => e);
    const notice = describeError(err, t);
    expect(notice).toMatchObject({ kind: "upgrade", code: "PLAN_UPGRADE_REQUIRED" });
    expect(notice.message).toContain("Gratuit");
    expect(notice.message).not.toMatch(/—/);
  });
});
