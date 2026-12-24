import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadWorkflowSummary } from "@t3tools/client-runtime/state/models";
import {
  deriveWorkflowRuns,
  resolveWorkflowSelection,
  workflowSelectionInputFromResolved,
  workflowAgentDisplayState,
  workflowAgentElapsed,
  workflowPhaseElapsed,
  workflowProgressPercent,
  workflowRunElapsed,
  workflowSummaryDisplayStatus,
  workflowSummaryEndedAgentCount,
  type WorkflowRunView,
} from "@t3tools/client-runtime/state/workflow-details";
import type { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2WorkflowAgent } from "@t3tools/contracts/orchestrationV2";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronRightIcon, WorkflowIcon } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useRightPanelStore } from "../../rightPanelStore";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import {
  EMPTY_WORKFLOW_THREAD_STATE,
  useWorkflowDetailsStore,
  type WorkflowSelection,
} from "../../state/workflowDetailsStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Spinner } from "../ui/spinner";
import {
  WORKFLOW_AGENT_STATE_DOT_CLASS,
  WORKFLOW_AGENT_STATE_MSG,
  WORKFLOW_STATUS_DOT_CLASS,
  WORKFLOW_STATUS_MSG,
} from "../workflowDisplay";
import { cn } from "../../lib/utils";

const stopTreeEvent = (event: { stopPropagation: () => void }) => event.stopPropagation();

