// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import { seedCompany, withTenant, type Db } from "@arcompt/db";
import { Ledger, PostgresStore } from "@arcompt/ledger";
import type { JobQueue } from "@arcompt/jobs";
import { createTestDatabase } from "../../../packages/db/src/testing.js";
import { createApp } from "./app.js";

/**
 * Offre « Gratuit » côté API : chaque fonctionnalité exclue répond par
 * l'erreur de montée en gamme (403 PLAN_UPGRADE_REQUIRED), la consultation
 * reste ouverte, le dépôt d'une pièce reste possible sans lecture automatique.
 * Une organisation en essai garde tout. Un identifiant d'un autre dossier : 404.
 */
const env = await createTestDatabase();
const run = env ? describe : describe.skip;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response): Promise<any> => res.json();

let db: Db;
let app: ReturnType<typeof createApp>;
let freeTenant: string;
let trialTenant: string;
let freeUser: string;
let trialUser: string;
let trialDocument: string;
const enqueue = vi.fn(async () => ({ id: "job-1" }));

let freeOrgId: string;
let trialOrgId: string;
const headers = (tenant: string, userId: string, organizationId: string) => ({
  "content-type": "application/json", "x-user-id": userId, "x-tenant-id": tenant, "x-organization-id": organizationId, "x-roles": "OWNER",
});
const asFree = () => headers(freeTenant, freeUser, freeOrgId);
const asTrial = () => headers(trialTenant, trialUser, trialOrgId);

/** PNG 1x1 valide (en-tête reconnu par le reniflage de type). */
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

beforeAll(async () => {
  if (!env) return;
  db = env.db;
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "arcompt-plan-gates-"));
  process.env.ALLOW_INSECURE_STORAGE = "1";
  const appDb = env.appDb as unknown as Sql;
  const fiscalYear = { code: "2025", startDate: "2025-01-01", endDate: "2025-12-31" };

  const [freeOrg] = await db`INSERT INTO organization (name, plan) VALUES ('Gratuit', 'GRATUIT') RETURNING id`;
  await db`INSERT INTO organization_subscription (organization_id, plan_code, started_at) VALUES (${freeOrg!.id}, 'GRATUIT', current_date)`;
  freeOrgId = freeOrg!.id as string;
  const [fu] = await db`INSERT INTO app_user (organization_id, email, display_name) VALUES (${freeOrg!.id}, 'free@t.t', 'F') RETURNING id`;
  freeUser = fu!.id as string;
  freeTenant = (await seedCompany(db, { organizationId: freeOrg!.id as string, name: "Libre", countryCode: "CI", currency: "XOF", packVersion: "ci@2025.1", fiscalYear })).companyId;

  const [trialOrg] = await db`INSERT INTO organization (name) VALUES ('Essai') RETURNING id`;
  trialOrgId = trialOrg!.id as string;
  const [tu] = await db`INSERT INTO app_user (organization_id, email, display_name) VALUES (${trialOrg!.id}, 'trial@t.t', 'E') RETURNING id`;
  trialUser = tu!.id as string;
  trialTenant = (await seedCompany(db, { organizationId: trialOrg!.id as string, name: "Essai", countryCode: "CI", currency: "XOF", packVersion: "ci@2025.1", fiscalYear })).companyId;
  const [doc] = await withTenant(db, { tenantId: trialTenant }, (tx) =>
    tx`INSERT INTO document (tenant_id, storage_key, sha256, mime_type, size_bytes, uploaded_by)
       VALUES (${trialTenant}, 'k/trial', ${"b".repeat(64)}, 'image/png', 10, ${trialUser}) RETURNING id`);
  trialDocument = doc!.id as string;

  app = createApp({
    quiet: true,
    auth: { mode: "dev" },
    db: appDb,
    jobs: { enqueue } as unknown as JobQueue,
    ledgerFor: (ctx) => new Ledger(new PostgresStore(appDb, { userId: ctx.userId, organizationId: ctx.organizationId ?? "" }), { baseCurrency: "XOF" }),
  });
});

afterAll(async () => {
  await env?.drop();
});

const expectUpgrade = async (res: Response, feature: string) => {
  expect(res.status).toBe(403);
  const body = await json(res);
  expect(body.error).toMatchObject({ code: "PLAN_UPGRADE_REQUIRED", details: { feature, effectivePlanCode: "GRATUIT" } });
  expect(body.error.message).toContain("Gratuit");
  expect(body.error.message).not.toMatch(/—/);
};

run("offre Gratuit : fonctionnalités exclues", () => {
  it("facturation : écriture refusée, consultation permise", async () => {
    await expectUpgrade(await app.request("/v1/products", { method: "POST", headers: asFree(), body: JSON.stringify({ name: "Article", unitPrice: "1000" }) }), "invoicing");
    await expectUpgrade(await app.request("/v1/sales", { method: "POST", headers: asFree(), body: JSON.stringify({}) }), "invoicing");
    expect((await app.request("/v1/products", { headers: asFree() })).status).toBe(200);
    expect((await app.request("/v1/sales", { headers: asFree() })).status).toBe(200);
  });

  it("paie : refusée", async () => {
    await expectUpgrade(await app.request("/v1/payroll/employees", { headers: asFree() }), "payroll");
  });

  it("assistant IA : refusé", async () => {
    await expectUpgrade(await app.request("/v1/assistant/ask", { method: "POST", headers: asFree(), body: JSON.stringify({ question: "Quel est mon solde ?" }) }), "aiAssistant");
  });

  it("dépôt d'une pièce : enregistrée, saisie manuelle, aucune lecture lancée", async () => {
    enqueue.mockClear();
    const res = await app.request("/v1/documents", { method: "POST", headers: asFree(), body: JSON.stringify({ base64: PNG_1PX, filename: "recu.png", mimeType: "image/png" }) });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.capture).toBe("MANUAL");
    expect(body.document.status).toBe("UPLOADED");
    expect(enqueue).not.toHaveBeenCalled();

    await expectUpgrade(await app.request(`/v1/documents/${body.document.id}/extract`, { method: "POST", headers: asFree() }), "aiCapture");
    await expectUpgrade(await app.request(`/v1/documents/${body.document.id}/propose`, { method: "POST", headers: asFree() }), "aiCapture");
    // La pièce reste consultable.
    expect((await app.request(`/v1/documents/${body.document.id}`, { headers: asFree() })).status).toBe(200);
  });
});

run("offre payante ou essai : rien n'est bloqué", () => {
  it("un essai garde la facturation, la paie et la lecture automatique", async () => {
    expect((await app.request("/v1/payroll/employees", { headers: asTrial() })).status).toBe(200);
    const res = await app.request("/v1/products", { method: "POST", headers: asTrial(), body: JSON.stringify({}) });
    expect(res.status).not.toBe(403);

    enqueue.mockClear();
    const up = await app.request("/v1/documents", { method: "POST", headers: asTrial(), body: JSON.stringify({ base64: PNG_1PX, filename: "recu.png", mimeType: "image/png" }) });
    expect(up.status).toBe(201);
    expect((await json(up)).capture).toBeUndefined();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("isolation : la pièce d'un autre dossier répond 404", async () => {
    expect((await app.request(`/v1/documents/${trialDocument}`, { headers: asFree() })).status).toBe(404);
    expect((await app.request(`/v1/documents/${trialDocument}`, { headers: headers(freeTenant, trialUser, trialOrgId) })).status).toBe(404);
    expect((await app.request(`/v1/documents/${trialDocument}`, { headers: asTrial() })).status).toBe(200);
  });
});
