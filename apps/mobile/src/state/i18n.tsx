// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { getLocales } from "expo-localization";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Translate } from "../core/errors";
import type { Locale } from "../core/money";
import { detectLocale, translator } from "../i18n";

interface I18n {
  locale: Locale;
  t: Translate;
}

const I18nContext = createContext<I18n>({ locale: "fr", t: translator("fr") });

export function I18nProvider({ children }: { children: ReactNode }) {
  const value = useMemo<I18n>(() => {
    const locale = detectLocale(getLocales()[0]?.languageTag);
    return { locale, t: translator(locale) };
  }, []);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useI18n = () => useContext(I18nContext);
