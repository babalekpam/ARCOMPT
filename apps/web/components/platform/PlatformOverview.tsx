"use client";

import { useMemo, useState } from "react";
import type { PlatformOverview as Overview } from "@/lib/platform-overview";
import { filterPlatformOrganizations } from "@/lib/platform-overview";
import { PlatformCompanyList } from "@/components/platform/PlatformCompanyList";
import { PlanChanger } from "@/components/platform/PlanChanger";
import { Input } from "@/components/ui/Field";
import "./platform.css";

const number = (value: number) => value.toLocaleString("fr-FR");
const kinds: Record<string, string> = { COMPANY: "Entreprise", FIRM: "Cabinet", GROUP: "Groupe" };

export function PlatformOverview({ overview }: { overview: Overview }) {
  const [query, setQuery] = useState("");
  const organizations = useMemo(() => filterPlatformOrganizations(overview.organizations, query), [overview.organizations, query]);
  const stats = [
    { label: "Organisations clientes", value: overview.totals.organizations, alert: false },
    { label: "Dossiers comptables", value: overview.totals.companies, alert: false },
    { label: "Utilisateurs", value: overview.totals.users, alert: false },
    { label: "Utilisateurs actifs", value: overview.totals.activeUsers, alert: false },
    { label: "Utilisateurs suspendus", value: overview.totals.suspendedUsers, alert: overview.totals.suspendedUsers > 0 },
  ] as const;
  const activeShare = overview.totals.users > 0 ? Math.round((overview.totals.activeUsers / overview.totals.users) * 100) : 0;
  return (
    <div className="platform-overview space-y-6">
      <section aria-label="Statistiques opérationnelles">
        <div className="platform-band">
          <dl className="platform-stats">
            {stats.map((stat) => (
              <div key={stat.label} className={`platform-stat rounded-xl${stat.alert ? " platform-stat--alert" : ""}`}>
                <dt className="text-sm">{stat.label}</dt>
                <dd className="mt-2 text-3xl font-semibold tabular-nums tracking-tight">{number(stat.value)}</dd>
              </div>
            ))}
          </dl>
          <p className="platform-band-note">
            {number(overview.totals.activeUsers)} utilisateur(s) actif(s) sur {number(overview.totals.users)} · {number(activeShare)} %
          </p>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          Données opérationnelles actuelles, hors organisation interne. « Actif » signifie non suspendu, pas connecté.
          Aucun montant comptable ni revenu n’est agrégé entre dossiers.
        </p>
      </section>
      <section id="organizations" className="platform-directory" aria-labelledby="platform-directory">
        <div className="mb-4">
          <h2 id="platform-directory" className="flex flex-wrap items-center gap-3 text-xl font-semibold">
            Organisations et dossiers
            <span className="platform-count">{number(overview.totals.organizations)}</span>
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">Toutes les organisations clientes, y compris celles sans dossier.</p>
        </div>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Organisation, dossier, pays ou identifiant…" aria-label="Rechercher une organisation ou un dossier" />
        <p role="status" className="mt-3 text-xs text-slate-600 dark:text-slate-400">{number(organizations.length)} organisation(s) affichée(s)</p>
        <div className="mt-4 space-y-5">
          {organizations.map((org) => (
            <article key={org.id} className="platform-organization overflow-hidden rounded-xl border">
              <div className="platform-organization-header border-b p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="break-words font-semibold">{org.name}</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-600 dark:text-slate-300">{kinds[org.kind] ?? org.kind}</span>
                    <span className={`platform-plan platform-plan--${org.plan}`}>Offre {org.plan}</span>
                    <span className="platform-count">{number(org.companies.length)} dossier(s)</span>
                  </div>
                </div>
                <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  <span>{number(org.users)} utilisateur(s)</span>
                  <span><i className="platform-dot platform-dot--active" />{number(org.activeUsers)} actif(s)</span>
                  <span><i className={org.suspendedUsers > 0 ? "platform-dot platform-dot--alert" : "platform-dot"} />{number(org.suspendedUsers)} suspendu(s)</span>
                </p>
                <p className="mt-1 break-all font-mono text-[11px] text-slate-500 dark:text-slate-400">ID {org.id}</p>
              </div>
              <div className="p-4">
                {org.companies.length ? <PlatformCompanyList companies={org.companies} compact /> : <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-400">Aucun dossier comptable dans cette organisation.</p>}
              </div>
              <div className="platform-organization-footer border-t px-4 py-3">
                <PlanChanger organizationId={org.id} currentPlan={org.plan} />
              </div>
            </article>
          ))}
          {!organizations.length && <div className="rounded-xl border border-dashed border-slate-300 px-5 py-10 text-center dark:border-slate-700">
            <h3 className="font-semibold">{overview.organizations.length ? "Aucun résultat" : "Aucune organisation cliente"}</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{overview.organizations.length ? "Essayez un autre nom, pays ou identifiant." : "Les organisations apparaîtront ici une fois créées."}</p>
            {query && <button type="button" onClick={() => setQuery("")} className="mt-4 text-sm font-medium text-sky-700 underline dark:text-sky-300">Effacer la recherche</button>}
          </div>}
        </div>
      </section>
    </div>
  );
}
