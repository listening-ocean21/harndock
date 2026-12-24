import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import type { EnvironmentShellState } from "./environmentShells.ts";
import { createOrchestrationEnvironmentAtoms } from "./orchestration.ts";

const ENVIRONMENT = new PrimaryConnectionTarget({
  environmentId: "workflow-query-environment" as never,
  label: "Workflow query environment",
  httpBaseUrl: "https://workflow-query.example.test",
  wsBaseUrl: "wss://workflow-query.example.test",
});
const environmentId = ENVIRONMENT.environmentId;
const threadId = ThreadId.make("thread:workflow-query");
const projection = { runs: [], subagents: [] } as unknown as OrchestrationV2ThreadProjection;

function connectionState(
  overrides: Partial<SupervisorConnectionState> = {},
): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
    ...overrides,
  };
}

function shellState(
  summary?: {
    readonly revision?: number;
    readonly activeWorkflowCount?: number;
  },
  removed = -1,
  snapshotSequence = 1,
): Pick<EnvironmentShellState, "removedAt" | "snapshot"> {
  const snapshot =
    summary === undefined
      ? { schemaVersion: 1, snapshotSequence, projects: [], threads: [], archivedThreads: [] }
      : {
          schemaVersion: 1,
          snapshotSequence,
          projects: [],
          archivedThreads: [],
          threads: [
            {
              id: threadId,
              workflowSummary: {
                latestActivityAt: DateTime.makeUnsafe("2026-12-22T00:00:00.000Z"),
                ...(summary.revision === undefined ? {} : { revision: summary.revision }),
                workflowCount: 1,
                activeWorkflowCount: summary.activeWorkflowCount ?? 1,
                completedWorkflowCount: 0,
                failedWorkflowCount: 0,
                stoppedWorkflowCount: 0,
                agentCount: 2,
                activeAgentCount: 1,
                completedAgentCount: 1,
                failedAgentCount: 0,
                stoppedAgentCount: 0,
              },
            },
          ],
        };
  return {
    snapshot: Option.some(snapshot as never),
    removedAt: new Map(removed < 0 ? [] : [[threadId, removed]]),
  };
}

const makeRegistry = () =>
  AtomRegistry.make({
    scheduleTask: (task) => {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) task();
      });
      return () => {
        cancelled = true;
      };
    },
  });

const flushMicrotasks = Effect.promise(async () => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
});

const readQuery = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) =>
  AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
    Effect.tap(() => flushMicrotasks),
  );

function makeHarness(options: {
  readonly execute: (input: {
    readonly threadId: ThreadId;
    readonly fields?: ReadonlyArray<string>;
  }) => Effect.Effect<OrchestrationV2ThreadProjection, never>;
  readonly initialShellState: Pick<EnvironmentShellState, "removedAt" | "snapshot">;
}) {
  return Effect.gen(function* () {
    const calls: Array<{
      readonly threadId: ThreadId;
      readonly fields?: ReadonlyArray<string>;
    }> = [];
    const rpcSession = {
      client: {
        [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (input: {
          readonly threadId: ThreadId;
          readonly fields?: ReadonlyArray<string>;
        }) => {
          calls.push(input);
          return options.execute(input);
        },
      },
    } as unknown as RpcSession.RpcSession;
    const supervisorState = yield* SubscriptionRef.make(connectionState());
    const supervisorSession = yield* SubscriptionRef.make(Option.some(rpcSession));
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: ENVIRONMENT,
      state: supervisorState,
      session: supervisorSession,
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
      _environmentId,
      effect,
    ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
    const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
      _environmentId,
      stream,
    ) =>
      Stream.suspend(() =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
    const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
      run,
      followStream,
      stateChanges: () => SubscriptionRef.changes(supervisorState),
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    const runtime = Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("Unexpected HTTP request")),
        ),
      ),
    );
    const shellStateAtom = Atom.make(options.initialShellState);
    const orchestration = createOrchestrationEnvironmentAtoms(runtime, {
      shellState: () => shellStateAtom,
    });
    const atom = orchestration.threadWorkflowRecords({
      environmentId,
      input: { threadId },
    });
    return { atom, calls, shellStateAtom, orchestration };
  });
}

