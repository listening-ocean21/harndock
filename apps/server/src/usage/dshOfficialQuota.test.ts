import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { UsageBucket, UsageSource, UsageSummary } from "@t3tools/contracts/usage";
import * as DateTime from "effect/DateTime";
import { makeRun, makeThread, makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import {
  DSH_FALLBACK_MODEL,
  DSH_GATEWAY_ROUTE,
  DSH_OFFICIAL_ROUTE,
  DSH_PERSONAL_ROUTE,
  DSH_USD_TO_CNY,
  dshGatewayFallbackAction,
  dshGatewayFallbackSelection,
  dshNewThreadModelSelection,
  dshQuotaDay,
  parseDshRouteModel,
  readDshOfficialSpend,
} from "./dshOfficialQuota.ts";

const instanceId = "dsh" as ModelSelection["instanceId"];
const official = (model = DSH_FALLBACK_MODEL): ModelSelection => ({
  instanceId,
  model: JSON.stringify([DSH_OFFICIAL_ROUTE, model]),
});
const gateway = (model = DSH_FALLBACK_MODEL): ModelSelection => ({
  instanceId,
  model: JSON.stringify([DSH_GATEWAY_ROUTE, model]),
});
const personal = (model = DSH_FALLBACK_MODEL): ModelSelection => ({
  instanceId,
  model: JSON.stringify([DSH_PERSONAL_ROUTE, model]),
});

const now = DateTime.makeUnsafe(Date.parse("2026-12-27T04:00:00.000Z"));

function bucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: "2026-12-27" as UsageBucket["day"],
    provider: "dsh",
    model: `${DSH_OFFICIAL_ROUTE}/${DSH_FALLBACK_MODEL}`,
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd: 1,
    cacheSavingsUsd: 0,
    costSource: "modelPriced",
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function source(overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    fingerprint: {
      hostId: "host",
      provider: "dsh",
      resolvedHomePath: "/home/user/.dsh",
      volumeId: "vol",
    },
    status: "ok",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: 0,
    distinctSessions: 1,
    message: null,
    ...overrides,
  };
}

function summary(overrides: Partial<UsageSummary> = {}): UsageSummary {
  return {
    contractVersion: 6,
    readAt: "2026-12-27T04:00:00.000Z",
    timeZone: "Asia/Shanghai",
    sinceDay: "2026-12-27" as UsageSummary["sinceDay"],
    untilDay: "2026-12-27" as UsageSummary["untilDay"],
    buckets: [bucket()],
    sources: [source()],
    pricing: {
      status: "fresh",
      source: "bundled",
      fetchedAt: null,
      knownModels: 1,
    },
    scanDurationMs: 1,
    ...overrides,
  };
}

function runtimeRequest(
  status: OrchestrationV2RuntimeRequest["status"] = "pending",
): OrchestrationV2RuntimeRequest {
  return {
    id: RuntimeRequestId.make("request:1"),
    nodeId: NodeId.make("node:1"),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "permission",
    status,
    responseCapability: { type: "message" },
    createdAt: now,
    resolvedAt: status === "pending" ? null : now,
  };
}

const errorItem = (
  threadId: ThreadId,
  runId: RunId,
  failureClass: OrchestrationV2ProviderFailureClass = "provider_error",
): OrchestrationV2TurnItem =>
  makeTurnItem(threadId, TurnItemId.make("item:error"), now, {
    type: "error",
    runId,
    nodeId: null,
    status: "failed",
    failure: {
      class: failureClass,
      message: "gateway failed",
      code: null,
      retryable: true,
    },
  });

function fallbackState(
  overrides: {
    readonly thread?: Parameters<typeof makeThread>[2];
    readonly run?: Parameters<typeof makeRun>[3];
    readonly runs?: ReadonlyArray<ReturnType<typeof makeRun>>;
    readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly runtimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  } = {},
) {
  const threadId = ThreadId.make("thread:gateway-fallback");
  const runId = RunId.make("run:gateway-fallback");
  const thread = makeThread(threadId, now, {
    modelSelection: gateway(),
    ...overrides.thread,
  });
  const run = makeRun(threadId, runId, now, {
    status: "failed",
    startedAt: now,
    completedAt: now,
    modelSelection: gateway(),
    ...overrides.run,
  });
  const runs = overrides.runs ?? [run];
  const turnItems = overrides.turnItems ?? [errorItem(threadId, runId)];
  return {
    threadId,
    runId,
    input: {
      thread,
      runs,
      turnItems,
      runtimeRequests: overrides.runtimeRequests ?? [],
      runId,
    },
  };
}

