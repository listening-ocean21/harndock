import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MAX_THREAD_CATEGORIES,
  MAX_THREAD_TAG_PRESETS,
  type ThreadCategory,
  type ThreadCategoryColor,
} from "@t3tools/contracts/threadTags";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { threadTagLabel, threadTagTone } from "@t3tools/client-runtime/state/thread-categories";
import { T, useGT, useMessages, msg } from "gt-react";
import { PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import {
  CATEGORY_DOT_CLASS,
  TAG_CHIP_CLASS,
  THREAD_CATEGORY_COLORS,
} from "../sidebar/threadCategoryStyles";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function ThreadCategoriesSettings() {
  const { target } = useSettingsScope();
  if (!target) return null;
  return <ThreadCategoriesSettingsContent targetEnvironmentId={target.environmentId} />;
}

function ThreadCategoriesSettingsContent({
  targetEnvironmentId,
}: {
  readonly targetEnvironmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const supported = useAtomValue(
    serverEnvironment.threadCategoriesSupportedAtom(targetEnvironmentId),
  );
  const categories = useAtomValue(serverEnvironment.threadCategoriesAtom(targetEnvironmentId));
  const tagPresets = useAtomValue(serverEnvironment.threadTagPresetsAtom(targetEnvironmentId));
  const canWriteSettings = useEnvironmentScope(targetEnvironmentId, AuthSettingsWriteScope);

  const [newCatName, setNewCatName] = useState("");
  const [newCatColor, setNewCatColor] = useState<ThreadCategoryColor>("blue");
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState("");
  const [newTagText, setNewTagText] = useState("");
  const [busy, setBusy] = useState(false);

  if (!supported) return null;

  const showError = (title: string, error: unknown) => {
    toastManager.add({
      type: "error",
      title,
      description: error instanceof Error ? error.message : String(error),
    });
  };

  const handleAddCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadCategories, {
        environmentId: targetEnvironmentId,
        input: { type: "add", name: trimmed, color: newCatColor },
      });
      if (res._tag === "Failure") {
        showError(m(msg("Failed to add category")), squashAtomCommandFailure(res));
        return;
      }
      if (res.value.result === "conflict") {
        toastManager.add({
          type: "error",
          title: m(msg("Category already exists")),
        });
        return;
      }
      setNewCatName("");
    } finally {
      setBusy(false);
    }
  };

  const handleRenameCategory = async (category: ThreadCategory) => {
    const trimmed = editingCatName.trim();
    if (!trimmed || busy) {
      setEditingCatId(null);
      return;
    }
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadCategories, {
        environmentId: targetEnvironmentId,
        input: { type: "update", id: category.id, name: trimmed },
      });
      if (res._tag === "Failure") {
        showError(m(msg("Failed to rename category")), squashAtomCommandFailure(res));
        return;
      }
      if (res.value.result === "conflict") {
        toastManager.add({ type: "error", title: m(msg("Category already exists")) });
        return;
      }
      setEditingCatId(null);
    } finally {
      setBusy(false);
    }
  };

  const handleCycleColor = async (category: ThreadCategory) => {
    if (busy) return;
    const index = THREAD_CATEGORY_COLORS.indexOf(category.color);
    const nextColor = THREAD_CATEGORY_COLORS[(index + 1) % THREAD_CATEGORY_COLORS.length]!;
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadCategories, {
        environmentId: targetEnvironmentId,
        input: { type: "update", id: category.id, color: nextColor },
      });
      if (res._tag === "Failure") {
        showError(m(msg("Failed to update category")), squashAtomCommandFailure(res));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveCategory = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadCategories, {
        environmentId: targetEnvironmentId,
        input: { type: "remove", id },
      });
      if (res._tag === "Failure") {
        showError(m(msg("Failed to delete category")), squashAtomCommandFailure(res));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAddTagPreset = async () => {
    const trimmed = newTagText.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadTagPresets, {
        environmentId: targetEnvironmentId,
        input: { type: "add", tag: trimmed },
      });
      if (res._tag === "Failure") {
        showError(m(msg("Failed to add tag preset")), squashAtomCommandFailure(res));
        return;
      }
      setNewTagText("");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveTagPreset = async (tag: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadTagPresets, {
        environmentId: targetEnvironmentId,
        input: { type: "remove", tag },
      });
      if (res._tag === "Failure") {
        showError(m(msg("Failed to remove tag preset")), squashAtomCommandFailure(res));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["threadAutoClassifyEnabled"]}
        {...setting("thread-auto-classify")}
        description={
          <T>
            Auto-assign category and tags on new threads. Sends title, first message (≤2,000 chars),
            and options to your text generation model or fallback.
          </T>
        }
        control={
          <Switch
            checked={settings.threadAutoClassifyEnabled}
            disabled={!canWriteSettings}
            onCheckedChange={(checked) => updateSettings({ threadAutoClassifyEnabled: checked })}
            aria-label={gt`AI auto-classify threads`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["threadCategories"]}
        {...setting("thread-categories")}
        description={
          <T>
            Manage environment-wide thread categories (up to 50). Renaming or deleting takes effect
            immediately; threads in a deleted category appear under Uncategorized.
          </T>
        }
        control={
          <div className="flex w-full max-w-md flex-col gap-2">
            <div className="flex flex-col gap-1">
              {categories.map((category) => (
                <div
                  key={category.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/60 px-2.5 py-1.5 text-xs"
                >
                  {editingCatId === category.id ? (
                    <form
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void handleRenameCategory(category);
                      }}
                    >
                      <Input
                        size="sm"
                        autoFocus
                        value={editingCatName}
                        maxLength={40}
                        onChange={(event) => setEditingCatName(event.target.value)}
                      />
                      <Button type="submit" size="xs" disabled={!editingCatName.trim() || busy}>
                        <T>Save</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => setEditingCatId(null)}
                      >
                        <T>Cancel</T>
                      </Button>
                    </form>
                  ) : (
                    <>
                      <span className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          disabled={!canWriteSettings || busy}
                          onClick={() => void handleCycleColor(category)}
                          aria-label={gt`Change color for ${{ name: category.name }}`}
                          className={cn(
                            "size-3 shrink-0 cursor-pointer rounded-full transition-transform hover:scale-110 disabled:cursor-default",
                            CATEGORY_DOT_CLASS[category.color],
                          )}
                        />
                        <span className="truncate font-medium">{category.name}</span>
                      </span>
                      {canWriteSettings ? (
                        <span className="flex shrink-0 items-center gap-0.5">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Rename ${{ name: category.name }}`}
                            onClick={() => {
                              setEditingCatId(category.id);
                              setEditingCatName(category.name);
                            }}
                          >
                            <PencilIcon className="size-3" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Delete ${{ name: category.name }}`}
                            onClick={() => void handleRemoveCategory(category.id)}
                          >
                            <Trash2Icon className="size-3 text-destructive" />
                          </Button>
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
              ))}
            </div>
            {canWriteSettings && categories.length < MAX_THREAD_CATEGORIES ? (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleAddCategory();
                }}
              >
                <Input
                  size="sm"
                  value={newCatName}
                  maxLength={40}
                  onChange={(event) => setNewCatName(event.target.value)}
                  placeholder={gt`New category name…`}
                />
                <button
                  type="button"
                  aria-label={gt`Select category color`}
                  onClick={() => {
                    const idx = THREAD_CATEGORY_COLORS.indexOf(newCatColor);
                    setNewCatColor(
                      THREAD_CATEGORY_COLORS[(idx + 1) % THREAD_CATEGORY_COLORS.length]!,
                    );
                  }}
                  className={cn(
                    "size-5 shrink-0 cursor-pointer rounded-full border border-border",
                    CATEGORY_DOT_CLASS[newCatColor],
                  )}
                />
                <Button type="submit" size="sm" disabled={!newCatName.trim() || busy}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>Add</T>
                </Button>
              </form>
            ) : null}
          </div>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["threadTagPresets"]}
        {...setting("thread-tag-presets")}
        description={
          <T>
            Suggested tags shown in thread menus and used as candidates for AI auto-classification
            (up to 20). Removing a preset keeps existing tags on threads.
          </T>
        }
        control={
          <div className="flex w-full max-w-md flex-col gap-2">
            <div className="flex flex-wrap gap-1.5">
              {tagPresets.map((tag) => (
                <span
                  key={tag}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
                    TAG_CHIP_CLASS[threadTagTone(tag)],
                  )}
                >
                  <span>{threadTagLabel(tag)}</span>
                  {canWriteSettings ? (
                    <button
                      type="button"
                      aria-label={gt`Remove preset ${{ tag }}`}
                      disabled={busy}
                      onClick={() => void handleRemoveTagPreset(tag)}
                      className="cursor-pointer opacity-70 hover:opacity-100"
                    >
                      <XIcon className="size-3" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
            {canWriteSettings && tagPresets.length < MAX_THREAD_TAG_PRESETS ? (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleAddTagPreset();
                }}
              >
                <Input
                  size="sm"
                  value={newTagText}
                  maxLength={64}
                  onChange={(event) => setNewTagText(event.target.value)}
                  placeholder={gt`New tag preset…`}
                />
                <Button type="submit" size="sm" disabled={!newTagText.trim() || busy}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>Add</T>
                </Button>
              </form>
            ) : null}
          </div>
        }
      />
    </>
  );
}
