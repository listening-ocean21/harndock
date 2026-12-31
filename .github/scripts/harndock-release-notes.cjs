// Builds the GitHub release body Harndock's update dialog shows from the commits
// shipped since the previous vX.Y.Z tag.
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");

const GROUPS = [
  { key: "breaking", title: "破坏性变更" },
  { key: "feat", title: "新功能" },
  { key: "fix", title: "问题修复" },
  { key: "other", title: "其他更新" },
];

const GROUP_BY_TYPE = { feat: "feat", fix: "fix" };

const COMMIT_SUBJECT = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i;
const RELEASE_COMMIT = /^chore(?:\([^)]*\))?: release\b/i;
const MAX_ITEMS_PER_SECTION = 10;

function parseCommitSubject(subject) {
  const trimmed = subject.trim();
  const match = COMMIT_SUBJECT.exec(trimmed);
  if (!match) return { group: "other", scope: null, description: trimmed };
  const [, type, scope, bang, description] = match;
  return {
    group: bang ? "breaking" : (GROUP_BY_TYPE[type.toLowerCase()] ?? "other"),
    scope: scope ?? null,
    description,
  };
}

function formatReleaseNotes(subjects) {
  const grouped = new Map(GROUPS.map(({ key }) => [key, []]));
  for (const subject of subjects) {
    const trimmed = subject.trim();
    if (!trimmed || RELEASE_COMMIT.test(trimmed)) continue;
    const { group, scope, description } = parseCommitSubject(trimmed);
    grouped.get(group).push(`- ${scope ? `${scope}: ` : ""}${description}`);
  }

  const sections = [];
  for (const { key, title } of GROUPS) {
    const lines = grouped.get(key);
    if (lines.length === 0) continue;
    const shown = lines.slice(0, MAX_ITEMS_PER_SECTION);
    if (lines.length > shown.length) {
      shown.push(`- 其余 ${lines.length - shown.length} 条见 GitHub 上的完整更新`);
    }
    sections.push(`### ${title}\n${shown.join("\n")}`);
  }
  return sections.length === 0 ? "" : `## 更新内容\n\n${sections.join("\n\n")}\n`;
}

function semverTuple(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return match ? match.slice(1).map(Number) : null;
}

function compareSemver(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function previousReleaseTag(tags, currentTag) {
  const current = semverTuple(currentTag);
  if (!current) throw new Error(`Invalid release tag: ${currentTag}`);
  let previous = null;
  for (const tag of tags) {
    const candidate = semverTuple(tag.trim());
    if (!candidate || compareSemver(candidate, current) >= 0) continue;
    if (!previous || compareSemver(candidate, previous) > 0) previous = candidate;
  }
  return previous ? `v${previous.join(".")}` : null;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag !== "--version" && flag !== "--out") throw new Error(`Unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (!value) throw new Error(`Missing value for ${flag}`);
    args[flag.slice(2)] = value;
    index += 1;
  }
  return args;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function main(argv) {
  const { version, out } = parseArgs(argv);
  const currentTag = `v${(version ?? "").trim().replace(/^v/, "")}`;
  const previous = previousReleaseTag(git(["tag", "--list", "v*"]).split(/\r?\n/), currentTag);
  const logArgs = previous
    ? ["log", "--no-merges", "--pretty=format:%s", `${previous}..HEAD`]
    : ["log", "-20", "--no-merges", "--pretty=format:%s", "HEAD"];
  const body = formatReleaseNotes(git(logArgs).split(/\r?\n/));
  if (out) writeFileSync(out, body, "utf8");
  else process.stdout.write(body);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { formatReleaseNotes, parseCommitSubject, previousReleaseTag };
