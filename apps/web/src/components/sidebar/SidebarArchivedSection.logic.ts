import type { ProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import {
  presentThreadShell,
  scopeProject,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { MessageResolver } from "../../i18n/messages";
import {
  buildSidebarProjectSnapshots,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import {
  groupSidebarThreadsByProviderAndProject,
  type SidebarProviderThreadGroup,
} from "../Sidebar.logic";

export type ArchivedSidebarThread = EnvironmentThreadShell;

export interface SidebarArchivedTree {
  readonly providers: readonly SidebarProviderThreadGroup<
    SidebarProjectSnapshot,
    ArchivedSidebarThread
  >[];
  readonly threadCount: number;
}

export function buildSidebarArchivedTree(input: {
  readonly snapshots: readonly ArchivedSnapshotEntry[];
  readonly liveProjects: readonly EnvironmentProject[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly groupingSettings: ProjectGroupingSettings;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly providerOrder: readonly string[];
  readonly resolve: MessageResolver;
}): SidebarArchivedTree {
  const projectsByKey = new Map<string, EnvironmentProject>();
  for (const project of input.liveProjects) {
    if (input.excludedEnvironmentIds.has(project.environmentId)) continue;
    projectsByKey.set(`${project.environmentId}:${project.id}`, project);
  }
  for (const { environmentId, snapshot } of input.snapshots) {
    if (input.excludedEnvironmentIds.has(environmentId)) continue;
    for (const project of snapshot.projects) {
      const key = `${environmentId}:${project.id}`;
      if (!projectsByKey.has(key)) {
        projectsByKey.set(key, scopeProject(environmentId, project));
      }
    }
  }

  const combinedGroups = buildSidebarProjectSnapshots(
    {
      projects: [...projectsByKey.values()],
      excludedEnvironmentIds: input.excludedEnvironmentIds,
      groupScratchProjects: true,
      settings: input.groupingSettings,
      primaryEnvironmentId: input.primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) =>
        input.environmentLabelById.get(environmentId) ?? null,
    },
    input.resolve,
  );
  const combinedGroupByKey = new Map(
    combinedGroups.map((group) => [group.projectKey, group] as const),
  );
  const liveGroupKeys = new Set(input.projectGroups.map((group) => group.projectKey));
  const logicalGroups = [
    ...input.projectGroups.map((group) => combinedGroupByKey.get(group.projectKey) ?? group),
    ...combinedGroups.filter((group) => !liveGroupKeys.has(group.projectKey)),
  ];
  const groupByProjectRef = new Map<string, SidebarProjectSnapshot>();
  for (const group of logicalGroups) {
    for (const ref of group.memberProjectRefs) {
      const key = `${ref.environmentId}:${ref.projectId}`;
      if (!groupByProjectRef.has(key)) groupByProjectRef.set(key, group);
    }
  }
  const selectedGroupKeys =
    input.projectScopeKeys.length === 0 ? null : new Set(input.projectScopeKeys);

  const threads: ArchivedSidebarThread[] = [];
  for (const { environmentId, snapshot } of input.snapshots) {
    if (input.excludedEnvironmentIds.has(environmentId)) continue;
    for (const rawThread of snapshot.threads) {
      const projectKey = `${environmentId}:${rawThread.projectId}`;
      const group = groupByProjectRef.get(projectKey);
      if (
        selectedGroupKeys !== null &&
        (group === undefined || !selectedGroupKeys.has(group.projectKey))
      ) {
        continue;
      }
      threads.push(presentThreadShell(environmentId, rawThread));
    }
  }
  threads.sort((left, right) => {
    const leftTimestamp = left.archivedAt ?? left.createdAt;
    const rightTimestamp = right.archivedAt ?? right.createdAt;
    return (
      rightTimestamp.localeCompare(leftTimestamp) ||
      right.createdAt.localeCompare(left.createdAt) ||
      right.id.localeCompare(left.id)
    );
  });

  return {
    providers: groupSidebarThreadsByProviderAndProject({
      groups: logicalGroups,
      threads,
      providerOrder: input.providerOrder,
      keepEmpty: () => false,
    }).providers,
    threadCount: threads.length,
  };
}
