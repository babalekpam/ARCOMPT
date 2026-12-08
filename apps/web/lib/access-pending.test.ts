import { describe, expect, it } from "vitest";
import { accessPendingVariant } from "./access-pending";

const expiredAdmin = { active: false, canReturn: true };
const activeAdmin = { active: true, canReturn: true };
const plainUser = { active: false, canReturn: false };

describe("access pending variant", () => {
  it("presents an expired super-admin mode as its own state, not a denial", () => {
    expect(accessPendingVariant("denied", expiredAdmin)).toBe("admin-expired");
    expect(accessPendingVariant(undefined, expiredAdmin)).toBe("admin-expired");
  });

  it("keeps the specific reasons even for an expired admin", () => {
    expect(accessPendingVariant("suspended", expiredAdmin)).toBe("suspended");
    expect(accessPendingVariant("unavailable", expiredAdmin)).toBe("unavailable");
    expect(accessPendingVariant("session", expiredAdmin)).toBe("session");
    expect(accessPendingVariant("mfa", expiredAdmin)).toBe("mfa");
  });

  it("never shows the admin state to a plain user or while the mode is active", () => {
    expect(accessPendingVariant("denied", plainUser)).toBe("denied");
    expect(accessPendingVariant("denied", activeAdmin)).toBe("denied");
    expect(accessPendingVariant("denied", null)).toBe("denied");
    expect(accessPendingVariant(undefined, null)).toBe("no-access");
  });

  it("maps the remaining reasons one to one", () => {
    expect(accessPendingVariant("unavailable", null)).toBe("unavailable");
    expect(accessPendingVariant("session", null)).toBe("session");
    expect(accessPendingVariant("mfa", null)).toBe("mfa");
    expect(accessPendingVariant("suspended", null)).toBe("suspended");
    expect(accessPendingVariant("anything-else", null)).toBe("no-access");
  });
});
