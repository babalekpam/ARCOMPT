-- Profil de l'entreprise : adresse e-mail de contact.
-- Elle complète l'en-tête émetteur des factures (migration 0036 : adresse,
-- ville, téléphone) ; le gabarit de rendu l'affiche déjà à côté du téléphone,
-- seule la donnée manquait. Les identifiants fiscaux, eux, existent déjà
-- (tax_ids_enc, chiffrés) : aucun changement de schéma pour eux.
ALTER TABLE company ADD COLUMN IF NOT EXISTS email text;
