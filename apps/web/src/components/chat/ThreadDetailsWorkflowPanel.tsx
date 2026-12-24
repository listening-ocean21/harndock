import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveWorkflowRuns,
  resolveWorkflowSelection,
  workflowAgentDisplayState,
  workflowAgentElapsed,
  workflowProgressPercent,
  workflowPhaseElapsed,
  workflowRunElapsed,
  workflowSelectionInputFromResolved,
  type WorkflowRunView,
} from "@t3tools/client-runtime/state/workflow-details";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2WorkflowAgent } from "@t3tools/contracts/orchestrationV2";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, SquareIcon, WorkflowIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { usePrimarySettings } from "../../hooks/useSettings";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  EMPTY_WORKFLOW_THREAD_STATE,
  useWorkflowDetailsStore,
} from "../../state/workflowDetailsStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  WORKFLOW_AGENT_STATE_MSG,
  WORKFLOW_STATUS_DOT_CLASS,
  WORKFLOW_STATUS_MSG,
} from "../workflowDisplay";
import { resolvePanelSubagentStopTarget } from "./threadSubagentsPanel.logic";

function WorkflowProgressBar(props: {
  readonly completed: number;
  readonly total: number;
  readonly className?: string | undefined;
}) {
  const percent = workflowProgressPercent(props.completed, props.total);
  return (
    <span
      aria-hidden
      className={cn(
        "relative block h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-border/70",
        props.className,
      )}
    >
      <span
        className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width]"
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}

function WorkflowStatus(props: {
  readonly status: WorkflowRunView["status"];
  readonly className?: string | undefined;
}) {
  const m = useMessages();
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", props.className)}>
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", WORKFLOW_STATUS_DOT_CLASS[props.status])}
      />
      <span>{m(WORKFLOW_STATUS_MSG[props.status])}</span>
    </span>
  );
}

function WorkflowAgentFact(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <dt className="w-20 shrink-0 text-2xs text-muted-foreground">{props.label}</dt>
      <dd className="min-w-0 flex-1 break-words text-xs text-foreground/85">{props.children}</dd>
    </div>
  );
}

