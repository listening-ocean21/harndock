import type {
  CategoryFacet,
  CategoryFacetsSnapshot,
  CategoryFilterScope,
} from "@t3tools/client-runtime/state/thread-categories";
import type { ThreadCategoryColor } from "@t3tools/contracts/threadTags";
import { T, useGT } from "gt-react";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { CATEGORY_DOT_CLASS, THREAD_CATEGORY_COLORS } from "./threadCategoryStyles";

const MAX_INLINE_CATEGORY_PILLS = 19;

export const SidebarCategoryFilter = memo(function SidebarCategoryFilter(props: {
  readonly snapshot: CategoryFacetsSnapshot;
  readonly selectedScope: CategoryFilterScope;
  readonly onSelectScope: (scope: CategoryFilterScope) => void;
  readonly canCreateCategory: boolean;
  readonly onCreateCategory?: (input: {
    readonly name: string;
    readonly color: ThreadCategoryColor;
  }) => Promise<boolean>;
}) {
  const gt = useGT();
  const { snapshot, selectedScope, onSelectScope, canCreateCategory, onCreateCategory } = props;
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreQuery, setMoreQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<ThreadCategoryColor>("blue");
  const [saving, setSaving] = useState(false);

  const visibleFacets =
    snapshot.facets.length > 20
      ? snapshot.facets.slice(0, MAX_INLINE_CATEGORY_PILLS)
      : snapshot.facets;
  const hasOverflow = snapshot.facets.length > 20;
  const filteredOverflowFacets: readonly CategoryFacet[] = moreQuery.trim()
    ? snapshot.facets.filter((facet) =>
        facet.displayName.toLowerCase().includes(moreQuery.trim().toLowerCase()),
      )
    : snapshot.facets;

  const handleAddSubmit = async () => {
    const trimmed = newName.trim();
    if (!trimmed || !onCreateCategory || saving) return;
    setSaving(true);
    try {
      const ok = await onCreateCategory({ name: trimmed, color: newColor });
      if (ok) {
        setNewName("");
        setAddOpen(false);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="sidebar-category-filter"
      role="tablist"
      aria-label={gt`Category filter`}
      className="mx-2 mb-1.5 flex flex-wrap items-center gap-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={selectedScope === "all"}
        data-category-scope="all"
        onClick={() => onSelectScope("all")}
        className={cn(
          "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selectedScope === "all"
            ? "border-sidebar-border bg-sidebar-row-active text-sidebar-foreground shadow-xs"
            : "border-sidebar-border/70 bg-sidebar-control-surface/60 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <span>{gt`All`}</span>
        <span
          className={cn(
            "tabular-nums text-3xs",
            selectedScope === "all"
              ? "text-sidebar-foreground/75"
              : "text-sidebar-muted-foreground/80",
          )}
        >
          {snapshot.allCount}
        </span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={selectedScope === "none"}
        data-category-scope="none"
        onClick={() => onSelectScope("none")}
        className={cn(
          "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-2xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selectedScope === "none"
            ? "border-sidebar-border bg-sidebar-row-active text-sidebar-foreground shadow-xs"
            : "border-sidebar-border/70 bg-sidebar-control-surface/60 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <span>{gt`Uncategorized`}</span>
        <span
          className={cn(
            "tabular-nums text-3xs",
            selectedScope === "none"
              ? "text-sidebar-foreground/75"
              : "text-sidebar-muted-foreground/80",
          )}
        >
          {snapshot.uncategorizedCount}
        </span>
      </button>

      {visibleFacets.map((facet) => {
        const selected = selectedScope === facet.scopeKey;
        return (
          <button
            key={facet.scopeKey}
            type="button"
            role="tab"
            aria-selected={selected}
            data-category-scope={facet.scopeKey}
            onClick={() => onSelectScope(facet.scopeKey)}
            className={cn(
              "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 text-2xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              selected
                ? "border-sidebar-border bg-sidebar-row-active text-sidebar-foreground shadow-xs"
                : "border-sidebar-border/70 bg-sidebar-control-surface/60 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                CATEGORY_DOT_CLASS[facet.category.color],
              )}
            />
            <span className="max-w-28 truncate">{facet.displayName}</span>
            <span
              className={cn(
                "tabular-nums text-3xs",
                selected ? "text-sidebar-foreground/75" : "text-sidebar-muted-foreground/80",
              )}
            >
              {facet.count}
            </span>
          </button>
        );
      })}

      {hasOverflow ? (
        <Popover open={moreOpen} onOpenChange={setMoreOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={gt`More categories`}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-sidebar-border/70 bg-sidebar-control-surface/60 px-2 text-2xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <MoreHorizontalIcon className="size-3" aria-hidden />
            <span>{gt`More`}</span>
          </PopoverTrigger>
          <PopoverPopup align="start" width="sm" padding="compact">
            <div className="flex flex-col gap-2">
              <Input
                size="sm"
                value={moreQuery}
                onChange={(event) => setMoreQuery(event.target.value)}
                placeholder={gt`Filter categories…`}
              />
              <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                {filteredOverflowFacets.map((facet) => {
                  const selected = selectedScope === facet.scopeKey;
                  return (
                    <button
                      key={facet.scopeKey}
                      type="button"
                      onClick={() => {
                        onSelectScope(facet.scopeKey);
                        setMoreOpen(false);
                      }}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-xs",
                        selected
                          ? "bg-accent text-accent-foreground font-medium"
                          : "text-foreground hover:bg-muted",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            CATEGORY_DOT_CLASS[facet.category.color],
                          )}
                        />
                        <span className="truncate">{facet.displayName}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {facet.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}

      {canCreateCategory && onCreateCategory ? (
        <Popover open={addOpen} onOpenChange={setAddOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={gt`New category`}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-dashed border-sidebar-border text-sidebar-muted-foreground hover:border-sidebar-foreground/40 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <PlusIcon className="size-3.5" aria-hidden />
          </PopoverTrigger>
          <PopoverPopup align="end" width="sm" padding="compact">
            <form
              className="flex flex-col gap-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                void handleAddSubmit();
              }}
            >
              <div className="text-xs font-medium text-foreground">
                <T>New category</T>
              </div>
              <Input
                size="sm"
                value={newName}
                maxLength={40}
                onChange={(event) => setNewName(event.target.value)}
                placeholder={gt`Category name`}
              />
              <div className="flex items-center gap-1.5">
                {THREAD_CATEGORY_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={color}
                    aria-pressed={newColor === color}
                    onClick={() => setNewColor(color)}
                    className={cn(
                      "size-4 cursor-pointer rounded-full",
                      CATEGORY_DOT_CLASS[color],
                      newColor === color && "ring-2 ring-ring ring-offset-2 ring-offset-popover",
                    )}
                  />
                ))}
              </div>
              <div className="flex justify-end gap-1.5">
                <Button type="button" size="xs" variant="ghost" onClick={() => setAddOpen(false)}>
                  <T>Cancel</T>
                </Button>
                <Button type="submit" size="xs" disabled={!newName.trim() || saving}>
                  <T>Create</T>
                </Button>
              </div>
            </form>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
});
