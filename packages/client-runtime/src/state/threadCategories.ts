import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadCategory, ThreadCategoryColor } from "@t3tools/contracts/threadTags";
import { graphemePrefix } from "@t3tools/shared/graphemes";

import type { EnvironmentThreadShell } from "./models.ts";

export type CategoryFilterScope = "all" | "none" | `env:${EnvironmentId}:cat:${string}`;

export type ThreadTagTone = ThreadCategoryColor;

const TAG_TONE_PALETTE: readonly ThreadTagTone[] = [
  "blue",
  "green",
  "amber",
  "red",
  "purple",
  "teal",
  "pink",
  "slate",
];

const DEFAULT_TAG_TONES: Readonly<Record<string, ThreadTagTone>> = {
  调研中: "blue",
  开发中: "green",
  待评审: "amber",
  已阻塞: "red",
};

const TAG_LABEL_MAX_GRAPHEMES = 24;

export function encodeCategoryFilterScope(
  environmentId: EnvironmentId,
  categoryId: string,
): `env:${EnvironmentId}:cat:${string}` {
  return `env:${environmentId}:cat:${categoryId}`;
}

export function parseCategoryFilterScope(scope: string):
  | { readonly kind: "all" }
  | { readonly kind: "none" }
  | {
      readonly kind: "category";
      readonly environmentId: EnvironmentId;
      readonly categoryId: string;
    } {
  if (scope === "all") return { kind: "all" };
  if (scope === "none") return { kind: "none" };
  if (scope.startsWith("env:")) {
    const marker = ":cat:";
    const index = scope.indexOf(marker, 4);
    if (index > 4 && index + marker.length < scope.length) {
      return {
        kind: "category",
        environmentId: scope.slice(4, index) as EnvironmentId,
        categoryId: scope.slice(index + marker.length),
      };
    }
  }
  return { kind: "all" };
}

export function resolveThreadCategory(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "categoryId">,
  categoriesByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadCategory>>,
): ThreadCategory | null {
  const categoryId = thread.categoryId;
  if (!categoryId) return null;
  const categories = categoriesByEnvironment.get(thread.environmentId);
  if (!categories) return null;
  return categories.find((category) => category.id === categoryId) ?? null;
}

export interface CategoryFacet {
  readonly scopeKey: `env:${EnvironmentId}:cat:${string}`;
  readonly environmentId: EnvironmentId;
  readonly category: ThreadCategory;
  readonly count: number;
  readonly displayName: string;
  readonly ambiguousName: boolean;
}

export interface CategoryFacetsSnapshot {
  readonly allCount: number;
  readonly uncategorizedCount: number;
  readonly facets: ReadonlyArray<CategoryFacet>;
}

export function buildCategoryFacets(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "categoryId">>,
  categoriesByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadCategory>>,
  environmentLabels?: ReadonlyMap<EnvironmentId, string>,
): CategoryFacetsSnapshot {
  const counts = new Map<string, number>();
  let uncategorizedCount = 0;

  for (const thread of threads) {
    const resolved = resolveThreadCategory(thread, categoriesByEnvironment);
    if (resolved === null) {
      uncategorizedCount += 1;
    } else {
      const key = encodeCategoryFilterScope(thread.environmentId, resolved.id);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const nameFrequency = new Map<string, number>();
  for (const categories of categoriesByEnvironment.values()) {
    for (const category of categories) {
      const normalized = category.name.normalize("NFC").trim().toLowerCase();
      nameFrequency.set(normalized, (nameFrequency.get(normalized) ?? 0) + 1);
    }
  }

  const multiEnv = categoriesByEnvironment.size > 1;
  const facets: CategoryFacet[] = [];
  for (const [environmentId, categories] of categoriesByEnvironment.entries()) {
    const envLabel = environmentLabels?.get(environmentId);
    for (const category of categories) {
      const scopeKey = encodeCategoryFilterScope(environmentId, category.id);
      const normalized = category.name.normalize("NFC").trim().toLowerCase();
      const ambiguousName = multiEnv && (nameFrequency.get(normalized) ?? 0) > 1;
      facets.push({
        scopeKey,
        environmentId,
        category,
        count: counts.get(scopeKey) ?? 0,
        displayName: ambiguousName && envLabel ? `${category.name} (${envLabel})` : category.name,
        ambiguousName,
      });
    }
  }

  return {
    allCount: threads.length,
    uncategorizedCount,
    facets,
  };
}

export function matchesCategoryScope(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "categoryId">,
  scope: CategoryFilterScope,
  categoriesByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadCategory>>,
): boolean {
  const parsed = parseCategoryFilterScope(scope);
  if (parsed.kind === "all") return true;
  const resolved = resolveThreadCategory(thread, categoriesByEnvironment);
  if (parsed.kind === "none") return resolved === null;
  return (
    thread.environmentId === parsed.environmentId &&
    resolved !== null &&
    resolved.id === parsed.categoryId
  );
}

export function threadTagTone(tag: string): ThreadTagTone {
  const preset = DEFAULT_TAG_TONES[tag];
  if (preset !== undefined) return preset;
  let hash = 2166136261;
  for (let i = 0; i < tag.length; i += 1) {
    hash = Math.imul(hash ^ tag.charCodeAt(i), 16777619);
  }
  return TAG_TONE_PALETTE[Math.abs(hash) % TAG_TONE_PALETTE.length]!;
}

export function threadTagLabel(raw: string): string {
  const cleaned = raw.replace(/[\p{Cc}]+/gu, " ").trim();
  if (cleaned.length === 0) return raw;
  const prefix = graphemePrefix(cleaned, TAG_LABEL_MAX_GRAPHEMES);
  return prefix.length < cleaned.length ? `${prefix}…` : prefix;
}
