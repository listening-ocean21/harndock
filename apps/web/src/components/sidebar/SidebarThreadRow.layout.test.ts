import { describe, expect, it } from "vite-plus/test";
import { resolveFolderCardLayout } from "./SidebarThreadRow";
import { resolveSidebarRowLayout, type StoredSidebarRowLayout } from "./sidebarRowLayout";

const storedLayout = (
  top: string[],
  middle: string[],
  bottom: string[] = [],
  extra: Partial<StoredSidebarRowLayout> = {},
): StoredSidebarRowLayout => ({
  top,
  middle,
  bottom,
  hidden: ["branch:wide"],
  ...extra,
});

const ids = (tokens: ReadonlyArray<{ id: string }>) => tokens.map((token) => token.id);

describe("resolveFolderCardLayout", () => {
  it("promotes the default title and hides folder project identity", () => {
    const original = resolveSidebarRowLayout({});
    const snapshot = structuredClone(original);
    const resolved = resolveFolderCardLayout(original);

    expect(ids(resolved.top)).toEqual(["title", "spacer", "time"]);
    expect(resolved.middle).toEqual([]);
    expect(ids(resolved.bottom)).toEqual([
      "environment",
      "spacer",
      "terminals",
      "subagents",
      "pullRequest",
      "issues",
      "agents",
    ]);
    expect(resolved.hidden).toEqual(original.hidden);
    expect(resolved.keepLines).toEqual(original.keepLines);
    expect(original).toEqual(snapshot);
  });

  it.each([
    {
      name: "top",
      stored: storedLayout(
        ["projectIcon", "title", "spacer", "time"],
        ["projectName", "environment"],
        ["branch", "issues"],
      ),
      expectedTop: ["title", "spacer", "time"],
      expectedMiddle: ["environment"],
      expectedBottom: ["branch", "issues", "terminals", "subagents", "pullRequest", "agents"],
    },
    {
      name: "middle",
      stored: storedLayout(
        ["projectIcon", "projectName", "spacer", "time"],
        ["title", "environment"],
        ["branch", "issues"],
      ),
      expectedTop: ["title", "spacer", "time"],
      expectedMiddle: ["environment"],
      expectedBottom: ["branch", "issues", "terminals", "subagents", "pullRequest", "agents"],
    },
    {
      name: "bottom",
      stored: storedLayout(
        ["projectIcon", "projectName", "spacer", "time"],
        ["environment"],
        ["title", "branch", "issues"],
      ),
      expectedTop: ["title", "spacer", "time"],
      expectedMiddle: ["environment"],
      expectedBottom: ["branch", "issues", "terminals", "subagents", "pullRequest", "agents"],
    },
  ])("handles a title originally on $name", (row) => {
    const resolved = resolveFolderCardLayout(resolveSidebarRowLayout(row.stored));
    expect(ids(resolved.top)).toEqual(row.expectedTop);
    expect(ids(resolved.middle)).toEqual(row.expectedMiddle);
    expect(ids(resolved.bottom)).toEqual(row.expectedBottom);
  });

  it("keeps the title form, wrap behavior, and kept lines", () => {
    const original = resolveSidebarRowLayout(
      storedLayout(
        ["projectIcon", "projectName", "spacer", "time"],
        ["title:wrap"],
        ["environment", "spacer", "issues"],
        { keep: ["middle", "bottom"] },
      ),
    );
    const resolved = resolveFolderCardLayout(original);

    expect(resolved.top[0]).toEqual({ id: "title", form: "wrap", key: "title" });
    expect(resolved.keepLines).toEqual(["middle", "bottom"]);
    expect(resolved.hidden).toEqual(original.hidden);
  });

  it("removes leading, trailing, and consecutive spacers on every visible line", () => {
    const original = resolveSidebarRowLayout(
      storedLayout(
        ["spacer", "projectIcon", "spacer", "projectName", "spacer", "time", "spacer"],
        ["projectIcon", "title", "spacer", "spacer", "spacer", "environment"],
        ["projectIcon", "projectName", "spacer", "branch", "spacer", "spacer", "issues", "spacer"],
      ),
    );
    const resolved = resolveFolderCardLayout(original);

    expect(ids(resolved.top)).toEqual(["title", "spacer", "time"]);
    expect(ids(resolved.middle)).toEqual(["environment"]);
    expect(ids(resolved.bottom)).toEqual([
      "branch",
      "spacer",
      "issues",
      "spacer",
      "terminals",
      "subagents",
      "pullRequest",
      "agents",
    ]);
  });

  it("returns the original layout when the title is missing, duplicated, or hidden", () => {
    const original = resolveSidebarRowLayout({});
    const missingTitle = {
      ...original,
      middle: original.middle.filter((token) => token.id !== "title"),
    };
    const duplicatedTitle = {
      ...original,
      middle: [...original.middle, { id: "title" as const, form: null, key: "duplicate-title" }],
    };
    const hiddenTitle = {
      ...original,
      hidden: [...original.hidden, { id: "title" as const, form: null, key: "title" }],
    };

    expect(resolveFolderCardLayout(missingTitle)).toBe(missingTitle);
    expect(resolveFolderCardLayout(duplicatedTitle)).toBe(duplicatedTitle);
    expect(resolveFolderCardLayout(hiddenTitle)).toBe(hiddenTitle);
  });
});
