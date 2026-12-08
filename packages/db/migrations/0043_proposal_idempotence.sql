-- SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
-- SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
-- Migration 0043 — Au plus une proposition d'écriture vivante par pièce.
-- Constat terrain du 2026-12-07 (retest complet, dossier TEST FREE) : la
-- proposition automatique créée après extraction et l'action manuelle
-- « Proposer une écriture » ont chacune créé une proposition PENDING
-- identique pour la même facture d'achat. Valider les deux aurait
-- comptabilisé la pièce deux fois.
-- Le service (packages/documents, storeProposal) renvoie désormais la
-- proposition existante au lieu d'en créer une seconde ; cet index unique
-- partiel ferme la course entre les deux chemins. Les propositions
-- REJECTED sont exclues : une pièce rejetée peut être reproposée.
-- La correction d'une proposition met à jour sa propre ligne (statut
-- CORRECTED), elle ne crée jamais de seconde ligne vivante.

CREATE UNIQUE INDEX IF NOT EXISTS ai_proposal_one_live_entry_per_document
  ON ai_proposal (tenant_id, document_id)
  WHERE document_id IS NOT NULL
    AND kind = 'ENTRY'
    AND status IN ('PENDING', 'VALIDATED', 'CORRECTED');
