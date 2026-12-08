// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary

/** Catalogue commercial public (miroir de subscription_plan, migrations 0037 et 0041). */
export interface PlanInfo {
  code: string;
  label: string;
  /** Prix mensuel en FCFA (XOF/XAF, même parité) : par dossier, ou forfait unique si flat. */
  price: number;
  /** true = forfait mensuel unique pour toute l'organisation (Cabinet). */
  flat?: boolean;
  tagline: string;
  features: string[];
  highlighted?: boolean;
  /** Offre gratuite permanente : affichée « 0 FCFA », sans durée. */
  free?: boolean;
  /** Ligne d'information sous les fonctions (ce qui n'est pas inclus). */
  note?: string;
}

export const PLAN_CODES = ["TRIAL", "GRATUIT", "ESSENTIEL", "PRO", "CABINET"] as const;

export const PLANS: PlanInfo[] = [
  {
    code: "TRIAL",
    label: "Essai",
    price: 0,
    tagline: "14 jours pour tout essayer, sans carte bancaire.",
    features: ["Toutes les fonctions de l'offre Pro", "1 dossier comptable", "Jusqu'à 5 utilisateurs", "Sans engagement"],
  },
  {
    code: "GRATUIT",
    label: "Gratuit",
    price: 0,
    free: true,
    tagline: "Le cœur comptable pour tenir sa comptabilité, sans limite de durée.",
    features: ["Saisie, journaux et plan comptable OHADA", "Pièces jointes et catégorisation manuelle", "Balances, grand livre et exports", "1 dossier comptable", "1 utilisateur"],
    note: "Sans limite de durée ; facturation, paie et IA sont dans les offres payantes.",
  },
  {
    code: "ESSENTIEL",
    label: "Essentiel",
    price: 9900,
    tagline: "La comptabilité et la facturation des très petites entreprises.",
    features: ["Comptabilité OHADA complète", "Devis, factures et règlements", "1 utilisateur", "Documents et exports"],
  },
  {
    code: "PRO",
    label: "Pro",
    price: 24900,
    tagline: "Pour les PME qui veulent la paie et l'assistance intelligente.",
    features: ["Tout l'Essentiel", "Paie complète (bulletins, cotisations, impôts)", "Assistant IA et capture de documents", "Jusqu'à 5 utilisateurs"],
    highlighted: true,
  },
  {
    code: "CABINET",
    label: "Cabinet",
    price: 75000,
    flat: true,
    tagline: "Pour les cabinets qui gèrent les dossiers de leurs clients.",
    features: ["Tout le Pro, pour tout le cabinet", "10 dossiers inclus", "10 utilisateurs inclus", "Tableau de bord multi-dossiers", "Marque blanche (votre logo, vos couleurs)"],
    note: "Dossiers supplémentaires : 7 500 FCFA par dossier et par mois, sur demande : écrivez à info@arcompt.com.",
  },
];

export function formatCfa(value: number): string {
  return `${value.toLocaleString("fr-FR")} FCFA`;
}

/** Prix affiché d'une offre : « 0 FCFA » pour l'offre gratuite, « Gratuit » pour l'essai. */
export function planPriceLabel(plan: PlanInfo): string {
  if (plan.free) return formatCfa(0);
  return plan.price === 0 ? "Gratuit" : formatCfa(plan.price);
}

export function planLabel(code: string): string {
  return PLANS.find((p) => p.code === code)?.label ?? code;
}
