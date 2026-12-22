import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ForwardCompatibleArray } from "./baseSchemas.ts";
import {
  USAGE_CONTRACT_VERSION,
  UsageBucket,
  UsageDay,
  UsageSource,
  UsageSourceFingerprint,
  UsageSummary,
  type UsageSummary as UsageSummaryValue,
} from "./usage.ts";

const day = UsageDay.make("2026-09-26");
const zeroTotals = {
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

const currentSummary: UsageSummaryValue = {
  contractVersion: USAGE_CONTRACT_VERSION,
  readAt: "2026-09-26T00:00:00Z",
  timeZone: "UTC",
  sinceDay: day,
  untilDay: day,
  buckets: [
    {
      day,
      provider: "dsh",
      model: "deepseek-official/deepseek-reasoner",
      totals: zeroTotals,
      costUsd: 0,
      cacheSavingsUsd: 0,
      costSource: "unpriced",
      records: 1,
      unpricedRecords: 1,
      sessions: 1,
    },
    {
      day,
      provider: "codex",
      model: "gpt-5",
      totals: zeroTotals,
      costUsd: 0,
      cacheSavingsUsd: 0,
      costSource: "unpriced",
      records: 1,
      unpricedRecords: 1,
      sessions: 1,
    },
  ],
  sources: [
    {
      fingerprint: {
        hostId: "host-1",
        provider: "dsh",
        resolvedHomePath: "/tmp/dsh",
        volumeId: "1:1",
      },
      status: "ok",
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    },
    {
      fingerprint: {
        hostId: "host-1",
        provider: "codex",
        resolvedHomePath: "/tmp/codex",
        volumeId: "1:2",
      },
      status: "ok",
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    },
  ],
  pricing: { status: "unavailable", source: "test", fetchedAt: null, knownModels: 0 },
  scanDurationMs: 1,
};

describe("UsageSummary forward compatibility", () => {
  it("keeps DSH entries for current clients and lets an older client skip them without a version bump", () => {
    const wire = Schema.encodeSync(UsageSummary)(currentSummary);
    const current = Schema.decodeUnknownSync(UsageSummary)(wire);
    expect(current.buckets.map((bucket) => bucket.provider)).toEqual(["dsh", "codex"]);
    expect(current.sources.map((source) => source.fingerprint.provider)).toEqual(["dsh", "codex"]);

    const legacyProvider = Schema.Literals([
      "claude",
      "codex",
      "grok",
      "cursor",
      "opencode",
      "antigravity",
      "pi",
      "muse",
    ]);
    const legacySummary = Schema.Struct({
      ...UsageSummary.fields,
      buckets: ForwardCompatibleArray(
        Schema.Struct({ ...UsageBucket.fields, provider: legacyProvider }),
      ),
      sources: ForwardCompatibleArray(
        Schema.Struct({
          ...UsageSource.fields,
          fingerprint: Schema.Struct({
            ...UsageSourceFingerprint.fields,
            provider: legacyProvider,
          }),
        }),
      ),
    });
    const decoded = Schema.decodeUnknownSync(legacySummary)(wire);
    expect(decoded.contractVersion).toBe(6);
    expect(decoded.buckets.map((bucket) => bucket.provider)).toEqual(["codex"]);
    expect(decoded.sources.map((source) => source.fingerprint.provider)).toEqual(["codex"]);
  });
});
