import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { formatDuration, formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import { buildSidebarQuotaItems, type SidebarQuotaItem } from "./sidebarQuotaSummary";

const MAX_MICRO_RINGS = 5;
const MICRO_RING_RADIUS = 5.2;
const MICRO_RING_CIRCUMFERENCE = 2 * Math.PI * MICRO_RING_RADIUS;
const CARD_RING_RADIUS = 13.5;
const CARD_RING_CIRCUMFERENCE = 2 * Math.PI * CARD_RING_RADIUS;
const HOVER_CLOSE_DELAY_MS = 180;

function MicroRing({ item }: { readonly item: SidebarQuotaItem }) {
  const offset = MICRO_RING_CIRCUMFERENCE * (1 - item.ringPercent / 100);
  return (
    <svg aria-hidden="true" className="size-3.5 shrink-0 -rotate-90" viewBox="0 0 14 14">
      <circle
        cx="7"
        cy="7"
        r={MICRO_RING_RADIUS}
        fill="none"
        className="stroke-foreground/15"
        strokeWidth="2"
      />
      <circle
        cx="7"
        cy="7"
        r={MICRO_RING_RADIUS}
        fill="none"
        stroke={item.color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={MICRO_RING_CIRCUMFERENCE}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

function CardRingCell({
  item,
  resetLabel,
  highlighted,
  onHover,
  onClick,
}: {
  readonly item: SidebarQuotaItem;
  readonly resetLabel: string | null;
  readonly highlighted: boolean;
  readonly onHover: () => void;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const offset = CARD_RING_CIRCUMFERENCE * (1 - item.ringPercent / 100);
  const valueText = item.primary
    ? `${item.primary.displayedPercent}%`
    : item.balance?.formattedTotal
      ? item.balance.formattedTotal
      : item.weekly
        ? `${item.weekly.displayedPercent}%`
        : "-";

  return (
    <button
      type="button"
      onMouseEnter={onHover}
      onFocus={onHover}
      onClick={onClick}
      aria-label={gt`${{ provider: item.displayName }}: ${{ value: valueText }}`}
      className={cn(
        "flex min-w-0 flex-col items-center gap-1 rounded-lg px-1 py-1.5 text-center transition-colors hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:outline-none",
        highlighted && "bg-muted/70",
      )}
    >
      <span className="relative grid size-9 place-items-center">
        <svg aria-hidden="true" className="size-9 -rotate-90" viewBox="0 0 34 34">
          <circle
            cx="17"
            cy="17"
            r={CARD_RING_RADIUS}
            fill="none"
            className="stroke-foreground/12"
            strokeWidth="2.8"
          />
          <circle
            cx="17"
            cy="17"
            r={CARD_RING_RADIUS}
            fill="none"
            stroke={item.color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeDasharray={CARD_RING_CIRCUMFERENCE}
            strokeDashoffset={offset}
          />
        </svg>
        <span className="pointer-events-none absolute inset-0 grid place-items-center">
          <ProviderInstanceIcon
            driverKind={item.driver}
            displayName={item.displayName}
            accentColor={item.accentColor}
            acpRegistryAgentId={item.acpRegistryAgentId}
            showBadge={item.showBadge}
            badgeText={item.badgeText}
            badgePlacement="corner"
            indicatorBackground="var(--popover)"
            size="compact"
            className="size-3.5"
            iconClassName="size-3.5"
          />
        </span>
      </span>
      <span className="max-w-full truncate text-2xs font-semibold leading-tight text-foreground tabular-nums">
        {valueText}
      </span>
      <span className="max-w-full truncate text-3xs leading-tight text-foreground/80">
        {item.shortLabel}
      </span>
      <span className="min-h-3 max-w-full truncate text-3xs leading-none text-muted-foreground tabular-nums">
        {resetLabel ?? ""}
      </span>
    </button>
  );
}

export const SidebarQuotaWidget = memo(function SidebarQuotaWidget() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const gt = useGT();
  const m = useMessages();

  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the hover close timer on unmount
  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    },
    [],
  );

  const items = buildSidebarQuotaItems(presentations, now, showUsed);

  if (items.length === 0) return null;

  const visibleMicroItems = items.slice(0, MAX_MICRO_RINGS);
  const hiddenMicroCount = Math.max(0, items.length - visibleMicroItems.length);
  const weeklyRows = items.filter((item) => item.weekly !== null || item.balance !== null);
  const hoveredItem = items.find((item) => item.id === hoveredId) ?? null;

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openPopover = (nextPinned: boolean) => {
    clearCloseTimer();
    setNow(Date.now());
    setOpen(true);
    if (nextPinned) setPinned(true);
  };

  const scheduleHoverClose = () => {
    clearCloseTimer();
    if (pinned) return;
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const openUsagePage = () => {
    clearCloseTimer();
    setPinned(false);
    setOpen(false);
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/usage" });
  };

  const formatPrimaryResetSummary = (item: SidebarQuotaItem): string | null => {
    const target = item.primary ?? item.weekly;
    if (!target) return null;
    const resetsIn = formatResetsIn(target.window, now, m);
    const resetsAt =
      target.resetAt !== null
        ? formatUpcomingTimestamp(
            new Date(target.resetAt).toISOString(),
            timestampFormat,
            now,
            undefined,
            m,
          )
        : null;
    if (resetsAt && resetsIn) return `${item.displayName}: ${resetsAt} · ${resetsIn}`;
    if (resetsIn) return `${item.displayName}: ${resetsIn}`;
    if (resetsAt) return `${item.displayName}: ${resetsAt}`;
    return null;
  };

  const hoveredPrimaryReset = (() => {
    if (!hoveredItem) return null;
    const resetSummary = formatPrimaryResetSummary(hoveredItem);
    if (resetSummary) return resetSummary;
    if (hoveredItem.balance?.formattedTotal) {
      return gt`${{ provider: hoveredItem.displayName }}: API balance ${{ amount: hoveredItem.balance.formattedTotal }}`;
    }
    return null;
  })();

  const gridColumns =
    items.length === 1
      ? "grid-cols-1"
      : items.length === 2
        ? "grid-cols-2"
        : items.length === 3 || items.length === 5 || items.length === 6
          ? "grid-cols-3"
          : "grid-cols-4";

  return (
    <SidebarMenuItem
      data-sidebar-quota=""
      className="ms-auto shrink-0 [-webkit-app-region:no-drag]"
    >
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          clearCloseTimer();
          setOpen(nextOpen);
          if (nextOpen) {
            setNow(Date.now());
          } else {
            setPinned(false);
            setHoveredId(null);
          }
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              data-sidebar-quota-trigger="true"
              aria-label={gt`Usage limits`}
              onMouseEnter={() => {
                if (!isMobile) openPopover(false);
              }}
              onMouseLeave={scheduleHoverClose}
              onClick={(event) => {
                event.preventDefault();
                clearCloseTimer();
                if (open && pinned) {
                  setPinned(false);
                  setOpen(false);
                } else {
                  openPopover(true);
                }
              }}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-full border border-border/70 bg-card/80 px-1.5 text-muted-foreground transition-colors hover:border-border hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                open && "border-ring/50 bg-muted/80 text-foreground",
              )}
            />
          }
        >
          {visibleMicroItems.map((item) => (
            <MicroRing key={item.id} item={item} />
          ))}
          {hiddenMicroCount > 0 ? (
            <span className="text-3xs font-medium leading-none tabular-nums">
              +{hiddenMicroCount}
            </span>
          ) : null}
        </PopoverTrigger>

        <PopoverPopup
          side="top"
          align="start"
          sideOffset={8}
          padding="none"
          className="w-[19.5rem] max-w-[calc(100vw-2rem)] [-webkit-app-region:no-drag]"
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleHoverClose}
        >
          <div data-sidebar-quota-popover="true" className="flex flex-col p-3 text-xs">
            {/* Header */}
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-success" />
                <T>Usage limits</T>
              </span>
              <button
                type="button"
                onClick={openUsagePage}
                className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <T>All usage</T>
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </button>
            </div>

            {/* Top 5h / primary circular gauges */}
            <div className={cn("grid gap-1", gridColumns)}>
              {items.map((item) => {
                const target = item.primary ?? item.weekly;
                const resetLabel =
                  target?.resetAt !== null && target?.resetAt !== undefined
                    ? formatDuration(target.resetAt - now, m)
                    : null;
                return (
                  <CardRingCell
                    key={item.id}
                    item={item}
                    resetLabel={resetLabel}
                    highlighted={hoveredId === item.id}
                    onHover={() => setHoveredId(item.id)}
                    onClick={openUsagePage}
                  />
                );
              })}
            </div>

            {/* Bottom Weekly (7d) bars & balances */}
            {weeklyRows.length > 0 ? (
              <div className="mt-2.5 flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
                <div className="flex items-center justify-between text-2xs font-medium text-muted-foreground">
                  <span>
                    <T>Weekly limits</T>
                  </span>
                  <span>
                    {showUsed ? (
                      <T context="weekly usage column header">Used / Resets</T>
                    ) : (
                      <T context="weekly usage column header">Left / Resets</T>
                    )}
                  </span>
                </div>
                <div className="flex flex-col gap-1">
                  {weeklyRows.map((item) => {
                    const weekly = item.weekly;
                    const resetText =
                      weekly?.resetAt != null
                        ? formatUpcomingTimestamp(
                            new Date(weekly.resetAt).toISOString(),
                            timestampFormat,
                            now,
                            undefined,
                            m,
                          )
                        : weekly?.window
                          ? formatResetsIn(weekly.window, now, m)
                          : null;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setHoveredId(item.id)}
                        onFocus={() => setHoveredId(item.id)}
                        onClick={openUsagePage}
                        className={cn(
                          "grid w-full grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:outline-none",
                          hoveredId === item.id && "bg-muted/70",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ProviderInstanceIcon
                            driverKind={item.driver}
                            displayName={item.displayName}
                            accentColor={item.accentColor}
                            acpRegistryAgentId={item.acpRegistryAgentId}
                            indicatorBackground="var(--popover)"
                            size="compact"
                            className="size-3.5"
                            iconClassName="size-3.5"
                          />
                          <span className="truncate text-2xs font-medium text-foreground">
                            {item.shortLabel}
                          </span>
                        </span>

                        {weekly ? (
                          <>
                            <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                              <span
                                className="block h-full rounded-full"
                                style={{
                                  width: `${Math.max(0, Math.min(100, weekly.displayedPercent))}%`,
                                  backgroundColor: item.color,
                                }}
                              />
                            </span>
                            <span className="flex flex-col items-end leading-tight tabular-nums">
                              <span className="text-2xs font-semibold text-foreground">
                                {weekly.displayedPercent}%
                              </span>
                              {resetText ? (
                                <span className="text-3xs text-muted-foreground">{resetText}</span>
                              ) : null}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="truncate text-2xs text-muted-foreground">
                              <T>API balance</T>
                            </span>
                            <span className="text-2xs font-semibold text-foreground tabular-nums">
                              {item.balance?.formattedTotal ?? "-"}
                            </span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Footer reset hint */}
            <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
              <span className="min-w-0 truncate tabular-nums">
                {hoveredPrimaryReset ?? gt`Hover a provider for reset time`}
              </span>
              <button
                type="button"
                onClick={openUsagePage}
                className="shrink-0 font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <T>Details</T>
              </button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
});
