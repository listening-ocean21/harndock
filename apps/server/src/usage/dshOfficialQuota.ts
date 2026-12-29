import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { UsageSummary } from "@t3tools/contracts/usage";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";

export const DSH_OFFICIAL_DAILY_LIMIT_CNY = 50;
export const DSH_QUOTA_TIME_ZONE = "Asia/Shanghai";
export const DSH_QUOTA_READ_MAX_STALE_MS = 15_000;
export const DSH_QUOTA_SPEND_MAX_AGE_MS = 60_000;
/** DeepSeek's CNY and USD price lists price every tier at a fixed 20/3 ratio (for example ¥2/M vs $0.30/M input). */
export const DSH_USD_TO_CNY = 20 / 3;
export const DSH_OFFICIAL_ROUTE = "deepseek-official";
export const DSH_GATEWAY_ROUTE = "acme-gateway";
export const DSH_PERSONAL_ROUTE = "deepseek-personal";
export const DSH_FALLBACK_MODEL = "deepseek-flash";
export const DSH_GATEWAY_FAILURE_TOOL_ITEM_TYPES = [
  "command_execution",
  "file_change",
  "dynamic_tool",
  "subagent",
] as const;

/** T3 records workspace preparation as a command_execution item, though no agent tool has run. */
const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

const GMT8_OFFSET_MS = 8 * 60 * 60 * 1000;

const DSH_GATEWAY_FAILURE_CLASSES: ReadonlySet<OrchestrationV2ProviderFailureClass> = new Set([
  "provider_error",
  "transport_error",
]);

const DSH_ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/** China has no daylight saving time, so the local calendar day is UTC+8. */
export function dshQuotaDay(nowMs: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(nowMs + GMT8_OFFSET_MS)).slice(0, 10);
}

/** DSH names a model selection's route and model as a two-element JSON array string. */
export function parseDshRouteModel(
  model: string,
): { readonly route: string; readonly model: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(model);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return null;
  const [route, modelId] = parsed as ReadonlyArray<unknown>;
  if (typeof route !== "string" || typeof modelId !== "string") return null;
  const trimmedRoute = route.trim();
  const trimmedModelId = modelId.trim();
  if (trimmedRoute.length === 0 || trimmedModelId.length === 0) return null;
  return { route: trimmedRoute, model: trimmedModelId };
}

export type DshOfficialSpendReading =
  | { readonly kind: "known"; readonly cny: number }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * Known official-spend buckets are a lower bound: once they reach the limit the answer is
 * conclusive, otherwise any source that may hide more spend must read as unknown instead of zero.
 */
export function readDshOfficialSpend(summary: UsageSummary, day: string): DshOfficialSpendReading {
  const officialBuckets = summary.buckets.filter(
    (bucket) =>
      bucket.provider === "dsh" &&
      bucket.day === day &&
      bucket.model.startsWith(`${DSH_OFFICIAL_ROUTE}/`),
  );
  const knownCny =
    officialBuckets.reduce((total, bucket) => total + bucket.costUsd, 0) * DSH_USD_TO_CNY;
  if (knownCny >= DSH_OFFICIAL_DAILY_LIMIT_CNY) return { kind: "known", cny: knownCny };

  if (summary.accessRequests?.some((request) => request.provider === "dsh") === true) {
    return { kind: "unknown", reason: "access-required" };
  }
  const dshSources = summary.sources.filter((source) => source.fingerprint.provider === "dsh");
  if (dshSources.length === 0) return { kind: "known", cny: knownCny };
  for (const source of dshSources) {
    if (source.status === "failed") return { kind: "unknown", reason: "source-failed" };
    if (source.status === "partial") return { kind: "unknown", reason: "source-partial" };
    if (source.malformedRecords > 0) return { kind: "unknown", reason: "malformed-records" };
    if (source.refreshing === true) return { kind: "unknown", reason: "refreshing" };
  }
  if (officialBuckets.some((bucket) => bucket.unpricedRecords > 0)) {
    return { kind: "unknown", reason: "unpriced-records" };
  }
  return { kind: "known", cny: knownCny };
}

function dshRouteSelection(
  instanceId: ModelSelection["instanceId"],
  route: string,
  model: string,
): ModelSelection {
  return { instanceId, model: JSON.stringify([route, model]) };
}

export function dshNewThreadModelSelection(
  selection: ModelSelection,
  spendCnyToday: number | null,
): ModelSelection {
  if (spendCnyToday === null || spendCnyToday < DSH_OFFICIAL_DAILY_LIMIT_CNY) return selection;
  if (parseDshRouteModel(selection.model)?.route !== DSH_OFFICIAL_ROUTE) return selection;
  return dshRouteSelection(selection.instanceId, DSH_GATEWAY_ROUTE, DSH_FALLBACK_MODEL);
}

/** Only the gateway model the quota routes to falls back, so user-picked gateway models stay put. */
export function dshGatewayFallbackSelection(selection: ModelSelection): ModelSelection | null {
  const parsed = parseDshRouteModel(selection.model);
  if (parsed === null || parsed.route !== DSH_GATEWAY_ROUTE) return null;
  if (parsed.model !== DSH_FALLBACK_MODEL) return null;
  return dshRouteSelection(selection.instanceId, DSH_PERSONAL_ROUTE, DSH_FALLBACK_MODEL);
}

export type DshGatewayFallbackAction = "retry" | "select_only";

export interface DshGatewayFallbackState {
  readonly thread: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  readonly runId: OrchestrationV2Run["id"];
}

/**
 * A failed gateway run is still eligible while it owns the thread. With tool side effects already
 * executed only the selection may change, since retrying could repeat them.
 */
export function dshGatewayFallbackAction(
  input: DshGatewayFallbackState,
): DshGatewayFallbackAction | null {
  const run = input.runs.find((candidate) => candidate.id === input.runId);
  if (run === undefined || run.status !== "failed") return null;
  const failure = latestRootProviderFailure(run, input.turnItems);
  if (failure === null || !DSH_GATEWAY_FAILURE_CLASSES.has(failure.class)) return null;
  if (dshGatewayFallbackSelection(run.modelSelection) === null) return null;
  if (!modelSelectionsEqual(input.thread.modelSelection, run.modelSelection)) return null;
  if (latestExecutedRun(input.runs)?.id !== run.id) return null;
  if (
    input.runs.some(
      (candidate) => candidate.status === "queued" || DSH_ACTIVE_RUN_STATUSES.has(candidate.status),
    )
  ) {
    return null;
  }
  if (
    input.thread.archivedAt !== null ||
    input.thread.deletedAt !== null ||
    input.thread.settledOverride === "settled"
  ) {
    return null;
  }
  if (input.runtimeRequests.some((request) => request.status === "pending")) return null;
  const toolSideEffect = input.turnItems.some(
    (item) =>
      item.runId === run.id &&
      (DSH_GATEWAY_FAILURE_TOOL_ITEM_TYPES as ReadonlyArray<string>).includes(item.type) &&
      !(item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT),
  );
  return toolSideEffect ? "select_only" : "retry";
}
