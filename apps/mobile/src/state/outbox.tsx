// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * File d'envoi de l'application : une seule instance, chargée au démarrage,
 * vidée au retour du réseau, au retour au premier plan et toutes les 30 s
 * tant qu'un envoi attend. Les captures restent dans le répertoire privé de
 * l'application tant qu'elles ne sont pas acceptées par le serveur.
 */
import NetInfo from "@react-native-community/netinfo";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import type { AssembledCapture } from "../core/capture";
import { documentUploadTransport } from "../core/documents";
import { Outbox, type OutboxItem } from "../core/outbox";
import { fileOutboxStorage, isOnline, multipartBody, sha256Hex } from "../native/outbox-native";
import { useAuthBridge } from "./auth";
import { useSession } from "./session";

interface OutboxValue {
  outbox: Outbox;
  items: OutboxItem[];
  loaded: boolean;
}

const OutboxContext = createContext<OutboxValue | null>(null);

export function useOutbox(): OutboxValue {
  const v = useContext(OutboxContext);
  if (!v) throw new Error("Outbox missing");
  return v;
}

export function OutboxProvider({ children }: { children: ReactNode }) {
  const { api } = useSession();
  const { signedIn } = useAuthBridge();
  const outbox = useMemo(() => new Outbox({
    storage: fileOutboxStorage,
    upload: documentUploadTransport(api, multipartBody),
    sha256Hex,
    isOnline,
  }), [api]);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const unsubscribe = outbox.subscribe(setItems);
    void outbox.load().then(() => setLoaded(true));
    return unsubscribe;
  }, [outbox]);

  useEffect(() => {
    if (!loaded || !signedIn) return;
    void outbox.drain();
    const net = NetInfo.addEventListener((s) => { if (s.isConnected) void outbox.drain(); });
    const app = AppState.addEventListener("change", (s) => { if (s === "active") void outbox.drain(); });
    const timer = setInterval(() => { if (outbox.pendingCount() > 0) void outbox.drain(); }, 30_000);
    return () => { net(); app.remove(); clearInterval(timer); };
  }, [outbox, loaded, signedIn]);

  const value = useMemo(() => ({ outbox, items, loaded }), [outbox, items, loaded]);
  return <OutboxContext.Provider value={value}>{children}</OutboxContext.Provider>;
}

/** Met une capture assemblée en file dans le dossier actif, puis lance l'envoi. */
export function useEnqueue() {
  const { outbox } = useOutbox();
  const { dossier } = useSession();
  return async (capture: AssembledCapture): Promise<{ deduped: boolean }> => {
    if (!dossier) throw new Error("no dossier");
    const { deduped } = await outbox.enqueue({ tenantId: dossier.id, bytes: capture.bytes, mimeType: capture.mimeType, filename: capture.filename, pageCount: capture.pageCount });
    void outbox.drain();
    return { deduped };
  };
}
