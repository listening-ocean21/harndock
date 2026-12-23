import { ChevronDownIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { cn } from "~/lib/utils";

export const SidebarShelfHeader = memo(function SidebarShelfHeader(props: {
  readonly shelf: "settled" | "archived";
  readonly title: ReactNode;
  readonly count: number;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
}) {
  const countLabel = props.count > 999 ? "999+" : String(props.count);
  return (
    <li className="mt-3 list-none first:mt-0">
      <button
        type="button"
        data-testid={`sidebar-${props.shelf}-section`}
        data-sidebar-row={`section:${props.shelf}`}
        aria-expanded={!props.collapsed}
        onClick={props.onToggle}
        className={cn(
          "flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm font-semibold text-sidebar-foreground/80 outline-none transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        )}
      >
        <span className="min-w-0 flex-1 truncate">{props.title}</span>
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
