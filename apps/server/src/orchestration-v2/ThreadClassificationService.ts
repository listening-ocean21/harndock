// oxlint-disable effecttsgo/node-builtin-import -- createHash produces deterministic per-tag command ids for idempotent replay
import * as NodeCrypto from "node:crypto";

import { graphemePrefix } from "@t3tools/shared/graphemes";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { CommandId, type MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isValidThreadTag } from "@t3tools/contracts/threadTags";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const CLASSIFICATION_TIMEOUT = "20 seconds";
const MAX_MESSAGE_GRAPHEMES = 2_000;
const MAX_MESSAGE_UTF8_BYTES = 8_192;
const MAX_TITLE_GRAPHEMES = 200;
const MAX_AI_TAGS = 3;
const DAILY_CLASSIFICATION_LIMIT = 200;

export class ThreadClassificationService extends Context.Service<
  ThreadClassificationService,
  {
    readonly execute: (input: {
      readonly threadId: ThreadId;
      readonly requestId: CommandId;
      readonly messageId: MessageId;
    }) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadClassificationService") {}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maxBytes) return value;
  let end = Math.min(value.length, maxBytes);
  while (end > 0 && encoder.encode(value.slice(0, end)).byteLength > maxBytes) {
    end -= Math.max(1, Math.floor((encoder.encode(value.slice(0, end)).byteLength - maxBytes) / 2));
  }
  return value.slice(0, end);
}

function tagCommandId(requestId: CommandId, tag: string): CommandId {
  const digest = NodeCrypto.createHash("sha256").update(tag).digest("hex").slice(0, 16);
  return CommandId.make(`${requestId}:classify:tag:${digest}`);
}

