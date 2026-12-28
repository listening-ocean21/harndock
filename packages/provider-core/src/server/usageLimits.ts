import type {
  ProviderUsageLimitsUpdate,
  ServerProviderUsageBalance,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { planUsageWindows } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export type UsageLimitsProbe = Omit<ServerProviderUsageLimits, "balance"> & {
  readonly balance?: ServerProviderUsageBalance | null | undefined;
};

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function sortWindows(
  windows: Iterable<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  return [...windows].toSorted(
    (left, right) =>
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id),
  );
}

export function makeUsageLimits(input: {
  readonly checkedAt: string;
  readonly windows: Iterable<ServerProviderUsageWindow>;
  readonly balance?: ServerProviderUsageBalance | null | undefined;
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: sortWindows(input.windows),
    ...(input.balance !== undefined && input.balance !== null ? { balance: input.balance } : {}),
  };
}

export function makeUnavailableUsageLimits(input: {
  readonly checkedAt: string;
  readonly reason: "unsupported" | "probeFailed";
  readonly message?: string;
}): ServerProviderUsageLimits {
  return {
    checkedAt: input.checkedAt,
    windows: [],
    unavailable: {
      reason: input.reason,
      ...(input.message ? { message: input.message } : {}),
    },
  };
}

// A token tick advances the display timestamp for the whole snapshot. Keep
// the actual probe and window times server-side, including across metadata refreshes.
const probes = new WeakMap<
  ServerProviderUsageLimits["windows"],
  ServerProviderUsageLimits | null
>();
const updateTimes = new WeakMap<ServerProviderUsageWindow, string>();
// A usage or health check can omit the workspace id. Its windows are fresh, but
// the retained id still dates from the last probe that supplied it.
const retainedWorkspaceTime = new WeakMap<ServerProviderUsageLimits["windows"], string>();
// A fallback credential can report its own limits after a workspace confirmed no budgets.
export const workspaceUsage = new WeakMap<ServerProviderUsageLimits, ServerProviderUsageLimits>();

export type UsageReport = ServerProvider & { readonly partial?: boolean };

// A probe can confirm a streamed refill without changing any displayed field.
export function usageProbeTime(provider: ServerProvider, field: "usage" | "workspace" = "usage") {
  const limits = provider.usageLimits;
  if (!limits) return;
  const original = probes.get(limits.windows);
  const probe = original === undefined ? limits : original;
  if (!probe) return;
  return field === "workspace"
    ? (retainedWorkspaceTime.get(probe.windows) ?? probe.checkedAt)
    : probe.checkedAt;
}

export function usageReports(provider: ServerProvider): UsageReport[] {
  const limits = provider.usageLimits;
  if (!limits) return [provider];
  const probe = probes.get(limits.windows);
  if (probe === undefined) return [provider];
  const reports: UsageReport[] = probe ? [{ ...provider, usageLimits: probe }] : [];
  for (const [checkedAt, windows] of Map.groupBy(
    planUsageWindows(provider.driver, limits.windows),
    (w) => updateTimes.get(w),
  )) {
    if (checkedAt && (!probe || checkedAt > probe.checkedAt))
      reports.push({ ...provider, partial: true, usageLimits: { checkedAt, windows } });
  }
  return reports;
}

