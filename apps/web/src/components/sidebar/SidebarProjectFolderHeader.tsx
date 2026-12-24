import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { ChevronDownIcon, PinIcon, PlusIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const PROJECT_DRAG_TYPE = "application/x-t3-project-folder";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

function folderSection(group: SidebarProjectSnapshot) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

export interface SidebarProjectFolderTarget {
  readonly group: SidebarProjectSnapshot;
  readonly providerKey?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly memberProjectRef: ScopedProjectRef;
}

/** A project folder row in the sidebar tree. */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  providerKey?: string | undefined;
  environmentId: EnvironmentId;
  projectId: ProjectId;
  environmentLabel?: string | null | undefined;
  canNewThread: boolean;
  rowId?: string | undefined;
  navigationParent?: string | undefined;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onDragProject: ((key: string | null) => void) | undefined;
  draggedProject: SidebarProjectSnapshot | undefined;
  onDropProject: (target: SidebarProjectFolderTarget) => void;
  onToggle: (target: SidebarProjectFolderTarget) => void;
  onNewThread: (target: SidebarProjectFolderTarget) => void;
  onContextMenu: (
    target: SidebarProjectFolderTarget,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group, collapsed, hiddenThreads } = props;
  const target: SidebarProjectFolderTarget = {
    group,
    providerKey: props.providerKey,
    environmentId: props.environmentId,
    projectId: props.projectId,
    memberProjectRef: scopeProjectRef(props.environmentId, props.projectId),
  };
  const folderLabel = props.environmentLabel
    ? `${group.displayName} (${props.environmentLabel})`
    : group.displayName;
  const [dragOver, setDragOver] = useState(false);
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const canDrop =
    props.onDragProject &&
    props.draggedProject &&
    props.draggedProject !== group &&
    folderSection(props.draggedProject) === folderSection(group);
  if (dragOver && !canDrop) setDragOver(false);
  const rowId = props.rowId ?? sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const hasCount = collapsed && hiddenThreads.length > 0;
  const inProviderGroup = props.providerKey !== undefined;
  const hiddenThreadCountLabel = hiddenThreads.length > 999 ? "999+" : String(hiddenThreads.length);
  return (
    <li
      data-testid="sidebar-project-folder"
      data-sidebar-nesting={inProviderGroup ? "provider" : undefined}
      className={cn(
        "group/project-folder relative mt-1 list-none first:mt-0",
        inProviderGroup && "mx-3",
      )}
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-parent={props.navigationParent}
        data-project-folder={group.projectKey}
        data-folder-environment={props.environmentId}
        data-folder-provider={props.providerKey}
        data-folder-project-id={props.projectId}
        aria-expanded={!collapsed}
        draggable={!!props.onDragProject}
        onDragStart={(event) => {
          event.dataTransfer.setData(PROJECT_DRAG_TYPE, "");
          event.dataTransfer.effectAllowed = "move";
          props.onDragProject?.(group.projectKey);
        }}
        onDragEnd={() => props.onDragProject?.(null)}
        onDragOver={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDrop || !event.dataTransfer.types.includes(PROJECT_DRAG_TYPE)) return;
          event.preventDefault();
          setDragOver(false);
          props.onDropProject(target);
        }}
        data-thread-move-over={dragOver ? "" : undefined}
        onClick={() => props.onToggle(target)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            target,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="@container/project-folder flex min-h-9 w-full cursor-pointer [&[draggable=true]]:cursor-grab items-center gap-1.5 rounded-md px-2 text-left shadow-none outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-thread-move-over:bg-sidebar-row-hover data-thread-move-over:ring-1 data-thread-move-over:ring-inset data-thread-move-over:ring-primary/70"
      >
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="pointer-events-none size-4 shrink-0"
          defer
        />
        <SharedTooltipTrigger
          render={
            <span
              ref={(name) => {
                if (name === null) return;
                return observeResize(name, () =>
                  setCutOffName(name.scrollWidth > name.clientWidth ? group.displayName : null),
                );
              }}
              className="min-w-7 flex-1 truncate text-[13px] font-semibold text-sidebar-foreground/90"
              dir={textDirection(group.displayName)}
            />
          }
          label={group.displayName}
          align="start"
          disabled={cutOffName !== group.displayName}
        >
          {group.displayName}
        </SharedTooltipTrigger>
        {props.environmentLabel ? (
          <span className="hidden min-w-0 max-w-16 shrink truncate rounded border border-sidebar-border/70 bg-sidebar-control-surface/60 px-1 text-[10px] font-normal text-sidebar-muted-foreground @min-[10rem]/project-folder:inline">
            {props.environmentLabel}
          </span>
        ) : null}
        {group.pinned ? (
          <PinIcon
            aria-label={gt`Pinned`}
            role="img"
            className="size-3 shrink-0 text-sidebar-muted-foreground"
          />
        ) : null}
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        {/* Widens to the new-thread button while it shows; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end group-hover/project-folder:min-w-5 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-5 pointer-coarse:min-w-5",
            !hasCount &&
              "-ms-1.5 group-hover/project-folder:ms-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ms-0 pointer-coarse:ms-0",
          )}
        >
          {hasCount ? (
            <span
              aria-label={String(hiddenThreads.length)}
              className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-sidebar-control-surface px-1.5 text-[11px] font-medium tabular-nums text-sidebar-muted-foreground group-hover/project-folder:hidden group-has-[[data-sidebar-action-for]:focus]/project-folder:hidden pointer-coarse:hidden"
            >
              {hiddenThreadCountLabel}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      {props.canNewThread ? (
        <span className="absolute inset-y-0 end-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                data-sidebar-action-for={rowId}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`New thread in ${{ project: folderLabel }}`}
                onClick={() => props.onNewThread(target)}
              />
            }
            label={
              <>
                <T>
                  New thread in <Var>{group.displayName}</Var>
                </T>
              </>
            }
          >
            <PlusIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      ) : null}
    </li>
  );
});
