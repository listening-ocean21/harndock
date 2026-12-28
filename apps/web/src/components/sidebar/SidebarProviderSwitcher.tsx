import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

export type SidebarProviderScope = "all" | string;

export interface SidebarProviderOption {
  readonly instanceId: string;
  readonly displayName: string;
  readonly driverKind?: ProviderDriverKind | undefined;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly showBadge?: boolean | undefined;
  readonly activeCount: number;
  readonly hasWorking: boolean;
}

export const SidebarProviderSwitcher = memo(function SidebarProviderSwitcher(props: {
  readonly providers: readonly SidebarProviderOption[];
  readonly selectedScope: SidebarProviderScope;
  readonly onSelectScope: (scope: SidebarProviderScope) => void;
}) {
  const gt = useGT();
  const { providers, selectedScope, onSelectScope } = props;

  if (providers.length <= 1) return null;

  const totalActive = providers.reduce((sum, provider) => sum + provider.activeCount, 0);
  const compact = providers.length >= 4;

  return (
    <div
      data-testid="sidebar-provider-switcher"
      data-provider-mode={compact ? "compact" : "full"}
      role="tablist"
      aria-label={gt`Agent scope`}
      className="mx-2 mb-1.5 flex items-center gap-0.5 rounded-lg border border-sidebar-border/80 bg-sidebar-control-surface/70 p-0.5"
    >
      <button
        type="button"
        role="tab"
        aria-selected={selectedScope === "all"}
        data-provider-scope="all"
        onClick={() => onSelectScope("all")}
        className={cn(
          "relative flex min-w-0 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1 text-2xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selectedScope === "all"
            ? "bg-sidebar-row-active text-sidebar-foreground shadow-xs"
            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <span>{gt`All`}</span>
        {totalActive > 0 ? (
          <span className="shrink-0 tabular-nums text-3xs text-sidebar-muted-foreground/80">
            {totalActive > 99 ? "99+" : totalActive}
          </span>
        ) : null}
      </button>
      {providers.map((provider) => {
        const selected = selectedScope === provider.instanceId;
        const showWorkingDot = !selected && provider.hasWorking;
        return (
          <button
            key={provider.instanceId}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={
              provider.activeCount > 0
                ? `${provider.displayName} (${provider.activeCount})`
                : provider.displayName
            }
            data-provider-scope={provider.instanceId}
            onClick={() => onSelectScope(provider.instanceId)}
            className={cn(
              "relative flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-2xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selected
                ? "bg-sidebar-row-active text-sidebar-foreground shadow-xs"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            {provider.driverKind ? (
              <span className="flex h-4 min-w-4 shrink-0 items-center justify-center">
                <ProviderInstanceIcon
                  driverKind={provider.driverKind}
                  displayName={provider.displayName}
                  accentColor={provider.accentColor}
                  acpRegistryAgentId={provider.acpRegistryAgentId}
                  acpRegistryIconUrl={provider.acpRegistryIconUrl}
                  showBadge={provider.showBadge ?? false}
                  size="compact"
                  indicatorBackground="var(--sidebar-control-surface)"
                />
              </span>
            ) : (
              <span
                aria-hidden
                className="flex size-4 shrink-0 items-center justify-center rounded bg-sidebar-control-surface text-3xs font-semibold text-sidebar-foreground/80"
              >
                {provider.displayName.trim().slice(0, 2).toUpperCase()}
              </span>
            )}
            {compact ? null : <span className="min-w-0 truncate">{provider.displayName}</span>}
            {provider.activeCount > 0 ? (
              <span className="shrink-0 tabular-nums text-3xs text-sidebar-muted-foreground/80">
                {provider.activeCount > 99 ? "99+" : provider.activeCount}
              </span>
            ) : null}
            {showWorkingDot ? (
              <span
                aria-hidden
                data-testid="sidebar-provider-working-dot"
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-info"
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
});
