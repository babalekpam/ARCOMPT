/**
 * Which holding state the access-pending page must present.
 *
 * The generic "denied" state exists for accounts with no authorization at
 * all. A platform administrator whose time-boxed super-admin mode expired
 * lands on the same 403, but that state is not a denial: the page must say
 * the mode ended and offer the way back, never tell the owner of the
 * platform to contact an administrator.
 */
export type AccessPendingVariant =
  | "admin-expired"
  | "unavailable"
  | "session"
  | "mfa"
  | "suspended"
  | "denied"
  | "no-access";

export interface AccessPendingAdminState {
  active: boolean;
  canReturn: boolean;
}

export function accessPendingVariant(
  reason: string | undefined,
  admin: AccessPendingAdminState | null,
): AccessPendingVariant {
  const adminExpired = admin !== null && !admin.active && admin.canReturn;
  if (adminExpired && (reason === "denied" || reason === undefined)) return "admin-expired";
  switch (reason) {
    case "unavailable":
      return "unavailable";
    case "session":
      return "session";
    case "mfa":
      return "mfa";
    case "suspended":
      return "suspended";
    case "denied":
      return "denied";
    default:
      return "no-access";
  }
}
