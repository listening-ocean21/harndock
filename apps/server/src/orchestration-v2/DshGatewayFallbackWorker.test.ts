import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { UsageSummary } from "@t3tools/contracts/usage";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  makeNode,
  makeRun,
  makeThread,
  makeTurnItem,
  nodeUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as UsageService from "../usage/UsageService.ts";
import {
  DSH_FALLBACK_MODEL,
  DSH_GATEWAY_ROUTE,
  DSH_OFFICIAL_ROUTE,
  DSH_PERSONAL_ROUTE,
  dshQuotaDay,
} from "../usage/dshOfficialQuota.ts";
import {
  DshOfficialDailySpend,
  layerDshOfficialDailySpend,
} from "../usage/dshOfficialDailySpend.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as DshGatewayFallbackWorker from "./DshGatewayFallbackWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const dshInstanceId = ProviderInstanceId.make("dsh");
const route = (name: string): ModelSelection => ({
  instanceId: dshInstanceId,
  model: JSON.stringify([name, DSH_FALLBACK_MODEL]),
});
const official = route(DSH_OFFICIAL_ROUTE);
const gateway = route(DSH_GATEWAY_ROUTE);
const personal = route(DSH_PERSONAL_ROUTE);

const stubAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: dshInstanceId,
  driver: ProviderDriverKind.make("dsh"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("dsh fallback tests do not execute provider turns"),
};

