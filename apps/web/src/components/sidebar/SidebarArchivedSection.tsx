import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { ArchiveIcon, ChevronDownIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { Fragment, memo, useRef, useState, type ReactNode } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useThreadActions } from "../../hooks/useThreadActions";
import { readLocalApi } from "../../localApi";
import { observeIntersection } from "~/lib/observeIntersection";
import { cn } from "~/lib/utils";
import { resolveProjectExpanded, useUiStateStore } from "../../uiStateStore";
import { textDirection } from "../../textDirection";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { RelativeTime } from "../RelativeTime";
import { sidebarFolderExpansionKeys } from "../Sidebar.logic";
import {
  SidebarProjectFolderHeader,
  type SidebarProjectFolderTarget,
} from "./SidebarProjectFolderHeader";
import { SidebarProviderGroupHeader } from "./SidebarProviderGroupHeader";
import { SidebarShelfHeader } from "./SidebarShelfHeader";
import type { ArchivedSidebarThread, SidebarArchivedTree } from "./SidebarArchivedSection.logic";
import { SIDEBAR_NESTING_CLASS_NAMES, type SidebarProviderEntry } from "./SidebarThreadRow";

const ARCHIVED_ROW_CHUNK_SIZE = 50;
const ESTIMATED_ARCHIVED_ROW_PX = 40;

const ARCHIVED_ACTION_LABELS = {
  unarchive: msg("Unarchive"),
  delete: msg({ context: "verb, deletes a thread" })`Delete`,
  unarchiveFailure: msg("Failed to unarchive thread"),
  deleteFailure: msg("Failed to delete thread"),
} as const;

type ArchivedAction = "unarchive" | "delete";

function ArchivedThreadChunk(props: {
  readonly rowCount: number;
  readonly initiallyMounted: boolean;
  readonly renderRows: () => ReactNode;
}) {
  const [view, setView] = useState({
    near: props.initiallyMounted,
    rowHeight: ESTIMATED_ARCHIVED_ROW_PX,
  });
  return (
    <li
      ref={(node) => {
        if (!node) return;
        return observeIntersection(
          node,
          (entry) => {
            const measuredHeight = entry.boundingClientRect.height / props.rowCount;
            setView((current) => ({
              near: entry.isIntersecting,
              rowHeight:
                measuredHeight > 0 && Number.isFinite(measuredHeight)
                  ? measuredHeight
                  : current.rowHeight,
            }));
          },
          {
            root: node.closest('[data-slot="scroll-area-viewport"]'),
            rootMargin: "1200px 0px",
          },
        );
      }}
      className="list-none"
      style={view.near ? undefined : { height: view.rowHeight * props.rowCount }}
    >
      {view.near ? props.renderRows() : null}
    </li>
  );
}

function ArchivedThreadRow(props: {
  readonly thread: ArchivedSidebarThread;
  readonly rowId: string;
  readonly parentRowId: string;
  readonly nesting: "provider" | "folder";
  readonly pending: boolean;
  readonly onActivate: () => void;
  readonly onContextMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
}) {
  const { thread } = props;
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="sidebar-archived-row"
      data-thread-item={props.rowId}
      data-sidebar-row={props.rowId}
      data-sidebar-parent={props.parentRowId}
      data-sidebar-section="archived"
      data-sidebar-nesting={props.nesting}
      aria-label={thread.title}
      aria-busy={props.pending || undefined}
      aria-disabled={props.pending || undefined}
      onClick={() => {
        if (!props.pending) props.onActivate();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat || props.pending) return;
        event.preventDefault();
        props.onActivate();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onContextMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      }}
      className={cn(
        SIDEBAR_NESTING_CLASS_NAMES[props.nesting],
        "group/sidebar-row relative flex min-h-9 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-md px-2.5 text-left text-sm text-sidebar-foreground/80 outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.pending && "cursor-wait opacity-60",
      )}
    >
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground"
      >
        <ArchiveIcon className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1 truncate" dir={textDirection(thread.title)}>
        {thread.title}
      </span>
      <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground">
        <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
      </span>
    </div>
  );
}

