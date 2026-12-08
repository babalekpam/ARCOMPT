// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { describe, expect, it } from "vitest";
import { translator } from "../i18n";
import { ApiClient, type FetchLike } from "./api";
import { decide, resolveSession } from "./session";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const t = translator("fr");

describe("choix du dossier", () => {
  it("un seul dossier : sélection directe ; plusieurs : choix, ou le dernier retenu", () => {
    expect(decide({ companies: [{ id: A, role: "OWNER" }] }, new Map(), null)).toMatchObject({ kind: "selected", dossier: { id: A } });
    expect(decide({ companies: [{ id: A, role: "OWNER" }, { id: B, role: "CASHIER" }] }, new Map([[B, "Boutique"]]), null)).toMatchObject({ kind: "pick" });
    expect(decide({ companies: [{ id: A, role: "OWNER" }, { id: B, role: "CASHIER" }] }, new Map([[B, "Boutique"]]), B)).toMatchObject({ kind: "selected", dossier: { id: B, name: "Boutique", role: "CASHIER" } });
  });

  it("aucun dossier : création sur le web ou attente d'invitation", () => {
    expect(decide({ companies: [], canBootstrap: true }, new Map(), null)).toEqual({ kind: "no-dossier", canBootstrap: true });
    expect(decide({ companies: [] }, new Map(), null)).toEqual({ kind: "no-dossier", canBootstrap: false });
  });

  it("compte suspendu : message du serveur, aucun dossier ouvert", async () => {
    const fetch: FetchLike = async () => ({ ok: false, status: 403, headers: { get: () => null }, json: async () => null,
      text: async () => JSON.stringify({ error: { code: "ACCOUNT_SUSPENDED", message: "Compte suspendu : contactez l'administrateur de votre organisation" } }) });
    const api = new ApiClient({ baseUrl: "https://api.test/v1", fetch, auth: async () => ({ mode: "clerk", token: "t" }) });
    expect(await resolveSession(api, t, null)).toEqual({ kind: "blocked", notice: { kind: "suspended", code: "ACCOUNT_SUSPENDED", message: "Compte suspendu : contactez l'administrateur de votre organisation" } });
  });

  it("noms des dossiers refusés au rôle : identifiants conservés, pas d'erreur", async () => {
    const fetch: FetchLike = async (url) => {
      const memberships = url.endsWith("/session/memberships");
      const body = memberships ? { companies: [{ id: A, role: "CASHIER" }, { id: B, role: "CASHIER" }], canBootstrap: false } : { error: { code: "FORBIDDEN", message: "Rôle insuffisant" } };
      return { ok: memberships, status: memberships ? 200 : 403, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
    };
    const api = new ApiClient({ baseUrl: "https://api.test/v1", fetch, auth: async () => ({ mode: "clerk", token: "t" }) });
    expect(await resolveSession(api, t, null)).toMatchObject({ kind: "pick", dossiers: [{ id: A, name: null }, { id: B, name: null }] });
  });
});
