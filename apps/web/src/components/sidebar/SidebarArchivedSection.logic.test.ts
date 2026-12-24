import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import type { ProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { scopeProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2ArchivedShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { buildSidebarArchivedTree } from "./SidebarArchivedSection.logic";

const local = EnvironmentId.make("local");
const codex = ProviderInstanceId.make("codex");
const groupingSettings: ProjectGroupingSettings = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
};

function rawProject(input: {
  id: ProjectId;
  workspaceRoot: string;
  repositoryIdentity?: OrchestrationProjectShell["repositoryIdentity"];
}): OrchestrationProjectShell {
  return {
    id: input.id,
    title: "Demo repo",
    workspaceRoot: input.workspaceRoot,
    repositoryIdentity: input.repositoryIdentity ?? null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function rawArchivedThread(input: {
  id: string;
  projectId: ProjectId;
  archivedAt: string;
}): OrchestrationV2ThreadShell {
  return {
    ...makeThreadProjectionFixture().thread,
    id: ThreadId.make(input.id),
    projectId: input.projectId,
    title: input.id,
    providerInstanceId: codex,
    modelSelection: { instanceId: codex, model: "test-model" },
    status: "idle",
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
    archivedAt: DateTime.makeUnsafe(input.archivedAt),
  };
}

function snapshotEntry(
  projects: OrchestrationV2ArchivedShellSnapshot["projects"],
  threads: OrchestrationV2ArchivedShellSnapshot["threads"],
): ArchivedSnapshotEntry {
  return {
    environmentId: local,
    snapshot: {
      projects,
      threads,
    } as unknown as OrchestrationV2ArchivedShellSnapshot,
  };
}

describe("buildSidebarArchivedTree", () => {
  it("merges archived-only members into an existing logical group and applies the selected project scope", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example/demo-repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example",
      name: "demo-repo",
      displayName: "demo-repo",
      rootPath: "/projects/demo-repo",
    };
    const liveAlpha = scopeProject(
      local,
      rawProject({
        id: ProjectId.make("alpha"),
        workspaceRoot: "/projects/demo-repo",
        repositoryIdentity,
      }),
    );
    const archivedSiblingId = ProjectId.make("archived-sibling");
    const otherProjectId = ProjectId.make("other");
    const projectGroups = buildSidebarProjectSnapshots(
      {
        projects: [liveAlpha],
        groupScratchProjects: true,
        settings: groupingSettings,
        primaryEnvironmentId: local,
        resolveEnvironmentLabel: () => "Local",
      },
      mSource,
    );
    const selectedGroup = projectGroups[0]!;

    const tree = buildSidebarArchivedTree({
      snapshots: [
        snapshotEntry(
          [
            rawProject({
              id: archivedSiblingId,
              workspaceRoot: "/projects/demo-repo-v2",
              repositoryIdentity,
            }),
            rawProject({
              id: otherProjectId,
              workspaceRoot: "/projects/other",
            }),
          ],
          [
            rawArchivedThread({
              id: "in-scope",
              projectId: archivedSiblingId,
              archivedAt: "2026-12-20T10:00:00.000Z",
            }),
            rawArchivedThread({
              id: "out-of-scope",
              projectId: otherProjectId,
              archivedAt: "2026-12-20T11:00:00.000Z",
            }),
          ],
        ),
      ],
      liveProjects: [liveAlpha],
      projectGroups,
      projectScopeKeys: [selectedGroup.projectKey],
      excludedEnvironmentIds: new Set(),
      groupingSettings,
      primaryEnvironmentId: local,
      environmentLabelById: new Map([[local, "Local"]]),
      resolve: mSource,
    });

    expect(tree.threads.map((thread) => thread.id)).toEqual([ThreadId.make("in-scope")]);
  });

  it("sorts archived threads by archive time across environments and excludes filtered environments", () => {
    const remote = EnvironmentId.make("remote");
    const localProjectId = ProjectId.make("local-project");
    const remoteProjectId = ProjectId.make("remote-project");
    const entry = (
      environmentId: EnvironmentId,
      projectId: ProjectId,
      threadId: string,
      archivedAt: string,
    ): ArchivedSnapshotEntry => ({
      environmentId,
      snapshot: {
        projects: [rawProject({ id: projectId, workspaceRoot: `/projects/${projectId}` })],
        threads: [rawArchivedThread({ id: threadId, projectId, archivedAt })],
      } as unknown as OrchestrationV2ArchivedShellSnapshot,
    });
    const snapshots = [
      entry(local, localProjectId, "local-thread", "2026-12-20T10:00:00.000Z"),
      entry(remote, remoteProjectId, "remote-thread", "2026-12-20T11:00:00.000Z"),
    ];
    const environmentLabelById = new Map([
      [local, "Local"],
      [remote, "Remote"],
    ]);

    const tree = buildSidebarArchivedTree({
      snapshots,
      liveProjects: [],
      projectGroups: [],
      projectScopeKeys: [],
      excludedEnvironmentIds: new Set(),
      groupingSettings,
      primaryEnvironmentId: local,
      environmentLabelById,
      resolve: mSource,
    });
    expect(tree.threads.map((thread) => thread.id)).toEqual([
      ThreadId.make("remote-thread"),
      ThreadId.make("local-thread"),
    ]);

    const filtered = buildSidebarArchivedTree({
      snapshots,
      liveProjects: [],
      projectGroups: [],
      projectScopeKeys: [],
      excludedEnvironmentIds: new Set([remote]),
      groupingSettings,
      primaryEnvironmentId: local,
      environmentLabelById,
      resolve: mSource,
    });
    expect(filtered.threads.map((thread) => thread.id)).toEqual([ThreadId.make("local-thread")]);
  });
});
