// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { describe, expect, it } from "vitest";
import { translator } from "../i18n";
import { ApiClient, ApiError, NetworkError, type FetchLike } from "./api";
import { describeError, uploadPlanNotice } from "./errors";

const t = translator("fr");
const tEn = translator("en");

/** Réponse JSON comme celles de l'API. */
const reply = (status: number, body: unknown): FetchLike => async () => ({
  ok: status < 400, status, headers: { get: () => "application/json" },
  json: async () => body, text: async () => JSON.stringify(body),
});

const SERVER_UPGRADE = {
  error: {
    code: "PLAN_UPGRADE_REQUIRED",
    message: "La lecture automatique des pièces n'est pas incluse dans l'offre Gratuit. Passez à l'offre Essentiel pour l'activer.",
    details: { feature: "aiCapture", planCode: "GRATUIT", effectivePlanCode: "GRATUIT", requiredPlan: "Essentiel" },
  },
};

describe("offre : message de montée en gamme, jamais une erreur ni un plantage", () => {
  it("403 PLAN_UPGRADE_REQUIRED de l'API → avis « upgrade » avec le message du serveur", async () => {
    const api = new ApiClient({ baseUrl: "https://api.test/v1", fetch: reply(403, SERVER_UPGRADE), auth: async () => ({ mode: "clerk", token: "t" }) });
    const err = await api.request("/documents/x/extract", { method: "POST", tenantId: "t1" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const notice = describeError(err, t);
    expect(notice).toEqual({ kind: "upgrade", code: "PLAN_UPGRADE_REQUIRED", message: SERVER_UPGRADE.error.message, requiredPlan: "Essentiel" });
  });

  it("sans message serveur : texte générique de l'offre, dans la langue de l'appareil", () => {
    expect(describeError(new ApiError(403, "PLAN_UPGRADE_REQUIRED", ""), tEn)).toMatchObject({ kind: "upgrade", message: "This feature is not included in your plan." });
  });

  it("dépôt accepté sans lecture automatique (capture MANUAL) → avis « upgrade », pas une erreur", () => {
    expect(uploadPlanNotice({ capture: "MANUAL" }, t)).toMatchObject({ kind: "upgrade", code: "CAPTURE_MANUAL", message: expect.stringContaining("n'est pas incluse dans votre offre") });
    expect(uploadPlanNotice({}, t)).toBeNull();
  });
});

describe("autres refus : message du serveur affiché", () => {
  it("compte suspendu, second facteur, session, refus, réseau", () => {
    expect(describeError(new ApiError(403, "ACCOUNT_SUSPENDED", "Compte suspendu : contactez l'administrateur de votre organisation"), t)).toMatchObject({ kind: "suspended", message: "Compte suspendu : contactez l'administrateur de votre organisation" });
    expect(describeError(new ApiError(403, "MFA_REQUIRED", "Authentification multifacteur requise"), t).kind).toBe("mfa");
    expect(describeError(new ApiError(401, "UNAUTHORIZED", "Jeton Clerk invalide"), t)).toMatchObject({ kind: "session", message: t("access.session") });
    expect(describeError(new ApiError(403, "FORBIDDEN", "Aucun dossier accessible : demandez à être ajouté comme membre"), t)).toMatchObject({ kind: "denied", message: "Aucun dossier accessible : demandez à être ajouté comme membre" });
    expect(describeError(new NetworkError("offline"), t).kind).toBe("offline");
    expect(describeError(new ApiError(503, "UNAVAILABLE", ""), t)).toMatchObject({ kind: "unavailable", message: t("errors.unavailable") });
    expect(describeError(new Error("boom"), t).kind).toBe("error");
  });

  it("le client pose les en-têtes du web et rend une erreur typée sur réponse non JSON", async () => {
    const seen: Array<Record<string, string>> = [];
    const fetch: FetchLike = async (_url, init) => {
      seen.push(init.headers);
      return { ok: false, status: 502, headers: { get: () => "text/html" }, json: async () => null, text: async () => "<html>Bad gateway</html>" };
    };
    const api = new ApiClient({ baseUrl: "https://api.test/v1/", fetch, auth: async () => ({ mode: "clerk", token: "jwt", mfaProof: "proof" }) });
    const err = await api.request("/session/memberships", { tenantId: null }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502, code: "HTTP_502" });
    expect(seen[0]).toMatchObject({ authorization: "Bearer jwt", "x-tenant-id": "", "x-arcompt-mfa": "proof" });
  });
});
