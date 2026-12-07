-- SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
-- SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
-- Migration 0040 — Réinitialisation d'un dossier (Zone sensible), décision
-- Abel du 2026-12-07, option A.
--
-- La route POST /v1/company/reset-data supprimait les données métier avec le
-- rôle applicatif, qui n'a pas DELETE sur account_balance (soldes tenus par
-- le seul trigger SECURITY DEFINER, voir 0001 et 0010) : 500 pour tout
-- propriétaire. Les écritures VALIDÉES restent par ailleurs indélébiles
-- (journal_entry_immutable / journal_line_immutable), pour tous les rôles.
--
-- company_reset_data() :
--   * agit uniquement sur le dossier du contexte RLS de l'appelant
--     (app_tenant_id()), jamais sur un identifiant passé en paramètre ;
--   * refuse sans rien supprimer si le dossier contient une écriture
--     validée (contrepasser ou clôturer d'abord) ;
--   * sinon supprime les données métier dans l'ordre des dépendances FK et
--     renvoie le nombre de lignes supprimées par table ;
--   * conserve la structure : account, journal, fiscal_year, period,
--     treasury_account, company, company_member, audit_log et référentiels.
-- La route garde le contrôle du rôle OWNER, la confirmation par le nom du
-- dossier et l'écriture dans audit_log. Aucun droit DELETE n'est accordé au
-- rôle applicatif sur account_balance ni sur une table du grand livre.
-- Le nom du fichier est inscrit dans schema_migration par le migrateur.

CREATE OR REPLACE FUNCTION company_reset_data()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := public.app_tenant_id();
  v_validated int;
  v_table text;
  v_count bigint;
  v_removed jsonb := '{}'::jsonb;
  v_tables text[] := ARRAY[
    'account_balance', 'ai_proposal', 'asset_depreciation', 'bank_transaction',
    'cash_count', 'categorization_memory', 'company_comment', 'dunning',
    'dunning_log', 'filing', 'fiscal_year_workflow', 'missing_document_request',
    'payment_allocation', 'payment_link', 'payroll_declaration', 'payslip',
    'purchase_document_line', 'reconciliation_line', 'sales_document_line',
    'stock_closing_line', 'stock_count_line', 'stock_movement', 'tax_return',
    'bank_statement', 'employee', 'fixed_asset', 'journal_line', 'payment',
    'payroll_run', 'purchase_document', 'reconciliation', 'sales_document',
    'stock_article', 'stock_closing', 'document', 'partner', 'product',
    'stock_count', 'journal_entry'
  ];
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'ARCOMPT: réinitialisation sans dossier dans le contexte' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_validated
    FROM public.journal_entry
   WHERE tenant_id = v_tenant AND status = 'VALIDATED';
  IF v_validated > 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'VALIDATED_ENTRIES', 'validatedEntries', v_validated);
  END IF;

  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE format('DELETE FROM public.%I WHERE tenant_id = $1', v_table) USING v_tenant;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_removed := v_removed || jsonb_build_object(v_table, v_count);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'removed', v_removed);
END $$;
REVOKE ALL ON FUNCTION company_reset_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION company_reset_data() TO arcompt_app;
