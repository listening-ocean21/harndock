import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChevronDownIcon } from "lucide-react";
import { useGT } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";

export type SidebarDeviceScope = "local" | "all" | EnvironmentId;

export interface SidebarDeviceOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly isPrimary: boolean;
  readonly activeCount: number;
  readonly hasWorking: boolean;
}

export const SidebarDeviceSwitcher = memo(function SidebarDeviceSwitcher(props: {
  readonly devices: readonly SidebarDeviceOption[];
  readonly selectedScope: "all" | EnvironmentId;
  readonly onSelectScope: (scope: "all" | EnvironmentId) => void;
}) {
  const gt = useGT();
  const { devices, selectedScope, onSelectScope } = props;

  if (devices.length === 0) return null;

  // Single device: subtle one-line device status bar matching the demo
  if (devices.length === 1) {
    const device = devices[0]!;
    return (
      <div
        data-testid="sidebar-device-switcher"
        data-device-mode="single"
        className="mx-2 mb-1 flex items-center justify-between gap-2 px-1 py-0.5 text-xs text-sidebar-muted-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5" title={device.label}>
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              device.hasWorking
                ? "animate-pulse bg-info"
                : device.connected
                  ? "bg-success"
                  : "bg-sidebar-muted-foreground/50",
            )}
          />
          <span className="min-w-0 truncate font-medium text-sidebar-foreground/90">
            {device.label}
          </span>
          {device.isPrimary ? (
            <span className="shrink-0 text-[11px] text-sidebar-muted-foreground/80">
              ({gt`Local`})
            </span>
          ) : null}
        </span>
        <span className="shrink-0 tabular-nums text-[11px] text-sidebar-muted-foreground">
          {device.activeCount} {gt`Active`}
        </span>
      </div>
    );
  }

  const totalActive = devices.reduce((sum, device) => sum + device.activeCount, 0);
  const anyOtherWorking = devices.some(
    (device) =>
      device.hasWorking && selectedScope !== "all" && device.environmentId !== selectedScope,
  );

  // 2-3 devices: compact segmented control
  if (devices.length <= 3) {
    return (
      <div
        data-testid="sidebar-device-switcher"
        role="tablist"
        aria-label={gt`Device scope`}
        className="mx-2 mb-1.5 flex items-center gap-0.5 rounded-lg border border-sidebar-border/80 bg-sidebar-control-surface/70 p-0.5"
      >
        {devices.map((device) => {
          const selected = selectedScope === device.environmentId;
          const displayLabel = device.isPrimary ? gt`Local` : device.label;
          const showRemoteActivity = !selected && device.hasWorking;
          return (
            <button
              key={device.environmentId}
              type="button"
              role="tab"
              aria-selected={selected}
              title={device.label}
              data-device-scope={device.environmentId}
              onClick={() => onSelectScope(device.environmentId)}
              className={cn(
                "relative flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected
                  ? "bg-sidebar-row-active text-sidebar-foreground shadow-xs"
                  : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  showRemoteActivity
                    ? "animate-pulse bg-info"
                    : device.connected
                      ? "bg-success"
                      : "bg-sidebar-muted-foreground/50",
                )}
              />
              <span className="min-w-0 truncate">{displayLabel}</span>
              {device.activeCount > 0 ? (
                <span className="shrink-0 tabular-nums text-[10px] text-sidebar-muted-foreground/80">
                  {device.activeCount > 99 ? "99+" : device.activeCount}
                </span>
              ) : null}
            </button>
          );
        })}
        <button
          type="button"
          role="tab"
          aria-selected={selectedScope === "all"}
          data-device-scope="all"
          onClick={() => onSelectScope("all")}
          className={cn(
            "relative flex min-w-0 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            selectedScope === "all"
              ? "bg-sidebar-row-active text-sidebar-foreground shadow-xs"
              : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          )}
        >
          {anyOtherWorking ? (
            <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-info" />
          ) : null}
          <span>{gt`All`}</span>
          {totalActive > 0 ? (
            <span className="shrink-0 tabular-nums text-[10px] text-sidebar-muted-foreground/80">
              {totalActive > 99 ? "99+" : totalActive}
            </span>
          ) : null}
        </button>
      </div>
    );
  }

  // >= 4 devices: compact dropdown selector
  return (
    <div data-testid="sidebar-device-switcher" className="relative mx-2 mb-1.5 flex items-center">
      <select
        aria-label={gt`Device scope`}
        value={selectedScope}
        onChange={(event) => {
          const next = event.target.value;
          onSelectScope(next === "all" ? "all" : (next as EnvironmentId));
        }}
        className="w-full cursor-pointer appearance-none rounded-lg border border-sidebar-border/80 bg-sidebar-control-surface/70 py-1.5 ps-2.5 pe-7 text-xs font-medium text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {devices.map((device) => (
          <option key={device.environmentId} value={device.environmentId}>
            {device.connected ? "● " : "○ "}
            {device.label}
            {device.isPrimary ? ` (${gt`Local`})` : ""}
            {device.activeCount > 0 ? ` · ${device.activeCount}` : ""}
          </option>
        ))}
        <option value="all">
          {gt`All`} ({devices.length}) · {totalActive}
        </option>
      </select>
      <ChevronDownIcon
        aria-hidden
        className="pointer-events-none absolute end-2 size-3.5 text-sidebar-muted-foreground"
      />
    </div>
  );
});
