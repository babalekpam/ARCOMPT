# ARCOMPT mobile (Expo)

Capture de pièces comptables depuis le téléphone : photo multipage (PDF assemblé sur l'appareil), file d'envoi persistante, suivi de la lecture et validation des propositions. Même API, même instance Clerk et mêmes règles que le web.

## Lancer en local

1. API locale (voir la racine du dépôt), par exemple `pnpm --filter @arcompt/api dev` sur le port 3001.
2. `cp .env.example .env` puis renseigner :
   - `EXPO_PUBLIC_API_URL` : `http://10.0.2.2:3001/v1` sur l'émulateur Android, l'IP du poste sur un appareil réel ;
   - `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` : clé publiable de l'instance Clerk de développement (celle du web) ;
   - ou, face à une API en `AUTH_MODE=dev`, `EXPO_PUBLIC_AUTH_MODE=dev` : l'écran de connexion demande alors l'identifiant utilisateur, le dossier et le rôle (en-têtes `X-User-Id`, `X-Tenant-Id`, `X-Roles`). Ce mode n'existe que dans un build de développement (`__DEV__`).
3. Build de développement (caméra et SecureStore exigent un build natif, pas Expo Go) :
   - `pnpm --filter @arcompt/mobile android` (ou `ios`), ou `eas build --profile development` ;
   - puis `pnpm --filter @arcompt/mobile dev`.

Aucun profil de production ni soumission aux stores dans ce dépôt.

## Vérifications

- `pnpm --filter @arcompt/mobile typecheck`
- `pnpm --filter @arcompt/mobile bundle:check` (export Android : vérifie que tout se résout)
- Tests du noyau (sans React Native) : `pnpm vitest run --config vitest.workspace.ts --project mobile`
- Parcours complet contre l'API en processus : `apps/api/src/mobile-capture-flow.integration.test.ts`

## Organisation

- `src/core` : logique sans React Native, testée (file d'envoi, assemblage PDF, états, erreurs, règles de revue).
- `src/native` : adaptateurs Expo (fichiers privés, empreinte, réseau, caméra, sélection).
- `src/state` : contextes (authentification, session et dossier, file d'envoi, liste des pièces).
- `app/` : écrans expo-router.
