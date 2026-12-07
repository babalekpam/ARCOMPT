// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Configuration lue au build (variables EXPO_PUBLIC_*, voir .env.example).
 * Aucun secret ici : la clé Clerk publiable est publique par nature.
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3001/v1").replace(/\/+$/, "");
export const CLERK_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL ?? "https://arcompt.com").replace(/\/+$/, "");

/**
 * Connexion de développement (API locale en AUTH_MODE=dev, identité en
 * en-têtes). Jamais disponible dans un build de production : `__DEV__` est
 * faux une fois l'application compilée en release.
 */
export const DEV_AUTH = __DEV__ && process.env.EXPO_PUBLIC_AUTH_MODE === "dev";
