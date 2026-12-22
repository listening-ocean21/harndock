import type { ProviderDriverKind } from "@t3tools/contracts";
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
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const rowId = sidebarProviderGroupRowId(props.providerKey);
  const accentColor = normalizeProviderAccentColor(props.accentColor);
  const countLabel = props.count > 999 ? "999+" : String(props.count);
  return (
    <li
      data-testid="sidebar-provider-group"
      data-provider-group={props.providerKey}
      className="relative mt-3 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!props.collapsed}
        onClick={props.onToggle}
        style={
          accentColor ? ({ "--sidebar-provider-accent": accentColor } as CSSProperties) : undefined
        }
        className="@container/provider-header group/provider-header relative flex min-h-11 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-xl border border-sidebar-border bg-sidebar-row-hover px-2.5 py-1.5 text-left shadow-sm outline-none transition-colors hover:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:border-[CanvasText]"
      >
        {accentColor ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-2 start-0 w-[3px] rounded-e-full bg-(--sidebar-provider-accent)"
          />
        ) : null}
        {props.driverKind ? (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-sidebar-foreground/10 bg-sidebar-control-surface shadow-xs">
            <ProviderInstanceIcon
              driverKind={props.driverKind}
              displayName={props.displayName}
              accentColor={props.accentColor}
              acpRegistryAgentId={props.acpRegistryAgentId}
              acpRegistryIconUrl={props.acpRegistryIconUrl}
              showBadge={props.showBadge ?? false}
              size="default"
              indicatorBackground="var(--sidebar-control-surface)"
            />
          </span>
        ) : (
          <span
            aria-hidden
            className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-sidebar-foreground/10 bg-sidebar-control-surface text-[11px] font-semibold text-sidebar-foreground/80 shadow-xs"
          >
            {props.displayName.trim().slice(0, 2).toUpperCase()}
          </span>
        )}
        <span className="min-w-10 flex-1 truncate text-[13px] font-semibold tracking-[0.01em] text-sidebar-foreground">
          {props.displayName}
        </span>
        {props.environmentLabel ? (
          <span className="hidden min-w-0 max-w-14 shrink truncate text-[11px] font-normal text-sidebar-muted-foreground @min-[12.5rem]/provider-header:inline">
            {props.environmentLabel}
          </span>
        ) : null}
        <span
          aria-label={String(props.count)}
          className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-sidebar-control-surface px-1.5 text-[11px] font-medium tabular-nums text-sidebar-muted-foreground"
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
