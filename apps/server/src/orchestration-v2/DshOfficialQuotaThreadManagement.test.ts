import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { UsageSummary } from "@t3tools/contracts/usage";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as UsageService from "../usage/UsageService.ts";
import {
  DSH_FALLBACK_MODEL,
  DSH_GATEWAY_ROUTE,
  DSH_OFFICIAL_ROUTE,
  DSH_PERSONAL_ROUTE,
} from "../usage/dshOfficialQuota.ts";
import {
  DshOfficialDailySpend,
  layerDshOfficialDailySpend,
} from "../usage/dshOfficialDailySpend.ts";

const dshInstanceId = ProviderInstanceId.make("dsh");
const nowMs = Date.parse("2026-12-27T04:00:00.000Z");
const officialModel: ModelSelection = {
  instanceId: dshInstanceId,
  model: JSON.stringify([DSH_OFFICIAL_ROUTE, DSH_FALLBACK_MODEL]),
};
const gatewayModel: ModelSelection = {
  instanceId: dshInstanceId,
  model: JSON.stringify([DSH_GATEWAY_ROUTE, DSH_FALLBACK_MODEL]),
};

const stubAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: dshInstanceId,
  driver: ProviderDriverKind.make("dsh"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("thread management quota tests do not execute provider turns"),
};

function summary(costUsd: number, status: "ok" | "partial" = "ok"): UsageSummary {
  return {
    contractVersion: 6,
    readAt: "2026-12-27T04:00:00.000Z",
    timeZone: "Asia/Shanghai",
    sinceDay: "2026-12-27" as UsageSummary["sinceDay"],
    untilDay: "2026-12-27" as UsageSummary["untilDay"],
    buckets: [
      {
        day: "2026-12-27" as UsageSummary["sinceDay"],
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

function makeLayer(spend: { readonly cny: number; readonly status?: "ok" | "partial" }) {
  const reads = { count: 0 };
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest();
  const layerUsage = Layer.succeed(UsageService.UsageService, {
    readSummary: () => {
      reads.count += 1;
      return Effect.succeed(summary(spend.cny / (20 / 3), spend.status ?? "ok"));
    },
    refreshRates: Effect.die("unused"),
    readRates: Effect.succeed(null),
  });
  const layerSpend = layerDshOfficialDailySpend.pipe(Layer.provide(layerUsage));
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "dsh-quota-thread-management" },
    ProviderAdapterRegistry.layerFromAdapters([stubAdapter]),
    { databaseLayer: layerDb, runEffectWorker: false, settings: {} },
  ).pipe(Layer.provideMerge(layerSpend));
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerMgmt = Layer.fresh(ThreadManagementService.layerWithLegacyImporter).pipe(
    Layer.provide(Layer.mergeAll(layerCore, layerReceipts, layerSettings)),
  );
  const layer = Layer.mergeAll(layerDb, layerCore, layerReceipts, layerSettings, layerMgmt).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
  return { layer, reads };
}

function createCommand(
  overrides: {
    readonly commandId?: CommandId;
    readonly threadId?: ThreadId;
    readonly projectId?: ProjectId;
    readonly modelSelection?: ModelSelection;
    readonly imported?: boolean;
  } = {},
) {
  return {
    type: "thread.create" as const,
    commandId: overrides.commandId ?? CommandId.make("command:quota:create"),
    threadId: overrides.threadId ?? ThreadId.make("thread:quota"),
    projectId: overrides.projectId ?? ProjectId.make("project:quota"),
    title: "Quota thread",
    modelSelection: overrides.modelSelection ?? officialModel,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    createdBy: "user" as const,
    creationSource: "web" as const,
    ...(overrides.imported === true
      ? {
          importedNativeThread: {
            ref: {
              driver: ProviderDriverKind.make("dsh"),
              nativeId: "native-session-1",
              strength: "strong" as const,
            },
          },
        }
      : {}),
  };
}

const readThreadModelSelection = (command: ReturnType<typeof createCommand>) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* threads.dispatch(command);
    return (yield* orchestrator.getThreadProjection(command.threadId)).thread.modelSelection;
  });

