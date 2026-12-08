import { Hono, type Context } from "hono";
import type { Sql } from "postgres";
import { decryptTaxIds, encryptTaxIds, existingTenantCipherIn, tenantCipherIn, withTenant } from "@arcompt/db";
import { loadPack } from "@arcompt/country-packs";
import { createStorageFromEnv } from "@arcompt/storage";
import { requireRole } from "../auth.js";

export type CompanyRouteDeps = { db?: Sql };
const MAX_LOGO = 2 * 1024 * 1024;
const OK_MIME = new Set(["image/png","image/jpeg","image/webp","image/gif"]);
/**
 * Les suppressions de la réinitialisation sont faites par la fonction SQL
 * company_reset_data() (migration 0040, SECURITY DEFINER) : elle agit sur le
 * dossier du contexte RLS, refuse si une écriture validée existe et conserve
 * la structure (plan de comptes, journaux, exercices, profil, membres).
 */

/** Compteurs présentés avant confirmation dans la Zone sensible. */
const RESET_COUNT_QUERIES = {
  partners: "partner",
  products: "product",
  salesDocuments: "sales_document",
  purchaseDocuments: "purchase_document",
  employees: "employee",
  bankTransactions: "bank_transaction",
  journalEntries: "journal_entry",
  documents: "document",
} as const;

function normalizeName(v: string): string {
  return v.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr-FR");
}

/** Fichier reçu en multipart : seul ce qui est lu ici est décrit. */
type UploadedFile = { type?: unknown; arrayBuffer(): Promise<ArrayBuffer> };
function isUploadedFile(v: unknown): v is UploadedFile {
  return Boolean(v) && typeof (v as { arrayBuffer?: unknown }).arrayBuffer === "function";
}

