import { assert, it } from "@effect/vitest";
import type { UsageSummary, UsageSummaryInput } from "@t3tools/contracts/usage";
import { UsageDay, UsageReadError } from "@t3tools/contracts/usage";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { DSH_QUOTA_SPEND_MAX_AGE_MS, DSH_USD_TO_CNY } from "./dshOfficialQuota.ts";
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

it.effect("refresh reads today's GMT+8 window and read exposes the spend", () =>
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
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      const cny = yield* spend.read;
      assert.closeTo(cny!, 7.5 * DSH_USD_TO_CNY, 1e-9);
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

it.effect("read returns null before any refresh and asks for one in the background", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const requested = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(
        usageLayer(() =>
          Deferred.succeed(requested, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(summary(7.5)),
          ),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const spend = yield* DshOfficialDailySpend;
      assert.isNull(yield* spend.read);
      yield* Deferred.await(requested);
      yield* Deferred.succeed(release, undefined);
      yield* Effect.yieldNow;
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps waiting when the usage scan takes longer than five seconds", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(usageLayer(() => Effect.sleep("12 seconds").pipe(Effect.as(summary(7.5))))),
    );
    yield* Effect.gen(function* () {
      const spend = yield* DshOfficialDailySpend;
      const refreshing = yield* Effect.forkChild(spend.refresh);
      yield* TestClock.adjust("12 seconds");
      yield* Fiber.join(refreshing);
      assert.closeTo((yield* spend.read)!, 7.5 * DSH_USD_TO_CNY, 1e-9);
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
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      assert.isNull(yield* spend.read);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps the previous snapshot when a refresh fails", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const failed = yield* Deferred.make<void>();
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(
        usageLayer(() =>
          Deferred.isDone(failed).pipe(
            Effect.flatMap((isFailed) =>
              isFailed
                ? Effect.fail(new UsageReadError({ reason: "scanFailed", detail: "scan failed" }))
                : Effect.succeed(summary(7.5)),
            ),
          ),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      yield* Deferred.succeed(failed, undefined);
      yield* TestClock.adjust(DSH_QUOTA_SPEND_MAX_AGE_MS);
      yield* spend.refresh;
      assert.closeTo((yield* spend.read)!, 7.5 * DSH_USD_TO_CNY, 1e-9);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("returns null until the first refresh succeeds", () =>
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
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      assert.isNull(yield* spend.read);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("coalesces refreshes to one per snapshot age", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const reads = { count: 0 };
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(
        usageLayer(() => {
          reads.count += 1;
          return Effect.succeed(summary(7.5));
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      yield* spend.refresh;
      assert.equal(reads.count, 1);
      yield* TestClock.adjust(DSH_QUOTA_SPEND_MAX_AGE_MS);
      yield* spend.refresh;
      assert.equal(reads.count, 2);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("keeps returning a stale snapshot for today while a refresh runs in the background", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const refreshed = yield* Deferred.make<void>();
    let reads = 0;
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(
        usageLayer(() => {
          reads += 1;
          return reads === 1
            ? Effect.succeed(summary(7.5))
            : Deferred.succeed(refreshed, undefined).pipe(Effect.as(summary(7.5)));
        }),
      ),
    );
    yield* Effect.gen(function* () {
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      yield* TestClock.adjust(DSH_QUOTA_SPEND_MAX_AGE_MS + 1);
      assert.closeTo((yield* spend.read)!, 7.5 * DSH_USD_TO_CNY, 1e-9);
      yield* Deferred.await(refreshed);
      assert.equal(reads, 2);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("reads nothing for yesterday's snapshot after the GMT+8 day rolls over", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const layer = layerDshOfficialDailySpend.pipe(
      Layer.provide(usageLayer(() => Effect.succeed(summary(7.5)))),
    );
    yield* Effect.gen(function* () {
      const spend = yield* DshOfficialDailySpend;
      yield* spend.refresh;
      assert.isNotNull(yield* spend.read);
      yield* TestClock.adjust("24 hours");
      assert.isNull(yield* spend.read);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("defaults to null when no implementation is provided", () =>
  Effect.gen(function* () {
    const spend = yield* DshOfficialDailySpend;
    assert.isNull(yield* spend.read);
    yield* spend.refresh;
  }),
);
