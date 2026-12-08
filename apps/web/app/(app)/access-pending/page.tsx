import Link from "next/link";
import { cookies } from "next/headers";
import { requireAuthContext } from "@/lib/auth";
import { apiFetch } from "@/lib/api";
import { COOKIES } from "@/lib/config";
import { accessPendingVariant, type AccessPendingAdminState } from "@/lib/access-pending";
import { ADMIN_MFA_CONTINUATION } from "@/lib/admin-mode-ui";
import { Card } from "@/components/ui/Card";
import { RetrySignIn } from "@/components/login/RetrySignIn";
import { AdminModeSwitch } from "@/components/shell/AdminModeSwitch";

const COPY = {
  "admin-expired": [
    "Mode super-admin expiré ou révoqué",
    "Votre session d'administration a pris fin. Votre compte et vos données ne sont pas affectés. Revenez à votre compte pour continuer votre travail, ou réactivez le mode super-admin si vous êtes autorisé.",
  ],
  unavailable: [
    "Vérification du compte indisponible",
    "Nous n'avons pas pu vérifier votre compte pour le moment. Réessayez dans quelques instants.",
  ],
  session: [
    "Session expirée",
    "Votre connexion n'a pas pu être vérifiée. Déconnectez-vous, puis reconnectez-vous.",
  ],
  mfa: [
    "Double authentification requise",
    "Configurez ou vérifiez votre authentificateur dans ARCOMPT. Aucun abonnement MFA payant Clerk n’est nécessaire.",
  ],
  suspended: [
    "Compte suspendu",
    "Contactez l'administrateur de votre organisation pour rétablir l'accès.",
  ],
  denied: [
    "Accès refusé",
    "Votre compte n'a pas pu être autorisé pour cet espace. Contactez l'administrateur de votre organisation.",
  ],
  "no-access": [
    "Aucun accès entreprise pour le moment",
    "Votre connexion est active, mais elle n'est rattachée à aucune entreprise dans ARCOMPT. Demandez un accès à l'administrateur de votre entreprise.",
  ],
} as const;

async function adminState(): Promise<AccessPendingAdminState | null> {
  try {
    const status = await apiFetch<{ active: boolean }>("/security/admin-mode/status", {
      headers: { "X-Tenant-Id": "" },
    });
    const store = await cookies();
    return { active: status.active === true, canReturn: !!store.get(COOKIES.customerTenant)?.value };
  } catch {
    return null;
  }
}

export default async function AccessPendingPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  await requireAuthContext();
  const reason = (await searchParams).reason;
  const variant = accessPendingVariant(reason, await adminState());
  const [title, body] = COPY[variant];
  return (
    <main className="mx-auto max-w-xl px-4 py-16">
      <Card>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{body}</p>
        {variant === "admin-expired" ? (
          <div className="mt-6 space-y-4">
            <AdminModeSwitch prominent />
            <Link
              href={ADMIN_MFA_CONTINUATION}
              className="inline-block text-sm font-medium text-teal-700 underline dark:text-teal-300"
            >
              Réactiver le mode super-admin
            </Link>
          </div>
        ) : null}
        {variant === "session" ? <RetrySignIn /> : null}
        {(variant === "mfa" || reason === undefined) && variant !== "admin-expired" ? (
          <Link href="/account/security" className="mt-5 block text-sm font-medium text-teal-700 underline dark:text-teal-300">
            Configurer ou vérifier la double authentification ARCOMPT
          </Link>
        ) : null}
        {variant === "unavailable" ? (
          <Link href="/api/session/landing" className="mt-5 inline-block text-sm font-medium text-teal-700 underline dark:text-teal-300">
            Réessayer
          </Link>
        ) : null}
        {variant !== "admin-expired" ? (
          <Link href="/" className="mt-5 inline-block text-sm font-medium text-teal-700 underline dark:text-teal-300">
            Retour à l'accueil
          </Link>
        ) : null}
      </Card>
    </main>
  );
}
