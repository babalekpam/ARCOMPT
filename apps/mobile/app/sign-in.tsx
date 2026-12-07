// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Connexion : e-mail et mot de passe sur l'instance Clerk du web, avec code
 * e-mail (appareil non reconnu) et second facteur (application
 * d'authentification ou code de secours). Les autres étapes renvoient au web.
 */
import { useSignIn } from "@clerk/expo";
import { Redirect, useRouter } from "expo-router";
import { useState } from "react";
import { UUID_RE } from "../src/core/session";
import { DEV_AUTH } from "../src/native/config";
import { useAuthBridge } from "../src/state/auth";
import { useI18n } from "../src/state/i18n";
import { BrandHeader, Button, Field, GradientScreen, Muted, NoticeBox, Title } from "../src/ui/kit";

type ClerkErr = { message?: string; longMessage?: string } | null | undefined;
const errText = (e: ClerkErr) => e?.longMessage || e?.message || "";

function ClerkSignIn() {
  const { signIn, fetchStatus } = useSignIn();
  const router = useRouter();
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = fetchStatus === "fetching";
  const step = signIn.status;

  const finish = async () => {
    const { error: e } = await signIn.finalize({ navigate: () => { router.replace("/"); } });
    if (e) setError(t("login.error", { message: errText(e) }));
  };
  const after = async (e: ClerkErr) => {
    if (e) return setError(t("login.error", { message: errText(e) }));
    setError(null);
    setCode("");
    if (signIn.status === "complete") await finish();
    else if (signIn.status === "needs_client_trust") await signIn.mfa.sendEmailCode();
  };

  if (step === "needs_client_trust" || step === "needs_second_factor") {
    const emailCode = step === "needs_client_trust";
    return (
      <GradientScreen>
        <BrandHeader />
        <Title>{emailCode ? t("login.code") : t("login.secondFactor")}</Title>
        <Muted>{emailCode ? t("login.codeHint") : t("login.secondFactorHint")}</Muted>
        {error ? <NoticeBox notice={{ kind: "error", message: error }} /> : null}
        <Field label={backup ? t("login.backupCode") : t("login.code")} value={code} onChangeText={setCode} autoCapitalize="none" autoComplete="one-time-code" keyboardType={backup ? "default" : "number-pad"} />
        <Button label={t("login.verify")} busy={busy} disabled={!code.trim()} onPress={async () => {
          const r = emailCode ? await signIn.mfa.verifyEmailCode({ code: code.trim() })
            : backup ? await signIn.mfa.verifyBackupCode({ code: code.trim() })
            : await signIn.mfa.verifyTOTP({ code: code.trim() });
          await after(r.error);
        }} />
        {emailCode
          ? <Button variant="secondary" label={t("login.newCode")} onPress={() => { void signIn.mfa.sendEmailCode(); }} />
          : <Button variant="secondary" label={backup ? t("login.secondFactor") : t("login.backupCode")} onPress={() => setBackup((b) => !b)} />}
        <Button variant="secondary" label={t("login.restart")} onPress={() => { void signIn.reset(); setError(null); }} />
      </GradientScreen>
    );
  }

  if (step !== "needs_identifier" && step !== "needs_first_factor" && step !== "complete") {
    return (
      <GradientScreen>
        <BrandHeader />
        <NoticeBox notice={{ kind: "denied", message: t("login.unsupported") }} />
        <Button variant="secondary" label={t("login.restart")} onPress={() => { void signIn.reset(); }} />
      </GradientScreen>
    );
  }

  return (
    <GradientScreen>
        <BrandHeader subtitle={t("login.subtitle")} />
      {error ? <NoticeBox notice={{ kind: "error", message: error }} /> : null}
      <Field label={t("login.email")} value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
      <Field label={t("login.password")} value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" />
      <Button label={t("login.submit")} busy={busy} disabled={!email.trim() || !password} onPress={async () => {
        const r = await signIn.password({ emailAddress: email.trim(), password });
        await after(r.error);
      }} />
    </GradientScreen>
  );
}

function DevSignIn() {
  const bridge = useAuthBridge();
  const router = useRouter();
  const { t } = useI18n();
  const [userId, setUserId] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [roles, setRoles] = useState("OWNER");
  return (
    <GradientScreen>
        <BrandHeader />
      <Title>{t("login.devTitle")}</Title>
      <Muted>{t("login.devHint")}</Muted>
      <Field label={t("login.userId")} value={userId} onChangeText={setUserId} autoCapitalize="none" />
      <Field label={t("login.tenantId")} value={tenantId} onChangeText={setTenantId} autoCapitalize="none" />
      <Field label={t("login.organizationId")} value={organizationId} onChangeText={setOrganizationId} autoCapitalize="none" />
      <Field label={t("login.roles")} value={roles} onChangeText={setRoles} autoCapitalize="characters" />
      <Button label={t("login.submit")} disabled={!userId.trim() || !UUID_RE.test(tenantId.trim())} onPress={async () => {
        await bridge.devSignIn?.({ userId: userId.trim(), tenantId: tenantId.trim(), organizationId: organizationId.trim() || null, roles: roles.trim() || null });
        router.replace("/");
      }} />
    </GradientScreen>
  );
}

export default function SignInScreen() {
  const bridge = useAuthBridge();
  if (bridge.ready && bridge.signedIn) return <Redirect href="/" />;
  return DEV_AUTH ? <DevSignIn /> : <ClerkSignIn />;
}
