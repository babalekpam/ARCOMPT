// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Pièce et propositions. La lecture automatique ne comptabilise jamais :
 * elle produit une proposition en attente, et seule la validation ou la
 * correction par une personne crée l'écriture (POST /v1/proposals/:id/validate
 * ou /correct). Validation réservée au propriétaire et au comptable, comme
 * sur le web.
 */
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { canCapture, canDecide, correctProposal, getDocument, proposalsForDocument, rejectProposal, startReading, validateProposal } from "../../src/core/documents";
import { describeError, uploadPlanNotice, type Notice } from "../../src/core/errors";
import { formatAmount } from "../../src/core/money";
import { isSettled, pipelineState } from "../../src/core/pipeline";
import { availableActions, displayedLines, proposalTotals, toEditableLines } from "../../src/core/review";
import type { DecisionResult, DocumentRecord, ProposalLine, ProposalRecord } from "../../src/core/types";
import { useI18n } from "../../src/state/i18n";
import { useOutbox } from "../../src/state/outbox";
import { useSession } from "../../src/state/session";
import { CorrectionEditor } from "../../src/ui/correction";
import { Badge, Banner, Button, Card, colors, Field, Loading, Muted, NoticeBox, styles } from "../../src/ui/kit";
import { PIPELINE_TONE } from "../../src/ui/labels";
import { NoticeView } from "../../src/ui/plan";

function Lines({ lines, currency }: { lines: ProposalLine[]; currency: string }) {
  const { t, locale } = useI18n();
  const totals = proposalTotals(lines);
  return (
    <View style={{ gap: 6 }}>
      {lines.map((l, i) => (
        <View key={i} style={[styles.row, { justifyContent: "space-between", borderTopWidth: i ? 1 : 0, borderColor: colors.border, paddingTop: i ? 6 : 0 }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.text, fontWeight: "600" }}>{l.account_number}{l.account_label ? ` · ${l.account_label}` : ""}</Text>
            {l.label ? <Muted>{l.label}</Muted> : null}
          </View>
          <Text style={{ color: colors.text }}>{l.debit ? `${t("common.debit")} ${formatAmount(l.debit, currency, locale)}` : `${t("common.credit")} ${formatAmount(l.credit ?? "0", currency, locale)}`}</Text>
        </View>
      ))}
      <Muted>{t("common.total")} : {t("common.debit")} {formatAmount(totals.debit, currency, locale)} · {t("common.credit")} {formatAmount(totals.credit, currency, locale)}</Muted>
    </View>
  );
}

