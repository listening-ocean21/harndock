/**
 * Where the permissions chip shows, whether trailing blocks overflow, and which control answers
 * the composer.mode shortcut. The model picker's footer always holds Permissions; when
 * alwaysShowPermissions is enabled, the chip stays visible whenever the new-thread strip is not
 * already displaying permissions. The rule: composer.mode always has one target.
 */
export function resolveComposerControlsOwnership(input: {
  /** Permissions hide while the mode is the default (unless alwaysShowPermissions), or while the new-thread strip names it. */
  readonly matchesDefault: boolean;
  readonly collapsed: boolean;
  /** How many trailing blocks the width measurement moved into the overflow menu. */
  readonly measuredHiddenBlockCount: number;
  /** Keep the permissions chip visible even when the mode matches the user's default. */
  readonly alwaysShowPermissions?: boolean;
  /** Whether an independent agent switcher block is rendered in the resting blocks list. */
  readonly showAgentBlock?: boolean;
}) {
  const hidePermissions = input.alwaysShowPermissions ? false : input.matchesDefault;
  const accessDisplay = hidePermissions
    ? ("hidden" as const)
    : input.collapsed
      ? ("icon" as const)
      : ("label" as const);
  const showModeBlock = accessDisplay !== "hidden";
  const showAgentBlock = input.showAgentBlock === true;
  const orderedBlockIds: Array<"mode" | "agent"> = [];
  if (showModeBlock) orderedBlockIds.push("mode");
  if (showAgentBlock) orderedBlockIds.push("agent");
  const hiddenCount = Math.min(input.measuredHiddenBlockCount, orderedBlockIds.length);
  const hiddenBlockIds = orderedBlockIds.slice(orderedBlockIds.length - hiddenCount);
  const modeHidden = showModeBlock && hiddenBlockIds.includes("mode");
  const agentHidden = showAgentBlock && hiddenBlockIds.includes("agent");
  const overflowShowsPermissions = modeHidden;
  return {
    accessDisplay,
    showModeBlock,
    showAgentBlock,
    agentHidden,
    hiddenBlockCount: hiddenBlockIds.length,
    hiddenBlockIds,
    overflowShowsPermissions,
    /** Without a visible chip or an overflow menu holding it, the model picker answers composer.mode. */
    pickerOwnsModeShortcut: !overflowShowsPermissions && (accessDisplay === "hidden" || modeHidden),
  };
}
