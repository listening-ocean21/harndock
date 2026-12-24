import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

export interface WorkflowSelection {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly coordinatorId: NodeId;
  readonly agentIndex?: number;
}

export interface WorkflowThreadUiState {
  readonly treeExpanded: boolean;
  readonly expandedCoordinatorIds: ReadonlyArray<string> | null;
  readonly selection: WorkflowSelection | null;
}

export const EMPTY_WORKFLOW_THREAD_STATE: WorkflowThreadUiState = Object.freeze({
  treeExpanded: false,
  expandedCoordinatorIds: null,
  selection: null,
});

interface WorkflowDetailsStoreState {
  readonly byThread: Readonly<Record<string, WorkflowThreadUiState>>;
  readonly toggleTree: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly collapseTree: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly resetTree: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly toggleCoordinator: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    coordinatorId: NodeId,
  ) => void;
  readonly initializeLatestCoordinator: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    coordinatorId: NodeId,
  ) => void;
  readonly setSelection: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    selection: { readonly coordinatorId: NodeId; readonly agentIndex?: number } | null,
  ) => void;
  readonly clearThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}

function withThreadState(
  state: WorkflowDetailsStoreState,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  update: (current: WorkflowThreadUiState) => WorkflowThreadUiState,
): Partial<WorkflowDetailsStoreState> {
  const key = scopedThreadKey({ environmentId, threadId });
  const current = state.byThread[key] ?? EMPTY_WORKFLOW_THREAD_STATE;
  const next = update(current);
  if (next === current) return state;
  return { byThread: { ...state.byThread, [key]: next } };
}

export const useWorkflowDetailsStore = create<WorkflowDetailsStoreState>()((set) => ({
  byThread: {},
  toggleTree: (environmentId, threadId) =>
    set((state) =>
      withThreadState(state, environmentId, threadId, (current) => ({
        ...current,
        treeExpanded: !current.treeExpanded,
      })),
    ),
  collapseTree: (environmentId, threadId) =>
    set((state) =>
      withThreadState(state, environmentId, threadId, (current) =>
        current.treeExpanded ? { ...current, treeExpanded: false } : current,
      ),
    ),
  resetTree: (environmentId, threadId) =>
    set((state) =>
      withThreadState(state, environmentId, threadId, (current) =>
        !current.treeExpanded && current.expandedCoordinatorIds === null
          ? current
          : { ...current, treeExpanded: false, expandedCoordinatorIds: null },
      ),
    ),
  toggleCoordinator: (environmentId, threadId, coordinatorId) =>
    set((state) =>
      withThreadState(state, environmentId, threadId, (current) => {
        const expanded = current.expandedCoordinatorIds ?? [];
        const next = expanded.includes(coordinatorId)
          ? expanded.filter((id) => id !== coordinatorId)
          : [...expanded, coordinatorId];
        return { ...current, expandedCoordinatorIds: next };
      }),
    ),
  initializeLatestCoordinator: (environmentId, threadId, coordinatorId) =>
    set((state) =>
      withThreadState(state, environmentId, threadId, (current) =>
        current.expandedCoordinatorIds === null
          ? { ...current, expandedCoordinatorIds: [coordinatorId] }
          : current,
      ),
    ),
  setSelection: (environmentId, threadId, selection) =>
    set((state) =>
      withThreadState(state, environmentId, threadId, (current) => ({
        ...current,
        selection:
          selection === null
            ? null
            : {
                environmentId,
                threadId,
                coordinatorId: selection.coordinatorId,
                ...(selection.agentIndex === undefined ? {} : { agentIndex: selection.agentIndex }),
              },
      })),
    ),
  clearThread: (environmentId, threadId) =>
    set((state) => {
      const key = scopedThreadKey({ environmentId, threadId });
      if (!(key in state.byThread)) return state;
      const { [key]: _removed, ...rest } = state.byThread;
      return { byThread: rest };
    }),
}));
