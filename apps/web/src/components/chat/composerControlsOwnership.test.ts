import { describe, expect, it } from "vite-plus/test";

import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

const base = {
  matchesDefault: true,
  collapsed: false,
  measuredHiddenBlockCount: 0,
};

describe("resolveComposerControlsOwnership", () => {
  it("shows a labelled chip that owns composer.mode when the mode differs", () => {
    const result = resolveComposerControlsOwnership({ ...base, matchesDefault: false });
    expect(result).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      pickerOwnsModeShortcut: false,
    });
  });

  it("keeps permissions chip visible when alwaysShowPermissions is set and handles 2-block overflow", () => {
    const visible = resolveComposerControlsOwnership({
      ...base,
      alwaysShowPermissions: true,
      showAgentBlock: true,
      measuredHiddenBlockCount: 0,
    });
    expect(visible).toMatchObject({
      accessDisplay: "label",
      showModeBlock: true,
      showAgentBlock: true,
      agentHidden: false,
      overflowShowsPermissions: false,
      pickerOwnsModeShortcut: false,
    });

    const agentOverflow = resolveComposerControlsOwnership({
      ...base,
      alwaysShowPermissions: true,
      showAgentBlock: true,
      measuredHiddenBlockCount: 1,
    });
    expect(agentOverflow).toMatchObject({
      agentHidden: true,
      overflowShowsPermissions: false,
      pickerOwnsModeShortcut: false,
    });

    const bothOverflow = resolveComposerControlsOwnership({
      ...base,
      alwaysShowPermissions: true,
      showAgentBlock: true,
      measuredHiddenBlockCount: 2,
    });
    expect(bothOverflow).toMatchObject({
      agentHidden: true,
      overflowShowsPermissions: true,
      pickerOwnsModeShortcut: false,
    });
  });
});
