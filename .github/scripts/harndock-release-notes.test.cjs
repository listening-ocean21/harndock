const assert = require("node:assert/strict");
const test = require("node:test");
const { formatReleaseNotes, previousReleaseTag } = require("./harndock-release-notes.cjs");

test("groups commits into readable sections and drops the release commit", () => {
  const notes = formatReleaseNotes([
    "feat(mobile): add Harndock Android APK release workflow",
    "fix(sidebar): align category counts, wrap pills, and add Chinese translations",
    "chore(harndock): release v1.0.5",
    "chore(harndock): unify remaining branding and release fixes",
    "docs: update readme",
  ]);
  assert.equal(
    notes,
    [
      "## 更新内容",
      "",
      "### 新功能",
      "- mobile: add Harndock Android APK release workflow",
      "",
      "### 问题修复",
      "- sidebar: align category counts, wrap pills, and add Chinese translations",
      "",
      "### 其他更新",
      "- harndock: unify remaining branding and release fixes",
      "- update readme",
      "",
    ].join("\n"),
  );
});

test("breaking changes sort first and unknown subjects still show up", () => {
  const notes = formatReleaseNotes(["feat(api)!: drop v1 endpoint", "Update README"]);
  assert.match(notes, /### 破坏性变更\n- api: drop v1 endpoint/);
  assert.match(notes, /### 其他更新\n- Update README/);
});

test("the previous release tag is the highest vX.Y.Z below the new one", () => {
  const tags = [
    "v1.0.4",
    "v1.0.3",
    "v1.0.10",
    "v0.20261229.2",
    "v2.0.0",
    "v1.0.5-nightly.20260101.1",
  ];
  assert.equal(previousReleaseTag(tags, "v1.0.11"), "v1.0.10");
  assert.equal(previousReleaseTag(tags, "v1.0.5"), "v1.0.4");
  assert.equal(previousReleaseTag(tags, "v1.0.0"), "v0.20261229.2");
  assert.equal(previousReleaseTag(["v1.0.0"], "v1.0.0"), null);
});

test("long sections keep the ten newest commits and point at GitHub for the rest", () => {
  const subjects = Array.from({ length: 12 }, (_, index) => `feat: change ${index + 1}`);
  const notes = formatReleaseNotes(subjects);
  assert.match(notes, /- change 10\n- 其余 2 条见 GitHub 上的完整更新/);
  assert.doesNotMatch(notes, /change 11/);
});
