import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";
import { config } from "@/lib/config";
import { getT } from "@/lib/i18n-server";
import { LocaleSwitcher } from "@/components/shell/LocaleSwitcher";
import { DevLoginForm } from "@/components/login/DevLoginForm";
import { ClerkSignIn } from "@/components/login/ClerkSignIn";
import { Card } from "@/components/ui/Card";
import { BrandLockup } from "@/components/brand/BrandMark";

export const metadata: Metadata = { title: "Connexion" };

// The optional catch-all preserves Clerk's internal paths such as
// /login/sso-callback and /login/factor-one.
export default async function LoginPage() {
  const existing = await getAuthContext();
  if (existing) redirect(existing.mode === "clerk" ? "/api/session/landing" : "/dashboard");
  const { t } = await getT();
  const mode = config.authMode();
  return (
    <main
      className="flex min-h-screen w-full flex-col items-center justify-center px-4 py-10"
      style={{ background: "linear-gradient(180deg, #04595A 0%, #043C3C 55%, #031616 100%)" }}
    >
      <div className="mb-6 flex w-full max-w-md items-center justify-between">
        <BrandLockup name={t("app.name")} size="lg" className="text-white" />
        <LocaleSwitcher compact />
      </div>
      {mode === "clerk" ? (
        <div className="flex w-full max-w-md justify-center">
          <ClerkSignIn loadingLabel={t("login.loading")} />
        </div>
      ) : null}
      {mode === "dev" ? (
        <Card className="w-full max-w-md">
          <h1 className="text-lg font-semibold">{t("login.title")}</h1>
          <p className="mt-1 text-sm text-slate-500">{t("login.subtitle")}</p>
          <h2 className="mt-4 text-base font-semibold">{t("login.devTitle")}</h2>
          <p className="mt-1 text-xs text-slate-500">{t("login.devHint")}</p>
          <DevLoginForm />
        </Card>
      ) : null}
      <p className="mt-6 text-center text-xs text-white/60">{t("app.tagline")}</p>
    </main>
  );
}
