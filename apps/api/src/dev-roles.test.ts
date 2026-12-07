import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

const { verifyToken } = vi.hoisted(() => ({ verifyToken: vi.fn() }));
vi.mock("@clerk/backend", () => ({ verifyToken, createClerkClient: vi.fn() }));

import { authMiddleware, devRoles } from "./auth.js";

const TENANT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function devApp() {
  const hono = new Hono();
  hono.use("*", authMiddleware({ mode: "dev" }));
  hono.get("/me", (c) => c.json(c.get("auth")));
  return hono;
}

describe("devRoles (X-Roles en mode dev)", () => {
  it("garde ACCOUNTANT quand l'en-tête est absent, vide ou sans valeur valide", () => {
    expect(devRoles(undefined)).toEqual(["ACCOUNTANT"]);
    expect(devRoles("")).toEqual(["ACCOUNTANT"]);
    expect(devRoles(" , ")).toEqual(["ACCOUNTANT"]);
    expect(devRoles("SUPERADMIN")).toEqual(["ACCOUNTANT"]);
    expect(devRoles("owner")).toEqual(["ACCOUNTANT"]);
    expect(devRoles("OWNER;ACCOUNTANT")).toEqual(["ACCOUNTANT"]);
  });

  it("retient seulement les valeurs de Role, sans doublon", () => {
    expect(devRoles("OWNER")).toEqual(["OWNER"]);
    expect(devRoles(" CASHIER , AUDITOR ")).toEqual(["CASHIER", "AUDITOR"]);
    expect(devRoles("SUPERADMIN,REVIEWER,REVIEWER")).toEqual(["REVIEWER"]);
  });
});

describe("authMiddleware en mode dev", () => {
  it("porte les rôles de X-Roles dans le contexte, ACCOUNTANT sinon", async () => {
    const hono = devApp();
    const base = { "x-user-id": "u1", "x-tenant-id": TENANT };
    const without = await (await hono.request("/me", { headers: base })).json() as { roles: string[] };
    expect(without.roles).toEqual(["ACCOUNTANT"]);
    const owner = await (await hono.request("/me", { headers: { ...base, "x-roles": "OWNER" } })).json() as { roles: string[] };
    expect(owner.roles).toEqual(["OWNER"]);
    const invalid = await (await hono.request("/me", { headers: { ...base, "x-roles": "ROOT" } })).json() as { roles: string[] };
    expect(invalid.roles).toEqual(["ACCOUNTANT"]);
  });
});

describe("authMiddleware en mode clerk", () => {
  afterEach(() => verifyToken.mockReset());

  it("ignore X-Roles : le rôle vient uniquement du membership", async () => {
    verifyToken.mockResolvedValue({ sub: "user_clerk", sid: "sess_1", fva: [0, null] });
    const hono = new Hono();
    hono.use("*", authMiddleware({
      mode: "clerk",
      clerkSecretKey: "sk_test_example",
      authorizedParties: ["https://app.example"],
      clerkUserLookup: async () => null,
      resolveIdentity: async () => ({
        userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        organizationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        suspendedAt: null,
        mfaRequired: false,
        locale: null,
        memberships: [{ companyId: TENANT, role: "CASHIER" }],
      }),
    }));
    hono.get("/me", (c) => c.json(c.get("auth")));
    const res = await hono.request("/me", { headers: { authorization: "Bearer t", "x-tenant-id": TENANT, "x-roles": "OWNER" } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { roles: string[] }).roles).toEqual(["CASHIER"]);
  });
});
