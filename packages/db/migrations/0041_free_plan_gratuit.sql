-- SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
-- SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
-- Migration 0041 — Offre gratuite « Gratuit » (code GRATUIT, 0 FCFA).
-- Cœur comptable inclus (saisie, journaux, plan comptable, pièces rattachées,
-- dépôt de pièces avec catégorisation manuelle, balances, exports) pour
-- 1 dossier et 1 utilisateur. Exclus : facturation, paie, assistant IA,
-- lecture automatique des pièces (aiCapture), marque blanche.
-- Cycle de vie (résolveur d'entitlements) : essai expiré sans offre payante
-- et abonnement payant échu se dégradent vers GRATUIT, jamais de
-- verrouillage ni de suppression des données.
-- Les prix des offres payantes ne changent pas.

INSERT INTO subscription_plan (code, label, currency, price_per_dossier, degressive_tiers, pricing_mode, quotas, features) VALUES
  ('GRATUIT', 'Gratuit', 'XOF', 0, '[]'::jsonb, 'VOLUME',
   '{"aiCalls": 0, "documents": 200, "whatsappMessages": 100}'::jsonb,
   '{"payroll": false, "aiAssistant": false, "whiteLabel": false, "firmDashboard": false, "invoicing": false, "aiCapture": false, "maxUsers": 1, "maxDossiers": 1}'::jsonb)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label, currency = EXCLUDED.currency,
  price_per_dossier = EXCLUDED.price_per_dossier,
  degressive_tiers = EXCLUDED.degressive_tiers, pricing_mode = EXCLUDED.pricing_mode,
  quotas = EXCLUDED.quotas, features = EXCLUDED.features, active = true;

-- Droits explicites sur les offres existantes (le résolveur traite une clé
-- absente comme « inclus » ; on l'écrit pour que le catalogue soit lisible).
UPDATE subscription_plan
SET features = features || '{"invoicing": true, "aiCapture": true}'::jsonb
WHERE code IN ('TRIAL', 'ESSENTIEL', 'PRO', 'CABINET');
