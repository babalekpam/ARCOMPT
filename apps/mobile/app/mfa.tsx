// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/** Double authentification exigée par l'organisation (MFA_REQUIRED) : code de l'application ou code de secours. L'activation reste sur le web. */
import { useRouter } from "expo-router";
import { useState } from "react";
import type { Notice } from "../src/core/errors";
import { useI18n } from "../src/state/i18n";
import { useSession } from "../src/state/session";
import { BrandHeader, Button, Field, GradientScreen, Muted, NoticeBox, Title } from "../src/ui/kit";

export default function MfaScreen() {
  const { status, verifyMfa, signOut } = useSession();
  const router = useRouter();
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  const reason = status.kind === "blocked" && status.notice.kind === "mfa" ? status.notice.message : t("mfa.required");
  return (
    <GradientScreen>
      <BrandHeader />
      <Title>{t("mfa.title")}</Title>
      <NoticeBox notice={{ kind: "mfa", message: reason }} />
      <Muted>{t("mfa.hint")}</Muted>
      {error ? <NoticeBox notice={error} /> : null}
      <Field label={t("mfa.code")} value={code} onChangeText={setCode} autoCapitalize="none" autoComplete="one-time-code" />
      <Button label={t("mfa.submit")} busy={busy} disabled={!code.trim()} onPress={async () => {
        setBusy(true);
        const n = await verifyMfa(code);
        setBusy(false);
        setError(n);
        if (!n) router.replace("/");
      }} />
      <Muted>{t("mfa.enrollOnWeb")}</Muted>
      <Button variant="secondary" label={t("login.signOut")} onPress={() => { void signOut().then(() => router.replace("/sign-in")); }} />
    </GradientScreen>
  );
}