function tid(c: Context){ const a=c.get("auth"); return a?.tenantId as string; }
function tctx(c: Context){ const a=c.get("auth"); return { tenantId: a?.tenantId as string, ...(a?.organizationId ? { organizationId: a.organizationId as string } : {}), ...(a?.userId ? { userId: a.userId as string } : {}) }; }
export function companyRoutes(deps: CompanyRouteDeps) {
  const app = new Hono();
  app.get("/profile", async (c) => {
    if (!deps.db) return c.json({ error: "indisponible" }, 503);
    const t = tid(c); if (!t) return c.json({ error: "non connecte" }, 401);
    const data = await withTenant(deps.db, tctx(c), async (tx: Sql) => {
      const rows = await tx`select id, name, country_code, currency, address, city, phone, email, tax_ids, tax_ids_enc, logo_key, logo_mime from company where id = ${t} limit 1`;
      const r = rows[0]; if (!r) return null;
      // Identifiants fiscaux chiffrés au repos : déchiffrés pour l'affichage du profil.
      const cipher = r.tax_ids_enc ? await existingTenantCipherIn(tx, t) : null;
      const taxIds = decryptTaxIds(cipher, r.tax_ids_enc as string | null, r.tax_ids as Record<string, unknown> | null);
      return { r, taxIds };
    });
    if (!data) return c.json({ error: "introuvable" }, 404);
    const { r, taxIds } = data;
    let logoDataUri: string | null = null;
    if (r.logo_key && r.logo_mime) { try { const s = createStorageFromEnv(); const b = await s.get(r.logo_key); if (b) logoDataUri = "data:" + r.logo_mime + ";base64," + Buffer.from(b.bytes).toString("base64"); } catch { /* logo illisible : profil renvoyé sans logo */ } }
    // Les identifiants attendus pour le pays du dossier (libellés du pack).
    let taxIdFields: { code: string; label: string }[] = [];
    try { taxIdFields = loadPack(String(r.country_code).toLowerCase()).identity.tax_ids.map((x) => ({ code: x.code, label: x.label })); } catch { /* pack inconnu : le formulaire retombe sur les clés existantes */ }
    return c.json({ profile: { id: r.id, name: r.name, countryCode: r.country_code, currency: r.currency, address: r.address ?? null, city: r.city ?? null, phone: r.phone ?? null, email: r.email ?? null, taxIds, taxIdFields, logoDataUri } });
  });
  app.patch("/profile", async (c) => {
    if (!deps.db) return c.json({ error: "indisponible" }, 503);
    const t = tid(c); if (!t) return c.json({ error: "non connecte" }, 401);
    const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
    const address = typeof body.address === "string" ? body.address.trim().slice(0,500) : "";
    const city = typeof body.city === "string" ? body.city.trim().slice(0,120) : "";
    const phone = typeof body.phone === "string" ? body.phone.trim().slice(0,40) : "";
    const name = typeof body.name === "string" ? body.name.trim().slice(0,200) : "";
    const email = typeof body.email === "string" ? body.email.trim().slice(0,200) : "";
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: "email invalide" }, 400);
    // Identifiants fiscaux : objet { CODE: valeur } ; une valeur vide retire
    // l'identifiant. Absent du corps = inchangés (chemin chiffré, séparé).
    const taxIdsInput = body.taxIds && typeof body.taxIds === "object" && !Array.isArray(body.taxIds) ? (body.taxIds as Record<string, unknown>) : null;
    await withTenant(deps.db, tctx(c), async (tx: Sql) => {
      if (name) await tx`update company set address = ${address||null}, city = ${city||null}, phone = ${phone||null}, email = ${email||null}, name = ${name} where id = ${t}`;
      else await tx`update company set address = ${address||null}, city = ${city||null}, phone = ${phone||null}, email = ${email||null} where id = ${t}`;
      if (taxIdsInput) {
        const cipher = await tenantCipherIn(tx, t);
        const [cur] = await tx`select tax_ids, tax_ids_enc from company where id = ${t}`;
        const merged: Record<string, string> = { ...decryptTaxIds(cipher, cur?.tax_ids_enc as string | null, cur?.tax_ids as Record<string, unknown> | null) };
        for (const [k, v] of Object.entries(taxIdsInput)) {
          const code = k.trim().slice(0, 20);
          if (!code) continue;
          const value = typeof v === "string" ? v.trim().slice(0, 80) : "";
          if (value) merged[code] = value; else delete merged[code];
        }
        await tx`update company set tax_ids = '{}'::jsonb, tax_ids_enc = ${encryptTaxIds(cipher, merged)} where id = ${t}`;
      }
    });
    return c.json({ ok: true });
  });
  app.post("/logo", async (c) => {
    if (!deps.db) return c.json({ error: "indisponible" }, 503);
    const t = tid(c); if (!t) return c.json({ error: "non connecte" }, 401);
    const form: Record<string, unknown> = await c.req.parseBody().catch(() => ({}));
    const f: unknown = form["file"] ?? form["logo"] ?? form[Object.keys(form)[0] ?? ""] ?? form;
    const file = isUploadedFile(f) ? f : null;
    if (!file) return c.json({ error: "fichier manquant" }, 400);
    const mime = String(file.type || "");
    if (!OK_MIME.has(mime)) return c.json({ error: "image uniquement (png, jpeg, webp, gif)" }, 400);
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.byteLength > MAX_LOGO) return c.json({ error: "image trop grande (2 Mo max)" }, 400);
    const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "jpg";
    const key = "companies/" + t + "/logo." + ext;
    const s = createStorageFromEnv(); await s.put(key, buf, { contentType: mime });
    await withTenant(deps.db, tctx(c), async (tx: Sql) => tx`update company set logo_key = ${key}, logo_mime = ${mime} where id = ${t}`);
    return c.json({ ok: true, logoDataUri: "data:" + mime + ";base64," + Buffer.from(buf).toString("base64") });
  });
  // --- Réinitialisation du dossier (Zone sensible) -------------------------
  // Supprime les données métier du dossier courant (clients, fournisseurs,
  // produits, documents de vente/achat, paie, trésorerie, écritures) en
  // conservant la structure : plan de comptes, journaux, exercices, profil,
  // membres et abonnement. Réservé au rôle OWNER, confirmation par saisie
  // exacte du nom du dossier, journalisé dans audit_log.
  app.get("/reset-summary", requireRole("OWNER"), async (c) => {
    if (!deps.db) return c.json({ error: "indisponible" }, 503);
    const t = tid(c); if (!t) return c.json({ error: "non connecte" }, 401);
    const summary = await withTenant(deps.db, tctx(c), async (tx: Sql) => {
      const [company] = await tx`select name from company where id = ${t} limit 1`;
      if (!company) return null;
      const counts: Record<string, number> = {};
      for (const key of Object.keys(RESET_COUNT_QUERIES) as (keyof typeof RESET_COUNT_QUERIES)[]) {
        const [row] = await tx.unsafe(`select count(*)::int as n from ${RESET_COUNT_QUERIES[key]} where tenant_id = $1`, [t]);
        counts[key] = row?.n ?? 0;
      }
      return { companyName: String(company.name), counts };
    });
    if (!summary) return c.json({ error: "introuvable" }, 404);
    return c.json(summary);
  });
  app.post("/reset-data", requireRole("OWNER"), async (c) => {
    if (!deps.db) return c.json({ error: "indisponible" }, 503);
    const t = tid(c); if (!t) return c.json({ error: "non connecte" }, 401);
    const auth = c.get("auth");
    const body: Record<string, unknown> = await c.req.json().catch(() => ({}));
    const confirmName = typeof body.confirmName === "string" ? body.confirmName : "";
    const result = await withTenant(deps.db, tctx(c), async (tx: Sql) => {
      const [company] = await tx`select name from company where id = ${t} limit 1`;
      if (!company) return { status: 404 as const, payload: { error: "introuvable" } };
      if (normalizeName(confirmName) !== normalizeName(String(company.name))) {
        return { status: 400 as const, payload: { error: "confirmation incorrecte : saisissez le nom exact du dossier" } };
      }
      const [reset] = await tx`select company_reset_data() as result`;
      const outcome = (reset?.result ?? {}) as { ok?: boolean; validatedEntries?: number; removed?: Record<string, number> };
      if (outcome.ok !== true) {
        const n = Number(outcome.validatedEntries ?? 0);
        return { status: 409 as const, payload: { error: `réinitialisation impossible : le dossier contient ${n} écriture(s) validée(s). Contrepassez-les avant de réinitialiser.`, code: "VALIDATED_ENTRIES", validatedEntries: n } };
      }
      const removed: Record<string, number> = {};
      for (const [table, n] of Object.entries(outcome.removed ?? {})) removed[table] = Number(n);
      await tx`
        INSERT INTO audit_log (tenant_id, user_id, action, entity, entity_id, after, at)
        VALUES (${t}, ${auth?.userId ?? null}, 'company.reset_data', 'company', ${t}, ${tx.json(removed)}, ${new Date().toISOString()})`;
      return { status: 200 as const, payload: { ok: true, removed } };
    });
    return c.json(result.payload, result.status);
  });
  app.delete("/logo", async (c) => {
    if (!deps.db) return c.json({ error: "indisponible" }, 503);
    const t = tid(c); if (!t) return c.json({ error: "non connecte" }, 401);
    const rows = await withTenant(deps.db, tctx(c), async (tx: Sql) => tx`select logo_key from company where id = ${t} limit 1`);
    const r = rows[0];
    if (r?.logo_key) { try { const s = createStorageFromEnv(); await s.delete(r.logo_key); } catch { /* objet déjà absent du stockage : la référence est effacée quand même */ } }
    await withTenant(deps.db, tctx(c), async (tx: Sql) => tx`update company set logo_key = null, logo_mime = null where id = ${t}`);
    return c.json({ ok: true });
  });
  return app;
}