function summary(costUsd: number, day: string): UsageSummary {
  return {
    contractVersion: 6,
    readAt: "2026-12-27T04:00:00.000Z",
    timeZone: "Asia/Shanghai",
    sinceDay: day as UsageSummary["sinceDay"],
    untilDay: day as UsageSummary["untilDay"],
    buckets: [
      {
        day: day as UsageSummary["sinceDay"],
        provider: "dsh",
        model: `${DSH_OFFICIAL_ROUTE}/${DSH_FALLBACK_MODEL}`,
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
        status: "ok",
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

function makeLayer(spendCny = 0) {
  const databaseLayer = SqlitePersistence.layerMemory;
  const layerUsage = Layer.succeed(UsageService.UsageService, {
    readSummary: () =>
      Clock.currentTimeMillis.pipe(
        Effect.map((nowMs) => summary(spendCny / (20 / 3), dshQuotaDay(nowMs))),
      ),
    refreshRates: Effect.die("unused"),
    readRates: Effect.succeed(null),
  });
  const layerSpend = layerDshOfficialDailySpend.pipe(Layer.provide(layerUsage));
  return ProviderReplayHarness.layerWithRegistry(
    { name: "dsh-gateway-fallback" },
    ProviderAdapterRegistry.layerFromAdapters([stubAdapter]),
    {
      databaseLayer,
      runEffectWorker: false,
      settings: {
        providerInstances: {
          [dshInstanceId]: { driver: ProviderDriverKind.make("dsh"), enabled: true },
        },
      },
    },
  ).pipe(Layer.provideMerge(layerSpend));
}

const now = DateTime.makeUnsafe(Date.parse("2026-12-27T04:00:00.000Z"));

const refreshSpend = Effect.gen(function* () {
  const spend = yield* DshOfficialDailySpend;
  yield* spend.refresh;
});

const failedRun = (
  threadId: ThreadId,
  runId: RunId,
  modelSelection: ModelSelection = gateway,
): OrchestrationV2Run =>
  makeRun(threadId, runId, now, {
    status: "failed",
    startedAt: now,
    completedAt: now,
    providerInstanceId: dshInstanceId,
    modelSelection,
  });

const failureItem = (
  threadId: ThreadId,
  runId: RunId,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "error" }>> = {},
): OrchestrationV2TurnItem =>
  makeTurnItem(threadId, TurnItemId.make("item:error"), now, {
    type: "error",
    runId,
    nodeId: null,
    status: "failed",
    failure: {
      class: "provider_error",
      message: "gateway failed",
      code: null,
      retryable: true,
    },
    ...overrides,
  });

const commandItem = (threadId: ThreadId, runId: RunId): OrchestrationV2TurnItem =>
  makeTurnItem(threadId, TurnItemId.make("item:command"), now, {
    type: "command_execution",
    runId,
    input: "echo hi",
    output: "hi",
    exitCode: 0,
  });

const seedThread = (
  sink: EventSink.EventSinkV2["Service"],
  thread: OrchestrationV2AppThread,
  runs: ReadonlyArray<OrchestrationV2Run> = [],
  items: ReadonlyArray<OrchestrationV2TurnItem> = [],
) =>
  sink.write({
    events: [
      threadCreatedEvent(`event:thread:${thread.id}`, thread),
      ...runs.flatMap((run) => [
        runEvent(`event:run:created:${run.id}`, "run.created", run),
        ...(run.rootNodeId === null
          ? []
          : [
              nodeUpdatedEvent(
                `event:node:${run.rootNodeId}`,
                makeNode(run.threadId, run.rootNodeId, now, {
                  runId: run.id,
                  rootNodeId: run.rootNodeId,
                  status: "running",
                }),
              ),
            ]),
      ]),
      ...items.map((item) => turnItemUpdatedEvent(`event:item:${item.id}`, item)),
    ],
  });

it.effect("retries a failed gateway run on the personal account when no tool ran", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:retry");
    const runId = RunId.make("run:fallback:retry");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: gateway,
    });
    const run = failedRun(threadId, runId);
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(sink, thread, [run], [failureItem(threadId, runId)]);

      const worker = yield* DshGatewayFallbackWorker.make;
      yield* worker.handleEvent(runEvent("event:trigger:retry", "run.updated", run, now));
      yield* worker.handleEvent(
        turnItemUpdatedEvent("event:trigger:error", failureItem(threadId, runId), now),
      );

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, personal);
      assert.lengthOf(projection.runs, 2);
      const retry = projection.runs.find((candidate) => candidate.id !== runId);
      assert.deepEqual(retry?.modelSelection, personal);
      const retryMessage = projection.messages.find(
        (message) => message.text === "Continue where you left off.",
      );
      assert.isDefined(retryMessage);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("retries a failed gateway run whose only command item is workspace preparation", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:workspace-prep");
    const runId = RunId.make("run:fallback:workspace-prep");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: gateway,
    });
    const run = failedRun(threadId, runId);
    const preparation = makeTurnItem(threadId, TurnItemId.make("item:workspace-prep"), now, {
      type: "command_execution",
      runId,
      input: "Preparing workspace",
      output: "Workspace preparation completed.",
      exitCode: 0,
    });
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(sink, thread, [run], [failureItem(threadId, runId), preparation]);

      const worker = yield* DshGatewayFallbackWorker.make;
      yield* worker.handleEvent(runEvent("event:trigger:workspace-prep", "run.updated", run, now));

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, personal);
      assert.lengthOf(projection.runs, 2);
      const retry = projection.runs.find((candidate) => candidate.id !== runId);
      assert.deepEqual(retry?.modelSelection, personal);
      const retryMessage = projection.messages.find(
        (message) => message.text === "Continue where you left off.",
      );
      assert.isDefined(retryMessage);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("only changes the thread selection when the failed gateway run used tools", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:tools");
    const runId = RunId.make("run:fallback:tools");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: gateway,
    });
    const run = failedRun(threadId, runId);
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(
        sink,
        thread,
        [run],
        [failureItem(threadId, runId), commandItem(threadId, runId)],
      );

      const worker = yield* DshGatewayFallbackWorker.make;
      yield* worker.handleEvent(runEvent("event:trigger:tools", "run.updated", run, now));

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, personal);
      assert.lengthOf(projection.runs, 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("ignores a personal-route failure and other non-gateway runs", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:personal");
    const runId = RunId.make("run:fallback:personal");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: personal,
    });
    const run = failedRun(threadId, runId, personal);
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(sink, thread, [run], [failureItem(threadId, runId)]);

      const worker = yield* DshGatewayFallbackWorker.make;
      yield* worker.handleEvent(runEvent("event:trigger:personal", "run.updated", run, now));

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, personal);
      assert.lengthOf(projection.runs, 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("rejects a fallback message.dispatch that did not come from the agent server", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:provenance");
    const runId = RunId.make("run:fallback:provenance");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: gateway,
    });
    const run = failedRun(threadId, runId);
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(sink, thread, [run], [failureItem(threadId, runId)]);

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:fallback:forged"),
        messageId: MessageId.make("message:fallback:forged"),
        threadId,
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
        modelSelection: personal,
        dshGatewayFallbackOfRunId: runId,
      });

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, gateway);
      assert.lengthOf(projection.runs, 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("rejects a fallback retry once the run has tool side effects or a wrong selection", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:guard-tools");
    const runId = RunId.make("run:fallback:guard-tools");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: gateway,
    });
    const run = failedRun(threadId, runId);
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(
        sink,
        thread,
        [run],
        [failureItem(threadId, runId), commandItem(threadId, runId)],
      );

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:fallback:with-tools"),
        messageId: MessageId.make("message:fallback:with-tools"),
        threadId,
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        modelSelection: personal,
        dshGatewayFallbackOfRunId: runId,
      });
      let projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, gateway);
      assert.lengthOf(projection.runs, 1);

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:fallback:wrong-model"),
        messageId: MessageId.make("message:fallback:wrong-model"),
        threadId,
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        modelSelection: official,
        dshGatewayFallbackOfRunId: runId,
      });
      projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, gateway);
      assert.lengthOf(projection.runs, 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("thread.model-selection.set accepts a guarded fallback and ignores a stale one", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:fallback:select");
    const runId = RunId.make("run:fallback:select");
    const thread = makeThread(threadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: gateway,
    });
    const run = failedRun(threadId, runId);
    const layer = makeLayer();

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seedThread(
        sink,
        thread,
        [run],
        [failureItem(threadId, runId), commandItem(threadId, runId)],
      );

      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("command:fallback:select"),
        threadId,
        modelSelection: personal,
        dshGatewayFallbackOfRunId: runId,
      });
      let projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, personal);
      assert.lengthOf(projection.runs, 1);

      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("command:fallback:select-stale"),
        threadId,
        modelSelection: official,
        dshGatewayFallbackOfRunId: runId,
      });
      projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(projection.thread.modelSelection, personal);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("delegated_task.request moves an over-budget official child to the gateway", () =>
  Effect.gen(function* () {
    const parentThreadId = ThreadId.make("thread:delegated:parent");
    const parentRunId = RunId.make("run:delegated:parent");
    const parentNodeId = NodeId.make("node:delegated:parent");
    const parentThread = makeThread(parentThreadId, now, {
      providerInstanceId: dshInstanceId,
      modelSelection: official,
    });
    const parentRun = makeRun(parentThreadId, parentRunId, now, {
      status: "running",
      startedAt: now,
      completedAt: null,
      providerInstanceId: dshInstanceId,
      modelSelection: official,
      rootNodeId: parentNodeId,
    });
    const layer = makeLayer(50);

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* refreshSpend;
      yield* seedThread(sink, parentThread, [parentRun]);

      const result = yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("command:delegated:gateway"),
        parentThreadId,
        parentRunId,
        parentNodeId,
        task: "Do the subtask",
        modelSelection: official,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "server",
      });
      const childThreadId = result.storedEvents
        .map((stored) => stored.event)
        .find(
          (event) => event.type === "thread.created" && event.threadId !== parentThreadId,
        )?.threadId;
      assert.isDefined(childThreadId);
      const child = yield* orchestrator.getThreadProjection(childThreadId!);
      assert.deepEqual(child.thread.modelSelection, gateway);
      assert.deepEqual(child.runs[0]?.modelSelection, gateway);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("delegated_task.request keeps the official child under budget", () =>
  Effect.gen(function* () {
    const parentThreadId = ThreadId.make("thread:delegated:under");
    const parentRunId = RunId.make("run:delegated:under");
    const parentNodeId = NodeId.make("node:delegated:under");
    const parentThread = makeThread(parentThreadId, now, {
      projectId: ProjectId.make("project:delegated:under"),
      modelSelection: official,
    });
    const parentRun = makeRun(parentThreadId, parentRunId, now, {
      status: "running",
      startedAt: now,
      completedAt: null,
      providerInstanceId: dshInstanceId,
      modelSelection: official,
      rootNodeId: parentNodeId,
    });
    const layer = makeLayer(10);

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* refreshSpend;
      yield* seedThread(sink, parentThread, [parentRun]);

      const result = yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("command:delegated:official"),
        parentThreadId,
        parentRunId,
        parentNodeId,
        task: "Do the subtask",
        modelSelection: official,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "server",
      });
      const childThreadId = result.storedEvents
        .map((stored) => stored.event)
        .find(
          (event) => event.type === "thread.created" && event.threadId !== parentThreadId,
        )?.threadId;
      assert.isDefined(childThreadId);
      const child = yield* orchestrator.getThreadProjection(childThreadId!);
      assert.deepEqual(child.thread.modelSelection, official);
      assert.deepEqual(child.runs[0]?.modelSelection, official);
    }).pipe(Effect.provide(layer));
  }),
);
