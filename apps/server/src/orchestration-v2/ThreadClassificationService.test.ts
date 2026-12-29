import { assert, describe, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadClassification from "./ThreadClassificationService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

const projectId = ProjectId.make("project:thread-classification");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in classification tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

function makeHarness(
  options: {
    readonly autoClassify?: boolean;
    readonly generateClassification?: TextGeneration.TextGeneration["Service"]["generateThreadClassification"];
  } = {},
) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const generateThreadClassification = vi.fn(
    options.generateClassification ??
      (() => Effect.succeed({ categoryId: "cat-perf", tags: ["调研中", "unknown-tag"] })),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-classification" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      ...(options.autoClassify ? { settings: { threadAutoClassifyEnabled: true } } : {}),
      textGeneration: { generateThreadClassification },
    },
  );
  const createdAt = "2026-06-20T00:00:00.000Z";
  const layerProject = Layer.effectDiscard(
    Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
      projects.apply({
        sequence: 0,
        eventId: EventId.make(`created:${projectId}`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/repo",
          defaultModelSelection: modelSelection,
          scripts: [],
          createdAt,
          updatedAt: createdAt,
        },
      }),
    ).pipe(Effect.orDie),
  ).pipe(Layer.provide(ProjectStore.layer.pipe(Layer.provide(layerDatabase))));

  const layerSettings = ServerSettings.layerTest(
    options.autoClassify ? { threadAutoClassifyEnabled: true } : {},
  );
  const layerService = ThreadClassification.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerOrchestrator,
        ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
        layerSettings,
        NodeServices.layer,
      ),
    ),
  );

  return {
    layer: Layer.mergeAll(
      layerOrchestrator,
      layerProject,
      layerService,
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      layerDatabase,
    ),
    generateThreadClassification,
  };
}

describe("ThreadClassificationService", () => {
  it.effect(
    "does not enqueue or invoke model when threadAutoClassifyEnabled is off by default",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const threadId = ThreadId.make("thread:classify-off");
        const messageId = MessageId.make("msg:classify-off");

        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:create-off"),
          threadId,
          projectId,
          title: "New thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          initialMessage: {
            messageId,
            text: "Investigate virtual list scroll jank",
            attachments: [],
          },
        });

        const queued = yield* outbox.get(`effect:thread-classification.generate:${threadId}`);
        assert.equal(queued._tag, "None");
        assert.equal(harness.generateThreadClassification.mock.calls.length, 0);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("classifies category and valid tags when enabled and respects manual overrides", () => {
    const harness = makeHarness({ autoClassify: true });
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const classifier = yield* ThreadClassification.ThreadClassificationService;

      const threadId = ThreadId.make("thread:classify-on");
      const messageId = MessageId.make("msg:classify-on");
      const cmdId = CommandId.make("cmd:create-on");

      yield* threads.dispatch({
        type: "thread.create",
        commandId: cmdId,
        threadId,
        projectId,
        title: "New thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
        initialMessage: {
          messageId,
          text: "Investigate virtual list scroll jank",
          attachments: [],
        },
      });

      const queued = yield* outbox.get(`effect:thread-classification.generate:${threadId}`);
      assert.equal(queued._tag, "Some");

      yield* classifier.execute({ threadId, requestId: cmdId, messageId });

      const shell = yield* threads.getThreadShell(threadId);
      assert.equal(shell?.categoryId, "cat-perf");
      assert.deepEqual(shell?.tags, ["调研中"]);
      assert.equal(harness.generateThreadClassification.mock.calls.length, 1);

      // Manual category update + O(1) category deletion falls back cleanly
      yield* threads.dispatch({
        type: "thread.category.set",
        commandId: CommandId.make("cmd:manual-cat"),
        threadId,
        categoryId: "cat-fix",
        expectedCategoryId: "cat-perf",
      });
      const updated = yield* threads.getThreadShell(threadId);
      assert.equal(updated?.categoryId, "cat-fix");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("does not overwrite or append when user manually set category and tags first", () => {
    const harness = makeHarness({ autoClassify: true });
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const classifier = yield* ThreadClassification.ThreadClassificationService;

      const threadId = ThreadId.make("thread:manual-first");
      const messageId = MessageId.make("msg:manual-first");
      const cmdId = CommandId.make("cmd:create-manual-first");

      yield* threads.dispatch({
        type: "thread.create",
        commandId: cmdId,
        threadId,
        projectId,
        title: "New thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
        initialMessage: {
          messageId,
          text: "Investigate virtual list scroll jank",
          attachments: [],
        },
      });

      yield* threads.dispatch({
        type: "thread.category.set",
        commandId: CommandId.make("cmd:manual-first-cat"),
        threadId,
        categoryId: "cat-fix",
        expectedCategoryId: null,
      });
      yield* threads.dispatch({
        type: "thread.tag.set",
        commandId: CommandId.make("cmd:manual-first-tag"),
        threadId,
        tag: "已阻塞",
        tagged: true,
        expectedTags: [],
      });

      yield* classifier.execute({ threadId, requestId: cmdId, messageId });

      const shell = yield* threads.getThreadShell(threadId);
      assert.equal(shell?.categoryId, "cat-fix");
      assert.deepEqual(shell?.tags, ["已阻塞"]);
      assert.equal(harness.generateThreadClassification.mock.calls.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });
});
