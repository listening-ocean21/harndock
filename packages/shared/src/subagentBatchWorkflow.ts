/**
 * Groups one run's provider-native subagents into a batch workflow matching Claude's tree.
 * Derived on read and never stored; the server's SQL summary reads the same minimal fields.
 */
import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2SubagentWorkflow,
  OrchestrationV2WorkflowAgent,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export const SUBAGENT_BATCH_ID_PREFIX = "batch:";
/** Members started closer together than this belong to the same parallel batch (phase). */
export const SUBAGENT_BATCH_GAP_MS = 2_000;
/** A run needs at least this many eligible subagents to read as a workflow. */
export const SUBAGENT_BATCH_MIN_MEMBERS = 2;
/** Claude has its own workflow runtime, so its plain agents keep their existing display. */
const EXCLUDED_DRIVER = "claudeAgent";

type SubagentStatus = OrchestrationV2Subagent["status"];
type BatchAgentState = OrchestrationV2WorkflowAgent["state"];

/** The fields grouping needs; a SQL row and a full subagent both provide them. */
export interface BatchWorkflowSource {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string | null;
  readonly childThreadId: string | null;
  readonly origin: OrchestrationV2Subagent["origin"];
  readonly driver: string;
  readonly hasWorkflow: boolean;
  readonly status: SubagentStatus;
  readonly parked: boolean;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly updatedAtMs: number;
}

export interface BatchWorkflowMember<T extends BatchWorkflowSource> {
  readonly item: T;
  readonly index: number;
  readonly phaseIndex: number;
  readonly state: BatchAgentState;
  readonly stopped: boolean;
}

export interface BatchWorkflowGroup<T extends BatchWorkflowSource> {
  readonly threadId: string;
  readonly runId: string;
  readonly phaseCount: number;
  readonly members: ReadonlyArray<BatchWorkflowMember<T>>;
  readonly status: SubagentStatus;
  readonly parked: boolean;
}

export function isSubagentBatchWorkflowId(id: string): boolean {
  return id.startsWith(SUBAGENT_BATCH_ID_PREFIX);
}

function isEligible(source: BatchWorkflowSource): boolean {
  return (
    source.origin === "provider_native" &&
    !source.hasWorkflow &&
    source.runId !== null &&
    source.childThreadId !== null &&
    source.driver !== EXCLUDED_DRIVER &&
    !isSubagentBatchWorkflowId(source.id)
  );
}

function memberState(source: BatchWorkflowSource): {
  readonly state: BatchAgentState;
  readonly stopped: boolean;
} {
  switch (source.status) {
    case "pending":
      return { state: "queued", stopped: false };
    case "running":
    case "waiting":
      return { state: "running", stopped: false };
    case "idle":
      // A parked worker is alive and waits to be woken; an unparked idle one finished its turn.
      return source.parked
        ? { state: "running", stopped: false }
        : { state: "completed", stopped: false };
    case "completed":
      return { state: "completed", stopped: false };
    case "failed":
      return { state: "failed", stopped: false };
    case "cancelled":
    case "interrupted":
      return { state: "failed", stopped: true };
  }
}

function groupStatus(
  members: ReadonlyArray<{
    readonly state: BatchAgentState;
    readonly stopped: boolean;
    readonly item: BatchWorkflowSource;
  }>,
): {
  readonly status: SubagentStatus;
  readonly parked: boolean;
} {
  const active = members.filter(
    (member) => member.state === "queued" || member.state === "running",
  );
  if (active.length > 0) {
    // Only parked workers left: the run is waiting on them, which clients show as waiting.
    const allParked = active.every((member) => member.item.status === "idle" && member.item.parked);
    return allParked ? { status: "idle", parked: true } : { status: "running", parked: false };
  }
  if (members.some((member) => member.state === "failed" && !member.stopped)) {
    return { status: "failed", parked: false };
  }
  if (members.some((member) => member.state === "failed" && member.stopped)) {
    return { status: "cancelled", parked: false };
  }
  return { status: "completed", parked: false };
}

/**
 * Groups eligible sources per run. Newest record wins per child thread. Within a run members are
 * ordered by start time and split into phases wherever the gap between starts exceeds
 * {@link SUBAGENT_BATCH_GAP_MS}. Runs below {@link SUBAGENT_BATCH_MIN_MEMBERS} members yield no group.
 */
