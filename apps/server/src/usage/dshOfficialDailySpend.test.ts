import { assert, it } from "@effect/vitest";
import type { UsageSummary, UsageSummaryInput } from "@t3tools/contracts/usage";
import { UsageDay, UsageReadError } from "@t3tools/contracts/usage";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { DSH_USD_TO_CNY } from "./dshOfficialQuota.ts";
import { DshOfficialDailySpend, layerDshOfficialDailySpend } from "./dshOfficialDailySpend.ts";
import * as UsageService from "./UsageService.ts";

const nowMs = Date.parse("2026-12-27T16:00:00.000Z");

function summary(costUsd: number, status: "ok" | "partial" = "ok"): UsageSummary {
  return {
    contractVersion: 6,
    readAt: "2026-12-27T16:00:00.000Z",
    timeZone: "Asia/Shanghai",
    sinceDay: "2026-12-28" as UsageSummary["sinceDay"],
    untilDay: "2026-12-28" as UsageSummary["untilDay"],
    buckets: [
      {
        day: "2026-12-28" as UsageSummary["sinceDay"],
        provider: "dsh",
        model: "deepseek-official/deepseek-flash",
        totals: {
          uncachedInputTokens: 1,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 1,
          reasoningTokens: 0,
        },
        costUsd,
        cacheSavingsUsd: 0,
        costSource: "modelPriced",
        records: 1,
        unpricedRecords: 0,
        sessions: 1,
      },
    ],
    sources: [
      {
        fingerprint: {
          hostId: "host",
          provider: "dsh",
          resolvedHomePath: "/home/user/.dsh",
          volumeId: "vol",
        },
        status,
        scannedFiles: 1,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions: 1,
        message: null,
      },
    ],
    pricing: { status: "fresh", source: "bundled", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 1,
  };
}

function usageLayer(readSummary: UsageService.UsageService["Service"]["readSummary"]) {
  return Layer.succeed(UsageService.UsageService, {
    readSummary,
    refreshRates: Effect.die("unused"),
    readRates: Effect.succeed(null),
  });
}

it.effect("reads today's GMT+8 window and returns the official spend in CNY", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const inputs = yield* Ref.make<Array<UsageSummaryInput>>([]);
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(
        usageLayer((input) =>
          Ref.update(inputs, (all) => [...all, input]).pipe(Effect.as(summary(7.5))),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const readSpend = yield* DshOfficialDailySpend;
      const spend = yield* readSpend;
      assert.closeTo(spend!, 7.5 * DSH_USD_TO_CNY, 1e-9);
      assert.deepEqual(yield* Ref.get(inputs), [
        {
          sinceDay: UsageDay.make("2026-12-28"),
          untilDay: UsageDay.make("2026-12-28"),
          timeZone: "Asia/Shanghai",
          maxStaleMs: 15_000,
        },
      ]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("returns null when the usage source is incomplete", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(usageLayer(() => Effect.succeed(summary(1, "partial")))),
    );
    yield* Effect.gen(function* () {
      const readSpend = yield* DshOfficialDailySpend;
      assert.isNull(yield* readSpend);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("returns null when the usage read fails", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(
        usageLayer(() =>
          Effect.fail(new UsageReadError({ reason: "scanFailed", detail: "scan failed" })),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const readSpend = yield* DshOfficialDailySpend;
      assert.isNull(yield* readSpend);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("returns null after the five-second read timeout", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const gate = yield* Deferred.make<void>();
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(usageLayer(() => Deferred.await(gate).pipe(Effect.as(summary(7.5))))),
    );
    yield* Effect.gen(function* () {
      const readSpend = yield* DshOfficialDailySpend;
      const fiber = yield* Effect.forkChild(readSpend);
      yield* TestClock.adjust("5 seconds");
      assert.isNull(yield* Fiber.join(fiber));
      yield* Deferred.succeed(gate, undefined);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("defaults to null when no implementation is provided", () =>
  Effect.gen(function* () {
    const readSpend = yield* DshOfficialDailySpend;
    assert.isNull(yield* readSpend);
  }),
);
