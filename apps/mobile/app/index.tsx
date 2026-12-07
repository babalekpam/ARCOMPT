// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Aiguillage après connexion, comme le web : suspendu, double authentification
 * exigée, sans dossier ou à choisir. Le message affiché est celui du serveur.
 */
import { Redirect } from "expo-router";
import { useAuthBridge } from "../src/state/auth";
import { useI18n } from "../src/state/i18n";
import { useSession } from "../src/state/session";
import { Button, Loading, NoticeBox, Screen, Title } from "../src/ui/kit";

export default function Gate() {
  const bridge = useAuthBridge();
  const { status, refresh, signOut } = useSession();
  const { t } = useI18n();

  if (bridge.ready && !bridge.signedIn) return <Redirect href="/sign-in" />;
  // Juste après la connexion, la session se recharge : on attend au lieu de renvoyer vers l'écran de connexion.
  if (!bridge.ready || status.kind === "loading" || status.kind === "signed-out") return <Screen><Loading label={t("common.loading")} /></Screen>;
  if (status.kind === "selected") return <Redirect href="/home" />;
  if (status.kind === "pick") return <Redirect href="/dossiers" />;
  if (status.kind === "blocked" && status.notice.kind === "mfa") return <Redirect href="/mfa" />;

  const notice = status.kind === "blocked"
    ? status.notice
    : { kind: "denied" as const, message: status.canBootstrap ? t("access.bootstrapOnWeb") : t("access.noDossier") };
  return (
    <Screen>
      <Title>{t("app.name")}</Title>
      <NoticeBox notice={notice} />
      <Button label={t("common.retry")} onPress={() => { void refresh(); }} />
      <Button variant="secondary" label={t("login.signOut")} onPress={() => { void signOut(); }} />
    </Screen>
  );
}
