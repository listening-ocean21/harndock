import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2ThreadProjection,
  OrchestrationV2WorkflowAgent,
  OrchestrationV2WorkflowSummary,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { promptTitle } from "./subagentRuntime.ts";
import { partitionProjectionSubagents } from "./threadSubagents.ts";

export type WorkflowRunDisplayStatus = "active" | "completed" | "failed" | "stopped" | "neutral";
export type WorkflowAgentDisplayState = "queued" | "running" | "completed" | "failed" | "stopped";

export interface WorkflowRunCounts {
  readonly agentCount: number;
  readonly activeAgentCount: number;
  readonly completedAgentCount: number;
  readonly failedAgentCount: number;
  readonly stoppedAgentCount: number;
  readonly endedAgentCount: number;
}

export interface WorkflowPhaseView {
  readonly key: string;
  readonly index?: number;
  readonly title: string | null;
  readonly agents: ReadonlyArray<OrchestrationV2WorkflowAgent>;
  readonly counts: WorkflowRunCounts;
  readonly startedAtMs: number | null;
  readonly endedAtMs: number | null;
  readonly active: boolean;
}

export interface WorkflowRunView {
  readonly coordinator: OrchestrationV2Subagent;
  readonly workflow: OrchestrationV2SubagentWorkflow;
  readonly name: string | null;
  readonly active: boolean;
  readonly status: WorkflowRunDisplayStatus;
  readonly counts: WorkflowRunCounts;
  readonly latestActivityAtMs: number;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly phases: ReadonlyArray<WorkflowPhaseView>;
  readonly unphasedAgents: ReadonlyArray<OrchestrationV2WorkflowAgent>;
}

export interface WorkflowSelectionInput {
  readonly coordinatorId: NodeId;
  readonly agentIndex?: number;
}

export interface ResolvedWorkflowSelection {
  readonly run: WorkflowRunView | null;
  readonly agent: OrchestrationV2WorkflowAgent | null;
  readonly agentIndex: number | null;
  readonly changed: boolean;
}
export function workflowSelectionInputFromResolved(
  resolved: ResolvedWorkflowSelection,
): WorkflowSelectionInput | null {
  if (resolved.run === null) return null;
  return {
    coordinatorId: resolved.run.coordinator.id,
    ...(resolved.agentIndex === null ? {} : { agentIndex: resolved.agentIndex }),
  };
}

const activeStatuses = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

export function workflowCoordinatorIsActive(
  coordinator: Pick<OrchestrationV2Subagent, "status" | "parked">,
): boolean {
  return (
    activeStatuses.has(coordinator.status) ||
    (coordinator.status === "idle" && coordinator.parked === true)
  );
}

export function workflowRunDisplayStatus(
  coordinator: Pick<OrchestrationV2Subagent, "status" | "parked">,
): WorkflowRunDisplayStatus {
  if (workflowCoordinatorIsActive(coordinator)) return "active";
  if (coordinator.status === "failed") return "failed";
  if (coordinator.status === "cancelled" || coordinator.status === "interrupted") return "stopped";
  if (coordinator.status === "completed") return "completed";
  return "neutral";
}

export function deriveWorkflowRunCounts(
  agents: ReadonlyArray<Pick<OrchestrationV2WorkflowAgent, "state" | "stopped">>,
): WorkflowRunCounts {
  let activeAgentCount = 0;
  let completedAgentCount = 0;
  let failedAgentCount = 0;
  let stoppedAgentCount = 0;
  for (const agent of agents) {
    if (agent.state === "queued" || agent.state === "running") activeAgentCount += 1;
    else if (agent.state === "completed") completedAgentCount += 1;
    else if (agent.state === "failed" && agent.stopped === true) stoppedAgentCount += 1;
    else if (agent.state === "failed") failedAgentCount += 1;
  }
  return {
    agentCount: agents.length,
    activeAgentCount,
    completedAgentCount,
    failedAgentCount,
    stoppedAgentCount,
    endedAgentCount: completedAgentCount + failedAgentCount + stoppedAgentCount,
  };
}
export function workflowAgentDisplayState(
  agent: Pick<OrchestrationV2WorkflowAgent, "state" | "stopped">,
): WorkflowAgentDisplayState {
  return agent.state === "failed" && agent.stopped === true ? "stopped" : agent.state;
}