const utcDayOf = (now: DateTime.Utc): string => DateTime.formatIso(now).slice(0, 10);

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;

  // In-process UTC daily counter avoids adding a SQLite migration while bounding model spend.
  const dailyQuotaRef = yield* Ref.make<{ day: string; used: number }>({ day: "", used: 0 });

  const reserveDailyQuota = Effect.gen(function* () {
    const today = utcDayOf(yield* DateTime.now);
    return yield* Ref.modify(dailyQuotaRef, (state) => {
      const used = state.day === today ? state.used : 0;
      if (used >= DAILY_CLASSIFICATION_LIMIT) {
        return [false, { day: today, used }] as const;
      }
      return [true, { day: today, used: used + 1 }] as const;
    });
  });

  const execute: ThreadClassificationService["Service"]["execute"] = Effect.fn(
    "ThreadClassificationService.execute",
  )(function* (input) {
    const startedAt = DateTime.toEpochMillis(yield* DateTime.now);

    const run = Effect.gen(function* () {
      const initialSettings = yield* serverSettings.getSettings;
      if (initialSettings.threadAutoClassifyEnabled !== true) return;

      const projection = yield* threads.getThreadRecords(input.threadId, ["messages"], {
        messageIds: [input.messageId],
      });
      if (projection.thread.deletedAt !== null) return;

      const firstMessage = projection.messages.find(
        (candidate) => candidate.id === input.messageId && !candidate.streaming,
      );
      if (firstMessage === undefined) return;
      const rawText = isAttachmentOnlyBootstrapPrompt(firstMessage.text)
        ? ""
        : firstMessage.text.trim();
      if (rawText.length === 0) return;

      const hiddenSet = new Set(
        initialSettings.hideTaggedThreads ? initialSettings.hiddenThreadTags : [],
      );
      const needsCategoryInitially = (projection.thread.categoryId ?? null) === null;
      const needsTagsInitially = (projection.thread.tags?.length ?? 0) === 0;
      const categoryCandidates = needsCategoryInitially
        ? initialSettings.threadCategories.map((category) => ({
            id: category.id,
            name: category.name,
          }))
        : [];
      const tagCandidates = needsTagsInitially
        ? initialSettings.threadTagPresets.filter(
            (tag) => isValidThreadTag(tag) && !hiddenSet.has(tag),
          )
        : [];
      if (categoryCandidates.length === 0 && tagCandidates.length === 0) return;

      const project = yield* projects.get(projection.thread.projectId);
      if (Option.isNone(project)) return;

      const allowed = yield* reserveDailyQuota;
      if (!allowed) {
        yield* Effect.logWarning("Skipping thread classification: daily quota reached", {
          threadId: input.threadId,
          limit: DAILY_CLASSIFICATION_LIMIT,
        });
        return;
      }

      const resolvedSettings = resolveProjectSettings(
        initialSettings,
        projection.thread.projectId,
      ).settings;
      const worktreePath = projection.thread.worktreePath;
      const worktreeExists =
        worktreePath !== null &&
        (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const cwd = worktreeExists ? worktreePath : project.value.workspaceRoot;

      const message = truncateUtf8(
        graphemePrefix(rawText, MAX_MESSAGE_GRAPHEMES),
        MAX_MESSAGE_UTF8_BYTES,
      );
      const title = graphemePrefix(projection.thread.title, MAX_TITLE_GRAPHEMES);

      const generated = yield* textGeneration.generateThreadClassification({
        cwd,
        title,
        message,
        categories: categoryCandidates,
        tags: tagCandidates,
        modelSelection: resolvedSettings.textGenerationModelSelection,
        projectId: projection.thread.projectId,
        responseTimeout: CLASSIFICATION_TIMEOUT,
      });

      const validCategoryIds = new Set(categoryCandidates.map((category) => category.id));
      const candidateCategoryId =
        generated.categoryId !== null && validCategoryIds.has(generated.categoryId)
          ? generated.categoryId
          : null;
      const validTagSet = new Set(tagCandidates);
      const candidateTags: string[] = [];
      for (const rawTag of generated.tags) {
        const trimmed = rawTag.trim();
        if (!validTagSet.has(trimmed) || candidateTags.includes(trimmed)) continue;
        candidateTags.push(trimmed);
        if (candidateTags.length >= MAX_AI_TAGS) break;
      }
      if (candidateCategoryId === null && candidateTags.length === 0) return;

      // Re-read settings and thread right before writing so manual edits or setting toggles win.
      const latestSettings = yield* serverSettings.getSettings;
      if (latestSettings.threadAutoClassifyEnabled !== true) return;
      const latestShell = yield* threads.getThreadShell(input.threadId);
      if (latestShell === null || latestShell.deletedAt !== null) return;

      let wroteCategory = false;
      if (
        candidateCategoryId !== null &&
        (latestShell.categoryId ?? null) === null &&
        latestSettings.threadCategories.some((category) => category.id === candidateCategoryId)
      ) {
        yield* threads
          .dispatch({
            type: "thread.category.set",
            commandId: CommandId.make(`${input.requestId}:classify:category`),
            threadId: input.threadId,
            categoryId: candidateCategoryId,
            expectedCategoryId: null,
          })
          .pipe(
            Effect.tap(() => {
              wroteCategory = true;
              return Effect.void;
            }),
            Effect.catchCause(() => Effect.void),
          );
      }

      const latestHidden = new Set(
        latestSettings.hideTaggedThreads ? latestSettings.hiddenThreadTags : [],
      );
      const latestPresets = new Set(latestSettings.threadTagPresets);
      let wroteTags = 0;

      // Respect manual tagging: only write AI tags if the thread still has no tags before our loop.
      if (candidateTags.length > 0 && (latestShell.tags?.length ?? 0) === 0) {
        for (const tag of candidateTags) {
          if (!latestPresets.has(tag) || latestHidden.has(tag)) continue;
          // Re-read current tags before every tag command (including replays) rather than guessing locally.
          const currentShell = yield* threads.getThreadShell(input.threadId);
          if (currentShell === null || currentShell.deletedAt !== null) break;
          const currentTags = currentShell.tags ?? [];
          if (currentTags.includes(tag)) continue;

          const ok = yield* threads
            .dispatch({
              type: "thread.tag.set",
              commandId: tagCommandId(input.requestId, tag),
              threadId: input.threadId,
              tag,
              tagged: true,
              expectedTags: currentTags,
            })
            .pipe(
              Effect.as(true),
              Effect.catchCause(() => Effect.succeed(false)),
            );
          if (!ok) break;
          wroteTags += 1;
        }
      }

      const elapsedMs = DateTime.toEpochMillis(yield* DateTime.now) - startedAt;
      yield* Effect.logInfo("Thread classification settled", {
        threadId: input.threadId,
        wroteCategory,
        wroteTags,
        elapsedMs,
      });
    });

    // Catch-and-settle: classification failures never retry or disturb the thread's conversation.
    yield* run.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Thread classification failed", {
              threadId: input.threadId,
              cause: Cause.pretty(cause),
            }),
      ),
    );
  });

  return ThreadClassificationService.of({ execute });
});

export const layer = Layer.effect(ThreadClassificationService, make);
