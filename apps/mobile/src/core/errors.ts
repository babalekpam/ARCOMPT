// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Traduction des erreurs de l'API en messages pour l'écran. Le message lisible
 * du serveur est affiché tel quel quand il existe : c'est lui qui connaît le
 * motif (compte suspendu, offre insuffisante, PDF trop long…). Aucune erreur ne
 * doit devenir un plantage ni un écran d'erreur générique.
 */
import { ApiError, NetworkError } from "./api";
import type { UploadResult } from "./types";

export type NoticeKind =
  /** Fonction non incluse dans l'offre : message de montée en gamme, pas une erreur. */
  | "upgrade"
  | "mfa"
  | "suspended"
  | "session"
  | "denied"
  | "offline"
  | "unavailable"
  | "invalid"
  | "error";

export interface Notice {
  kind: NoticeKind;
  /** Message prêt à afficher (celui du serveur si présent). */
  message: string;
  /** Code serveur, pour les tests et le support. */
  code: string;
  /** Offre requise (PLAN_UPGRADE_REQUIRED), si le serveur la donne. */
  requiredPlan?: string;
}

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

const isPlanDetails = (d: unknown): d is { requiredPlan?: unknown } => typeof d === "object" && d !== null;

export function describeError(e: unknown, t: Translate): Notice {
  if (e instanceof NetworkError) return { kind: "offline", code: "OFFLINE", message: t("errors.offline") };
  if (!(e instanceof ApiError)) return { kind: "error", code: "UNKNOWN", message: t("errors.unknown") };
  const server = e.message.trim();
  const msg = (fallbackKey: string) => server || t(fallbackKey);
  if (e.code === "PLAN_UPGRADE_REQUIRED") {
    const plan = isPlanDetails(e.details) && typeof e.details.requiredPlan === "string" ? e.details.requiredPlan : undefined;
    return { kind: "upgrade", code: e.code, message: msg("plan.upgradeGeneric"), ...(plan ? { requiredPlan: plan } : {}) };
  }
  if (e.code === "MFA_REQUIRED" || e.code === "MFA_INVALID" || e.code === "MFA_RATE_LIMITED") return { kind: "mfa", code: e.code, message: msg("mfa.required") };
  if (e.code === "ACCOUNT_SUSPENDED") return { kind: "suspended", code: e.code, message: msg("access.suspended") };
  if (e.status === 401) return { kind: "session", code: e.code, message: t("access.session") };
  if (e.status === 403) return { kind: "denied", code: e.code, message: msg("access.denied") };
  if (e.status === 404) return { kind: "invalid", code: e.code, message: msg("errors.notFound") };
  if (e.status === 408 || e.status === 429 || e.status >= 500) return { kind: "unavailable", code: e.code, message: msg("errors.unavailable") };
  return { kind: "invalid", code: e.code, message: msg("errors.unknown") };
}

/**
 * Dépôt accepté par une offre sans lecture automatique (Gratuit) : l'API répond
 * 201 avec `capture: "MANUAL"`. Ce n'est pas une erreur ; l'écran affiche le
 * message de montée en gamme et la pièce reste enregistrée.
 */
export function uploadPlanNotice(result: { capture?: UploadResult["capture"] | undefined }, t: Translate): Notice | null {
  return result.capture === "MANUAL" ? { kind: "upgrade", code: "CAPTURE_MANUAL", message: t("plan.manualCapture") } : null;
}
