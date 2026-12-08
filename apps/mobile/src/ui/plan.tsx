// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/** Message de montée en gamme (PLAN_UPGRADE_REQUIRED) : texte simple, lien vers les offres du web, jamais un écran d'erreur. */
import * as WebBrowser from "expo-web-browser";
import type { Notice } from "../core/errors";
import { WEB_URL } from "../native/config";
import { useI18n } from "../state/i18n";
import { Button, NoticeBox } from "./kit";

export function UpgradeNotice({ notice }: { notice: Notice }) {
  const { t } = useI18n();
  return (
    <NoticeBox notice={notice} title={t("plan.title")}>
      <Button variant="secondary" label={t("plan.seeOffers")} onPress={() => { void WebBrowser.openBrowserAsync(`${WEB_URL}/settings/offers`); }} />
    </NoticeBox>
  );
}

/** Affiche un avis : montée en gamme avec son lien, sinon le message du serveur. */
export function NoticeView({ notice }: { notice: Notice }) {
  return notice.kind === "upgrade" ? <UpgradeNotice notice={notice} /> : <NoticeBox notice={notice} />;
}