describe("threadWorkflowRecords query", () => {
  it.effect("shares one complete-record read and debounces workflow-only refresh triggers", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
      const harness = yield* makeHarness({
        execute: () => Effect.succeed(projection),
        initialShellState: shellState({ revision: 1 }),
      });
      const registry = makeRegistry();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const unmount = registry.mount(harness.atom);

      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(harness.calls).toEqual([{ threadId, fields: ["runs", "subagents"] }]);

      const siblingAtom = harness.orchestration.threadWorkflowRecords({
        environmentId,
        input: { threadId },
      });
      expect(siblingAtom).toBe(harness.atom);
      expect(yield* readQuery(registry, siblingAtom)).toEqual(projection);
      expect(harness.calls).toHaveLength(1);

      registry.set(harness.shellStateAtom, shellState({ revision: 1 }, -1, 2));
      vi.advanceTimersByTime(250);
      yield* flushMicrotasks;
      expect(harness.calls).toHaveLength(1);

      registry.set(harness.shellStateAtom, shellState({ revision: 2 }));
      vi.advanceTimersByTime(100);
      yield* flushMicrotasks;
      registry.set(harness.shellStateAtom, shellState({ revision: 3 }));
      vi.advanceTimersByTime(249);
      yield* flushMicrotasks;
      expect(harness.calls).toHaveLength(1);
      vi.advanceTimersByTime(1);
      yield* flushMicrotasks;
      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(harness.calls).toHaveLength(2);

      registry.set(harness.shellStateAtom, shellState(undefined));
      vi.advanceTimersByTime(250);
      yield* flushMicrotasks;
      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(harness.calls).toHaveLength(3);
      unmount();
    }),
  );

  it.effect("ignores the shell snapshot sequence when revision is absent", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
      const harness = yield* makeHarness({
        execute: () => Effect.succeed(projection),
        initialShellState: shellState({}, -1, 1),
      });
      const registry = makeRegistry();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const unmount = registry.mount(harness.atom);

      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(harness.calls).toHaveLength(1);

      registry.set(harness.shellStateAtom, shellState({}, -1, 2));
      vi.advanceTimersByTime(250);
      yield* flushMicrotasks;
      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(harness.calls).toHaveLength(1);

      registry.set(harness.shellStateAtom, shellState({ activeWorkflowCount: 2 }, -1, 3));
      vi.advanceTimersByTime(250);
      yield* flushMicrotasks;
      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(harness.calls).toHaveLength(2);
      unmount();
    }),
  );

  it.effect("coalesces a refresh that arrives while the previous read is in flight", () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
      const secondStarted = Latch.makeUnsafe();
      const releaseSecond = Latch.makeUnsafe();
      let reads = 0;
      const harness = yield* makeHarness({
        execute: () =>
          Effect.suspend(() => {
            reads += 1;
            if (reads === 2) {
              secondStarted.openUnsafe();
              return releaseSecond.await.pipe(Effect.as(projection));
            }
            return Effect.succeed(projection);
          }),
        initialShellState: shellState({ revision: 1 }),
      });
      const registry = makeRegistry();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const unmount = registry.mount(harness.atom);

      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      expect(reads).toBe(1);

      registry.set(harness.shellStateAtom, shellState({ revision: 2 }));
      vi.advanceTimersByTime(250);
      yield* secondStarted.await;

      registry.set(harness.shellStateAtom, shellState({ revision: 3 }));
      vi.advanceTimersByTime(250);
      yield* flushMicrotasks;
      releaseSecond.openUnsafe();
      expect(yield* readQuery(registry, harness.atom)).toEqual(projection);
      yield* flushMicrotasks;
      expect(reads).toBe(3);
      unmount();
    }),
  );
});