export function workflowProgressPercent(completed: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, (completed / total) * 100));
}

export function workflowSummaryDisplayStatus(summary: {
  readonly workflowCount: number;
  readonly activeWorkflowCount: number;
  readonly completedWorkflowCount: number;
  readonly failedWorkflowCount: number;
  readonly stoppedWorkflowCount: number;
}): WorkflowRunDisplayStatus {
  if (summary.activeWorkflowCount > 0) return "active";
  if (summary.failedWorkflowCount > 0) return "failed";
  if (summary.stoppedWorkflowCount > 0) return "stopped";
  if (summary.workflowCount > 0 && summary.completedWorkflowCount === summary.workflowCount) {
    return "completed";
  }
  return "neutral";
}

export function workflowSummaryEndedAgentCount(
  summary: Pick<
    OrchestrationV2WorkflowSummary,
    "completedAgentCount" | "failedAgentCount" | "stoppedAgentCount"
  >,
): number {
  return summary.completedAgentCount + summary.failedAgentCount + summary.stoppedAgentCount;
}

function workflowName(coordinator: OrchestrationV2Subagent): string | null {
  const workflowNameValue = coordinator.workflow?.name?.trim();
  if (workflowNameValue) return workflowNameValue;
  const title = coordinator.title?.trim();
  if (title) return title;
  const prompt = promptTitle(coordinator.prompt).trim();
  return prompt || null;
}

function timestampValue(value: number | undefined): number | null {
  return value === undefined ? null : value;
}

function buildPhaseViews(
  run: Pick<WorkflowRunView, "workflow" | "active" | "latestActivityAtMs">,
): ReadonlyArray<WorkflowPhaseView> {
  const groups = new Map<
    string,
    {
      index?: number;
      title: string | null;
      agents: Array<OrchestrationV2WorkflowAgent>;
    }
  >();
  for (const phase of run.workflow.phases) {
    groups.set(`index:${phase.index}`, { index: phase.index, title: phase.title, agents: [] });
  }
  for (const agent of run.workflow.agents) {
    const key =
      agent.phaseIndex !== undefined
        ? `index:${agent.phaseIndex}`
        : agent.phaseTitle !== undefined
          ? `title:${agent.phaseTitle}`
          : null;
    if (key === null) continue;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        ...(agent.phaseIndex === undefined ? {} : { index: agent.phaseIndex }),
        title: agent.phaseTitle ?? null,
        agents: [],
      };
      groups.set(key, group);
    } else if (group.title === null && agent.phaseTitle !== undefined) {
      group.title = agent.phaseTitle;
    }
    group.agents.push(agent);
  }
  return [...groups.entries()].map(([key, group]) => {
    const counts = deriveWorkflowRunCounts(group.agents);
    const starts = group.agents.flatMap((agent) => {
      const value = timestampValue(agent.startedAt);
      return value === null ? [] : [value];
    });
    const ends = group.agents.flatMap((agent) => {
      const value = timestampValue(agent.completedAt);
      return value === null ? [] : [value];
    });
    const startedAtMs = starts.length === 0 ? null : Math.min(...starts);
    const endedAtMs = ends.length === 0 ? null : Math.max(...ends);
    return {
      key,
      ...(group.index === undefined ? {} : { index: group.index }),
      title: group.title,
      agents: group.agents,
      counts,
      startedAtMs,
      endedAtMs,
      active: run.active && group.agents.length > 0 && counts.activeAgentCount > 0,
    };
  });
}