describe("dshQuotaDay", () => {
  it("uses the GMT+8 calendar day", () => {
    expect(dshQuotaDay(Date.parse("2026-12-27T15:59:59.999Z"))).toBe("2026-12-27");
    expect(dshQuotaDay(Date.parse("2026-12-27T16:00:00.000Z"))).toBe("2026-12-28");
    expect(dshQuotaDay(Date.parse("2026-12-26T16:00:00.000Z"))).toBe("2026-12-27");
  });
});

describe("parseDshRouteModel", () => {
  it("reads a two-element JSON string array", () => {
    expect(parseDshRouteModel('["deepseek-official","deepseek-flash"]')).toEqual({
      route: "deepseek-official",
      model: "deepseek-flash",
    });
    expect(parseDshRouteModel(' [" acme-gateway " , " deepseek-flash "] ')).toEqual({
      route: "acme-gateway",
      model: "deepseek-flash",
    });
  });

  it("rejects malformed or unexpected shapes", () => {
    expect(parseDshRouteModel("not json")).toBeNull();
    expect(parseDshRouteModel('{"route":"x","model":"y"}')).toBeNull();
    expect(parseDshRouteModel('["only-one"]')).toBeNull();
    expect(parseDshRouteModel('["a","b","c"]')).toBeNull();
    expect(parseDshRouteModel('["","model"]')).toBeNull();
    expect(parseDshRouteModel('["route",""]')).toBeNull();
    expect(parseDshRouteModel("[1,2]")).toBeNull();
    expect(parseDshRouteModel('["route",null]')).toBeNull();
  });
});

describe("readDshOfficialSpend", () => {
  it("sums only today's DSH official buckets with the official USD/CNY ratio", () => {
    const reading = readDshOfficialSpend(
      summary({
        buckets: [
          bucket({ costUsd: 1 }),
          bucket({ costUsd: 0.5, model: `${DSH_OFFICIAL_ROUTE}/other-model` }),
          bucket({ costUsd: 9, model: `${DSH_GATEWAY_ROUTE}/${DSH_FALLBACK_MODEL}` }),
          bucket({ costUsd: 9, provider: "codex" }),
          bucket({ costUsd: 9, day: "2026-12-26" as UsageBucket["day"] }),
        ],
      }),
      "2026-12-27",
    );
    expect(reading.kind).toBe("known");
    if (reading.kind === "known") {
      expect(reading.cny).toBeCloseTo(1.5 * DSH_USD_TO_CNY, 10);
    }
  });

  it("treats the limit as inclusive and stays below it under 50 CNY", () => {
    const below = readDshOfficialSpend(
      summary({ buckets: [bucket({ costUsd: 49.99 / DSH_USD_TO_CNY })] }),
      "2026-12-27",
    );
    const atLimit = readDshOfficialSpend(
      summary({ buckets: [bucket({ costUsd: 50 / DSH_USD_TO_CNY })] }),
      "2026-12-27",
    );
    expect(below.kind).toBe("known");
    if (below.kind === "known") expect(below.cny).toBeLessThan(50);
    expect(atLimit.kind).toBe("known");
    if (atLimit.kind === "known") expect(atLimit.cny).toBeGreaterThanOrEqual(50);
  });

  it("returns zero without buckets or without DSH sources", () => {
    expect(readDshOfficialSpend(summary({ buckets: [] }), "2026-12-27")).toEqual({
      kind: "known",
      cny: 0,
    });
    expect(
      readDshOfficialSpend(
        summary({
          buckets: [],
          sources: [
            source({
              fingerprint: {
                hostId: "host",
                provider: "codex",
                resolvedHomePath: "/home/user/.codex",
                volumeId: "vol",
              },
            }),
          ],
        }),
        "2026-12-27",
      ),
    ).toEqual({ kind: "known", cny: 0 });
  });

  it("treats a missing DSH source as zero rather than incomplete", () => {
    expect(
      readDshOfficialSpend(
        summary({ buckets: [], sources: [source({ status: "missing" })] }),
        "2026-12-27",
      ),
    ).toEqual({ kind: "known", cny: 0 });
  });

  it("reads incomplete sources as unknown when the known spend is under the limit", () => {
    const cases: Array<[Partial<UsageSource>, string]> = [
      [{ status: "failed" }, "source-failed"],
      [{ status: "partial" }, "source-partial"],
      [{ malformedRecords: 1 }, "malformed-records"],
      [{ refreshing: true }, "refreshing"],
    ];
    for (const [overrides, reason] of cases) {
      expect(readDshOfficialSpend(summary({ sources: [source(overrides)] }), "2026-12-27")).toEqual(
        { kind: "unknown", reason },
      );
    }
  });

  it("reads an ungranted DSH source as unknown", () => {
    const summaryWithAccess = {
      ...summary(),
      accessRequests: [
        {
          instanceId: ProviderInstanceId.make("dsh"),
          driver: ProviderDriverKind.make("dsh"),
          provider: "dsh" as const,
          paths: [],
        },
      ],
    } as UsageSummary;
    expect(readDshOfficialSpend(summaryWithAccess, "2026-12-27")).toEqual({
      kind: "unknown",
      reason: "access-required",
    });
  });

  it("reads unpriced official records as unknown below the limit but conclusive at the limit", () => {
    expect(
      readDshOfficialSpend(summary({ buckets: [bucket({ unpricedRecords: 1 })] }), "2026-12-27"),
    ).toEqual({ kind: "unknown", reason: "unpriced-records" });

    const atLimit = readDshOfficialSpend(
      summary({
        buckets: [bucket({ costUsd: 50 / DSH_USD_TO_CNY, unpricedRecords: 2 })],
        sources: [source({ status: "partial" })],
      }),
      "2026-12-27",
    );
    expect(atLimit.kind).toBe("known");
    if (atLimit.kind === "known") expect(atLimit.cny).toBeGreaterThanOrEqual(50);
  });
});