function SidebarWorkflowStatus(props: {
  readonly status: ReturnType<typeof workflowSummaryDisplayStatus>;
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

function SidebarWorkflowAgentRow(props: {
  readonly agent: OrchestrationV2WorkflowAgent;
  readonly run: WorkflowRunView;
  readonly selected: boolean;
  readonly nowMs: number;
  readonly onSelect: () => void;
  readonly onOpenThread: ((threadId: ThreadId) => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const state = workflowAgentDisplayState(props.agent);
  const elapsed = workflowAgentElapsed(props.agent, props.run, props.nowMs);
  return (
    <div className="group/agent flex min-w-0 items-center gap-0.5">
      <button
        type="button"
        aria-pressed={props.selected}
        onClick={props.onSelect}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-2xs transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none",
          props.selected
            ? "bg-sidebar-row-hover text-sidebar-foreground"
            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <span
          aria-hidden
          className="w-4 shrink-0 text-right tabular-nums text-sidebar-muted-foreground/60"
        >
          {props.agent.index + 1}
        </span>
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", WORKFLOW_AGENT_STATE_DOT_CLASS[state])}
        />
        <span className="min-w-0 flex-1 truncate">{props.agent.label}</span>
        {props.agent.cached === true ? (
          <span className="shrink-0 rounded border border-sidebar-border/70 px-1 text-3xs leading-4 text-sidebar-muted-foreground">
            <T>Cached</T>
          </span>
        ) : null}
        <span className="shrink-0 text-sidebar-muted-foreground">
          {m(WORKFLOW_AGENT_STATE_MSG[state])}
        </span>
        {elapsed.ms !== null ? (
          <span className="w-10 shrink-0 text-right tabular-nums text-sidebar-muted-foreground/75">
            {formatDuration(elapsed.ms, m)}
          </span>
        ) : null}
      </button>
      {props.agent.childThreadId !== undefined && props.onOpenThread !== null ? (
        <button
          type="button"
          aria-label={gt`Open child thread ${{ label: props.agent.label }}`}
          onClick={() => props.onOpenThread?.(props.agent.childThreadId!)}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground opacity-70 transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:opacity-100 focus-visible:outline-none"
        >
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

function SidebarWorkflowRun(props: {
  readonly run: WorkflowRunView;
  readonly runId: string;
  readonly expanded: boolean;
  readonly selected: WorkflowSelection | null;
  readonly nowMs: number;
  readonly onToggle: () => void;
  readonly onSelectRun: () => void;
  readonly onSelectAgent: (agentIndex: number) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { run } = props;
  const elapsed = workflowRunElapsed(run, props.nowMs);
  const percent = workflowProgressPercent(run.counts.completedAgentCount, run.counts.agentCount);
  const selectedHere = props.selected?.coordinatorId === run.coordinator.id;
  const selectedAgentIndex = selectedHere ? props.selected?.agentIndex : undefined;
  const runName = run.name ?? gt`Workflow`;
  const agentRows = [
    ...run.phases.map((phase) => ({ phase, agents: phase.agents })),
    ...(run.unphasedAgents.length > 0 ? [{ phase: null, agents: run.unphasedAgents }] : []),
  ];
  return (
    <div className="flex min-w-0 flex-col">
      <div
        className={cn(
          "flex min-w-0 items-center gap-0.5 rounded-md transition-colors",
          selectedHere ? "bg-sidebar-row-hover" : "hover:bg-sidebar-row-hover",
        )}
      >
        <button
          type="button"
          aria-label={
            props.expanded ? gt`Collapse ${{ name: runName }}` : gt`Expand ${{ name: runName }}`
          }
          aria-expanded={props.expanded}
          aria-controls={props.expanded ? props.runId : undefined}
          onClick={props.onToggle}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", props.expanded && "rotate-90")}
          />
        </button>
        <button
          type="button"
          aria-pressed={selectedHere}
          onClick={props.onSelectRun}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left text-2xs focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none"
        >
          <WorkflowIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">
            {run.name ?? gt`Workflow`}
          </span>
          <span className="shrink-0 tabular-nums text-sidebar-muted-foreground">
            {run.counts.completedAgentCount}/{run.counts.agentCount}
          </span>
          <span
            aria-hidden
            className="relative h-1 w-8 shrink-0 overflow-hidden rounded-full bg-sidebar-border/80"
          >
            <span
              className="absolute inset-y-0 left-0 rounded-full bg-primary"
              style={{ width: `${percent}%` }}
            />
          </span>
          <SidebarWorkflowStatus status={run.status} />
          {elapsed.ms !== null ? (
            <span className="shrink-0 tabular-nums text-sidebar-muted-foreground/75">
              {formatDuration(elapsed.ms, m)}
            </span>
          ) : null}
        </button>
        {run.coordinator.childThreadId !== null ? (
          <button
            type="button"
            aria-label={gt`Open workflow child thread ${{ name: runName }}`}
            onClick={() => props.onOpenThread(run.coordinator.childThreadId!)}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none"
          >
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </button>
        ) : null}
      </div>
      {props.expanded ? (
        <div id={props.runId} className="ms-2 mt-0.5 border-s border-sidebar-border/70 ps-1.5">
          {agentRows.length === 0 ? (
            <p className="px-1.5 py-1 text-2xs text-sidebar-muted-foreground">
              <T>No agents in this workflow</T>
            </p>
          ) : (
            agentRows.map(({ phase, agents }) => {
              const counts = phase?.counts;
              const phaseElapsed =
                phase === null ? null : workflowPhaseElapsed(phase, run, props.nowMs);
              return (
                <div key={phase?.key ?? "unphased"} className="py-0.5">
                  {phase === null ? (
                    <div className="flex items-center gap-1.5 px-1.5 py-0.5 text-3xs font-medium tracking-wide text-sidebar-muted-foreground uppercase">
                      <T>Unphased</T>
                    </div>
                  ) : (
                    <div className="flex min-w-0 items-center gap-1.5 px-1.5 py-0.5 text-3xs text-sidebar-muted-foreground">
                      <span className="min-w-0 flex-1 truncate font-medium text-sidebar-muted-foreground/90">
                        {phase.title ??
                          (phase.index !== undefined
                            ? gt`Phase ${{ number: phase.index + 1 }}`
                            : gt`Phase`)}
                      </span>
                      {counts ? (
                        <>
                          <span className="shrink-0 tabular-nums">
                            {counts.completedAgentCount}/{counts.agentCount}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {gt`${{ count: workflowSummaryEndedAgentCount(counts) }} ended`}
                          </span>
                        </>
                      ) : null}
                      {phaseElapsed !== null && phaseElapsed.ms !== null ? (
                        <span className="shrink-0 tabular-nums">
                          {formatDuration(phaseElapsed.ms, m)}
                        </span>
                      ) : null}
                    </div>
                  )}
                  {agents.map((agent) => (
                    <SidebarWorkflowAgentRow
                      key={agent.index}
                      agent={agent}
                      run={run}
                      nowMs={props.nowMs}
                      selected={selectedHere && selectedAgentIndex === agent.index}
                      onSelect={() => props.onSelectAgent(agent.index)}
                      onOpenThread={props.onOpenThread}
                    />
                  ))}
                </div>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

function SidebarWorkflowTreeContent(props: {
  readonly threadRef: ScopedThreadRef;
  readonly expandedCoordinatorIds: ReadonlyArray<string> | null;
  readonly selection: WorkflowSelection | null;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly focusedInsideRef: RefObject<boolean>;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
  readonly onSelectRun: (coordinatorId: NodeId) => void;
  readonly onSelectAgent: (coordinatorId: NodeId, agentIndex: number) => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const navigate = useNavigate();
  const query = useEnvironmentQuery(
    orchestrationEnvironment.threadWorkflowRecords({
      environmentId,
      input: { threadId },
    }),
  );
  const runs = query.data === null ? [] : deriveWorkflowRuns(query.data);
  const liveNowMs = useNowSecond(runs.some((run) => run.active));
  const settled = query.isSuccess && !query.isPending && query.data !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the latest coordinator in the external workflow store once the query settles
  useEffect(() => {
    if (!settled || runs.length === 0) return;
    const latest = runs[0]!;
    useWorkflowDetailsStore
      .getState()
      .initializeLatestCoordinator(environmentId, threadId, latest.coordinator.id);
  }, [environmentId, settled, threadId, runs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the stored workflow selection with the runs the server returned
  useLayoutEffect(() => {
    if (!settled) return;
    if (runs.length === 0) {
      if (props.selection !== null) {
        useWorkflowDetailsStore.getState().setSelection(environmentId, threadId, null);
      }
      return;
    }
    const resolved = resolveWorkflowSelection(runs, props.selection);
    if (!resolved.changed) return;
    useWorkflowDetailsStore
      .getState()
      .setSelection(environmentId, threadId, workflowSelectionInputFromResolved(resolved));
  }, [environmentId, props.selection, runs, settled, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns DOM focus to the trigger when the focused row unmounts after a data refresh
  useLayoutEffect(() => {
    if (!props.focusedInsideRef.current) return;
    const root = props.rootRef.current;
    if (root !== null && !root.contains(document.activeElement)) {
      props.triggerRef.current?.focus();
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- new runs can unmount the focused row, so focus falls back to the trigger
  }, [props.focusedInsideRef, props.rootRef, props.triggerRef, runs]);

  const openThread = (targetThreadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, targetThreadId)),
    });
  };

  if (query.data === null && query.isPending) {
    return (
      <div className="flex items-center gap-2 px-2 py-2 text-2xs text-sidebar-muted-foreground">
        <Spinner size="xs" />
        <T>Loading workflow…</T>
      </div>
    );
  }
  if (query.data === null) {
    return (
      <div className="flex items-center justify-between gap-2 px-2 py-2 text-2xs text-sidebar-muted-foreground">
        <span className="min-w-0 truncate">
          <T>Could not load workflow</T>
        </span>
        <button
          type="button"
          onClick={query.refresh}
          className="shrink-0 rounded-md border border-sidebar-border/70 px-1.5 py-0.5 text-3xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none"
        >
          <T>Retry</T>
        </button>
      </div>
    );
  }
  const refreshError =
    query.error !== null ? (
      <div className="mx-1 mt-1 flex items-center justify-between gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-2 py-1.5 text-2xs text-destructive">
        <span className="min-w-0 truncate">
          <T>Could not refresh workflow</T>
        </span>
        <button
          type="button"
          onClick={query.refresh}
          className="shrink-0 rounded-md border border-sidebar-border/70 px-1.5 py-0.5 text-3xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none"
        >
          <T>Retry</T>
        </button>
      </div>
    ) : null;

  return (
    <div className="flex flex-col">
      {refreshError}
      {runs.length === 0 ? (
        <p className="px-2 py-2 text-2xs text-sidebar-muted-foreground">
          <T>No workflow details</T>
        </p>
      ) : (
        <div className="flex flex-col gap-0.5 px-1.5 pb-1.5 pt-1">
          {runs.map((run) => {
            const expanded = props.expandedCoordinatorIds?.includes(run.coordinator.id) === true;
            const runId = `sidebar-workflow-run-${run.coordinator.id}`;
            return (
              <SidebarWorkflowRun
                key={run.coordinator.id}
                run={run}
                runId={runId}
                expanded={expanded}
                selected={props.selection}
                nowMs={liveNowMs}
                onToggle={() =>
                  useWorkflowDetailsStore
                    .getState()
                    .toggleCoordinator(environmentId, threadId, run.coordinator.id)
                }
                onSelectRun={() => props.onSelectRun(run.coordinator.id)}
                onSelectAgent={(agentIndex) => props.onSelectAgent(run.coordinator.id, agentIndex)}
                onOpenThread={openThread}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SidebarWorkflowInlineToggle(props: {
  readonly threadRef: ScopedThreadRef;
  readonly summary: EnvironmentThreadWorkflowSummary;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props.threadRef;
  const threadKey = scopedThreadKey(props.threadRef);
  const expanded = useWorkflowDetailsStore(
    (state) => (state.byThread[threadKey] ?? EMPTY_WORKFLOW_THREAD_STATE).treeExpanded,
  );
  const status = workflowSummaryDisplayStatus(props.summary);
  const countLabel = `${props.summary.completedAgentCount}/${props.summary.agentCount}`;
  return (
    <button
      type="button"
      data-testid="sidebar-workflow-inline-toggle"
      aria-expanded={expanded}
      aria-label={
        expanded
          ? gt`Collapse workflow ${{ count: countLabel }}`
          : gt`Expand workflow ${{ count: countLabel }}`
      }
      onPointerDown={stopTreeEvent}
      onMouseDown={stopTreeEvent}
      onClick={(event) => {
        event.stopPropagation();
        useWorkflowDetailsStore.getState().toggleTree(environmentId, threadId);
      }}
      className={cn(
        "inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-sidebar-border/80 bg-sidebar-control-surface/70 px-1.5 text-3xs font-medium tabular-nums text-sidebar-muted-foreground transition-colors hover:border-sidebar-foreground/20 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none",
        expanded && "border-sidebar-foreground/20 bg-sidebar-row-active text-sidebar-foreground",
        props.className,
      )}
    >
      <ChevronRightIcon
        aria-hidden
        className={cn("size-2.5 shrink-0 transition-transform", expanded && "rotate-90")}
      />
      <span>{countLabel}</span>
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          WORKFLOW_STATUS_DOT_CLASS[status],
          status === "active" && "animate-pulse",
        )}
      />
    </button>
  );
}

function SidebarWorkflowTree(props: {
  readonly threadRef: ScopedThreadRef;
  readonly summary: EnvironmentThreadWorkflowSummary;
  readonly inlineTrigger?: boolean | undefined;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly parentRowRef: RefObject<HTMLElement | null>;
  readonly focusedInsideRef: RefObject<boolean>;
}) {
  const m = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00Z`);
  const labelId = useId();
  const treeId = `${labelId}-tree`;
  const progressId = `${labelId}-progress`;
  const statusId = `${labelId}-status`;
  const relativeId = `${labelId}-relative`;
  const { environmentId, threadId } = props.threadRef;
  const { focusedInsideRef, parentRowRef, rootRef, triggerRef } = props;
  const threadKey = scopedThreadKey(props.threadRef);
  const threadState = useWorkflowDetailsStore(
    (state) => state.byThread[threadKey] ?? EMPTY_WORKFLOW_THREAD_STATE,
  );
  const expanded = threadState.treeExpanded;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the parent row ref in step with the rendered sidebar DOM
  useLayoutEffect(() => {
    parentRowRef.current =
      rootRef.current
        ?.closest<HTMLElement>("[data-thread-item]")
        ?.querySelector<HTMLElement>("[data-sidebar-row]") ?? parentRowRef.current;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a summary change re-renders the row this ref must follow
  }, [parentRowRef, rootRef, props.summary]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window pointerdown while the tree is expanded to track outside focus
  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current === null ||
        !(event.target instanceof Node) ||
        !rootRef.current.contains(event.target)
      ) {
        focusedInsideRef.current = false;
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [expanded, focusedInsideRef, rootRef]);

  const status = workflowSummaryDisplayStatus(props.summary);
  const percent = workflowProgressPercent(
    props.summary.completedAgentCount,
    props.summary.agentCount,
  );
  const relative = formatRelativeTimeLabel(props.summary.latestActivityAt, m, nowMs);
  const triggerLabelledBy = [
    `${labelId}-title`,
    progressId,
    statusId,
    ...(relative ? [relativeId] : []),
  ].join(" ");
  const selectRun = (coordinatorId: NodeId) => {
    useWorkflowDetailsStore.getState().setSelection(environmentId, threadId, { coordinatorId });
    props.onThreadActivate(props.threadRef);
    const panels = useRightPanelStore.getState();
    panels.setThreadPanelOpen(props.threadRef, "inline", true);
    panels.setThreadPanelOpen(props.threadRef, "popover", true);
  };

  const selectAgent = (coordinatorId: NodeId, agentIndex: number) => {
    useWorkflowDetailsStore
      .getState()
      .setSelection(environmentId, threadId, { coordinatorId, agentIndex });
    props.onThreadActivate(props.threadRef);
    const panels = useRightPanelStore.getState();
    panels.setThreadPanelOpen(props.threadRef, "inline", true);
    panels.setThreadPanelOpen(props.threadRef, "popover", true);
  };

  const handleFocus = (_event: ReactFocusEvent<HTMLDivElement>) => {
    focusedInsideRef.current = true;
  };
  const handleBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (
      event.relatedTarget === null ||
      (event.relatedTarget instanceof Node && !rootRef.current?.contains(event.relatedTarget))
    ) {
      focusedInsideRef.current = false;
    }
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key !== "Escape" || !expanded) return;
    event.preventDefault();
    useWorkflowDetailsStore.getState().collapseTree(environmentId, threadId);
    triggerRef.current?.focus();
  };

  if (props.inlineTrigger) {
    if (!expanded) return null;
    return (
      <div
        ref={rootRef}
        id={treeId}
        data-sidebar-workflow-tree
        className="ms-3 mt-0.5 mb-1 border-s border-sidebar-border/70 ps-1.5"
        onFocusCapture={handleFocus}
        onBlurCapture={handleBlur}
        onPointerDown={stopTreeEvent}
        onMouseDown={stopTreeEvent}
        onClick={stopTreeEvent}
        onDoubleClick={stopTreeEvent}
        onContextMenu={stopTreeEvent}
        onAuxClick={stopTreeEvent}
        onKeyDown={handleKeyDown}
      >
        <SidebarWorkflowTreeContent
          threadRef={props.threadRef}
          expandedCoordinatorIds={threadState.expandedCoordinatorIds}
          selection={threadState.selection}
          rootRef={rootRef}
          triggerRef={triggerRef}
          focusedInsideRef={focusedInsideRef}
          onThreadActivate={props.onThreadActivate}
          onSelectRun={selectRun}
          onSelectAgent={selectAgent}
        />
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-sidebar-workflow-tree
      className="mx-1 mb-1 overflow-hidden rounded-lg border border-sidebar-border/70 bg-sidebar-row-hover/25"
      onFocusCapture={handleFocus}
      onBlurCapture={handleBlur}
      onPointerDown={stopTreeEvent}
      onMouseDown={stopTreeEvent}
      onClick={stopTreeEvent}
      onDoubleClick={stopTreeEvent}
      onContextMenu={stopTreeEvent}
      onAuxClick={stopTreeEvent}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? treeId : undefined}
        aria-labelledby={triggerLabelledBy}
        onClick={() => useWorkflowDetailsStore.getState().toggleTree(environmentId, threadId)}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-2xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 focus-visible:outline-none"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", expanded && "rotate-90")}
        />
        <WorkflowIcon aria-hidden className="size-3.5 shrink-0" />
        <span
          id={`${labelId}-title`}
          className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground"
        >
          <T>Workflow</T>
        </span>{" "}
        <span id={progressId} className="shrink-0 tabular-nums">
          {props.summary.completedAgentCount}/{props.summary.agentCount}
        </span>{" "}
        <span
          aria-hidden
          className="relative h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-sidebar-border/80"
        >
          <span
            className="absolute inset-y-0 left-0 rounded-full bg-primary"
            style={{ width: `${percent}%` }}
          />
        </span>{" "}
        <span id={statusId} className="shrink-0">
          <SidebarWorkflowStatus status={status} />
        </span>{" "}
        {relative ? (
          <span id={relativeId} className="shrink-0 tabular-nums text-sidebar-muted-foreground/75">
            {relative}
          </span>
        ) : null}
      </button>
      {expanded ? (
        <div id={treeId} className="border-t border-sidebar-border/70">
          <SidebarWorkflowTreeContent
            threadRef={props.threadRef}
            expandedCoordinatorIds={threadState.expandedCoordinatorIds}
            selection={threadState.selection}
            rootRef={rootRef}
            triggerRef={triggerRef}
            focusedInsideRef={focusedInsideRef}
            onThreadActivate={props.onThreadActivate}
            onSelectRun={selectRun}
            onSelectAgent={selectAgent}
          />
        </div>
      ) : null}
    </div>
  );
}

export function SidebarThreadWorkflows(props: {
  readonly threadRef: ScopedThreadRef;
  readonly summary: EnvironmentThreadWorkflowSummary | undefined;
  readonly inlineTrigger?: boolean | undefined;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const parentRowRef = useRef<HTMLElement | null>(null);
  const focusedInsideRef = useRef(false);
  const hadSummaryRef = useRef<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  } | null>(props.summary === undefined ? null : { environmentId, threadId });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the tree's stored UI state when the sidebar row unmounts
  useEffect(
    () => () => {
      useWorkflowDetailsStore.getState().resetTree(environmentId, threadId);
    },
    [environmentId, threadId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears stored workflow state and restores row focus when the summary disappears
  useLayoutEffect(() => {
    if (props.summary !== undefined) {
      hadSummaryRef.current = { environmentId, threadId };
      return;
    }
    const hadSummary = hadSummaryRef.current;
    if (
      hadSummary === null ||
      hadSummary.environmentId !== environmentId ||
      hadSummary.threadId !== threadId
    ) {
      return;
    }
    hadSummaryRef.current = null;
    useWorkflowDetailsStore.getState().clearThread(environmentId, threadId);
    if (focusedInsideRef.current) {
      focusedInsideRef.current = false;
      parentRowRef.current?.focus();
    }
  }, [environmentId, props.summary, threadId]);

  if (props.summary === undefined) return null;

  return (
    <SidebarWorkflowTree
      threadRef={props.threadRef}
      summary={props.summary}
      inlineTrigger={props.inlineTrigger}
      onThreadActivate={props.onThreadActivate}
      rootRef={rootRef}
      triggerRef={triggerRef}
      parentRowRef={parentRowRef}
      focusedInsideRef={focusedInsideRef}
    />
  );
}