export function groupSubagentBatchWorkflows<T extends BatchWorkflowSource>(
  sources: Iterable<T>,
  options?: { readonly isRunExcluded?: (runId: string) => boolean },
): ReadonlyArray<BatchWorkflowGroup<T>> {
  const latestByChild = new Map<string, T>();
  for (const source of sources) {
    if (!isEligible(source)) continue;
    if (options?.isRunExcluded?.(source.runId!) === true) continue;
    const key = `${source.threadId}\u0000${source.childThreadId}`;
    const current = latestByChild.get(key);
    if (current === undefined || source.updatedAtMs >= current.updatedAtMs) {
      latestByChild.set(key, source);
    }
  }
  const byRun = new Map<string, T[]>();
  for (const source of latestByChild.values()) {
    const key = `${source.threadId}\u0000${source.runId}`;
    const list = byRun.get(key);
    if (list === undefined) byRun.set(key, [source]);
    else list.push(source);
  }

  const groups: Array<BatchWorkflowGroup<T>> = [];
  for (const list of byRun.values()) {
    if (list.length < SUBAGENT_BATCH_MIN_MEMBERS) continue;
    const startOf = (source: T) => source.startedAtMs ?? source.updatedAtMs;
    const ordered = list.sort(
      (left, right) => startOf(left) - startOf(right) || (left.id < right.id ? -1 : 1),
    );
    let phaseIndex = 0;
    const members: Array<BatchWorkflowMember<T>> = [];
    for (const [index, item] of ordered.entries()) {
      if (index > 0 && startOf(item) - startOf(ordered[index - 1]!) > SUBAGENT_BATCH_GAP_MS) {
        phaseIndex += 1;
      }
      members.push({ item, index, phaseIndex, ...memberState(item) });
    }
    groups.push({
      threadId: ordered[0]!.threadId,
      runId: ordered[0]!.runId!,
      phaseCount: phaseIndex + 1,
      members,
      ...groupStatus(members),
    });
  }
  return groups;
}

function toMs(value: DateTime.Utc | null): number | null {
  return value === null ? null : DateTime.toEpochMillis(value);
}

function subagentSource(subagent: OrchestrationV2Subagent): BatchWorkflowSource {
  return {
    id: subagent.id,
    threadId: subagent.threadId,
    runId: subagent.runId,
    childThreadId: subagent.childThreadId,
    origin: subagent.origin,
    driver: subagent.driver,
    hasWorkflow: subagent.workflow !== undefined,
    status: subagent.status,
    parked: subagent.parked === true,
    startedAtMs: toMs(subagent.startedAt),
    completedAtMs: toMs(subagent.completedAt),
    updatedAtMs: DateTime.toEpochMillis(subagent.updatedAt),
  };
}

const LABEL_MAX_CHARS = 60;
const LABEL_MIN_PROMPT_CHARS = 24;
const LABEL_MIN_COMMON_PREFIX = 8;
const LABEL_BOUNDARY = /[\s/\\:：,，、;；]/;

/** The prompt's opening, joined across short leading lines such as a bare heading. */
function promptSummary(prompt: string): string {
  const lines = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let summary = "";
  for (const line of lines.slice(0, 3)) {
    summary = summary.length === 0 ? line : `${summary} ${line}`;
    if (summary.length >= LABEL_MIN_PROMPT_CHARS) break;
  }
  return summary;
}

function clipLabel(label: string): string {
  return label.length > LABEL_MAX_CHARS ? `${label.slice(0, LABEL_MAX_CHARS - 3)}...` : label;
}

/**
 * Member labels. Agents of one batch usually get prompts that open the same way, so a shared
 * opening is dropped (at a word or path boundary) to keep the part that tells them apart, and
 * labels that still collide get their position appended.
 */
function memberLabels(subagents: ReadonlyArray<OrchestrationV2Subagent>): string[] {
  const titles = subagents.map((subagent) => subagent.title?.trim() ?? "");
  const summaries = subagents.map((subagent, index) =>
    titles[index] ? "" : promptSummary(subagent.prompt),
  );
  const fromPrompt = summaries.filter((summary) => summary.length > 0);
  let prefixLength = 0;
  if (fromPrompt.length >= 2) {
    let common = fromPrompt[0]!.length;
    for (const summary of fromPrompt) {
      let shared = 0;
      while (shared < common && summary[shared] === fromPrompt[0]![shared]) shared += 1;
      common = shared;
    }
    let boundary = common;
    while (boundary > 0 && !LABEL_BOUNDARY.test(fromPrompt[0]![boundary - 1]!)) boundary -= 1;
    if (boundary >= LABEL_MIN_COMMON_PREFIX && fromPrompt.every((s) => s.length > boundary)) {
      prefixLength = boundary;
    }
  }
  const labels = subagents.map((_, index) => {
    if (titles[index]) return titles[index]!;
    const summary = summaries[index]!;
    return summary.length === 0
      ? `Agent ${index + 1}`
      : clipLabel(summary.slice(prefixLength).trimStart());
  });
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return labels.map((label, index) =>
    (counts.get(label) ?? 0) > 1 ? `${label} #${index + 1}` : label,
  );
}

/**
 * One synthetic coordinator per qualifying run. Its id derives from the run, so repeated calls
 * agree. The coordinator has no child thread and no native task, so it offers no stop action;
 * its members still open their own child threads.
 */
