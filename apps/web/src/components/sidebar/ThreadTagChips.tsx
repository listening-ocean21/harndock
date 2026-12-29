import { threadTagLabel, threadTagTone } from "@t3tools/client-runtime/state/thread-categories";
import { useGT } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { TAG_CHIP_CLASS } from "./threadCategoryStyles";

const MAX_INLINE_TAGS = 3;

export const ThreadTagChips = memo(function ThreadTagChips(props: {
  readonly tags: readonly string[] | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const tags = props.tags;
  if (!tags || tags.length === 0) return null;

  const visible = tags.slice(0, MAX_INLINE_TAGS);
  const overflow = tags.slice(MAX_INLINE_TAGS);
  const visibleLabels = visible.map(threadTagLabel).join(", ");
  const containerAriaLabel =
    overflow.length > 0
      ? gt`Tags: ${{ tags: visibleLabels }} and ${{ count: overflow.length }} more`
      : gt`Tags: ${{ tags: visibleLabels }}`;

  return (
    <div
      data-testid="thread-tag-chips"
      aria-label={containerAriaLabel}
      className={cn("flex min-w-0 flex-wrap items-center gap-1", props.className)}
    >
      {visible.map((tag) => {
        const tone = threadTagTone(tag);
        const label = threadTagLabel(tag);
        return (
          <span
            key={tag}
            className={cn(
              "inline-flex max-w-28 items-center truncate rounded-full border px-1.5 py-px text-3xs leading-tight font-medium",
              TAG_CHIP_CLASS[tone],
            )}
          >
            <span className="truncate">{label}</span>
          </span>
        );
      })}
      {overflow.length > 0 ? (
        <Popover>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={gt`Show ${{ count: overflow.length }} more tags`}
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                className="inline-flex cursor-pointer items-center rounded-full border border-border/80 bg-muted/60 px-1.5 py-px text-3xs leading-tight font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            +{overflow.length}
          </PopoverTrigger>
          <PopoverPopup
            align="start"
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="flex max-w-56 flex-wrap gap-1">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className={cn(
                    "inline-flex max-w-48 items-center truncate rounded-full border px-2 py-0.5 text-2xs font-medium",
                    TAG_CHIP_CLASS[threadTagTone(tag)],
                  )}
                >
                  <span className="truncate">{threadTagLabel(tag)}</span>
                </span>
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
});
