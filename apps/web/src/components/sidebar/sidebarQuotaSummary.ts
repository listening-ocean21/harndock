import { DSH_ACP_AGENT_ID } from "@t3tools/contracts/acpRegistry";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import {
  collectLimitAccounts,
  formatUsageBalance,
  planUsageWindows,
  remainingPercent,
  sortUsageWindows,
  usageLimitDisplayPercent,
  type LimitAccount,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { barColor } from "../usage/UsageLimits";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";

export interface SidebarQuotaWindowSummary {
  readonly id: string;
  readonly label: string;
  readonly remainingPercent: number;
  readonly displayedPercent: number;
  readonly window: ServerProviderUsageWindow;
  readonly resetAt: number | null;
}

export interface SidebarQuotaBalanceSummary {
  readonly formattedTotal: string | null;
  readonly status: "ok" | "stale" | "unavailable" | "needs_access";
}

export interface SidebarQuotaItem {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly acpRegistryAgentId: string | undefined;
  readonly accentColor: string | undefined;
  readonly showBadge: boolean;
  readonly badgeText: string | undefined;
  readonly shortLabel: string;
  readonly displayName: string;
  readonly color: string;
  readonly ringPercent: number;
  readonly primary: SidebarQuotaWindowSummary | null;
  readonly weekly: SidebarQuotaWindowSummary | null;
  readonly balance: SidebarQuotaBalanceSummary | null;
}

const SHORT_LABELS: Partial<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "AGY",
  acpRegistry: "DSH",
  cursor: "Cursor",
  opencode: "OpenCode",
  grok: "Grok",
  pi: "Pi",
  muse: "Muse",
};

const DRIVER_PRIORITY: ReadonlyArray<string> = [
  "claudeAgent",
  "codex",
  "antigravity",
  "acpRegistry",
  "cursor",
  "opencode",
  "grok",
  "pi",
  "muse",
];

function summarizeAccountWindow(
  window: ServerProviderUsageWindow,
  now: number,
  showUsed: boolean,
): SidebarQuotaWindowSummary {
  const parsedReset = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const resetAt = Number.isFinite(parsedReset) ? parsedReset : null;
  const expired = resetAt !== null && resetAt <= now;
  const effectiveWindow: ServerProviderUsageWindow = expired
    ? { ...window, usedPercent: 0, resetsAt: undefined }
    : window;
  const remaining = expired ? 100 : remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  return {
    id: window.id,
    label: window.label,
    remainingPercent: remaining,
    displayedPercent: displayed,
    window: effectiveWindow,
    resetAt: expired ? null : resetAt,
  };
}

function accountWindowsFor(account: LimitAccount): readonly ServerProviderUsageWindow[] {
  let windows = planUsageWindows(account.driver, account.limits.windows);
  if (account.driver === "cursor") {
    const hasAuto = windows.some((window) => window.id === "autoPercentUsed");
    const hasApi = windows.some((window) => window.id === "apiPercentUsed");
    if (hasAuto && hasApi) {
      windows = windows.filter((window) => window.id !== "totalPercentUsed");
    }
  }
  return sortUsageWindows(account.driver, windows);
}

function driverLabelFor(driver: ProviderDriverKind, isDsh: boolean): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
  if (isDsh) return "DeepSeek Harness";
  const presentation = Object.values(PROVIDER_PRESENTATION).find(
    (entry) => entry.driverKind === driver,
  );
  return presentation?.label ?? String(driver);
}

function resolveInstanceInitials(
  account: LimitAccount,
  presentations: LimitPresentations,
): string | undefined {
  if (!account.namedBy) return undefined;
  const { environmentId, instanceId } = account.namedBy;
  const entries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(presentations.get(environmentId)?.serverConfig?.providers ?? []),
  );
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  return entry ? resolveProviderInstanceInitials(entry, entries) : undefined;
}

function emailLocalPart(email: string | null | undefined): string | null {
  if (!email) return null;
  const local = email.split("@")[0]?.trim();
  return local && local.length > 0 ? local : null;
}

