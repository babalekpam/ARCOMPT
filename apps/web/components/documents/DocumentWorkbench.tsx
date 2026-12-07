// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { apiClient, errorMessage } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n-client";
import { formatDate } from "@/lib/i18n";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, LinkButton } from "@/components/ui/Button";
import { ExtractionCard } from "./ExtractionCard";
import { documentStatusTone, formatBytes } from "./helpers";
import { ProposalCard } from "./ProposalCard";
import type { DocumentRecord, ExtractedData, ExtractResult, ProposalRecord, StatementProposeResult } from "./types";

/**
 * Atelier d'une pièce : fiche, lien de téléchargement, puis « Extraire » et
 * « Proposer une écriture ». L'extraction et la proposition affichées sont
 * celles renvoyées par l'API ; rien n'est comptabilisé ici.
 */
const fromStored = (doc: DocumentRecord, extracted: ExtractedData): ExtractResult => ({ document: doc, extraction: extracted, issues: extracted.issues ?? [] });

export function DocumentWorkbench({ document: initial, currency, proposals = [], showLink = false, jobId, manualCapture = false }: { document: DocumentRecord; currency: string; proposals?: ProposalRecord[]; showLink?: boolean; jobId?: string | null; manualCapture?: boolean }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [doc, setDoc] = useState(initial);
  const [extract, setExtract] = useState<ExtractResult | null>(initial.extracted ? fromStored(initial, initial.extracted) : null);
  const [proposal, setProposal] = useState<ProposalRecord | null>(null);
  const [matches, setMatches] = useState<StatementProposeResult | null>(null);
  const [busy, setBusy] = useState<"extract" | "propose" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(Boolean(jobId));
  const [failedJob, setFailedJob] = useState(false);

  useEffect(() => {
    if (!jobId || !queued) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const job = await apiClient<{ status: string; last_error: string | null }>(`/jobs/${jobId}`);
        if (!live || job.status !== "DONE" && job.status !== "FAILED") return;
        clearInterval(timer);
        setQueued(false);
        if (job.status === "FAILED") {
          setFailedJob(true);
          setError(job.last_error ?? t("documents.upload.processingFailed"));
          return;
        }
        const updated = await apiClient<DocumentRecord>(`/documents/${initial.id}`);
        if (!live) return;
        setError(null);
        setDoc(updated);
        if (updated.extracted) setExtract(fromStored(updated, updated.extracted));
        router.refresh();
      } catch (e) {
        if (live) setError(errorMessage(e));
      }
    }, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [jobId, queued, initial.id, router, t]);

  const run = async (action: "extract" | "propose") => {
    setBusy(action);
    setError(null);
    try {
      if (action === "extract") {
        const r = await apiClient<ExtractResult>(`/documents/${doc.id}/extract`, { method: "POST" });
        setExtract(r);
        setDoc(r.document);
      } else {
        const r = await apiClient<ProposalRecord | StatementProposeResult>(`/documents/${doc.id}/propose`, { method: "POST" });
        if ("proposals" in r) {
          // Relevé bancaire : rapprochements à valider dans la file de revue.
          setMatches(r);
          setDoc(r.document);
          if (r.document.extracted) setExtract(fromStored(r.document, r.document.extracted));
        } else {
          setProposal(r);
          if (r.extraction) setExtract(fromStored(doc, r.extraction));
          setDoc((d) => ({ ...d, status: "PROPOSED" }));
        }
        router.refresh();
      }
    } catch (e) {
      setError(errorMessage(e));
      // Une lecture impossible est enregistrée sur la pièce : afficher son motif.
      try {
        const updated = await apiClient<DocumentRecord>(`/documents/${doc.id}`);
        setDoc(updated);
        if (updated.extracted) setExtract(fromStored(updated, updated.extracted));
      } catch { /* l'erreur affichée suffit */ }
    } finally {
      setBusy(null);
    }
  };

  const others = proposals.filter((p) => p.id !== proposal?.id);
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-auto truncate font-medium">{doc.filename ?? doc.id}</span>
          <Badge tone="neutral">{t(`documents.source.${doc.source}`)}</Badge>
          <Badge tone={documentStatusTone(doc.status)}>{t(`documents.status.${doc.status}`)}</Badge>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {doc.mimeType} · {formatBytes(doc.sizeBytes)} · {formatDate(locale, doc.createdAt)} · <span className="font-mono">{doc.id}</span>
        </p>
        {queued ? <p className="mt-2 text-sm" role="status">{t("documents.actions.extracting")}</p> : null}
        {manualCapture ? <Alert tone="info" className="mt-3">{t("documents.upload.manualCapture")} <LinkButton href="/settings/offers" variant="ghost" size="sm">{t("documents.upload.seeOffers")}</LinkButton></Alert> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void run("extract")} disabled={busy !== null || queued}>
            {busy === "extract" ? t("documents.actions.extracting") : t("documents.actions.extract")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void run("propose")} disabled={busy !== null || queued}>
            {busy === "propose" ? t("documents.actions.proposing") : t("documents.actions.propose")}
          </Button>
          <LinkButton href={`/api/proxy/documents/${doc.id}/download`} variant="ghost" size="sm" external>
            {t("documents.download")}
          </LinkButton>
          {showLink ? (
            <LinkButton href={`/documents/${doc.id}`} variant="ghost" size="sm">
              {t("documents.open")}
            </LinkButton>
          ) : null}
        </div>
        {error ? <Alert tone="danger" className="mt-3">{error}{failedJob ? <span className="ml-2"><LinkButton href="/operations/jobs" variant="ghost" size="sm">Voir les travaux en échec</LinkButton></span> : null}</Alert> : null}
      </div>
      {extract || doc.extracted?.failure ? <ExtractionCard extraction={extract?.extraction ?? null} issues={extract?.issues ?? []} failure={doc.extracted?.failure ?? null} fallbackCurrency={currency} /> : null}
      {proposal ? <ProposalCard proposal={proposal} currency={currency} /> : null}
      {matches ? (
        <Alert tone={matches.proposals.length > 0 ? "success" : "info"}>
          {t("documents.matching.summary", { proposed: matches.summary.proposed, lines: matches.summary.lines, unmatched: matches.summary.unmatched })}
          {matches.proposals.length > 0 ? <span className="ml-2"><LinkButton href="/documents/review" variant="ghost" size="sm">{t("documents.proposal.goReview")}</LinkButton></span> : null}
        </Alert>
      ) : null}
      {others.length > 0 ? (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">{t("documents.detail.proposals")}</h3>
          {others.map((p) => (
            <ProposalCard key={p.id} proposal={p} currency={currency} compact />
          ))}
        </div>
      ) : null}
    </div>
  );
}
