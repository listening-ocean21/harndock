import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ChevronDownIcon } from "lucide-react";
import { memo, type CSSProperties } from "react";

import { normalizeProviderAccentColor } from "../../providerInstances";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { cn } from "~/lib/utils";

export function sidebarProviderGroupRowId(providerKey: string) {
  return `provider:${providerKey}`;
}

export const SidebarProviderGroupHeader = memo(function SidebarProviderGroupHeader(props: {
  providerKey: string;
  displayName: string;
  environmentLabel?: string | null;
  driverKind?: ProviderDriverKind | undefined;
  accentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  showBadge?: boolean | undefined;
  rowId?: string | undefined;
  navigationParent?: string | undefined;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const rowId = props.rowId ?? sidebarProviderGroupRowId(props.providerKey);
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const countLabel = props.count > 999 ? "999+" : String(props.count);
  return (
    <li
      data-testid="sidebar-provider-group"
      data-provider-group={props.providerKey}
      className="relative mt-0.5 list-none border-t border-sidebar-border/60 pt-0.5 first:mt-0 first:border-t-0 first:pt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-parent={props.navigationParent}
        aria-expanded={!props.collapsed}
        onClick={props.onToggle}
        style={
          accentColor ? ({ "--sidebar-provider-accent": accentColor } as CSSProperties) : undefined
        }
        className="@container/provider-header group/provider-header relative flex min-h-7 w-full cursor-pointer items-center gap-1.5 overflow-hidden rounded-lg px-2 py-0 text-left outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {accentColor ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-1 start-0 w-[3px] rounded-e-full bg-(--sidebar-provider-accent)"
          />
        ) : null}
        {props.driverKind ? (
          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-sidebar-control-surface/80">
            <ProviderInstanceIcon
              driverKind={props.driverKind}
              displayName={props.displayName}
              accentColor={props.accentColor}
              acpRegistryAgentId={props.acpRegistryAgentId}
              acpRegistryIconUrl={props.acpRegistryIconUrl}
              showBadge={props.showBadge ?? false}
              size="compact"
              indicatorBackground="var(--sidebar-control-surface)"
            />
          </span>
        ) : (
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-md bg-sidebar-control-surface/80 text-3xs font-semibold text-sidebar-foreground/80"
          >
            {props.displayName.trim().slice(0, 2).toUpperCase()}
          </span>
        )}
        <span className="min-w-10 flex-1 truncate text-xs font-semibold text-sidebar-foreground">
          {props.displayName}
        </span>
        {props.environmentLabel ? (
          <span className="hidden min-w-0 max-w-14 shrink truncate text-2xs font-normal text-sidebar-muted-foreground @min-[12.5rem]/provider-header:inline">
            {props.environmentLabel}
          </span>
        ) : null}
        <span
          aria-label={String(props.count)}
          className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-sidebar-control-surface px-1.5 text-2xs font-medium tabular-nums text-sidebar-muted-foreground"
        >
          {countLabel}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-sidebar-muted-foreground transition-transform",
            props.collapsed && "-rotate-90",
          )}
        />
      </button>
    </li>
  );
});
