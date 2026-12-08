// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Liste des pièces et de leur état. L'API n'a pas de liste de pièces : comme le
 * web, la liste vient de GET /v1/proposals (quatre statuts), complétée par les
 * pièces envoyées depuis l'appareil, relues par GET /v1/documents/:id.
 * Nouveau coup d'œil toutes les 10 s tant qu'une lecture est en cours.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../core/api";
import { getDocument, listGroups } from "../core/documents";
import { describeError, type Notice } from "../core/errors";
import { buildDocumentList, documentsToRefresh, isSettled, type DocumentListItem } from "../core/pipeline";
import type { DocumentRecord } from "../core/types";
import { useI18n } from "./i18n";
import { useOutbox } from "./outbox";
import { useSession } from "./session";

export function useDocuments() {
  const { api, dossier } = useSession();
  const { items: outboxItems } = useOutbox();
  const { t } = useI18n();
  const [items, setItems] = useState<DocumentListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const outboxRef = useRef(outboxItems);
  outboxRef.current = outboxItems;
  const tenantId = dossier?.id ?? null;

  const reload = useCallback(async () => {
    if (!tenantId) return;
    try {
      const groups = await listGroups(api, tenantId);
      const ids = documentsToRefresh(groups, outboxRef.current, tenantId);
      const local = (await Promise.all(ids.map((id) => getDocument(api, tenantId, id).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return null; // pièce supprimée du dossier
        throw e;
      })))).filter((d): d is DocumentRecord => d !== null);
      setItems(buildDocumentList(groups, local, outboxRef.current.filter((i) => i.tenantId === tenantId)));
      setNotice(null);
    } catch (e) {
      setNotice(describeError(e, t));
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, t]);

  // Rechargement quand une capture vient d'être acceptée par le serveur.
  const uploadedKey = outboxItems.filter((i) => i.tenantId === tenantId && i.state === "UPLOADED").map((i) => i.documentId).join(",");
  useEffect(() => { setLoading(true); void reload(); }, [reload, uploadedKey]);

  const unsettled = items.some((i) => !isSettled(i.view));
  useEffect(() => {
    if (!unsettled) return;
    const timer = setInterval(() => { void reload(); }, 10_000);
    return () => clearInterval(timer);
  }, [unsettled, reload]);

  return { items, loading, notice, reload };
}
