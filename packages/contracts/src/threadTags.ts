import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const MAX_THREAD_TAGS = 8;
export const MAX_THREAD_TAG_PRESETS = 20;
export const MAX_THREAD_CATEGORIES = 50;

/** Tags match by exact spelling and case after trimming. */
export const ThreadTag = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((value) =>
    /[\p{Cc}]/u.test(value) ? "A thread tag must be a single line of text." : true,
  ),
);
export type ThreadTag = typeof ThreadTag.Type;

/** Tags read back from storage or a peer. Lenient so a later tag rule never fails a whole thread. */
export const StoredThreadTags = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);

export const ThreadCategoryColor = Schema.Literals([
  "green",
  "red",
  "amber",
  "blue",
  "purple",
  "teal",
  "pink",
  "slate",
]);
export type ThreadCategoryColor = typeof ThreadCategoryColor.Type;

export const ThreadCategoryId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((value) =>
    /^[a-zA-Z0-9_-]+$/.test(value)
      ? true
      : "A thread category id may contain only ASCII letters, digits, hyphens, and underscores.",
  ),
);
export type ThreadCategoryId = typeof ThreadCategoryId.Type;

export const StoredThreadCategoryId = Schema.String.pipe(
  Schema.catchDecoding(() => Effect.succeedSome("")),
);

export const ThreadCategoryName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(40),
  Schema.makeFilter((value) =>
    /[\p{Cc}]/u.test(value) ? "A thread category name must be a single line of text." : true,
  ),
);
export type ThreadCategoryName = typeof ThreadCategoryName.Type;

export const ThreadCategory = Schema.Struct({
  id: ThreadCategoryId,
  name: ThreadCategoryName,
  color: ThreadCategoryColor,
});
export type ThreadCategory = typeof ThreadCategory.Type;

export const DEFAULT_THREAD_CATEGORIES: readonly ThreadCategory[] = [
  { id: "cat-feat", name: "功能开发", color: "green" },
  { id: "cat-fix", name: "功能修复", color: "red" },
  { id: "cat-perf", name: "性能优化", color: "amber" },
  { id: "cat-research", name: "调研方案", color: "blue" },
  { id: "cat-ops", name: "运维发布", color: "purple" },
];

export const DEFAULT_THREAD_TAG_PRESETS: readonly ThreadTag[] = [
  "调研中",
  "开发中",
  "待评审",
  "已阻塞",
];

export const normalizeThreadCategoryName = (name: string): string =>
  name.normalize("NFC").trim().toLowerCase();

export const isValidThreadTag = Schema.is(ThreadTag);
export const isValidThreadCategory = Schema.is(ThreadCategory);

export function sanitizeThreadTagPresets(values: ReadonlyArray<unknown>): ThreadTag[] {
  const seen = new Set<string>();
  const result: ThreadTag[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!isValidThreadTag(trimmed)) continue;
    const key = trimmed.normalize("NFC");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_THREAD_TAG_PRESETS) break;
  }
  return result;
}

export function sanitizeThreadCategories(values: ReadonlyArray<unknown>): ThreadCategory[] {
  const seenIds = new Set<string>();
  const result: ThreadCategory[] = [];
  for (const raw of values) {
    if (raw === null || typeof raw !== "object") continue;
    const candidate = raw as Record<string, unknown>;
    if (
      typeof candidate.id !== "string" ||
      typeof candidate.name !== "string" ||
      typeof candidate.color !== "string"
    ) {
      continue;
    }
    const normalized = {
      id: candidate.id.trim(),
      name: candidate.name.trim(),
      color: candidate.color,
    };
    if (!isValidThreadCategory(normalized)) continue;
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    result.push(normalized);
    if (result.length >= MAX_THREAD_CATEGORIES) break;
  }
  return result;
}
