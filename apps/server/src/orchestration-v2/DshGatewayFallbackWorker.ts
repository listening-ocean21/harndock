import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { forkParked } from "../serverActivation.ts";
import {
  dshGatewayFallbackAction,
  dshGatewayFallbackSelection,
} from "../usage/dshOfficialQuota.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

function failedRunOf(
  event: OrchestrationV2DomainEvent,
): { readonly threadId: ThreadId; readonly runId: RunId } | null {
  if (event.type === "run.updated" && event.payload.status === "failed") {
    return { threadId: event.threadId, runId: event.payload.id };
  }
  if (
    event.type === "turn-item.updated" &&
    event.payload.type === "error" &&
    event.payload.status === "failed" &&
    event.payload.runId !== null
  ) {
    return { threadId: event.threadId, runId: event.payload.runId };
  }
  return null;
}

export const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;

  const consider = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
    const records = yield* projections.getThreadRecords(
      threadId,
      ["runs", "turnItems", "runtimeRequests"],
      {
        turnItemRunIds: [runId],
        recentCommandRuns: { keepRunIds: [runId], omitOlderCompletedRuns: true },
        runtimeRequestStatuses: ["pending"],
      },
    );
    const action = dshGatewayFallbackAction({
      thread: records.thread,
      runs: records.runs,
      turnItems: records.turnItems,
      runtimeRequests: records.runtimeRequests,
      runId,
    });
    if (action === null) return;
    const run = records.runs.find((candidate) => candidate.id === runId);
    if (run === undefined) return;
    const modelSelection = dshGatewayFallbackSelection(run.modelSelection);
    if (modelSelection === null) return;

    if (action === "retry") {
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`dsh-gateway-fallback:retry:${runId}`),
        messageId: MessageId.make(`dsh-gateway-fallback:msg:${runId}`),
        threadId,
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        modelSelection,
        dshGatewayFallbackOfRunId: runId,
      });
      return;
    }
    yield* threads.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make(`dsh-gateway-fallback:select:${runId}`),
      threadId,
      modelSelection,
      dshGatewayFallbackOfRunId: runId,
    });
  });

  const handleEvent = (event: OrchestrationV2DomainEvent) => {
    const candidate = failedRunOf(event);
    if (candidate === null) return Effect.void;
    return consider(candidate.threadId, candidate.runId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("dsh-gateway-fallback.event-failed", {
          threadId: candidate.threadId,
          runId: candidate.runId,
          cause,
        }),
      ),
    );
  };

  return { consider, handleEvent };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* make;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), worker.handleEvent).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("dsh-gateway-fallback.stream-failed", { cause }),
        ),
      ),
    );
  }),
);
