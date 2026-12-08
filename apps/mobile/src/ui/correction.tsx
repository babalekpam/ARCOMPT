// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/** Éditeur de correction : mêmes champs et mêmes contrôles que le web (compte imputable, un seul montant par ligne, équilibre). */
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { searchAccounts } from "../core/documents";
import { formatAmount, normalizeInput } from "../core/money";
import { buildCorrection, proposalTotals, type CorrectionError, type EditableLine } from "../core/review";
import type { Account, ProposalLine } from "../core/types";
import { useI18n } from "../state/i18n";
import { useSession } from "../state/session";
import { Badge, Button, Card, colors, Field, Muted, NoticeBox, styles } from "./kit";

const ERROR_KEY: Record<CorrectionError, string> = {
  MIN_LINES: "documents.review.min2",
  ACCOUNT: "documents.review.errorLines",
  AMOUNT: "documents.review.errorLines",
  UNBALANCED: "documents.review.unbalanced",
};

let seq = 0;

function AccountSearch({ onPick }: { onPick: (a: Account) => void }) {
  const { api, dossier } = useSession();
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Account[]>([]);
  useEffect(() => {
    if (!dossier || q.trim().length < 2) { setFound([]); return; }
    let live = true;
    const timer = setTimeout(() => {
      searchAccounts(api, dossier.id, q.trim()).then((r) => { if (live) setFound(r.slice(0, 8)); }).catch(() => { if (live) setFound([]); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q, api, dossier]);
  return (
    <View style={{ gap: 4 }}>
      <Field label={t("documents.searchAccount")} value={q} onChangeText={setQ} autoCapitalize="none" />
      {found.map((a) => (
        <Pressable key={a.number} onPress={() => { onPick(a); setQ(""); }} style={{ paddingVertical: 6 }}>
          <Text style={{ color: colors.accent }}>{a.number} · {a.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function CorrectionEditor({ initial, currency, busy, onCancel, onSubmit }: {
  initial: EditableLine[];
  currency: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (lines: ProposalLine[]) => void;
}) {
  const { t, locale } = useI18n();
  const [lines, setLines] = useState<EditableLine[]>(initial);
  const [searching, setSearching] = useState<string | null>(null);
  const [error, setError] = useState<CorrectionError | null>(null);
  // Saisie en cours : un montant pas encore valide est ignoré dans les totaux au lieu de lever une erreur.
  const totals = proposalTotals(lines.map((l) => ({ debit: normalizeInput(l.debit) ?? undefined, credit: normalizeInput(l.credit) ?? undefined })));
  const set = (key: string, patch: Partial<EditableLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <View style={{ gap: 10 }}>
      {lines.map((l, i) => (
        <Card key={l.key}>
          <Text style={styles.label}>{i + 1}</Text>
          <Field label={t("documents.proposal.account")} value={l.account_number} onChangeText={(v) => set(l.key, { account_number: v.trim() })} keyboardType="number-pad" onFocus={() => setSearching(l.key)} />
          {searching === l.key ? <AccountSearch onPick={(a) => { set(l.key, { account_number: a.number, label: l.label || a.label }); setSearching(null); }} /> : null}
          <Field label={t("common.label")} value={l.label} onChangeText={(v) => set(l.key, { label: v })} />
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Field label={t("common.debit")} value={l.debit} onChangeText={(v) => set(l.key, { debit: v })} keyboardType="decimal-pad" /></View>
            <View style={{ flex: 1 }}><Field label={t("common.credit")} value={l.credit} onChangeText={(v) => set(l.key, { credit: v })} keyboardType="decimal-pad" /></View>
          </View>
          <Button variant="secondary" label={t("documents.review.removeLine")} onPress={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
        </Card>
      ))}
      <Button variant="secondary" label={t("documents.review.addLine")} onPress={() => setLines((ls) => [...ls, { key: `n${++seq}`, account_number: "", label: "", debit: "", credit: "", vat_code: "" }])} />
      <View style={[styles.row, { justifyContent: "space-between" }]}>
        <Muted>{t("common.debit")} {formatAmount(totals.debit, currency, locale)} · {t("common.credit")} {formatAmount(totals.credit, currency, locale)}</Muted>
        <Badge tone={totals.balanced ? "ok" : "danger"} text={totals.balanced ? t("documents.review.balanced") : t("documents.review.unbalanced")} />
      </View>
      {error ? <NoticeBox notice={{ kind: "invalid", message: t(ERROR_KEY[error]) }} /> : null}
      <Button label={t("documents.review.saveCorrection")} busy={busy} onPress={() => {
        const r = buildCorrection(lines);
        if (!r.ok) return setError(r.error);
        setError(null);
        onSubmit(r.lines);
      }} />
      <Button variant="secondary" label={t("documents.review.cancelEdit")} onPress={onCancel} />
    </View>
  );
}
