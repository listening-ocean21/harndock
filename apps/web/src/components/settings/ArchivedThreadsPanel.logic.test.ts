import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  filterArchivedThreadFolders,
  groupArchivedThreadFoldersByProvider,
  type ArchivedThreadRecord,
} from "./ArchivedThreadsPanel.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claude");
const dsh = ProviderInstanceId.make("dsh");

function record(input: {
  id: string;
  title?: string;
  environmentId?: EnvironmentId;
  instanceId?: ProviderInstanceId;
  providerName?: string;
  environmentLabel?: string;
  projectTitle?: string;
  searchPath?: string;
}): ArchivedThreadRecord {
  const environmentId = input.environmentId ?? local;
  const instanceId = input.instanceId ?? codex;
  const projectTitle = input.projectTitle ?? "T3 Code";
  const thread = makeThreadFixture({
    environmentId,
    id: ThreadId.make(input.id),
    projectId: ProjectId.make("project-test"),
    title: input.title ?? input.id,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test-model" },
    archivedAt: "2026-12-20T00:00:00.000Z",
  });
  return {
    ...thread,
    providerInstanceId: instanceId,
    providerKey: `${environmentId}:${instanceId}`,
    providerName: input.providerName ?? String(instanceId),
    environmentLabel: input.environmentLabel ?? (environmentId === local ? "Local" : "Remote"),
    project: {
      title: projectTitle,
      searchPath: input.searchPath ?? projectTitle.toLowerCase(),
    },
  };
}

const summarizeFolders = (
  folders: ReadonlyArray<{
    key: string;
    threads: ReadonlyArray<{ id: string }>;
  }>,
) =>
  folders.map((folder) => ({
    key: folder.key,
    threads: folder.threads.map((thread) => thread.id),
  }));

describe("groupArchivedThreadFoldersByProvider", () => {
  it("groups by provider, then keeps directory order and cumulative first rows", () => {
    const folders = [
      {
        key: "t3code",
        project: { title: "T3 Code" },
        title: "T3 Code",
        threads: [
          record({ id: "a", providerName: "Codex", environmentLabel: "Local" }),
          record({
            id: "b",
            instanceId: claude,
            providerName: "Claude",
            environmentLabel: "Local",
          }),
          record({
            id: "c",
            environmentId: remote,
            providerName: "Codex",
            environmentLabel: "Remote",
          }),
        ],
      },
      {
        key: "fleet",
        project: { title: "Fleet" },
        title: "Fleet",
        threads: [record({ id: "d", providerName: "Codex", environmentLabel: "Local" })],
      },
    ];

    const sections = groupArchivedThreadFoldersByProvider(folders, [
      `${remote}:${codex}`,
      `${local}:${claude}`,
      `${local}:${codex}`,
    ]);

    expect(
      sections.map((section) => ({
        providerKey: section.providerKey,
        displayName: section.displayName,
        environmentId: section.environmentId,
        instanceId: section.instanceId,
        environmentLabel: section.environmentLabel,
        threadCount: section.threadCount,
        folders: section.folders.map((folder) => ({
          key: folder.key,
          threads: folder.threads.map((thread) => thread.id),
          firstRow: folder.firstRow,
        })),
      })),
    ).toEqual([
      {
        providerKey: `${remote}:${codex}`,
        displayName: "Codex",
        environmentId: remote,
        instanceId: codex,
        environmentLabel: "Remote",
        threadCount: 1,
        folders: [{ key: "t3code", threads: ["c"], firstRow: 0 }],
      },
      {
        providerKey: `${local}:${claude}`,
        displayName: "Claude",
        environmentId: local,
        instanceId: claude,
        environmentLabel: "Local",
        threadCount: 1,
        folders: [{ key: "t3code", threads: ["b"], firstRow: 1 }],
      },
      {
        providerKey: `${local}:${codex}`,
        displayName: "Codex",
        environmentId: local,
        instanceId: codex,
        environmentLabel: "Local",
        threadCount: 2,
        folders: [
          { key: "t3code", threads: ["a"], firstRow: 2 },
          { key: "fleet", threads: ["d"], firstRow: 3 },
        ],
      },
    ]);
  });

  it("appends providers missing from providerOrder in first-appearance order", () => {
    const folders = [
      {
        key: "t3code",
        project: { title: "T3 Code" },
        title: "T3 Code",
        threads: [
          record({ id: "claude", instanceId: claude, providerName: "Claude" }),
          record({ id: "codex", providerName: "Codex" }),
          record({ id: "dsh", instanceId: dsh, providerName: "DeepSeek" }),
        ],
      },
    ];

    const sections = groupArchivedThreadFoldersByProvider(folders, [`${local}:${codex}`]);

    expect(sections.map((section) => section.providerKey)).toEqual([
      `${local}:${codex}`,
      `${local}:${claude}`,
      `${local}:${dsh}`,
    ]);
  });
});

describe("filterArchivedThreadFolders", () => {
  const folders = [
    {
      key: "t3code",
      project: { title: "Monorepo" },
      title: "T3 Code",
      threads: [
        record({
          id: "codex-thread",
          title: "Refactor sidebar",
          providerName: "Codex",
          environmentLabel: "Local",
          projectTitle: "Monorepo",
          searchPath: "projects/monorepo",
        }),
        record({
          id: "dsh-thread",
          title: "Check balances",
          instanceId: dsh,
          providerName: "DeepSeek",
          environmentLabel: "Local",
          projectTitle: "Monorepo",
          searchPath: "projects/monorepo",
        }),
        record({
          id: "remote-claude",
          title: "Review workflow",
          environmentId: remote,
          instanceId: claude,
          providerName: "Claude",
          environmentLabel: "Remote",
          projectTitle: "Monorepo",
          searchPath: "projects/monorepo",
        }),
      ],
    },
    {
      key: "fleet",
      project: { title: "Fleet" },
      title: "Fleet",
      threads: [
        record({
          id: "fleet-thread",
          title: "Deployment checklist",
          providerName: "Codex",
          environmentLabel: "Local",
          projectTitle: "Fleet",
          searchPath: "projects/fleet",
        }),
      ],
    },
  ];

  it("returns every folder for an empty query", () => {
    expect(summarizeFolders(filterArchivedThreadFolders(folders, "   ", true))).toEqual(
      summarizeFolders(folders),
    );
  });

  it("keeps a whole directory when its title matches", () => {
    expect(summarizeFolders(filterArchivedThreadFolders(folders, "t3 code", true))).toEqual([
      {
        key: "t3code",
        threads: ["codex-thread", "dsh-thread", "remote-claude"],
      },
    ]);
  });

  it("filters to one provider when its display name matches", () => {
    expect(summarizeFolders(filterArchivedThreadFolders(folders, "deepseek", true))).toEqual([
      { key: "t3code", threads: ["dsh-thread"] },
    ]);
  });

  it("matches thread titles, projects, and environment labels", () => {
    expect(summarizeFolders(filterArchivedThreadFolders(folders, "sidebar", true))).toEqual([
      { key: "t3code", threads: ["codex-thread"] },
    ]);
    expect(summarizeFolders(filterArchivedThreadFolders(folders, "monorepo", true))).toEqual([
      { key: "t3code", threads: ["codex-thread", "dsh-thread", "remote-claude"] },
    ]);
    expect(summarizeFolders(filterArchivedThreadFolders(folders, "remote", true))).toEqual([
      { key: "t3code", threads: ["remote-claude"] },
    ]);
  });

  it("only searches environment labels when several environments are present", () => {
    expect(filterArchivedThreadFolders(folders, "remote", false)).toEqual([]);
  });
});
