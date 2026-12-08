// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { fr } from "./fr";
import { detectLocale, translator } from "./index";

const ROOT = join(__dirname, "..", "..");
/** Fournisseurs et modèles d'IA : jamais dans l'application. */
const PROVIDERS = /\b(anthropic|claude|openai|chatgpt|gpt-?\d|gemini|mistral|llama|copilot)\b/i;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(tsx?|json)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== "package.json" ? [p] : [];
  });
}

describe("textes de l'application", () => {
  it("français et anglais ont les mêmes clés", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(fr).sort());
  });

  it("aucun tiret cadratin dans les textes", () => {
    for (const [k, v] of [...Object.entries(fr), ...Object.entries(en)]) expect(v, k).not.toMatch(/—/);
  });

  it("aucun nom de fournisseur ou de modèle d'IA, ni tiret cadratin, dans le code et la configuration de l'application", () => {
    const offenders: string[] = [];
    for (const file of [...sources(join(ROOT, "src")), ...sources(join(ROOT, "app")), join(ROOT, "app.json")]) {
      const text = readFileSync(file, "utf8").split("\n").filter((l) => !l.includes("SPDX-FileCopyrightText")).join("\n");
      if (PROVIDERS.test(text) || /—/.test(text)) offenders.push(relative(ROOT, file));
    }
    expect(offenders).toEqual([]);
  });

  it("langue : français par défaut, anglais si l'appareil est en anglais ; variables remplacées", () => {
    expect(detectLocale(undefined)).toBe("fr");
    expect(detectLocale("en-GB")).toBe("en");
    expect(detectLocale("wo-SN")).toBe("fr");
    expect(translator("fr")("capture.pages", { n: 3, max: 10 })).toBe("3 page(s) sur 10");
  });
});