export function applyUsageLimitsUpdate(input: {
  readonly previous: ServerProviderUsageLimits | undefined;
  readonly update: ProviderUsageLimitsUpdate;
  readonly checkedAt: string;
}): ServerProviderUsageLimits | undefined {
  const { previous, update } = input;
  const windowsBlocked = previous?.unavailable?.reason === "unsupported";
  const merged = new Map(previous?.windows.map((window) => [window.id, window] as const));
  // Codex repeats unchanged limits on token ticks; avoid allocating snapshots for no-ops.
  let windowsChanged = false;
  if (!windowsBlocked && update.windows.length > 0) {
    for (const window of update.windows) {
      const existing = merged.get(window.id);
      const next: ServerProviderUsageWindow = {
        ...window,
        usedPercent: clampPercent(window.usedPercent),
        ...(window.resetsAt === undefined && existing?.resetsAt !== undefined
          ? { resetsAt: existing.resetsAt }
          : {}),
        ...(window.windowDurationMins === undefined && existing?.windowDurationMins !== undefined
          ? { windowDurationMins: existing.windowDurationMins }
          : {}),
      };
      if (existing === undefined || !usageWindowEquals(existing, next)) {
        updateTimes.set(next, input.checkedAt);
        merged.set(window.id, next);
        windowsChanged = true;
      }
    }
  }
  const balance =
    update.balance === undefined
      ? previous?.balance
      : update.balance === null
        ? undefined
        : previous?.balance !== undefined && Equal.equals(previous.balance, update.balance)
          ? previous.balance
          : update.balance;
  if (!windowsChanged && balance === previous?.balance) {
    return previous;
  }
  let limits: ServerProviderUsageLimits;
  if (!windowsChanged && previous !== undefined) {
    const { balance: _balance, ...rest } = previous;
    limits = {
      ...rest,
      checkedAt: input.checkedAt,
      ...(balance !== undefined ? { balance } : {}),
    };
  } else {
    const unavailable =
      previous === undefined && windowsChanged
        ? { reason: "probeFailed" as const }
        : previous?.unavailable;
    limits = {
      ...makeUsageLimits({ checkedAt: input.checkedAt, windows: merged.values(), balance }),
      ...(previous?.resetCredits !== undefined ? { resetCredits: previous.resetCredits } : {}),
      ...(previous?.zeroSpendCap ? { zeroSpendCap: true } : {}),
      ...(unavailable !== undefined ? { unavailable } : {}),
    };
  }
  const storedProbe = previous === undefined ? undefined : probes.get(previous.windows);
  const probe = previous === undefined ? null : storedProbe === undefined ? previous : storedProbe;
  probes.set(limits.windows, probe === null ? null : withUsageBalance(probe, limits.balance));
  return limits;
}

function usageWindowEquals(a: ServerProviderUsageWindow, b: ServerProviderUsageWindow): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.label === b.label &&
    a.usedPercent === b.usedPercent &&
    a.overageAllowed === b.overageAllowed &&
    (a.modelIds === b.modelIds ||
      (a.modelIds !== undefined &&
        b.modelIds !== undefined &&
        a.modelIds.length === b.modelIds.length &&
        a.modelIds.every((id, index) => id === b.modelIds?.[index]))) &&
    (a.providerIds === b.providerIds ||
      (a.providerIds !== undefined &&
        b.providerIds !== undefined &&
        a.providerIds.length === b.providerIds.length &&
        a.providerIds.every((id, index) => id === b.providerIds?.[index]))) &&
    a.resetsAt === b.resetsAt &&
    a.windowDurationMins === b.windowDurationMins
  );
}

function normalizeUsageProbe(
  probed: UsageLimitsProbe | undefined,
): ServerProviderUsageLimits | undefined {
  if (probed === undefined) return undefined;
  if (probed.balance === null) {
    const { balance: _balance, ...rest } = probed;
    return rest;
  }
  if (probed.balance === undefined && Object.hasOwn(probed, "balance")) {
    const { balance: _balance, ...rest } = probed;
    return rest;
  }
  return probed as ServerProviderUsageLimits;
}

function withUsageBalance(
  limits: ServerProviderUsageLimits,
  balance: ServerProviderUsageBalance | undefined,
): ServerProviderUsageLimits {
  if (balance === undefined) {
    if (limits.balance === undefined) return limits;
    const { balance: _balance, ...rest } = limits;
    return rest;
  }
  return limits.balance === balance ? limits : { ...limits, balance };
}

function replaceUsageBalance(
  limits: ServerProviderUsageLimits,
  balance: ServerProviderUsageBalance | null | undefined,
): ServerProviderUsageLimits {
  if (balance === undefined) return limits;
  const next = withUsageBalance(limits, balance === null ? undefined : balance);
  if (next === limits) return limits;
  const probe = probes.get(limits.windows);
  if (probe !== undefined) {
    probes.set(limits.windows, probe === null ? null : withUsageBalance(probe, next.balance));
  }
  return next;
}

