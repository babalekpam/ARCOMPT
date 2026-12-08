// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Montants en chaînes décimales, jamais en flottants. Reprise fidèle de
 * apps/web/lib/money.ts (mêmes règles : 4 décimales canoniques, décimales
 * d'affichage par devise, ponctuation par langue). Toute évolution de l'un
 * doit être portée dans l'autre ; money.test.ts vérifie les cas du web.
 */
export type Locale = "fr" | "en";
export const SCALE = 4;
const FACTOR = 10n ** BigInt(SCALE);

export const CURRENCY_DECIMALS: Record<string, number> = { XOF: 0, XAF: 0, GNF: 0, CDF: 2, KMF: 0, EUR: 2, USD: 2 };

export class AmountError extends Error {
  override name = "AmountError";
}

export function toMinor(input: string | bigint): bigint {
  if (typeof input === "bigint") return input * FACTOR;
  const text = input.trim().replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
  const m = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new AmountError(`Montant invalide : "${input}"`);
  const sign = m[1] === "-" ? -1n : 1n;
  const whole = BigInt(m[2] ?? "0");
  const fracRaw = m[3] ?? "";
  if (fracRaw.length > SCALE) throw new AmountError(`Trop de décimales (max ${SCALE}) : "${input}"`);
  const frac = BigInt((fracRaw + "0".repeat(SCALE)).slice(0, SCALE));
  return sign * (whole * FACTOR + frac);
}

export function fromMinor(minor: bigint): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  return `${neg ? "-" : ""}${abs / FACTOR}.${(abs % FACTOR).toString().padStart(SCALE, "0")}`;
}

function divRound(a: bigint, b: bigint): bigint {
  const q = a / b;
  const r = a % b;
  const twice = (r < 0n ? -r : r) * 2n;
  if (twice >= (b < 0n ? -b : b)) return (a < 0n) !== (b < 0n) ? q - 1n : q + 1n;
  return q;
}

const PUNCTUATION: Record<Locale, { thousands: string; decimal: string }> = {
  fr: { thousands: " ", decimal: "," },
  en: { thousands: ",", decimal: "." },
};

/** "1 235" (fr) / "1,235" (en) pour XOF ; "1 234,50" / "1,234.50" pour EUR. Vide si absent. */
export function formatAmount(value: string | null | undefined, currency = "XOF", locale: Locale = "fr"): string {
  if (value === null || value === undefined || value === "") return "";
  const p = PUNCTUATION[locale];
  const decimals = CURRENCY_DECIMALS[currency] ?? 2;
  let minor = toMinor(value);
  if (decimals < SCALE) {
    const step = 10n ** BigInt(SCALE - decimals);
    minor = divRound(minor, step) * step;
  }
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const whole = (abs / FACTOR).toString().replace(/\B(?=(\d{3})+(?!\d))/g, p.thousands);
  const frac = (abs % FACTOR).toString().padStart(SCALE, "0").slice(0, decimals);
  return `${neg ? "-" : ""}${whole}${decimals > 0 ? p.decimal + frac : ""}`;
}

export function addAmounts(...values: string[]): string {
  let acc = 0n;
  for (const v of values) acc += toMinor(v);
  return fromMinor(acc);
}

export function compareAmounts(a: string, b: string): -1 | 0 | 1 {
  const x = toMinor(a);
  const y = toMinor(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Saisie utilisateur → chaîne canonique positive, ou null. */
export function normalizeInput(input: string): string | null {
  if (input.trim() === "") return null;
  try {
    const minor = toMinor(input);
    return minor > 0n ? fromMinor(minor) : null;
  } catch {
    return null;
  }
}
