// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { CaptureError } from "../core/capture";
import { describeError, type Notice, type Translate } from "../core/errors";
import type { OutboxItem } from "../core/outbox";
import type { PipelineState } from "../core/pipeline";

export const PIPELINE_TONE: Record<PipelineState, "neutral" | "ok" | "warn" | "danger" | "info"> = {
  ON_DEVICE: "neutral",
  MANUAL: "info",
  TO_READ: "info",
  EXTRACTING: "neutral",
  EXTRACTION_FAILED: "danger",
  PROPOSAL_READY: "ok",
  IN_REVIEW: "warn",
  NOTHING_TO_MATCH: "neutral",
  VALIDATED: "ok",
  REJECTED: "danger",
};

/** Motif d'attente ou de refus d'une capture de la file. */
export function outboxReason(item: OutboxItem, t: Translate): string | null {
  const e = item.lastError;
  if (!e) return null;
  if (e.code === "OFFLINE") return t("outbox.offline");
  if (e.code === "LOCAL_FILE_MISSING") return t("outbox.localMissing");
  if (e.status === 401) return t("outbox.session");
  if (e.code === "MFA_REQUIRED") return t("outbox.mfa");
  return e.message || t("errors.unknown");
}

/** Erreur d'assemblage d'une capture (limite de pages, taille, format) ou autre. */
export function captureNotice(e: unknown, t: Translate): Notice {
  if (e instanceof CaptureError) return { kind: "invalid", code: e.code, message: t(`capture.error.${e.code}`, { max: e.limit ?? 10 }) };
  return describeError(e, t);
}