describe("dshNewThreadModelSelection", () => {
  it("keeps the official selection without data or below the limit", () => {
    const selection: ModelSelection = {
      ...official(),
      options: [{ id: "reasoning_effort", value: "high" }],
    };
    expect(dshNewThreadModelSelection(selection, null)).toBe(selection);
    expect(dshNewThreadModelSelection(selection, 49.99)).toBe(selection);
  });

  it("moves official selections at or over the limit to the gateway and drops options", () => {
    const selection: ModelSelection = {
      ...official("glm-5.3-flash"),
      options: [{ id: "reasoning_effort", value: "high" }],
    };
    expect(dshNewThreadModelSelection(selection, 50)).toEqual(gateway());
    expect(dshNewThreadModelSelection(selection, 50).options).toBeUndefined();
  });

  it("leaves non-official and malformed selections alone", () => {
    const selections: ModelSelection[] = [
      gateway(),
      personal(),
      { instanceId, model: "not json" },
      { instanceId: "other" as ModelSelection["instanceId"], model: "gpt-5.4" },
    ];
    for (const selection of selections) {
      expect(dshNewThreadModelSelection(selection, 100)).toBe(selection);
    }
  });
});

describe("dshGatewayFallbackSelection", () => {
  it("maps only the gateway deepseek-flash selection to the personal route", () => {
    const selection: ModelSelection = {
      ...gateway(),
      options: [{ id: "reasoning_effort", value: "max" }],
    };
    expect(dshGatewayFallbackSelection(selection)).toEqual(personal());
    expect(dshGatewayFallbackSelection(selection)?.options).toBeUndefined();
  });

  it("leaves other models and routes alone", () => {
    expect(dshGatewayFallbackSelection(gateway("deepseek-pro"))).toBeNull();
    expect(dshGatewayFallbackSelection(official())).toBeNull();
    expect(dshGatewayFallbackSelection(personal())).toBeNull();
    expect(dshGatewayFallbackSelection({ instanceId, model: "not json" })).toBeNull();
  });
});

