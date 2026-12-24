import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadSearchSubject } from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { foldSearchQuery, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { foldSearchText } from "@t3tools/shared/path";

export interface ArchivedThreadProject {
  readonly title: string;
  readonly searchPath: string;
}

export interface ArchivedThreadRecord extends EnvironmentThreadShell {
  readonly environmentLabel: string;
  readonly project: ArchivedThreadProject;
  readonly providerKey: string;
  readonly providerName: string;
}

export interface ArchivedThreadFolder<TProject, TThread extends ArchivedThreadRecord> {
  readonly key: string;
  readonly project: TProject;
  readonly title: string;
  readonly threads: readonly TThread[];
}

export interface ArchivedProviderFolder<
  TProject,
  TThread extends ArchivedThreadRecord,
> extends ArchivedThreadFolder<TProject, TThread> {
  readonly firstRow: number;
}

export interface ArchivedProviderSection<TProject, TThread extends ArchivedThreadRecord> {
  readonly providerKey: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly environmentLabel: string;
  readonly folders: readonly ArchivedProviderFolder<TProject, TThread>[];
  readonly threadCount: number;
}

export function filterArchivedThreadFolders<TProject, TThread extends ArchivedThreadRecord>(
  folders: readonly ArchivedThreadFolder<TProject, TThread>[],
  query: string,
  hasMultipleEnvironments: boolean,
): readonly ArchivedThreadFolder<TProject, TThread>[] {
  const normalizedQuery = foldSearchText(query.trim());
  if (normalizedQuery.length === 0) return folders;
  const foldedQuery = foldSearchQuery(query);
  const matches = (text: string) => foldSearchText(text).includes(normalizedQuery);
  const filtered: ArchivedThreadFolder<TProject, TThread>[] = [];
  for (const folder of folders) {
    if (matches(folder.title)) {
      filtered.push(folder);
      continue;
    }
    let threads: readonly TThread[] = folder.threads;
    for (const typos of [false, true]) {
      let strong = false;
      const matched: TThread[] = [];
      for (const thread of folder.threads) {
        if (
          matches(thread.providerName) ||
          matches(thread.project.title) ||
          matches(thread.project.searchPath) ||
          (hasMultipleEnvironments && matches(thread.environmentLabel))
        ) {
          strong = true;
          matched.push(thread);
          continue;
        }
        if (!foldedQuery) continue;
        const match = scoreThreadSearch(
          foldedQuery,
          threadSearchSubject(
            thread,
            `${folder.title} ${thread.providerName}`,
            hasMultipleEnvironments ? thread.environmentLabel : undefined,
          ),
          0,
          { typos, picks: false },
        );
        if (match?.strong) strong = true;
        if (match) matched.push(thread);
      }
      threads = matched;
      if (strong || !foldedQuery) break;
    }
    if (threads.length > 0) filtered.push({ ...folder, threads });
  }
  return filtered;
}

export function groupArchivedThreadFoldersByProvider<
  TProject,
  TThread extends ArchivedThreadRecord,
>(
  folders: readonly ArchivedThreadFolder<TProject, TThread>[],
  providerOrder: readonly string[],
): ArchivedProviderSection<TProject, TThread>[] {
  interface ProviderBucket {
    readonly environmentId: EnvironmentId;
    readonly instanceId: ProviderInstanceId;
    readonly displayName: string;
    readonly environmentLabel: string;
    readonly threadsByFolder: Map<string, TThread[]>;
  }

  const buckets = new Map<string, ProviderBucket>();
  for (const folder of folders) {
    for (const thread of folder.threads) {
      let bucket = buckets.get(thread.providerKey);
      if (bucket === undefined) {
        bucket = {
          environmentId: thread.environmentId,
          instanceId: thread.providerInstanceId,
          displayName: thread.providerName,
          environmentLabel: thread.environmentLabel,
          threadsByFolder: new Map(),
        };
        buckets.set(thread.providerKey, bucket);
      }
      let threads = bucket.threadsByFolder.get(folder.key);
      if (threads === undefined) {
        threads = [];
        bucket.threadsByFolder.set(folder.key, threads);
      }
      threads.push(thread);
    }
  }

  const seen = new Set<string>();
  const orderedProviderKeys: string[] = [];
  for (const providerKey of [...providerOrder, ...buckets.keys()]) {
    if (!buckets.has(providerKey) || seen.has(providerKey)) continue;
    seen.add(providerKey);
    orderedProviderKeys.push(providerKey);
  }

  let firstRow = 0;
  const sections: ArchivedProviderSection<TProject, TThread>[] = [];
  for (const providerKey of orderedProviderKeys) {
    const bucket = buckets.get(providerKey)!;
    const providerFolders: ArchivedProviderFolder<TProject, TThread>[] = [];
    for (const folder of folders) {
      const threads = bucket.threadsByFolder.get(folder.key);
      if (threads === undefined || threads.length === 0) continue;
      providerFolders.push({
        key: folder.key,
        project: folder.project,
        title: folder.title,
        threads,
        firstRow,
      });
      firstRow += threads.length;
    }
    if (providerFolders.length === 0) continue;
    sections.push({
      providerKey,
      environmentId: bucket.environmentId,
      instanceId: bucket.instanceId,
      displayName: bucket.displayName,
      environmentLabel: bucket.environmentLabel,
      folders: providerFolders,
      threadCount: providerFolders.reduce((count, folder) => count + folder.threads.length, 0),
    });
  }
  return sections;
}
