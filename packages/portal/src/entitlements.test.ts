// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant, type Db } from "@arcompt/db";
import { createTestDatabase } from "../../db/src/testing.js";
import { FREE_PLAN_CODE, OrganizationService, resolveEntitlements, type Entitlements } from "./index.js";

/**
 * Offre « Gratuit » (GRATUIT) : résolution des droits, dégradation d'un essai
 * expiré et d'un abonnement payant échu, plafonds de sièges et de dossiers.
 * Les données ne sont jamais verrouillées : seule l'offre effective change.
 */
const env = await createTestDatabase();
const run = env ? describe : describe.skip;

let db: Db;
let orgs: OrganizationService;
const FY = { code: "2025", startDate: "2025-01-01", endDate: "2025-12-31" };

async function entitlementsOf(organizationId: string): Promise<Entitlements> {
  return withTenant(db, { tenantId: "", organizationId }, (tx) => resolveEntitlements(tx, organizationId));
}

async function subscribe(organizationId: string, planCode: string, startedAt: string, endedAt: string | null = null): Promise<void> {
  await db`
    INSERT INTO organization_subscription (organization_id, plan_code, price_per_dossier, started_at, ended_at)
    VALUES (${organizationId}, ${planCode}, NULL, ${startedAt}, ${endedAt})
    ON CONFLICT (organization_id) DO UPDATE SET plan_code = EXCLUDED.plan_code, started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at`;
  await db`UPDATE organization SET plan = ${planCode} WHERE id = ${organizationId}`;
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

const EXCLUDED = { invoicing: false, payroll: false, aiAssistant: false, aiCapture: false, whiteLabel: false };

beforeAll(async () => {
  if (!env) return;
  db = env.db;
  orgs = new OrganizationService(env.appDb);
});

afterAll(async () => {
  await env?.drop();
});

run("offre Gratuit : catalogue et résolution", () => {
  it("le catalogue porte GRATUIT à 0 et ne touche pas aux prix payants", async () => {
    const plans = await db`SELECT code, price_per_dossier::text AS price, pricing_mode, features FROM subscription_plan ORDER BY code`;
    const byCode = new Map(plans.map((p) => [p.code as string, p]));
    expect(Number(byCode.get("GRATUIT")!.price)).toBe(0);
    expect(byCode.get("GRATUIT")!.features).toMatchObject({ ...EXCLUDED, maxUsers: 1, maxDossiers: 1 });
    expect(Number(byCode.get("ESSENTIEL")!.price)).toBe(9900);
    expect(Number(byCode.get("PRO")!.price)).toBe(24900);
    expect(Number(byCode.get("CABINET")!.price)).toBe(75000);
    // Décision du 2026-12-07 (migration 0042) : le forfait Cabinet inclut
    // 10 dossiers, plus l'illimité (faille : un forfait pour des milliers
    // de dossiers). Les dossiers supplémentaires seront une option.
    expect(byCode.get("CABINET")!.features).toMatchObject({ maxDossiers: 10 });
    for (const code of ["TRIAL", "ESSENTIEL", "PRO", "CABINET"]) {
      expect(byCode.get(code)!.features).toMatchObject({ invoicing: true, aiCapture: true });
    }
  });

  it("une organisation sur GRATUIT a le cœur comptable seul, 1 dossier et 1 utilisateur", async () => {
    const org = await orgs.createOrganization({ name: "Gratuit SARL", kind: "COMPANY" });
    await subscribe(org.id, FREE_PLAN_CODE, daysAgo(1));
    const ent = await entitlementsOf(org.id);
    expect(ent).toMatchObject({ planCode: "GRATUIT", effectivePlanCode: "GRATUIT", status: "ACTIVE", label: "Gratuit" });
    expect(Number(ent.pricePerDossier)).toBe(0);
    expect(ent.features).toMatchObject({ ...EXCLUDED, maxUsers: 1, maxDossiers: 1 });
  });

  it("un nouvel inscrit reste en essai avec la facturation et la capture incluses", async () => {
    const org = await orgs.createOrganization({ name: "Nouveau venu", kind: "COMPANY" });
    const ent = await entitlementsOf(org.id);
    expect(ent).toMatchObject({ planCode: "TRIAL", effectivePlanCode: "TRIAL", status: "TRIAL" });
    expect(ent.features).toMatchObject({ invoicing: true, aiCapture: true, payroll: true, aiAssistant: true });
  });

  it("un essai expiré se dégrade vers GRATUIT sans toucher aux données", async () => {
    const org = await orgs.createOrganization({ name: "Essai fini", kind: "COMPANY" });
    const company = await orgs.createCompany(org.id, { name: "Essai Un", countryCode: "CI", fiscalYear: FY });
    await subscribe(org.id, "TRIAL", daysAgo(30));
    const ent = await entitlementsOf(org.id);
    expect(ent).toMatchObject({ planCode: "TRIAL", effectivePlanCode: "GRATUIT", status: "TRIAL_EXPIRED", effectiveLabel: "Gratuit" });
    expect(ent.features).toMatchObject({ ...EXCLUDED, maxUsers: 1, maxDossiers: 1 });
    const [still] = await db`SELECT id FROM company WHERE id = ${company.id}`;
    expect(still?.id).toBe(company.id);
  });

  it("un abonnement payant échu se dégrade vers GRATUIT", async () => {
    const org = await orgs.createOrganization({ name: "Pro échu", kind: "COMPANY" });
    await subscribe(org.id, "PRO", daysAgo(90), daysAgo(2));
    const ent = await entitlementsOf(org.id);
    expect(ent).toMatchObject({ planCode: "PRO", effectivePlanCode: "GRATUIT", status: "ENDED", effectiveLabel: "Gratuit" });
    expect(ent.features).toMatchObject(EXCLUDED);
  });

  it("un abonnement payant en cours garde ses droits", async () => {
    const org = await orgs.createOrganization({ name: "Pro actif", kind: "COMPANY" });
    await subscribe(org.id, "PRO", daysAgo(10), null);
    const ent = await entitlementsOf(org.id);
    expect(ent).toMatchObject({ planCode: "PRO", effectivePlanCode: "PRO", status: "ACTIVE" });
    expect(ent.features).toMatchObject({ invoicing: true, aiCapture: true, payroll: true });
  });
});

run("offre Gratuit : plafonds", () => {
  it("refuse un deuxième dossier avec l'erreur de montée en gamme", async () => {
    const org = await orgs.createOrganization({ name: "Plafond dossiers", kind: "COMPANY" });
    await subscribe(org.id, FREE_PLAN_CODE, daysAgo(1));
    await orgs.createCompany(org.id, { name: "Seul dossier", countryCode: "CI", fiscalYear: FY });
    await expect(orgs.createCompany(org.id, { name: "Second", countryCode: "CI", fiscalYear: FY }))
      .rejects.toMatchObject({ code: "PLAN_UPGRADE_REQUIRED", details: { feature: "dossiers", limit: 1, effectivePlanCode: "GRATUIT" } });
  });

  it("refuse une invitation au-delà d'un utilisateur", async () => {
    const org = await orgs.createOrganization({ name: "Plafond sièges", kind: "COMPANY" });
    const owner = await orgs.createUser({ organizationId: org.id, email: "seul@gratuit.test", displayName: "Seul" });
    const company = await orgs.createCompany(org.id, { name: "Dossier sièges", countryCode: "CI", fiscalYear: FY });
    const ctx = { organizationId: org.id, userId: owner.id };
    await orgs.setRole(ctx, { companyId: company.id, userId: owner.id, role: "OWNER" });
    await subscribe(org.id, FREE_PLAN_CODE, daysAgo(1));
    await expect(orgs.invite(ctx, { email: "second@gratuit.test", role: "ACCOUNTANT", companyIds: [company.id] }))
      .rejects.toMatchObject({ code: "PLAN_UPGRADE_REQUIRED", details: { feature: "seats", limit: 1, used: 1 } });
  });

  it("le plafond d'une organisation n'est pas compté avec celui d'une autre", async () => {
    const a = await orgs.createOrganization({ name: "Iso A", kind: "COMPANY" });
    const b = await orgs.createOrganization({ name: "Iso B", kind: "COMPANY" });
    await subscribe(a.id, FREE_PLAN_CODE, daysAgo(1));
    await subscribe(b.id, FREE_PLAN_CODE, daysAgo(1));
    await orgs.createCompany(a.id, { name: "Dossier A", countryCode: "CI", fiscalYear: FY });
    const created = await orgs.createCompany(b.id, { name: "Dossier B", countryCode: "CI", fiscalYear: FY });
    expect(created.id).toBeTruthy();
  });
});
