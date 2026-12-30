import { initializeGT } from "gt-react";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { brandTranslationTree } from "./brand";
import brandedEnglishTranslations from "./brandedEnglish.json";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return brandedEnglishTranslations;
  const module: { default: unknown } = await loadOptionalChunk(
    () => import(`./translations/${locale}.json`),
  );
  return brandTranslationTree(module.default);
}

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations,
});
