import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { forkParked } from "../serverActivation.ts";
import { DSH_OFFICIAL_ROUTE, parseDshRouteModel } from "../usage/dshOfficialQuota.ts";
import { DshOfficialDailySpend } from "../usage/dshOfficialDailySpend.ts";
import * as Orchestrator from "./Orchestrator.ts";

const SETTLED_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

/** Only official-route usage grows the spend the quota tracks, and only a settled run adds any. */
export const officialRunSettled = (event: OrchestrationV2DomainEvent): boolean =>
  event.type === "run.updated" &&
  SETTLED_RUN_STATUSES.has(event.payload.status) &&
  parseDshRouteModel(event.payload.modelSelection.model)?.route === DSH_OFFICIAL_ROUTE;

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const spend = yield* DshOfficialDailySpend;
    const refreshInBackground = spend.refresh.pipe(Effect.forkDetach, Effect.asVoid);
    yield* forkParked(refreshInBackground);
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
        officialRunSettled(event) ? refreshInBackground : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("dsh-official-quota.stream-failed", { cause }),
        ),
      ),
    );
  }),
);