export function synthesizeSubagentBatchWorkflows(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
  options?: { readonly isRunExcluded?: (runId: string) => boolean },
): ReadonlyArray<OrchestrationV2Subagent> {
  if (subagents.length < SUBAGENT_BATCH_MIN_MEMBERS) return [];
  const sources: Array<BatchWorkflowSource & { readonly subagent: OrchestrationV2Subagent }> = [];
  for (const subagent of subagents) {
    sources.push({ ...subagentSource(subagent), subagent });
  }
  const coordinators: OrchestrationV2Subagent[] = [];
  for (const group of groupSubagentBatchWorkflows(sources, options)) {
    const labels = memberLabels(group.members.map((member) => member.item.subagent));
    const agents = group.members.map((member): OrchestrationV2WorkflowAgent => {
      const subagent = member.item.subagent;
      const startedAtMs = member.item.startedAtMs;
      const ended = member.state === "completed" || member.state === "failed";
      const completedAtMs = ended ? member.item.completedAtMs : null;
      const model = subagent.executedModel ?? subagent.model;
      return {
        index: member.index,
        label: labels[member.index]!,
        agentId: subagent.id,
        ...(subagent.childThreadId === null ? {} : { childThreadId: subagent.childThreadId }),
        state: member.state,
        ...(member.stopped ? { stopped: true } : {}),
        phaseIndex: member.phaseIndex,
        ...(model ? { model } : {}),
        ...(startedAtMs === null ? {} : { startedAt: startedAtMs }),
        ...(completedAtMs === null ? {} : { completedAt: completedAtMs }),
        ...(startedAtMs !== null && completedAtMs !== null && completedAtMs >= startedAtMs
          ? { durationMs: completedAtMs - startedAtMs }
          : {}),
        ...(subagent.prompt.length > 0 ? { prompt: subagent.prompt } : {}),
        ...(subagent.result ? { result: subagent.result } : {}),
      };
    });
    const first = group.members[0]!.item.subagent;
    const started = group.members
      .map((member) => member.item.startedAtMs)
      .filter((value): value is number => value !== null);
    const completed = group.members
      .map((member) => member.item.completedAtMs)
      .filter((value): value is number => value !== null);
    const terminal = group.status !== "running" && !group.parked;
    const updatedAtMs = Math.max(...group.members.map((member) => member.item.updatedAtMs));
    // No name and no phase titles: clients fall back to their own localized "Workflow" and
    // "Phase N", so nothing here is tied to one language.
    const workflow: OrchestrationV2SubagentWorkflow = { phases: [], agents };
    coordinators.push({
      id: `${SUBAGENT_BATCH_ID_PREFIX}${group.runId}` as NodeId,
      threadId: first.threadId,
      runId: first.runId,
      parentNodeId: first.parentNodeId,
      origin: "provider_native",
      createdBy: first.createdBy,
      driver: first.driver,
      providerInstanceId: first.providerInstanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: "",
      title: null,
      model: null,
      status: group.status,
      ...(group.parked ? { parked: true as const } : {}),
      workflow,
      result: null,
      startedAt: started.length === 0 ? null : DateTime.makeUnsafe(Math.min(...started)),
      completedAt:
        terminal && completed.length > 0 ? DateTime.makeUnsafe(Math.max(...completed)) : null,
      updatedAt: DateTime.makeUnsafe(updatedAtMs),
    });
  }
  return coordinators;
}

export interface BatchWorkflowSummarySource {
  readonly status: SubagentStatus;
  readonly parked: boolean;
  readonly updatedAtMs: number;
  readonly agents: ReadonlyArray<{
    readonly state: BatchAgentState;
    readonly stopped: boolean;
    readonly startedAt: number | null;
    readonly completedAt: number | null;
  }>;
}

/** The summary view of the same groups, from rows that carry only {@link BatchWorkflowSource}. */
export function summarizeSubagentBatchWorkflows(
  sources: Iterable<BatchWorkflowSource>,
  options?: { readonly isRunExcluded?: (runId: string) => boolean },
): ReadonlyMap<string, ReadonlyArray<BatchWorkflowSummarySource>> {
  const byThread = new Map<string, BatchWorkflowSummarySource[]>();
  for (const group of groupSubagentBatchWorkflows(sources, options)) {
    const entry: BatchWorkflowSummarySource = {
      status: group.status,
      parked: group.parked,
      updatedAtMs: Math.max(...group.members.map((member) => member.item.updatedAtMs)),
      agents: group.members.map((member) => ({
        state: member.state,
        stopped: member.stopped,
        startedAt: member.item.startedAtMs,
        completedAt:
          member.state === "completed" || member.state === "failed"
            ? member.item.completedAtMs
            : null,
      })),
    };
    const list = byThread.get(group.threadId);
    if (list === undefined) byThread.set(group.threadId, [entry]);
    else list.push(entry);
  }
  return byThread;
}
