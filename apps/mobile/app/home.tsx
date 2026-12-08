// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/** Accueil : capture, captures en attente sur l'appareil, pièces récentes et leur état. */
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { canCapture } from "../src/core/documents";
import { uploadPlanNotice, type Notice } from "../src/core/errors";
import { formatAmount } from "../src/core/money";
import type { OutboxItem } from "../src/core/outbox";
import { dossierLabel } from "../src/core/session";
import { pickFile, pickPhoto } from "../src/native/capture-native";
import { useDocuments } from "../src/state/documents";
import { useI18n } from "../src/state/i18n";
import { useEnqueue, useOutbox } from "../src/state/outbox";
import { useSession } from "../src/state/session";
import { Badge, Banner, Button, Card, colors, Muted, styles } from "../src/ui/kit";
import { captureNotice, outboxReason, PIPELINE_TONE } from "../src/ui/labels";
import { NoticeView } from "../src/ui/plan";

function OutboxRow({ item }: { item: OutboxItem }) {
  const { outbox } = useOutbox();
  const { t } = useI18n();
  const router = useRouter();
  const reason = outboxReason(item, t);
  const plan = uploadPlanNotice({ capture: item.manualCapture ? "MANUAL" : undefined }, t);
  const tone = item.state === "FAILED" ? "danger" : item.state === "UPLOADED" ? "ok" : item.state === "RETRY_WAIT" ? "warn" : "neutral";
  return (
    <Card>
      <Pressable disabled={!item.documentId} onPress={() => item.documentId && router.push(`/documents/${item.documentId}`)}>
        <View style={[styles.row, { justifyContent: "space-between" }]}>
          <Text style={{ flex: 1, color: colors.text, fontWeight: "600" }} numberOfLines={1}>{item.filename}</Text>
          <Badge tone={tone} text={t(`outbox.${item.state}`)} />
        </View>
        <Muted>{t("outbox.pages", { n: item.pageCount })}{item.duplicate ? ` · ${t("outbox.duplicate")}` : ""}</Muted>
        {reason && item.state !== "UPLOADED" ? <Muted>{reason}</Muted> : null}
      </Pressable>
      {plan ? <NoticeView notice={plan} /> : null}
      {item.state === "FAILED" || item.state === "RETRY_WAIT" ? (
        <View style={[styles.row, { flexWrap: "wrap" }]}>
          <View style={{ flex: 1 }}><Button variant="secondary" label={t("common.retry")} onPress={() => { void outbox.retry(item.tenantId, item.key); }} /></View>
          {item.state === "FAILED" ? (
            <View style={{ flex: 1 }}>
              <Button variant="secondary" label={t("common.delete")} onPress={() => Alert.alert(t("common.delete"), t("outbox.discardConfirm"), [
                { text: t("common.cancel"), style: "cancel" },
                { text: t("common.delete"), style: "destructive", onPress: () => { void outbox.discard(item.tenantId, item.key); } },
              ])} />
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

export default function HomeScreen() {
  const { dossier, dossiers, signOut, refresh } = useSession();
  const { items: outboxItems } = useOutbox();
  const enqueue = useEnqueue();
  const docs = useDocuments();
  const router = useRouter();
  const { t, locale } = useI18n();
  const params = useLocalSearchParams<{ flash?: string }>();
  const [flash, setFlash] = useState<{ tone: "ok" | "info"; text: string } | null>(() =>
    params.flash === "queued" ? { tone: "ok", text: t("capture.queued") } : params.flash === "dup" ? { tone: "info", text: t("capture.alreadyQueued") } : null);
  const [error, setError] = useState<Notice | null>(null);

  if (!dossier) return null;
  const pending = outboxItems.filter((i) => i.tenantId === dossier.id && i.state !== "UPLOADED");
  const mayCapture = canCapture(dossier.role);

  const pick = (kind: "photo" | "file") => async () => {
    setError(null);
    try {
      const capture = kind === "photo" ? await pickPhoto(new Date()) : await pickFile(new Date());
      if (!capture) return;
      const { deduped } = await enqueue(capture);
      setFlash({ tone: deduped ? "info" : "ok", text: deduped ? t("capture.alreadyQueued") : t("capture.queued") });
    } catch (e) {
      setError(captureNotice(e, t));
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["bottom", "left", "right"]}>
      <Stack.Screen options={{ headerRight: () => <Pressable onPress={() => { void signOut().then(() => router.replace("/sign-in")); }}><Text style={{ color: colors.onDark }}>{t("login.signOut")}</Text></Pressable> }} />
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={false} onRefresh={() => { void docs.reload(); }} />}>
        <View style={[styles.row, { justifyContent: "space-between" }]}>
          <Text style={{ flex: 1, color: colors.brand, fontWeight: "700", fontSize: 16 }} numberOfLines={1}>{t("home.dossier", { name: dossierLabel(dossier) })}</Text>
          {dossiers.length > 1 ? <Pressable onPress={() => router.push("/dossiers")}><Text style={{ color: colors.accent, fontWeight: "600" }}>{t("company.switch")}</Text></Pressable> : null}
        </View>

        {mayCapture ? (
          <>
            <Button label={t("home.capture")} onPress={() => router.push("/capture")} />
            <Button variant="secondary" label={t("home.pick")} onPress={() => Alert.alert(t("home.pick"), undefined, [
              { text: t("home.pickPhoto"), onPress: () => { void pick("photo")(); } },
              { text: t("home.pickFile"), onPress: () => { void pick("file")(); } },
              { text: t("common.cancel"), style: "cancel" },
            ])} />
          </>
        ) : <Muted>{t("home.noCapture")}</Muted>}
        {flash ? <Banner tone={flash.tone} text={flash.text} /> : null}
        {error ? <NoticeView notice={error} /> : null}

        {pending.length > 0 ? (
          <>
            <Text style={styles.label}>{t("home.outbox")}</Text>
            {pending.map((i) => <OutboxRow key={i.key} item={i} />)}
          </>
        ) : null}

        <Text style={styles.label}>{t("home.documents")}</Text>
        {docs.notice ? (
          <NoticeView notice={docs.notice} />
        ) : null}
        {docs.notice && (docs.notice.kind === "mfa" || docs.notice.kind === "session") ? (
          <Button variant="secondary" label={t("common.continue")} onPress={() => { void refresh().then(() => router.replace("/")); }} />
        ) : null}
        {!docs.loading && docs.items.length === 0 && !docs.notice ? (
          <Card><Text style={{ fontWeight: "600", color: colors.text }}>{t("home.empty")}</Text><Muted>{t("home.emptyHint")}</Muted></Card>
        ) : null}
        {docs.items.map(({ document: d, view, proposals }) => {
          const ttc = d.extracted?.amount_incl_tax ?? null;
          const party = d.extracted?.supplier_name ?? d.extracted?.customer_name ?? null;
          return (
            <Pressable key={d.id} accessibilityRole="button" onPress={() => router.push(`/documents/${d.id}`)}>
              <Card>
                <View style={[styles.row, { justifyContent: "space-between" }]}>
                  <Text style={{ flex: 1, color: colors.text, fontWeight: "600" }} numberOfLines={1}>{party ?? d.filename ?? d.id.slice(0, 8)}</Text>
                  <Badge tone={PIPELINE_TONE[view.state]} text={t(`pipeline.${view.state}`)} />
                </View>
                <Muted>{new Date(d.createdAt).toLocaleDateString(locale === "fr" ? "fr-FR" : "en-GB")}{ttc ? ` · ${formatAmount(ttc, d.extracted?.currency ?? "XOF", locale)}` : ""}{proposals.length > 1 ? ` · ${proposals.length}` : ""}</Muted>
                {view.reason ? <Muted>{view.reason}</Muted> : null}
              </Card>
            </Pressable>
          );
        })}
        <Muted>{t("home.listHint")}</Muted>
      </ScrollView>
    </SafeAreaView>
  );
}
