const BRAND_FROM = "T3 Code";
const BRAND_TO = "Harndock";

export function brandText(text: string): string {
  return text.replaceAll(BRAND_FROM, BRAND_TO);
}

export function brandTranslationTree(value: unknown): unknown {
  if (typeof value === "string") return brandText(value);
  if (Array.isArray(value)) return value.map(brandTranslationTree);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, brandTranslationTree(child)]),
    );
  }
  return value;
}
