import { UsageDay } from "@t3tools/contracts/usage";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as UsageService from "./UsageService.ts";
import {
  DSH_QUOTA_READ_MAX_STALE_MS,
  DSH_QUOTA_READ_TIMEOUT,
  DSH_QUOTA_TIME_ZONE,
  dshQuotaDay,
  readDshOfficialSpend,
} from "./dshOfficialQuota.ts";

export class DshOfficialDailySpend extends Context.Reference<Effect.Effect<number | null>>(
  "t3/usage/DshOfficialDailySpend",
  { defaultValue: () => Effect.succeed(null) },
) {}

export const layerDshOfficialDailySpend = Layer.effect(
  DshOfficialDailySpend,
  Effect.gen(function* () {
    const usage = yield* UsageService.UsageService;
    const read = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const day = dshQuotaDay(nowMs);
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
        return null;
      }
      return reading.cny;
    });
    return read.pipe(
      Effect.timeoutOption(DSH_QUOTA_READ_TIMEOUT),
      Effect.catchCause((cause) =>
        Effect.logWarning("dsh-official-quota.read-failed", { cause }).pipe(
          Effect.as(Option.some<number | null>(null)),
        ),
      ),
      Effect.flatMap((reading) =>
        Option.isNone(reading)
          ? Effect.logWarning("dsh-official-quota.read-timeout").pipe(Effect.as(null))
          : Effect.succeed(reading.value),
      ),
    );
  }),
);