function ProposalCard({ p, currency, onDone }: { p: ProposalRecord; currency: string; onDone: (msg: string) => void }) {
  const { api, dossier } = useSession();
  const { t, locale } = useI18n();
  const [mode, setMode] = useState<"view" | "correct" | "reject">("view");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  if (!dossier) return null;
  const actions = availableActions(p);
  const decide = canDecide(dossier.role);
  const match = p.proposal.match;

  const run = async (fn: () => Promise<unknown>, message: (r: unknown) => string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      setMode("view");
      onDone(message(r));
    } catch (e) {
      setError(describeError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const entryMessage = (key: string) => (r: unknown) => {
    const entry = (r as DecisionResult).entry;
    return entry ? t(key, { journal: entry.journalCode, number: entry.number ?? "" }) : t("documents.review.matched");
  };

  return (
    <Card>
      <View style={[styles.row, { flexWrap: "wrap" }]}>
        <Badge text={t(`documents.pstatus.${p.status}`)} tone={p.status === "PENDING" ? "warn" : p.status === "REJECTED" ? "danger" : "ok"} />
        <Badge text={t(`documents.route.${p.route}`)} tone={p.route === "ONE_TAP_VALIDATION" ? "ok" : p.route === "REVIEW_QUEUE" ? "warn" : "danger"} />
        <Badge text={`${t("documents.proposal.confidence")} ${Math.round(p.confidence * 100)} %`} />
      </View>
      <Text style={{ color: colors.text, fontWeight: "600" }}>{p.proposal.journal_code} · {p.proposal.date} · {p.proposal.label}</Text>
      {match ? (
        <View style={{ gap: 4 }}>
          <Text style={styles.label}>{t("documents.matching.statementLine")}</Text>
          <Muted>{match.statement_line.date} · {match.statement_line.label} · {formatAmount(match.signed_amount, currency, locale)}</Muted>
          <Text style={styles.label}>{t("documents.matching.entry")}</Text>
          <Muted>{match.journal_code} {match.entry_number ?? ""} · {match.entry_date} · {match.entry_label}</Muted>
        </View>
      ) : null}
      {mode !== "correct" && displayedLines(p).length > 0 ? <Lines lines={displayedLines(p)} currency={currency} /> : null}
      {p.proposal.rationale ? <Muted>{t("documents.proposal.rationale")} : {p.proposal.rationale}</Muted> : null}
      {p.guardIssues.length > 0
        ? p.guardIssues.map((g) => <NoticeBox key={g.code} notice={{ kind: "unavailable", message: g.message }} />)
        : <Muted>{t("documents.proposal.noIssues")}</Muted>}
      {error ? <NoticeView notice={error} /> : null}

      {p.status === "PENDING" && !decide ? <Muted>{t("documents.review.readOnly")}</Muted> : null}
      {p.status === "PENDING" && decide && mode === "view" ? (
        <View style={{ gap: 8 }}>
          <Muted>{t("documents.proposal.humanOnly")}</Muted>
          {actions.validate ? <Button label={t("documents.review.validate")} busy={busy} onPress={() => { void run(() => validateProposal(api, dossier.id, p.id), entryMessage("documents.review.validated")); }} /> : null}
          {actions.correct ? <Button variant="secondary" label={t("documents.review.correct")} disabled={busy} onPress={() => setMode("correct")} /> : null}
          {actions.reject ? <Button variant="secondary" label={t("documents.review.reject")} disabled={busy} onPress={() => setMode("reject")} /> : null}
        </View>
      ) : null}
      {mode === "correct" ? (
        <CorrectionEditor initial={toEditableLines(displayedLines(p))} currency={currency} busy={busy} onCancel={() => setMode("view")}
          onSubmit={(lines) => { void run(() => correctProposal(api, dossier.id, p.id, lines), entryMessage("documents.review.corrected")); }} />
      ) : null}
      {mode === "reject" ? (
        <View style={{ gap: 8 }}>
          <Field label={t("documents.review.rejectReason")} value={reason} onChangeText={setReason} />
          <Button variant="danger" label={t("documents.review.reject")} busy={busy} onPress={() => Alert.alert(t("documents.review.reject"), t("documents.review.rejectConfirm"), [
            { text: t("common.cancel"), style: "cancel" },
            { text: t("documents.review.reject"), style: "destructive", onPress: () => { void run(() => rejectProposal(api, dossier.id, p.id, reason.trim() || undefined), () => t("documents.review.rejected")); } },
          ])} />
          <Button variant="secondary" label={t("common.cancel")} onPress={() => setMode("view")} />
        </View>
      ) : null}
    </Card>
  );
}

export default function DocumentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, dossier } = useSession();
  const { items: outboxItems } = useOutbox();
  const { t, locale } = useI18n();
  const [doc, setDoc] = useState<DocumentRecord | null>(null);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reading, setReading] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const tenantId = dossier?.id ?? null;
  const fromDevice = outboxItems.find((i) => i.tenantId === tenantId && i.documentId === id);

  const load = useCallback(async () => {
    if (!tenantId || !id) return;
    try {
      const [d, ps] = await Promise.all([getDocument(api, tenantId, id), proposalsForDocument(api, tenantId, id)]);
      setDoc(d);
      setProposals(ps);
      setNotice(null);
    } catch (e) {
      setNotice(describeError(e, t));
    }
  }, [api, tenantId, id, t]);

  useEffect(() => { void load(); }, [load]);

  const view = doc ? pipelineState(doc, proposals, {
    manualCapture: fromDevice?.manualCapture === true,
    clientStartsReading: fromDevice ? !fromDevice.manualCapture && !fromDevice.serverJobQueued : false,
  }) : null;
  const settled = view ? isSettled(view) : true;
  useEffect(() => {
    if (settled) return;
    const timer = setInterval(() => { void load(); }, 5_000);
    return () => clearInterval(timer);
  }, [settled, load]);

  if (!dossier) return null;
  if (!doc || !view) return <SafeAreaView style={styles.safe}>{notice ? <View style={styles.content}><NoticeView notice={notice} /></View> : <Loading label={t("common.loading")} />}</SafeAreaView>;

  const x = doc.extracted;
  const currency = x?.currency ?? "XOF";
  const party = x?.document_type === "SALES_INVOICE" ? x.customer_name : x?.supplier_name;
  const manual = uploadPlanNotice({ capture: view.state === "MANUAL" ? "MANUAL" : undefined }, t);
  const mayRead = canCapture(dossier.role) && (view.state === "TO_READ" || (view.state === "EXTRACTING" && !fromDevice?.serverJobQueued && (doc.status === "UPLOADED" || doc.status === "EXTRACTED")));

  const read = async () => {
    setReading(true);
    setNotice(null);
    try {
      await startReading(api, dossier.id, doc);
    } catch (e) {
      setNotice(describeError(e, t));
    } finally {
      setReading(false);
      await load();
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["bottom", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={false} onRefresh={() => { void load(); }} />}>
        <Card>
          <View style={[styles.row, { justifyContent: "space-between" }]}>
            <Text style={{ flex: 1, color: colors.text, fontWeight: "700", fontSize: 16 }} numberOfLines={2}>{doc.filename ?? doc.id}</Text>
            <Badge tone={PIPELINE_TONE[view.state]} text={t(`pipeline.${view.state}`)} />
          </View>
          <Muted>{t(`documents.status.${doc.status}`)} · {new Date(doc.createdAt).toLocaleString(locale === "fr" ? "fr-FR" : "en-GB")}</Muted>
          {party ? <Muted>{t(x?.document_type === "SALES_INVOICE" ? "documents.extraction.customer" : "documents.extraction.supplier")} : {party}</Muted> : null}
          {x?.reference ? <Muted>{t("common.reference")} : {x.reference}</Muted> : null}
          {x?.date ? <Muted>{t("common.date")} : {x.date}</Muted> : null}
          {x?.amount_incl_tax ? <Muted>{t("documents.extraction.ttc")} : {formatAmount(x.amount_incl_tax, currency, locale)}</Muted> : null}
        </Card>

        {flash ? <Banner tone="ok" text={flash} /> : null}
        {notice ? <NoticeView notice={notice} /> : null}
        {manual ? <NoticeView notice={manual} /> : null}
        {view.state === "EXTRACTION_FAILED" ? (
          <NoticeBox notice={{ kind: "error", message: view.reason ?? t("documents.extraction.failed") }} title={t("documents.extraction.failed")}>
            <Text style={{ color: colors.danger }}>{t("documents.extraction.failedHint")}</Text>
          </NoticeBox>
        ) : null}
        {view.state === "EXTRACTING" && !mayRead ? <Banner tone="info" text={t("documents.extracting")} /> : null}
        {mayRead ? <Button label={t("documents.extract")} busy={reading} onPress={() => { void read(); }} /> : null}
        {x?.matching ? <Muted>{t("documents.matching.summary", { proposed: x.matching.proposed, lines: x.matching.lines, unmatched: x.matching.unmatched })}</Muted> : null}
        {view.state === "NOTHING_TO_MATCH" && view.reason ? <Muted>{view.reason}</Muted> : null}

        {proposals.length === 0 && settled && view.state !== "MANUAL" && view.state !== "EXTRACTION_FAILED" ? <Muted>{t("documents.noProposal")}</Muted> : null}
        {proposals.map((p) => <ProposalCard key={p.id} p={p} currency={currency} onDone={(m) => { setFlash(m); void load(); }} />)}
      </ScrollView>
    </SafeAreaView>
  );
}