export function resolveUsageLimitsAfterProbe(input: {
  readonly published: ServerProviderUsageLimits | undefined;
  readonly probed: UsageLimitsProbe | undefined;
  readonly retainedWorkspace?: ServerProvider | undefined;
}): ServerProviderUsageLimits | undefined {
  const { published, probed, retainedWorkspace } = input;
  const normalizedProbed = normalizeUsageProbe(probed);
  if (normalizedProbed && retainedWorkspace?.auth.workspaceId) {
    retainedWorkspaceTime.set(
      normalizedProbed.windows,
      usageProbeTime(retainedWorkspace, "workspace") ?? retainedWorkspace.checkedAt,
    );
  }
  if (!published) return normalizedProbed;
  const previous = probes.get(published.windows);
  const replacedPublished =
    published.unavailable !== undefined &&
    (published.unavailable.reason !== "probeFailed" || previous === undefined);
  if (replacedPublished) {
    if (
      normalizedProbed === undefined ||
      normalizedProbed.needsUsageAccess !== undefined ||
      normalizedProbed.unavailable !== undefined ||
      normalizedProbed.balance !== undefined ||
      probed?.balance === null
    ) {
      return normalizedProbed;
    }
    return withUsageBalance(normalizedProbed, published.balance);
  }
  if (probed?.needsUsageAccess) return normalizedProbed;
  if (probed?.unavailable?.reason === "probeFailed") {
    return replaceUsageBalance(published, probed.balance);
  }
  if (!normalizedProbed) return undefined;
  if (normalizedProbed.unavailable !== undefined) return normalizedProbed;
  const probedWithBalance =
    probed?.balance === undefined && published.balance !== undefined
      ? { ...normalizedProbed, balance: published.balance }
      : normalizedProbed;
  if (Date.parse(published.checkedAt) > Date.parse(normalizedProbed.checkedAt)) {
    // A tick during a probe only supersedes the windows it updated.
    if (
      previous !== undefined &&
      (!previous || previous.unavailable || previous.checkedAt < normalizedProbed.checkedAt)
    ) {
      const merged = new Map(normalizedProbed.windows.map((window) => [window.id, window]));
      for (const window of published.windows) {
        if ((updateTimes.get(window) ?? "") > normalizedProbed.checkedAt)
          merged.set(window.id, window);
      }
      const windows = sortWindows(merged.values());
      probes.set(windows, probedWithBalance);
      return { ...probedWithBalance, checkedAt: published.checkedAt, windows };
    }
    if (previous !== undefined) {
      probes.set(
        published.windows,
        previous === null ? null : withUsageBalance(previous, probedWithBalance.balance),
      );
    }
    return { ...probedWithBalance, checkedAt: published.checkedAt, windows: published.windows };
  }
  const mappedProbe = probes.get(probedWithBalance.windows);
  if (mappedProbe !== undefined) {
    probes.set(
      probedWithBalance.windows,
      mappedProbe === null ? null : withUsageBalance(mappedProbe, probedWithBalance.balance),
    );
  }
  return probedWithBalance;
}

/** What a provider reports when its limits need the user's usage access first. */
const needsUsageAccessLimits: Effect.Effect<ServerProviderUsageLimits> = Effect.map(
  DateTime.now,
  (now) => ({ checkedAt: DateTime.formatIso(now), windows: [], needsUsageAccess: true }),
);

/** Runs a limits read that opens the provider's own sign-in files only once the user allows usage access. */
export const withUsageAccess = <E, R>(
  usageAccess: Effect.Effect<boolean>,
  read: Effect.Effect<ServerProviderUsageLimits, E, R>,
): Effect.Effect<ServerProviderUsageLimits, E, R> =>
  Effect.flatMap(usageAccess, (allowed) => (allowed ? read : needsUsageAccessLimits));
