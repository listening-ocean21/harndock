import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2WorkflowSummary,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import {
  summarizeSubagentBatchWorkflows,
  synthesizeSubagentBatchWorkflows,
  type BatchWorkflowSource,
} from "@t3tools/shared/subagentBatchWorkflow";

export interface WorkflowSummaryAgentSource {
  readonly state: "queued" | "running" | "completed" | "failed";
  readonly stopped?: boolean | null | undefined;
  readonly queuedAt?: number | null | undefined;
  readonly startedAt?: number | null | undefined;
  readonly completedAt?: number | null | undefined;
}

export interface WorkflowSummaryCoordinatorSource {
  readonly status: OrchestrationV2Subagent["status"];
  readonly parked?: boolean;
  readonly updatedAtMs: number;
  readonly agents: ReadonlyArray<WorkflowSummaryAgentSource>;
}

type WorkflowSummarySqlAgent = Omit<WorkflowSummaryAgentSource, "stopped"> & {
  readonly stopped?: boolean | number | null;
};

export interface WorkflowSummarySqlRow {
  readonly thread_id: string;
  readonly workflow_revision: number | null;
  readonly coordinator_status: OrchestrationV2Subagent["status"];
  readonly parked: number | null;
  readonly updated_at: string;
  readonly agents_json: string;
}

const activeCoordinatorStatuses = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

export function summarizeWorkflowSummary(
  sources: ReadonlyArray<WorkflowSummaryCoordinatorSource>,
  revision?: number,
): OrchestrationV2WorkflowSummary | undefined {
  if (sources.length === 0) return undefined;
  let workflowCount = 0;
  let activeWorkflowCount = 0;
  let completedWorkflowCount = 0;
  let failedWorkflowCount = 0;
  let stoppedWorkflowCount = 0;
  let agentCount = 0;
  let activeAgentCount = 0;
  let completedAgentCount = 0;
  let failedAgentCount = 0;
  let stoppedAgentCount = 0;
  let latestActivityAtMs = Number.NEGATIVE_INFINITY;

  for (const source of sources) {
    workflowCount += 1;
    if (
      activeCoordinatorStatuses.has(source.status) ||
      (source.status === "idle" && source.parked === true)
    ) {
      activeWorkflowCount += 1;
    } else if (source.status === "completed") {
      completedWorkflowCount += 1;
    } else if (source.status === "failed") {
      failedWorkflowCount += 1;
    } else if (source.status === "cancelled" || source.status === "interrupted") {
      stoppedWorkflowCount += 1;
    }
    latestActivityAtMs = Math.max(latestActivityAtMs, source.updatedAtMs);
    for (const agent of source.agents) {
      agentCount += 1;
      if (agent.state === "queued" || agent.state === "running") {
        activeAgentCount += 1;
      } else if (agent.state === "completed") {
        completedAgentCount += 1;
      } else if (agent.state === "failed" && agent.stopped === true) {
        stoppedAgentCount += 1;
      } else if (agent.state === "failed") {
        failedAgentCount += 1;
      }
      for (const timestamp of [agent.queuedAt, agent.startedAt, agent.completedAt]) {
        if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
          latestActivityAtMs = Math.max(latestActivityAtMs, timestamp);
        }
      }
    }
  }

  return {
    latestActivityAt: DateTime.makeUnsafe(latestActivityAtMs),
    ...(revision === undefined ? {} : { revision }),
    workflowCount,
    activeWorkflowCount,
    completedWorkflowCount,
    failedWorkflowCount,
    stoppedWorkflowCount,
    agentCount,
    activeAgentCount,
    completedAgentCount,
    failedAgentCount,
    stoppedAgentCount,
  };
}

export function workflowSummaryFromProjection(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
): OrchestrationV2WorkflowSummary | undefined {
  const rolledBackRunIds = new Set<string>(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const sources: Array<WorkflowSummaryCoordinatorSource> = [];
  // Providers without a workflow runtime count as batch workflows, derived on read.
  const batchCoordinators = synthesizeSubagentBatchWorkflows(projection.subagents, {
    isRunExcluded: (runId) => rolledBackRunIds.has(runId),
  });
  for (const subagent of [...projection.subagents, ...batchCoordinators]) {
    if (
      subagent.workflow === undefined ||
      (subagent.runId !== null && rolledBackRunIds.has(subagent.runId))
    ) {
      continue;
    }
    sources.push({
      status: subagent.status,
      parked: subagent.parked === true,
      updatedAtMs: DateTime.toEpochMillis(subagent.updatedAt),
      agents: subagent.workflow.agents,
    });
  }
  return summarizeWorkflowSummary(sources);
}

/** The columns of a stored native subagent that decide its batch workflow; no payload is read. */
export interface WorkflowBatchSqlRow {
  readonly subagent_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly child_thread_id: string | null;
  readonly origin: OrchestrationV2Subagent["origin"];
  readonly driver: string;
  readonly status: OrchestrationV2Subagent["status"];
  readonly parked: number | null;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly updated_at: string;
}

function batchSourceFromSqlRow(row: WorkflowBatchSqlRow): BatchWorkflowSource {
  const parse = (value: string | null) => {
    if (value === null) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  };
  return {
    id: row.subagent_id,
    threadId: row.thread_id,
    runId: row.run_id,
    childThreadId: row.child_thread_id,
    origin: row.origin,
    driver: row.driver,
    hasWorkflow: false,
    status: row.status,
    parked: row.parked === 1,
    startedAtMs: parse(row.started_at),
    completedAtMs: parse(row.completed_at),
    updatedAtMs: parse(row.updated_at) ?? 0,
  };
}

export function workflowSummariesFromSqlRows(
  rows: ReadonlyArray<WorkflowSummarySqlRow>,
  batchRows: ReadonlyArray<WorkflowBatchSqlRow> = [],
): ReadonlyMap<string, OrchestrationV2WorkflowSummary> {
  const byThread = new Map<
    string,
    { sources: Array<WorkflowSummaryCoordinatorSource>; revision?: number }
  >();
  for (const row of rows) {
    let group = byThread.get(row.thread_id);
    if (group === undefined) {
      group = { sources: [] };
      byThread.set(row.thread_id, group);
    }
    const agents = JSON.parse(row.agents_json) as ReadonlyArray<WorkflowSummarySqlAgent>;
    group.sources.push({
      status: row.coordinator_status,
      parked: row.parked === 1,
      updatedAtMs: Date.parse(row.updated_at),
      agents: agents.map((agent) => ({
        ...agent,
        stopped: agent.stopped === true || agent.stopped === 1,
      })),
    });
    if (row.workflow_revision !== null) {
      group.revision = Math.max(group.revision ?? -1, row.workflow_revision);
    }
  }
  for (const [threadId, sources] of summarizeSubagentBatchWorkflows(
    batchRows.map(batchSourceFromSqlRow),
  )) {
    let group = byThread.get(threadId);
    if (group === undefined) {
      group = { sources: [] };
      byThread.set(threadId, group);
    }
    for (const source of sources) group.sources.push(source);
  }
  const summaries = new Map<string, OrchestrationV2WorkflowSummary>();
  for (const [threadId, group] of byThread) {
    const summary = summarizeWorkflowSummary(group.sources, group.revision);
    if (summary !== undefined) summaries.set(threadId, summary);
  }
  return summaries;
}
