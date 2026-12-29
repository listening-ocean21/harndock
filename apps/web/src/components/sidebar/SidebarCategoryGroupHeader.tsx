import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadCategory, ThreadCategoryColor } from "@t3tools/contracts/threadTags";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, MoreHorizontalIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { CATEGORY_DOT_CLASS, THREAD_CATEGORY_COLORS } from "./threadCategoryStyles";

export const SidebarCategoryGroupHeader = memo(function SidebarCategoryGroupHeader(props: {
  readonly rowId: string;
  readonly label: string;
  readonly color?: ThreadCategoryColor;
  readonly count: number;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly environmentId?: EnvironmentId;
  readonly category?: ThreadCategory;
  readonly onUpdateCategory?: (input: {
    readonly id: string;
    readonly name: string;
    readonly color: ThreadCategoryColor;
  }) => Promise<boolean>;
  readonly onDeleteCategory?: (id: string) => Promise<void>;
}) {
  const gt = useGT();
  const canManage = useEnvironmentScope(props.environmentId ?? null, AuthSettingsWriteScope);
  const [editOpen, setEditOpen] = useState(false);
  const [draftName, setDraftName] = useState(props.category?.name ?? props.label);
  const [draftColor, setDraftColor] = useState<ThreadCategoryColor>(
    props.category?.color ?? "blue",
  );
  const [saving, setSaving] = useState(false);

  const openEditor = () => {
    if (!props.category) return;
    setDraftName(props.category.name);
    setDraftColor(props.category.color);
    setEditOpen(true);
  };

  const handleSave = async () => {
    if (!props.category || !props.onUpdateCategory || saving) return;
    const trimmed = draftName.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const ok = await props.onUpdateCategory({
        id: props.category.id,
        name: trimmed,
        color: draftColor,
      });
      if (ok) setEditOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="list-none px-2 pt-1.5 pb-0.5">
      <div className="group/cat-header flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
        <button
          type="button"
          data-sidebar-row={props.rowId}
          onClick={props.onToggle}
          aria-expanded={!props.collapsed}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !props.collapsed && "rotate-90")}
          />
          {props.color ? (
            <span
              aria-hidden
              className={cn("size-2 shrink-0 rounded-full", CATEGORY_DOT_CLASS[props.color])}
            />
          ) : null}
          <span className="truncate">{props.label}</span>
          <span className="shrink-0 tabular-nums text-2xs opacity-70">{props.count}</span>
        </button>

        {props.category && canManage ? (
          <>
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Category actions for ${{ name: props.label }}`}
                    className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground opacity-0 transition-opacity hover:text-sidebar-foreground focus-visible:opacity-100 group-hover/cat-header:opacity-100"
                  />
                }
              >
                <MoreHorizontalIcon className="size-3.5" aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={openEditor}>
                  <PencilIcon className="size-3.5" aria-hidden />
                  <span>
                    <T>Edit category…</T>
                  </span>
                </MenuItem>
                {props.onDeleteCategory ? (
                  <MenuItem
                    variant="destructive"
                    onClick={() => void props.onDeleteCategory?.(props.category!.id)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    <span>
                      <T>Delete category</T>
                    </span>
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>

            <Dialog open={editOpen} onOpenChange={setEditOpen}>
              <DialogPopup className="max-w-xs">
                <DialogHeader>
                  <DialogTitle>
                    <T>Edit category</T>
                  </DialogTitle>
                </DialogHeader>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleSave();
                  }}
                >
                  <DialogPanel>
                    <div className="flex flex-col gap-3">
                      <Input
                        autoFocus
                        size="sm"
                        value={draftName}
                        maxLength={40}
                        onChange={(event) => setDraftName(event.target.value)}
                      />
                      <div className="flex items-center gap-2">
                        {THREAD_CATEGORY_COLORS.map((color) => (
                          <button
                            key={color}
                            type="button"
                            aria-label={color}
                            aria-pressed={draftColor === color}
                            onClick={() => setDraftColor(color)}
                            className={cn(
                              "size-4 cursor-pointer rounded-full",
                              CATEGORY_DOT_CLASS[color],
                              draftColor === color &&
                                "ring-2 ring-ring ring-offset-2 ring-offset-popover",
                            )}
                          />
                        ))}
                      </div>
                    </div>
                  </DialogPanel>
                  <DialogFooter>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditOpen(false)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button type="submit" size="sm" disabled={!draftName.trim() || saving}>
                      <T>Save</T>
                    </Button>
                  </DialogFooter>
                </form>
              </DialogPopup>
            </Dialog>
          </>
        ) : null}
      </div>
    </li>
  );
});