export const SidebarArchivedSection = memo(function SidebarArchivedSection(props: {
  readonly tree: SidebarArchivedTree;
  readonly error: string | null;
  readonly isLoading: boolean;
  readonly onRefresh: () => void;
  readonly collapsedProviderKeys: readonly string[];
  readonly onToggleProviderGroup: (key: string) => void;
  readonly providerEntriesByEnvironment: ReadonlyMap<
    string,
    ReadonlyMap<string, SidebarProviderEntry>
  >;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly hideSingleProviderHeader?: boolean;
  readonly onProjectContextMenu: (
    target: SidebarProjectFolderTarget,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const pendingActionsRef = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [expanded, setExpanded] = useState(true);
  const hasContent = props.tree.threadCount > 0;
  const showSection = hasContent || props.error !== null;

  const reportFailure = (result: AtomCommandResult<unknown, unknown> | null, title: string) => {
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`An error occurred.`,
      }),
    );
  };

  const runThreadAction = async (action: ArchivedAction, thread: ArchivedSidebarThread) => {
    const target = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(target);
    const pending = pendingActionsRef.current;
    if (pending.has(key)) return;
    pending.add(key);
    setPendingKeys(new Set(pending));
    const failureTitle = messages(
      action === "unarchive"
        ? ARCHIVED_ACTION_LABELS.unarchiveFailure
        : ARCHIVED_ACTION_LABELS.deleteFailure,
    );
    const settled = await settlePromise(async () => {
      const result =
        action === "unarchive"
          ? await unarchiveThread(target, { navigate: true })
          : await confirmAndDeleteThread(target, thread.title);
      return result;
    }).finally(() => {
      pending.delete(key);
      setPendingKeys(new Set(pending));
    });
    reportFailure(settled._tag === "Failure" ? settled : settled.value, failureTitle);
  };

  const openThread = (thread: ArchivedSidebarThread) => {
    void runThreadAction("unarchive", thread);
  };

  const handleContextMenu = async (
    thread: ArchivedSidebarThread,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (pendingActionsRef.current.has(key)) return;
    const api = readLocalApi();
    if (!api) return;
    const result = await settlePromise(async () => {
      const clicked = await api.contextMenu.show(
        [
          {
            id: "unarchive",
            label: messages(ARCHIVED_ACTION_LABELS.unarchive),
          },
          {
            id: "delete",
            label: messages(ARCHIVED_ACTION_LABELS.delete),
            destructive: true,
          },
        ],
        position,
        source,
      );
      if (clicked === "unarchive" || clicked === "delete") {
        await runThreadAction(clicked, thread);
      }
    });
    reportFailure(result, gt`Archived thread action failed`);
  };

  if (!showSection) return null;

  return (
    <>
      <SidebarShelfHeader
        shelf="archived"
        title={gt`Archived`}
        count={props.tree.threadCount}
        collapsed={!expanded}
        onToggle={() => setExpanded((current) => !current)}
      />
      {expanded ? (
        <>
          {props.tree.providers.map((provider) => {
            const providerRowId = `provider:archived:${provider.providerKey}`;
            const providerEntries = props.providerEntriesByEnvironment.get(provider.environmentId);
            const providerEntry = providerEntries?.get(provider.instanceId);
            const providerCollapseKey = `archived:${provider.providerKey}`;
            const hideHeader =
              props.hideSingleProviderHeader === true && props.tree.providers.length === 1;
            const providerCollapsed = hideHeader
              ? false
              : props.collapsedProviderKeys.includes(providerCollapseKey);
            const providerName = providerEntry?.displayName.trim() || String(provider.instanceId);
            const environmentLabel =
              props.environmentLabelById.size > 1
                ? (props.environmentLabelById.get(provider.environmentId) ?? null)
                : null;
            return (
              <Fragment key={providerRowId}>
                {hideHeader ? null : (
                  <SidebarProviderGroupHeader
                    rowId={providerRowId}
                    navigationParent="section:archived"
                    providerKey={provider.providerKey}
                    displayName={providerName}
                    environmentLabel={environmentLabel}
                    driverKind={providerEntry?.driverKind}
                    accentColor={providerEntry?.accentColor}
                    acpRegistryAgentId={providerEntry?.acpRegistryAgentId}
                    acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
                    count={provider.threadCount}
                    collapsed={providerCollapsed}
                    onToggle={() => props.onToggleProviderGroup(providerCollapseKey)}
                  />
                )}
                {providerCollapsed ? null : (
                  <>
                    {provider.folders.map((folder) => {
                      const folderKey = `${provider.providerKey}:${folder.group.projectKey}`;
                      const folderRowId = `folder:archived:${folderKey}`;
                      const expansionKeys = sidebarFolderExpansionKeys(folder.group).map(
                        (key) => `archived:${key}`,
                      );
                      const folderCollapsed = !resolveProjectExpanded(
                        projectExpandedById,
                        expansionKeys,
                      );
                      return (
                        <Fragment key={folderRowId}>
                          <SidebarProjectFolderHeader
                            rowId={folderRowId}
                            navigationParent={hideHeader ? "section:archived" : providerRowId}
                            group={folder.group}
                            providerKey={provider.providerKey}
                            environmentId={folder.environmentId}
                            projectId={folder.projectId}
                            environmentLabel={environmentLabel}
                            canNewThread={false}
                            collapsed={folderCollapsed}
                            hiddenThreads={folderCollapsed ? folder.threads : []}
                            onDragProject={undefined}
                            draggedProject={undefined}
                            onDropProject={() => {}}
                            onToggle={() => setProjectExpanded(expansionKeys, folderCollapsed)}
                            onNewThread={() => {}}
                            onContextMenu={props.onProjectContextMenu}
                          />
                          {folderCollapsed
                            ? null
                            : Array.from(
                                {
                                  length: Math.ceil(
                                    folder.threads.length / ARCHIVED_ROW_CHUNK_SIZE,
                                  ),
                                },
                                (_, chunkIndex) => {
                                  const start = chunkIndex * ARCHIVED_ROW_CHUNK_SIZE;
                                  const chunk = folder.threads.slice(
                                    start,
                                    start + ARCHIVED_ROW_CHUNK_SIZE,
                                  );
                                  return (
                                    <ArchivedThreadChunk
                                      key={`${folderRowId}:chunk:${chunkIndex}`}
                                      rowCount={chunk.length}
                                      initiallyMounted={chunkIndex === 0}
                                      renderRows={() =>
                                        chunk.map((thread) => {
                                          const rowId = `archived:${thread.environmentId}:${thread.id}`;
                                          const threadKey = scopedThreadKey(
                                            scopeThreadRef(thread.environmentId, thread.id),
                                          );
                                          return (
                                            <ArchivedThreadRow
                                              key={rowId}
                                              thread={thread}
                                              rowId={rowId}
                                              parentRowId={folderRowId}
                                              nesting="folder"
                                              pending={pendingKeys.has(threadKey)}
                                              onActivate={() => openThread(thread)}
                                              onContextMenu={(position, source) =>
                                                void handleContextMenu(thread, position, source)
                                              }
                                            />
                                          );
                                        })
                                      }
                                    />
                                  );
                                },
                              )}
                        </Fragment>
                      );
                    })}
                    {(() => {
                      const ungrouped = provider.ungroupedThreads;
                      if (ungrouped.length === 0) return null;
                      return Array.from(
                        { length: Math.ceil(ungrouped.length / ARCHIVED_ROW_CHUNK_SIZE) },
                        (_, chunkIndex) => {
                          const start = chunkIndex * ARCHIVED_ROW_CHUNK_SIZE;
                          const chunk = ungrouped.slice(start, start + ARCHIVED_ROW_CHUNK_SIZE);
                          return (
                            <ArchivedThreadChunk
                              key={`${providerRowId}:ungrouped:${chunkIndex}`}
                              rowCount={chunk.length}
                              initiallyMounted={chunkIndex === 0}
                              renderRows={() =>
                                chunk.map((thread) => {
                                  const rowId = `archived:${thread.environmentId}:${thread.id}`;
                                  const threadKey = scopedThreadKey(
                                    scopeThreadRef(thread.environmentId, thread.id),
                                  );
                                  return (
                                    <ArchivedThreadRow
                                      key={rowId}
                                      thread={thread}
                                      rowId={rowId}
                                      parentRowId={hideHeader ? "section:archived" : providerRowId}
                                      nesting="provider"
                                      pending={pendingKeys.has(threadKey)}
                                      onActivate={() => openThread(thread)}
                                      onContextMenu={(position, source) =>
                                        void handleContextMenu(thread, position, source)
                                      }
                                    />
                                  );
                                })
                              }
                            />
                          );
                        },
                      );
                    })()}
                  </>
                )}
              </Fragment>
            );
          })}
          {props.error !== null ? (
            <li className="list-none">
              <button
                type="button"
                data-sidebar-row="archived:error"
                data-sidebar-parent="section:archived"
                onClick={props.onRefresh}
                disabled={props.isLoading}
                className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
              >
                <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                {props.isLoading ? (
                  <span role="status">
                    <T>Loading</T>
                  </span>
                ) : (
                  <span>
                    <T>Could not load archived threads. Retry</T>
                  </span>
                )}
              </button>
            </li>
          ) : null}
        </>
      ) : null}
    </>
  );
});
