import { UsageDay } from "@t3tools/contracts/usage";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as UsageService from "./UsageService.ts";
import {
  DSH_QUOTA_READ_MAX_STALE_MS,
  DSH_QUOTA_SPEND_MAX_AGE_MS,
  DSH_QUOTA_TIME_ZONE,
  dshQuotaDay,
  readDshOfficialSpend,
} from "./dshOfficialQuota.ts";

export interface DshOfficialDailySpendShape {
  readonly read: Effect.Effect<number | null>;
  readonly refresh: Effect.Effect<void>;
}

export class DshOfficialDailySpend extends Context.Reference<DshOfficialDailySpendShape>(
  "t3/usage/DshOfficialDailySpend",
  { defaultValue: () => ({ read: Effect.succeed(null), refresh: Effect.void }) },
) {}

interface DshOfficialSpendSnapshot {
  readonly day: string;
  readonly cny: number | null;
  readonly readAtMs: number;
}

interface DshOfficialSpendState {
  readonly snapshot: DshOfficialSpendSnapshot | null;
  readonly refreshStartedAtMs: number | null;
  readonly refreshing: boolean;
}

/**
 * A full DSH usage scan takes tens of seconds on large session histories, so thread creation reads
 * the last snapshot instead of awaiting the scan; refreshes run in the background and are coalesced.
 */
export const layerDshOfficialDailySpend = Layer.effect(
  DshOfficialDailySpend,
  Effect.gen(function* () {
    const usage = yield* UsageService.UsageService;
    const state = yield* Ref.make<DshOfficialSpendState>({
      snapshot: null,
      refreshStartedAtMs: null,
      refreshing: false,
    });

    const refresh = Effect.gen(function* () {
      const startedAtMs = yield* Clock.currentTimeMillis;
      const claimed = yield* Ref.modify(state, (current) =>
        current.refreshing ||
        (current.refreshStartedAtMs !== null &&
          startedAtMs - current.refreshStartedAtMs < DSH_QUOTA_SPEND_MAX_AGE_MS)
          ? ([false, current] as const)
          : ([true, { ...current, refreshing: true, refreshStartedAtMs: startedAtMs }] as const),
      );
      if (!claimed) return;
      yield* Effect.gen(function* () {
        const day = dshQuotaDay(startedAtMs);
        const summary = yield* usage.readSummary({
          sinceDay: UsageDay.make(day),
          untilDay: UsageDay.make(day),
          timeZone: DSH_QUOTA_TIME_ZONE,
          maxStaleMs: DSH_QUOTA_READ_MAX_STALE_MS,
        });
        const reading = readDshOfficialSpend(summary, day);
        if (reading.kind === "unknown") {
          yield* Effect.logWarning("dsh-official-quota.unknown-spend", {
            day,
            reason: reading.reason,
          });
        }
        const snapshot: DshOfficialSpendSnapshot = {
          day,
          cny: reading.kind === "known" ? reading.cny : null,
          readAtMs: yield* Clock.currentTimeMillis,
        };
        yield* Ref.update(state, (current) => ({ ...current, snapshot }));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("dsh-official-quota.read-failed", { cause }),
        ),
        Effect.ensuring(Ref.update(state, (current) => ({ ...current, refreshing: false }))),
      );
    });

    const read = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const day = dshQuotaDay(nowMs);
      const current = (yield* Ref.get(state)).snapshot;
      const today = current !== null && current.day === day ? current : null;
      if (today === null || nowMs - today.readAtMs >= DSH_QUOTA_SPEND_MAX_AGE_MS) {
        yield* refresh.pipe(Effect.forkDetach);
      }
      return today === null ? null : today.cny;
    });

    return { read, refresh };
  }),
);
