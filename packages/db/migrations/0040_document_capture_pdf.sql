-- SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
-- SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
-- Migration 0040 — Le PDF devient une entrée de capture à part entière.
-- Le PDF est désormais transmis tel quel au modèle (bloc document natif) :
-- l'impasse NEEDS_OCR disparaît. Une lecture impossible (PDF illisible,
-- protégé, trop de pages, échec du modèle) laisse la pièce en
-- EXTRACTION_FAILED, motif lisible dans document.extracted->'failure'.
-- Aucun autre flux n'utilisait NEEDS_OCR.

-- Reprise : les PDF bloqués en NEEDS_OCR redeviennent UPLOADED, prêts pour
-- une nouvelle lecture. La RLS (FORCE) est levée le temps de la reprise,
-- comme en 0012 : la migration tourne sans contexte tenant.
ALTER TABLE document NO FORCE ROW LEVEL SECURITY;
UPDATE document SET status = 'UPLOADED', extracted = NULL WHERE status = 'NEEDS_OCR';
ALTER TABLE document FORCE ROW LEVEL SECURITY;

ALTER TABLE document DROP CONSTRAINT document_status_check;
ALTER TABLE document ADD CONSTRAINT document_status_check
  CHECK (status IN ('UPLOADED', 'EXTRACTED', 'EXTRACTION_FAILED', 'PROPOSED', 'POSTED', 'REJECTED'));
