// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/** Traduction : français d'abord, anglais ensuite (selon la langue de l'appareil). */
import { en } from "./en";
import { fr, type MessageKey } from "./fr";
import type { Locale } from "../core/money";

export type { MessageKey };
export const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { fr, en };

export function detectLocale(tag: string | undefined): Locale {
  return tag && tag.toLowerCase().startsWith("en") ? "en" : "fr";
}

export function translator(locale: Locale) {
  const dict = DICTIONARIES[locale];
  return (key: string, vars?: Record<string, string | number>): string => {
    const raw = (dict as Record<string, string>)[key] ?? (fr as Record<string, string>)[key] ?? key;
    return vars ? raw.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : raw;
  };
}
