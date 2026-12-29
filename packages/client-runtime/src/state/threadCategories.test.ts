import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_THREAD_CATEGORIES, type ThreadCategory } from "@t3tools/contracts/threadTags";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCategoryFacets,
  encodeCategoryFilterScope,
  matchesCategoryScope,
  parseCategoryFilterScope,
  resolveThreadCategory,
  threadTagLabel,
  threadTagTone,
} from "./threadCategories.ts";

const envA = "env-a" as EnvironmentId;
const envB = "env-b" as EnvironmentId;

describe("threadCategories", () => {
  it("preserves 0-member categories and maps deleted categoryIds to uncategorized", () => {
    const categoriesByEnv = new Map<EnvironmentId, ReadonlyArray<ThreadCategory>>([
      [envA, DEFAULT_THREAD_CATEGORIES],
    ]);
    const threads = [
      { environmentId: envA, categoryId: "cat-feat" },
      { environmentId: envA, categoryId: "cat-feat" },
      { environmentId: envA, categoryId: "cat-deleted" },
      { environmentId: envA, categoryId: null },
    ];

    const snapshot = buildCategoryFacets(threads, categoriesByEnv);
    expect(snapshot.allCount).toBe(4);
    expect(snapshot.uncategorizedCount).toBe(2);
    expect(snapshot.facets.find((f) => f.category.id === "cat-feat")?.count).toBe(2);
    expect(snapshot.facets.find((f) => f.category.id === "cat-perf")?.count).toBe(0);
    expect(resolveThreadCategory(threads[2]!, categoriesByEnv)).toBeNull();
    expect(matchesCategoryScope(threads[2]!, "none", categoriesByEnv)).toBe(true);
  });

  it("keeps categories isolated per environment and disambiguates duplicate names", () => {
    const categoriesByEnv = new Map<EnvironmentId, ReadonlyArray<ThreadCategory>>([
      [envA, [{ id: "cat-feat", name: "功能开发", color: "green" }]],
      [envB, [{ id: "cat-feat", name: "功能开发", color: "green" }]],
    ]);
    const labels = new Map<EnvironmentId, string>([
      [envA, "Local"],
      [envB, "VPS"],
    ]);
    const threads = [
      { environmentId: envA, categoryId: "cat-feat" },
      { environmentId: envB, categoryId: "cat-feat" },
    ];

    const snapshot = buildCategoryFacets(threads, categoriesByEnv, labels);
    expect(snapshot.facets).toHaveLength(2);
    expect(snapshot.facets[0]?.displayName).toBe("功能开发 (Local)");
    expect(snapshot.facets[1]?.displayName).toBe("功能开发 (VPS)");

    const scopeA = encodeCategoryFilterScope(envA, "cat-feat");
    expect(parseCategoryFilterScope(scopeA)).toEqual({
      kind: "category",
      environmentId: envA,
      categoryId: "cat-feat",
    });
    expect(matchesCategoryScope(threads[0]!, scopeA, categoriesByEnv)).toBe(true);
    expect(matchesCategoryScope(threads[1]!, scopeA, categoriesByEnv)).toBe(false);
  });

  it("assigns stable tag tones and sanitizes display labels", () => {
    expect(threadTagTone("调研中")).toBe("blue");
    expect(threadTagTone("开发中")).toBe("green");
    expect(threadTagTone("待评审")).toBe("amber");
    expect(threadTagTone("已阻塞")).toBe("red");
    expect(threadTagTone("custom-tag")).toBe(threadTagTone("custom-tag"));

    expect(threadTagLabel("line1\nline2")).toBe("line1 line2");
    expect(threadTagLabel("a".repeat(30))).toBe(`${"a".repeat(24)}…`);
  });
});
