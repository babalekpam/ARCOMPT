// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { SYSCOHADA_CHART, resolveChart, withTenant, type Db } from "@arcompt/db";
import type { CountryPack } from "@arcompt/country-packs";
import type { Sql } from "postgres";

/**
 * Fidélité production des fixtures : la création réelle d'un dossier
 * (portal/organization-service) applique les chart_overrides du pack au plan
 * comptable, alors que seedCompany ne pose que le plan SYSCOHADA de base.
 * Sans cet alignement, des comptes comme 431/447 restent imputables en test
 * alors qu'ils sont des comptes de regroupement en production — divergence
 * qui a masqué le bug ACCOUNT_NOT_POSTABLE du 2026-12-07 (validation de paie
 * impossible en production, suite verte en test).
 */
export async function applyPackChartOverrides(db: Db, tenantId: string, pack: CountryPack): Promise<void> {
  const overrides = pack.chart_overrides.map((o) => ({ number: o.number, label: o.label, ...(o.lettrable !== undefined ? { lettrable: o.lettrable } : {}) }));
  const mergedByNumber = new Map(resolveChart([...SYSCOHADA_CHART, ...overrides]).map((a) => [a.number, a]));
  const affected = new Set<string>();
  for (const o of pack.chart_overrides) {
    affected.add(o.number);
    for (let i = 1; i < o.number.length; i++) affected.add(o.number.slice(0, i));
  }
  await withTenant(db, { tenantId }, async (tx) => {
    for (const number of affected) {
      const a = mergedByNumber.get(number);
      if (!a) continue;
      const updated = await (tx as Sql)`UPDATE account SET postable = ${a.postable}, lettrable = ${a.lettrable} WHERE tenant_id = ${tenantId} AND number = ${number} RETURNING id`;
      if (!updated[0]) {
        await (tx as Sql)`INSERT INTO account (tenant_id, number, label, class, nature, lettrable, postable) VALUES (${tenantId}, ${a.number}, ${a.label}, ${a.class}, ${a.nature}, ${a.lettrable}, ${a.postable})`;
      }
    }
  });
}