const refreshSpend = Effect.gen(function* () {
  const spend = yield* DshOfficialDailySpend;
  yield* spend.refresh;
});

it.effect("rewrites a new official thread to the gateway once today's spend reaches 50 CNY", () => {
  const { layer, reads } = makeLayer({ cny: 50 });
  return Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    yield* refreshSpend;
    const selection = yield* readThreadModelSelection(createCommand());
    assert.deepEqual(selection, gatewayModel);
    assert.equal(reads.count, 1);
  }).pipe(Effect.provide(layer));
});

it.effect("keeps an official thread when today's spend is below the limit or unknown", () => {
  const below = makeLayer({ cny: 49.99 });
  const unknown = makeLayer({ cny: 10, status: "partial" });
  return Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const belowSelection = yield* refreshSpend.pipe(
      Effect.andThen(readThreadModelSelection(createCommand())),
      Effect.provide(below.layer),
    );
    assert.deepEqual(belowSelection, officialModel);
    assert.equal(below.reads.count, 1);

    const unknownSelection = yield* refreshSpend.pipe(
      Effect.andThen(readThreadModelSelection(createCommand())),
      Effect.provide(unknown.layer),
    );
    assert.deepEqual(unknownSelection, officialModel);
    assert.equal(unknown.reads.count, 1);
  });
});

it.effect("drops the official reasoning option when it switches to the gateway", () => {
  const { layer } = makeLayer({ cny: 50 });
  return Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    yield* refreshSpend;
    const selection = yield* readThreadModelSelection(
      createCommand({
        modelSelection: {
          ...officialModel,
          options: [{ id: "reasoning_effort", value: "high" }],
        },
      }),
    );
    assert.deepEqual(selection, gatewayModel);
    assert.isUndefined(selection.options);
  }).pipe(Effect.provide(layer));
});

it.effect("does not read spend for non-official routes", () => {
  const { layer, reads } = makeLayer({ cny: 50 });
  return Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const gateway = yield* readThreadModelSelection(
      createCommand({
        commandId: CommandId.make("command:quota:gateway"),
        threadId: ThreadId.make("thread:quota:gateway"),
        modelSelection: gatewayModel,
      }),
    );
    assert.deepEqual(gateway, gatewayModel);
    const personal = yield* readThreadModelSelection(
      createCommand({
        commandId: CommandId.make("command:quota:personal"),
        threadId: ThreadId.make("thread:quota:personal"),
        modelSelection: {
          instanceId: dshInstanceId,
          model: JSON.stringify([DSH_PERSONAL_ROUTE, DSH_FALLBACK_MODEL]),
        },
      }),
    );
    assert.deepEqual(personal.model, JSON.stringify([DSH_PERSONAL_ROUTE, DSH_FALLBACK_MODEL]));
    assert.equal(reads.count, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("does not rewrite imported native threads", () => {
  const { layer, reads } = makeLayer({ cny: 50 });
  return Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const selection = yield* readThreadModelSelection(
      createCommand({
        threadId: ThreadId.make("thread:quota:imported"),
        imported: true,
      }),
    );
    assert.deepEqual(selection, officialModel);
    assert.equal(reads.count, 0);
  }).pipe(Effect.provide(layer));
});

it.effect("does not re-read spend when an accepted thread.create command is replayed", () => {
  const { layer, reads } = makeLayer({ cny: 50 });
  const command = createCommand({
    threadId: ThreadId.make("thread:quota:replay"),
    commandId: CommandId.make("command:quota:replay"),
  });
  return Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    yield* refreshSpend;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* threads.dispatch(command);
    yield* threads.dispatch(command);
    const selection = (yield* orchestrator.getThreadProjection(command.threadId)).thread
      .modelSelection;
    assert.deepEqual(selection, gatewayModel);
    assert.equal(reads.count, 1);
  }).pipe(Effect.provide(layer));
});