function emailInitials(email: string | null | undefined): string | undefined {
  if (!email) return undefined;
  const [local = "", domain = ""] = email.split("@");
  const initials = `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
  return initials || undefined;
}

function stripLeadingDriverName(displayName: string, driverLabel: string): string {
  const trimmed = displayName.trim();
  if (trimmed.toLowerCase() === driverLabel.toLowerCase()) return "";
  const prefix = `${driverLabel} `;
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rest = trimmed
      .slice(prefix.length)
      .replace(/^[\s\-·:()]+|[\s)]+$/gu, "")
      .trim();
    if (rest.length > 0) return rest;
  }
  return trimmed;
}

function resolveAccountLabels(input: {
  readonly account: LimitAccount;
  readonly isDsh: boolean;
  readonly hasMultiple: boolean;
  readonly indexWithinDriver: number;
  readonly presentations: LimitPresentations;
}): {
  readonly shortLabel: string;
  readonly displayName: string;
  readonly badgeText: string | undefined;
} {
  const { account, isDsh, hasMultiple, indexWithinDriver, presentations } = input;
  const baseDriverLabel = driverLabelFor(account.driver, isDsh);
  const baseShort = isDsh ? "DSH" : (SHORT_LABELS[account.driver] ?? baseDriverLabel);

  if (!hasMultiple) {
    return {
      shortLabel: baseShort,
      displayName: account.displayName?.trim() || baseDriverLabel,
      badgeText: undefined,
    };
  }

  const customSuffix = account.displayName
    ? stripLeadingDriverName(account.displayName, baseDriverLabel)
    : "";
  const localEmail = emailLocalPart(account.email);
  const tag = customSuffix || localEmail || `${indexWithinDriver + 1}`;
  const isNumericTag = /^\d+$/.test(tag);
  const shortLabel = isNumericTag ? `${baseShort} ${tag}` : tag;
  const displayName =
    customSuffix.length > 0
      ? (account.displayName?.trim() ?? `${baseDriverLabel} (${tag})`)
      : `${baseDriverLabel} (${tag})`;
  const badgeText =
    resolveInstanceInitials(account, presentations) ??
    emailInitials(account.email) ??
    String(indexWithinDriver + 1);

  return { shortLabel, displayName, badgeText };
}

function extractAccountBalance(account: LimitAccount): SidebarQuotaBalanceSummary | null {
  const { balance, needsUsageAccess } = account.limits;
  if (!balance) return null;
  if (needsUsageAccess) {
    return { formattedTotal: null, status: "needs_access" };
  }
  const formattedTotal = formatUsageBalance(balance.totalBalance, balance.currency);
  if (formattedTotal === null) {
    return { formattedTotal: null, status: "unavailable" };
  }
  return {
    formattedTotal,
    status: balance.status === "stale" ? "stale" : "ok",
  };
}

export function buildSidebarQuotaItems(
  presentations: LimitPresentations,
  now: number,
  showUsed: boolean,
): readonly SidebarQuotaItem[] {
  const accounts = collectLimitAccounts(presentations);
  if (accounts.length === 0) return [];

  // Count displayable accounts per driver so multi-account drivers (e.g. 2 Antigravity accounts)
  // render individually with clear distinguishing labels and badges.
  const prepared = accounts.flatMap((account) => {
    const windows = accountWindowsFor(account);
    const primaryWindow = windows.find((window) => window.kind === "session") ?? windows[0] ?? null;
    const weeklyWindow =
      windows.find((window) => window.kind === "weekly" && window.id !== primaryWindow?.id) ??
      windows.find((window) => window.kind === "monthly" && window.id !== primaryWindow?.id) ??
      null;
    const primary = primaryWindow ? summarizeAccountWindow(primaryWindow, now, showUsed) : null;
    const weekly = weeklyWindow ? summarizeAccountWindow(weeklyWindow, now, showUsed) : null;
    const balance = extractAccountBalance(account);
    if (primary === null && weekly === null && balance === null) return [];
    return [{ account, primary, weekly, balance }];
  });

  const driverCounts = new Map<ProviderDriverKind, number>();
  for (const entry of prepared) {
    driverCounts.set(entry.account.driver, (driverCounts.get(entry.account.driver) ?? 0) + 1);
  }

  const seenPerDriver = new Map<ProviderDriverKind, number>();
  const items: SidebarQuotaItem[] = prepared.map(({ account, primary, weekly, balance }) => {
    const indexWithinDriver = seenPerDriver.get(account.driver) ?? 0;
    seenPerDriver.set(account.driver, indexWithinDriver + 1);
    const hasMultiple = (driverCounts.get(account.driver) ?? 0) > 1;
    const isDsh =
      account.driver === "acpRegistry" &&
      (balance !== null || /\b(dsh|deepseek)\b/i.test(account.displayName ?? ""));
    const { shortLabel, displayName, badgeText } = resolveAccountLabels({
      account,
      isDsh,
      hasMultiple,
      indexWithinDriver,
      presentations,
    });
    const ringPercent = primary
      ? primary.displayedPercent
      : weekly
        ? weekly.displayedPercent
        : balance?.formattedTotal
          ? 100
          : 0;

    return {
      id: account.key,
      driver: account.driver,
      acpRegistryAgentId: isDsh ? DSH_ACP_AGENT_ID : undefined,
      accentColor: account.accentColor,
      showBadge: hasMultiple,
      badgeText,
      shortLabel,
      displayName,
      color: barColor(account.driver),
      ringPercent: Math.max(0, Math.min(100, ringPercent)),
      primary,
      weekly,
      balance,
    };
  });

  return items.toSorted((left, right) => {
    const leftRank = DRIVER_PRIORITY.indexOf(left.driver);
    const rightRank = DRIVER_PRIORITY.indexOf(right.driver);
    return (
      (leftRank === -1 ? DRIVER_PRIORITY.length : leftRank) -
        (rightRank === -1 ? DRIVER_PRIORITY.length : rightRank) ||
      left.displayName.localeCompare(right.displayName)
    );
  });
}
