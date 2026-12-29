import type { ThreadCategoryColor } from "@t3tools/contracts/threadTags";

export const THREAD_CATEGORY_COLORS: readonly ThreadCategoryColor[] = [
  "green",
  "red",
  "amber",
  "blue",
  "purple",
  "teal",
  "pink",
  "slate",
];

export const CATEGORY_DOT_CLASS: Readonly<Record<ThreadCategoryColor, string>> = {
  green: "bg-emerald-500",
  red: "bg-rose-500",
  amber: "bg-amber-500",
  blue: "bg-sky-500",
  purple: "bg-violet-500",
  teal: "bg-teal-500",
  pink: "bg-pink-500",
  slate: "bg-slate-400",
};

export const TAG_CHIP_CLASS: Readonly<Record<ThreadCategoryColor, string>> = {
  green: "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  red: "border-rose-500/30 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  amber: "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  blue: "border-sky-500/30 bg-sky-500/12 text-sky-700 dark:text-sky-300",
  purple: "border-violet-500/30 bg-violet-500/12 text-violet-700 dark:text-violet-300",
  teal: "border-teal-500/30 bg-teal-500/12 text-teal-700 dark:text-teal-300",
  pink: "border-pink-500/30 bg-pink-500/12 text-pink-700 dark:text-pink-300",
  slate: "border-slate-500/30 bg-slate-500/12 text-slate-700 dark:text-slate-300",
};