describe("dshGatewayFallbackAction", () => {
  it("retries a failed gateway run without tool side effects", () => {
    expect(dshGatewayFallbackAction(fallbackState().input)).toBe("retry");
  });

  it("accepts transport failures as gateway failures", () => {
    const { threadId, runId, input } = fallbackState();
    expect(
      dshGatewayFallbackAction({
        ...input,
        turnItems: [errorItem(threadId, runId, "transport_error")],
      }),
    ).toBe("retry");
  });

  it("does not fall back for other failure classes", () => {
    for (const failureClass of [
      "usage_limit",
      "permission_error",
      "validation_error",
      "unknown",
    ] as const) {
      const { threadId, runId, input } = fallbackState();
      expect(
        dshGatewayFallbackAction({
          ...input,
          turnItems: [errorItem(threadId, runId, failureClass)],
        }),
      ).toBeNull();
    }
  });

  it("selects only when the run already used tools with side effects", () => {
    const toolItems = (
      threadId: ThreadId,
      runId: RunId,
    ): ReadonlyArray<OrchestrationV2TurnItem> => [
      makeTurnItem(threadId, TurnItemId.make("item:command_execution"), now, {
        type: "command_execution",
        runId,
        input: "echo hi",
        output: "hi",
        exitCode: 0,
      }),
      makeTurnItem(threadId, TurnItemId.make("item:file_change"), now, {
        type: "file_change",
        runId,
        fileName: "a.ts",
      }),
      makeTurnItem(threadId, TurnItemId.make("item:dynamic_tool"), now, {
        type: "dynamic_tool",
        runId,
        toolName: "mcp__test_tool",
        input: {},
        output: { ok: true },
      }),
      makeTurnItem(threadId, TurnItemId.make("item:subagent"), now, {
        type: "subagent",
        runId,
        subagentId: NodeId.make("node:subagent"),
        origin: "provider_native",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId: null,
        prompt: "do work",
        result: null,
      }),
    ];
    for (const toolItem of toolItems(
      ThreadId.make("thread:gateway-fallback"),
      RunId.make("run:gateway-fallback"),
    )) {
      const { input } = fallbackState();
      expect(
        dshGatewayFallbackAction({
          ...input,
          turnItems: [...input.turnItems, toolItem],
        }),
      ).toBe("select_only");
    }
  });

  it("retries when the only command item is T3's workspace preparation", () => {
    const { threadId, runId, input } = fallbackState();
    const preparation = makeTurnItem(threadId, TurnItemId.make("item:workspace_preparation"), now, {
      type: "command_execution",
      runId,
      input: "Preparing workspace",
      output: "Workspace preparation completed.",
      exitCode: 0,
    });
    expect(
      dshGatewayFallbackAction({ ...input, turnItems: [...input.turnItems, preparation] }),
    ).toBe("retry");
  });

  it("retries when the run has only read-only items", () => {
    const { threadId, runId, input } = fallbackState();
    const assistant = makeTurnItem(threadId, TurnItemId.make("item:assistant"), now, {
      type: "assistant_message",
      runId,
      messageId: MessageId.make("message:assistant"),
      text: "working",
      streaming: false,
    });
    expect(dshGatewayFallbackAction({ ...input, turnItems: [...input.turnItems, assistant] })).toBe(
      "retry",
    );
  });

  it("ignores runs that are not failed gateway runs owned by the thread", () => {
    const notFailed = fallbackState({ run: { status: "completed", completedAt: now } });
    expect(dshGatewayFallbackAction(notFailed.input)).toBeNull();

    const officialRun = fallbackState({
      thread: { modelSelection: official() },
      run: { modelSelection: official() },
    });
    expect(dshGatewayFallbackAction(officialRun.input)).toBeNull();

    const otherGatewayModel = fallbackState({
      thread: { modelSelection: gateway("deepseek-pro") },
      run: { modelSelection: gateway("deepseek-pro") },
    });
    expect(dshGatewayFallbackAction(otherGatewayModel.input)).toBeNull();

    const missingRun = fallbackState({ runs: [] });
    expect(dshGatewayFallbackAction(missingRun.input)).toBeNull();
  });

  it("does not fall back after the thread selection changed", () => {
    const state = fallbackState({ thread: { modelSelection: official() } });
    expect(dshGatewayFallbackAction(state.input)).toBeNull();
  });

  it("does not fall back when a newer run already executed", () => {
    const { threadId, input } = fallbackState();
    const later = makeRun(threadId, RunId.make("run:later"), now, {
      ordinal: 2,
      status: "completed",
      startedAt: now,
      completedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(now) + 1_000),
    });
    expect(dshGatewayFallbackAction({ ...input, runs: [...input.runs, later] })).toBeNull();
  });

  it("does not fall back while another run is queued or active", () => {
    const { threadId, input } = fallbackState();
    for (const status of ["queued", "preparing", "starting", "running", "waiting"] as const) {
      const blocking = makeRun(threadId, RunId.make(`run:${status}`), now, {
        ordinal: 2,
        status,
        startedAt: status === "queued" || status === "preparing" ? null : now,
        completedAt: null,
      });
      expect(dshGatewayFallbackAction({ ...input, runs: [...input.runs, blocking] })).toBeNull();
    }
  });

  it("does not fall back for archived, deleted or settled threads", () => {
    expect(
      dshGatewayFallbackAction(fallbackState({ thread: { archivedAt: now } }).input),
    ).toBeNull();
    expect(
      dshGatewayFallbackAction(fallbackState({ thread: { deletedAt: now } }).input),
    ).toBeNull();
    expect(
      dshGatewayFallbackAction(fallbackState({ thread: { settledOverride: "settled" } }).input),
    ).toBeNull();
  });

  it("does not fall back while a runtime request is pending", () => {
    expect(
      dshGatewayFallbackAction(
        fallbackState({ runtimeRequests: [runtimeRequest("pending")] }).input,
      ),
    ).toBeNull();
    expect(
      dshGatewayFallbackAction(
        fallbackState({ runtimeRequests: [runtimeRequest("resolved")] }).input,
      ),
    ).toBe("retry");
  });
});