function WorkflowAgentDetails(props: {
  readonly agent: OrchestrationV2WorkflowAgent;
  readonly run: WorkflowRunView;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { agent, run } = props;
  const state = workflowAgentDisplayState(agent);
  const elapsed = workflowAgentElapsed(agent, run, props.nowMs);
  const formatTimestamp = (value: number | undefined) =>
    value === undefined
      ? gt`Not available`
      : formatDateTimeTimestamp(
          DateTime.formatIso(DateTime.makeUnsafe(value)),
          props.timestampFormat,
        );
  const phase =
    agent.phaseTitle ??
    (agent.phaseIndex !== undefined
      ? gt`Phase ${{ number: agent.phaseIndex + 1 }}`
      : gt`Not available`);

  return (
    <div
      data-workflow-agent-detail
      className="mt-2 rounded-lg border border-border/70 bg-muted/25 p-2"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className="w-4 shrink-0 text-right text-2xs tabular-nums text-muted-foreground/70"
            >
              {agent.index + 1}
            </span>
            <h5 className="min-w-0 truncate text-xs font-medium text-foreground">{agent.label}</h5>
          </div>
          <p className="mt-0.5 text-2xs text-muted-foreground">
            {m(WORKFLOW_AGENT_STATE_MSG[state])}
            {elapsed.ms !== null ? ` · ${formatDuration(elapsed.ms, m)}` : ""}
          </p>
        </div>
        {agent.childThreadId !== undefined ? (
          <Button
            size="xs"
            variant="ghost"
            aria-label={gt`Open agent child thread ${{ name: agent.label }}`}
            onClick={() => props.onOpenThread(agent.childThreadId!)}
          >
            <ArrowUpRightIcon aria-hidden />
            <T>Open</T>
          </Button>
        ) : null}
      </div>
      <dl className="mt-2 grid gap-1">
        <WorkflowAgentFact label={gt`Model`}>{agent.model ?? gt`Not available`}</WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Effort`}>
          {agent.effort ?? gt`Not available`}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Speed`}>{agent.speed ?? gt`Not available`}</WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Attempt`}>
          {agent.attempt ?? gt`Not available`}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Cached`}>
          {agent.cached === true ? "true" : agent.cached === false ? "false" : gt`Not available`}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Phase`}>{phase}</WorkflowAgentFact>
        <WorkflowAgentFact label={gt`State`}>
          {m(WORKFLOW_AGENT_STATE_MSG[state])}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Tokens`}>
          {agent.totalTokens ?? gt`Not available`}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Tool calls`}>
          {agent.toolCalls ?? gt`Not available`}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Recorded duration`}>
          {agent.durationMs !== undefined ? formatDuration(agent.durationMs, m) : gt`Not available`}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Queued at`}>
          {formatTimestamp(agent.queuedAt)}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Started at`}>
          {formatTimestamp(agent.startedAt)}
        </WorkflowAgentFact>
        <WorkflowAgentFact label={gt`Completed at`}>
          {formatTimestamp(agent.completedAt)}
        </WorkflowAgentFact>
      </dl>
      <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
        <div>
          <p className="text-2xs font-medium text-muted-foreground">
            <T>Task preview</T>
          </p>
          {agent.prompt !== undefined ? (
            <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5 text-foreground/85">
              {agent.prompt}
            </p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Not available</T>
            </p>
          )}
        </div>
        <div>
          <p className="text-2xs font-medium text-muted-foreground">
            <T>Result preview</T>
          </p>
          {agent.result !== undefined ? (
            <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5 text-foreground/85">
              {agent.result}
            </p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">
              <T>Not available</T>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function WorkflowRunDetail(props: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRunView;
  readonly selectedAgent: OrchestrationV2WorkflowAgent | null;
  readonly selectedAgentIndex: number | null;
  readonly onSelectAgent: (agentIndex: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const nowMs = useNowSecond(props.run.active);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(props.environmentId),
  );
  const [stopping, setStopping] = useState(false);
  const run = props.run;
  const runName = run.name ?? gt`Workflow`;
  const runElapsed = workflowRunElapsed(run, nowMs);
  const childRef =
    run.coordinator.childThreadId === null
      ? null
      : scopeThreadRef(props.environmentId, run.coordinator.childThreadId);
  const childShell = useQuietThreadShell(childRef);
  const stopTarget = resolvePanelSubagentStopTarget({
    subagent: run.coordinator,
    childThreadId: run.coordinator.childThreadId,
    childThread: childShell?.source ?? null,
    active: run.active,
    canOperate,
    canOperateWorkflow,
  });

  const workflowStopTarget = stopTarget?.kind === "workflow" ? stopTarget : null;

  const stopWorkflow = async () => {
    if (stopping || workflowStopTarget === null) return;
    setStopping(true);
    const result = await stopWorkflowCommand({
      environmentId: props.environmentId,
      input: workflowStopTarget.input,
    });
    setStopping(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not stop workflow`,
      });
    }
  };

  const openChildThread = (targetThreadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(props.environmentId, targetThreadId)),
    });
  };

  const agentGroups = [
    ...run.phases.map((phase) => ({ phase, agents: phase.agents })),
    ...(run.unphasedAgents.length > 0 ? [{ phase: null, agents: run.unphasedAgents }] : []),
  ];

  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-2 px-0.5">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <WorkflowIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <h4 className="min-w-0 truncate text-sm font-medium text-foreground">{runName}</h4>
          </div>
          <div className="mt-1 flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
            <WorkflowStatus status={run.status} />
            <span className="shrink-0 tabular-nums">
              {run.counts.completedAgentCount}/{run.counts.agentCount}
            </span>
            <WorkflowProgressBar
              completed={run.counts.completedAgentCount}
              total={run.counts.agentCount}
              className="max-w-24"
            />
            {runElapsed.ms !== null ? (
              <span className="shrink-0 tabular-nums">{formatDuration(runElapsed.ms, m)}</span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {run.coordinator.childThreadId !== null ? (
            <Button
              size="xs"
              variant="ghost"
              aria-label={gt`Open workflow child thread ${{ name: runName }}`}
              onClick={() => openChildThread(run.coordinator.childThreadId!)}
            >
              <ArrowUpRightIcon aria-hidden />
              <T>Open</T>
            </Button>
          ) : null}
          {workflowStopTarget !== null ? (
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={stopping}
              aria-label={gt`Stop workflow ${{ name: runName }}`}
              onClick={() => void stopWorkflow()}
            >
              {stopping ? (
                <Spinner aria-hidden size="xs" />
              ) : (
                <SquareIcon aria-hidden className="size-3 fill-current" />
              )}
              <T>Stop</T>
            </Button>
          ) : null}
        </div>
      </div>

      {run.workflow.totalTokens !== undefined ||
      run.workflow.toolCalls !== undefined ||
      run.workflow.durationMs !== undefined ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-2xs text-muted-foreground">
          {run.workflow.totalTokens !== undefined ? (
            <span>
              <T>Tokens</T>{" "}
              <span className="tabular-nums text-foreground/80">{run.workflow.totalTokens}</span>
            </span>
          ) : null}
          {run.workflow.toolCalls !== undefined ? (
            <span>
              <T>Tool calls</T>{" "}
              <span className="tabular-nums text-foreground/80">{run.workflow.toolCalls}</span>
            </span>
          ) : null}
          {run.workflow.durationMs !== undefined ? (
            <span>
              <T>Recorded duration</T>{" "}
              <span className="tabular-nums text-foreground/80">
                {formatDuration(run.workflow.durationMs, m)}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}

      {props.selectedAgent !== null ? (
        <WorkflowAgentDetails
          agent={props.selectedAgent}
          run={run}
          nowMs={nowMs}
          timestampFormat={timestampFormat}
          onOpenThread={openChildThread}
        />
      ) : null}

      <div className="mt-2">
        {agentGroups.length === 0 ? (
          <p className="px-0.5 py-1 text-xs text-muted-foreground">
            <T>No agents in this workflow</T>
          </p>
        ) : (
          agentGroups.map(({ phase, agents }) => {
            const counts = phase?.counts;
            const phaseElapsed = phase === null ? null : workflowPhaseElapsed(phase, run, nowMs);
            return (
              <section key={phase?.key ?? "unphased"} className="mb-2 last:mb-0">
                <div className="flex min-w-0 items-center gap-2 px-0.5 py-1 text-2xs text-muted-foreground">
                  <h5 className="min-w-0 flex-1 truncate font-medium text-foreground/80">
                    {phase?.title ??
                      (phase?.index !== undefined
                        ? gt`Phase ${{ number: phase.index + 1 }}`
                        : phase === null
                          ? gt`Unphased`
                          : gt`Phase`)}
                  </h5>
                  {counts ? (
                    <>
                      <span className="shrink-0 tabular-nums">
                        <T>Completed</T> {counts.completedAgentCount}/{counts.agentCount}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        <T>Ended</T> {counts.endedAgentCount}
                      </span>
                    </>
                  ) : null}
                  {phaseElapsed !== null && phaseElapsed.ms !== null ? (
                    <span className="shrink-0 tabular-nums">
                      {formatDuration(phaseElapsed.ms, m)}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-col gap-0.5">
                  {agents.map((agent) => {
                    const agentState = workflowAgentDisplayState(agent);
                    const agentElapsed = workflowAgentElapsed(agent, run, nowMs);
                    return (
                      <div key={agent.index} className="flex min-w-0 items-center gap-0.5">
                        <button
                          type="button"
                          aria-pressed={props.selectedAgentIndex === agent.index}
                          onClick={() => props.onSelectAgent(agent.index)}
                          className={cn(
                            "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none",
                            props.selectedAgentIndex === agent.index
                              ? "bg-accent text-foreground"
                              : "hover:bg-accent/60",
                          )}
                        >
                          <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground/65">
                            {agent.index + 1}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{agent.label}</span>
                            {agent.model !== undefined || agentElapsed.ms !== null ? (
                              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-3xs leading-4 text-muted-foreground/80">
                                {agent.model !== undefined ? (
                                  <span className="min-w-0 truncate">{agent.model}</span>
                                ) : null}
                                {agentElapsed.ms !== null ? (
                                  <span className="shrink-0 tabular-nums">
                                    {formatDuration(agentElapsed.ms, m)}
                                  </span>
                                ) : null}
                              </span>
                            ) : null}
                          </span>
                          {agent.cached === true ? (
                            <span className="shrink-0 rounded border border-border/70 px-1 text-3xs leading-4 text-muted-foreground">
                              <T>Cached</T>
                            </span>
                          ) : null}
                          <span className="shrink-0 text-2xs text-muted-foreground">
                            {m(WORKFLOW_AGENT_STATE_MSG[agentState])}
                          </span>
                        </button>
                        {agent.childThreadId !== undefined ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Open child thread ${{ label: agent.label }}`}
                            onClick={() => openChildThread(agent.childThreadId!)}
                          >
                            <ArrowUpRightIcon aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

export function ThreadDetailsWorkflowPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const threadKey = scopedThreadKey(threadRef);
  const selection = useWorkflowDetailsStore(
    (state) => (state.byThread[threadKey] ?? EMPTY_WORKFLOW_THREAD_STATE).selection,
  );
  const query = useEnvironmentQuery(
    orchestrationEnvironment.threadWorkflowRecords({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const runs = query.data === null ? [] : deriveWorkflowRuns(query.data);
  const settled = query.isSuccess && !query.isPending && query.data !== null;
  const resolved = resolveWorkflowSelection(runs, selection);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the persisted workflow selection with the runs returned once the query settles
  useEffect(() => {
    if (!settled) return;
    if (runs.length === 0) {
      if (selection !== null) {
        useWorkflowDetailsStore.getState().setSelection(props.environmentId, props.threadId, null);
      }
      return;
    }
    if (!resolved.changed) return;
    useWorkflowDetailsStore
      .getState()
      .setSelection(
        props.environmentId,
        props.threadId,
        workflowSelectionInputFromResolved(resolved),
      );
  }, [props.environmentId, props.threadId, resolved, runs, selection, settled]);

  return (
    <section
      data-thread-workflow-panel
      data-thread-details-block
      aria-label={gt`Workflow`}
      className="max-h-96 overflow-y-auto border-b border-border/65 px-2 py-2"
    >
      <div className="flex items-center gap-1.5 px-0.5 pb-1.5">
        <WorkflowIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          <T>Workflow</T>
        </h3>
        {query.data !== null && query.isPending ? <Spinner aria-hidden size="xs" /> : null}
      </div>
      {query.data === null && query.isPending ? (
        <div className="flex items-center gap-2 px-0.5 py-2 text-xs text-muted-foreground">
          <Spinner size="sm" />
          <T>Loading workflow…</T>
        </div>
      ) : query.data === null ? (
        <div className="flex items-center justify-between gap-2 px-0.5 py-2 text-xs text-muted-foreground">
          <span>
            <T>Could not load workflow</T>
          </span>
          <Button size="xs" variant="outline" onClick={query.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : (
        <>
          {query.error !== null ? (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1.5 text-2xs text-destructive">
              <span>
                <T>Could not refresh workflow</T>
              </span>
              <Button size="micro" variant="ghost" onClick={query.refresh}>
                <T>Retry</T>
              </Button>
            </div>
          ) : null}
          {runs.length === 0 ? (
            <p className="px-0.5 py-2 text-xs text-muted-foreground">
              <T>No workflow details</T>
            </p>
          ) : (
            <>
              {runs.length > 1 ? (
                <div
                  role="group"
                  aria-label={gt`Workflow runs`}
                  className="mb-2 flex gap-1 overflow-x-auto pb-1"
                >
                  {runs.map((run) => (
                    <button
                      key={run.coordinator.id}
                      type="button"
                      aria-pressed={run.coordinator.id === resolved.run?.coordinator.id}
                      onClick={() =>
                        useWorkflowDetailsStore
                          .getState()
                          .setSelection(props.environmentId, props.threadId, {
                            coordinatorId: run.coordinator.id,
                          })
                      }
                      className={cn(
                        "flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-2xs transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none",
                        run.coordinator.id === resolved.run?.coordinator.id
                          ? "border-border bg-accent text-foreground"
                          : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 rounded-full",
                          WORKFLOW_STATUS_DOT_CLASS[run.status],
                        )}
                      />
                      <span className="max-w-32 truncate">{run.name ?? gt`Workflow`}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {run.counts.completedAgentCount}/{run.counts.agentCount}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
              {resolved.run !== null ? (
                <WorkflowRunDetail
                  key={resolved.run.coordinator.id}
                  environmentId={props.environmentId}
                  run={resolved.run}
                  selectedAgent={resolved.agent}
                  selectedAgentIndex={resolved.agentIndex}
                  onSelectAgent={(agentIndex) =>
                    useWorkflowDetailsStore
                      .getState()
                      .setSelection(props.environmentId, props.threadId, {
                        coordinatorId: resolved.run!.coordinator.id,
                        agentIndex,
                      })
                  }
                />
              ) : null}
            </>
          )}
        </>
      )}
    </section>
  );
}
