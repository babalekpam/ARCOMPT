-- SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
-- SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
-- Migration 0042 — Offre Cabinet : plafond de 10 dossiers par organisation.
-- Décision commerciale du 2026-12-07 (propriétaire) : le forfait Cabinet
-- (75 000 FCFA / mois, prix unique par cabinet) couvrait un nombre illimité
-- de dossiers (features.maxDossiers = null), ce qui permettait de gérer un
-- nombre arbitraire de dossiers clients pour un seul forfait. Le plafond
-- passe à 10 dossiers inclus ; au-delà, les dossiers supplémentaires
-- feront l'objet d'une option facturée séparément (add-on, sur demande).
-- L'application du plafond existe déjà (assertDossierSlotAvailable,
-- packages/portal) : les compteurs ne bloquent que les AJOUTS, jamais
-- l'existant ; une organisation déjà au-delà de 10 dossiers les conserve
-- tous mais ne peut plus en créer de nouveaux.

UPDATE subscription_plan
SET features = jsonb_set(features, '{maxDossiers}', '10'::jsonb)
WHERE code = 'CABINET';