export function deriveWorkflowRuns(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents"> | null | undefined,
): ReadonlyArray<WorkflowRunView> {
  const eligible = partitionProjectionSubagents(projection).eligible;
  return eligible
    .filter(
      (
        subagent,
      ): subagent is OrchestrationV2Subagent & {
        readonly workflow: OrchestrationV2SubagentWorkflow;
      } => subagent.workflow !== undefined,
    )
    .map((coordinator) => {
      const workflow = coordinator.workflow;
      const counts = deriveWorkflowRunCounts(workflow.agents);
      const latestActivityAtMs = workflow.agents.reduce((latest, agent) => {
        let next = latest;
        for (const timestamp of [agent.queuedAt, agent.startedAt, agent.completedAt]) {
          if (timestamp !== undefined) next = Math.max(next, timestamp);
        }
        return next;
      }, DateTime.toEpochMillis(coordinator.updatedAt));
      const startedAtMs =
        coordinator.startedAt === null ? null : DateTime.toEpochMillis(coordinator.startedAt);
      const completedAtMs =
        coordinator.completedAt === null ? null : DateTime.toEpochMillis(coordinator.completedAt);
      const active = workflowCoordinatorIsActive(coordinator);
      const phaseRun = { workflow, active, latestActivityAtMs };
      const phases = buildPhaseViews(phaseRun);
      const phasedAgents = new Set(phases.flatMap((phase) => phase.agents));
      return {
        coordinator,
        workflow,
        name: workflowName(coordinator),
        active,
        status: workflowRunDisplayStatus(coordinator),
        counts,
        latestActivityAtMs,
        startedAtMs,
        completedAtMs,
        phases,
        unphasedAgents: workflow.agents.filter((agent) => !phasedAgents.has(agent)),
      };
    })
    .sort((left, right) => {
      const updated = right.latestActivityAtMs - left.latestActivityAtMs;
      return updated !== 0 ? updated : left.coordinator.id.localeCompare(right.coordinator.id);
    });
}

export function resolveWorkflowSelection(
  runs: ReadonlyArray<WorkflowRunView>,
  selection: WorkflowSelectionInput | null | undefined,
): ResolvedWorkflowSelection {
  if (runs.length === 0) {
    return { run: null, agent: null, agentIndex: null, changed: selection != null };
  }
  const selectedRun =
    selection == null
      ? undefined
      : runs.find((run) => run.coordinator.id === selection.coordinatorId);
  const run = selectedRun ?? runs[0]!;
  if (run !== selectedRun) {
    return {
      run,
      agent: null,
      agentIndex: null,
      changed: true,
    };
  }
  if (selection?.agentIndex === undefined) {
    return { run, agent: null, agentIndex: null, changed: false };
  }
  const agent =
    run.workflow.agents.find((candidate) => candidate.index === selection.agentIndex) ?? null;
  return {
    run,
    agent,
    agentIndex: agent?.index ?? null,
    changed: agent === null,
  };
}

export interface WorkflowElapsed {
  readonly ms: number | null;
  readonly live: boolean;
}

export function workflowRunElapsed(run: WorkflowRunView, nowMs: number): WorkflowElapsed {
  if (run.active && run.startedAtMs !== null) {
    return { ms: Math.max(0, nowMs - run.startedAtMs), live: true };
  }
  if (run.workflow.durationMs !== undefined) return { ms: run.workflow.durationMs, live: false };
  if (run.startedAtMs === null) return { ms: null, live: false };
  if (run.completedAtMs !== null) {
    return { ms: Math.max(0, run.completedAtMs - run.startedAtMs), live: false };
  }
  return { ms: Math.max(0, run.latestActivityAtMs - run.startedAtMs), live: false };
}

export function workflowAgentElapsed(
  agent: OrchestrationV2WorkflowAgent,
  run: Pick<WorkflowRunView, "active" | "latestActivityAtMs">,
  nowMs: number,
): WorkflowElapsed {
  if (run.active && agent.state === "running" && agent.startedAt !== undefined) {
    return { ms: Math.max(0, nowMs - agent.startedAt), live: true };
  }
  if (agent.durationMs !== undefined) return { ms: agent.durationMs, live: false };
  if (agent.startedAt === undefined) return { ms: null, live: false };
  if (agent.completedAt !== undefined) {
    return { ms: Math.max(0, agent.completedAt - agent.startedAt), live: false };
  }
  return { ms: Math.max(0, run.latestActivityAtMs - agent.startedAt), live: false };
}
export function workflowPhaseElapsed(
  phase: WorkflowPhaseView,
  run: Pick<WorkflowRunView, "active" | "latestActivityAtMs">,
  nowMs: number,
): WorkflowElapsed {
  if (phase.startedAtMs === null) return { ms: null, live: false };
  if (phase.active) return { ms: Math.max(0, nowMs - phase.startedAtMs), live: true };
  if (phase.endedAtMs !== null) {
    return { ms: Math.max(0, phase.endedAtMs - phase.startedAtMs), live: false };
  }
  return { ms: Math.max(0, run.latestActivityAtMs - phase.startedAtMs), live: false };
}
