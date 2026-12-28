import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarRowKind,
  type SidebarSection,
} from "./Sidebar.logic";

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const hidden = { ...stationary, scaleY: 0 };
// A row re-renders when its transform is a new object. Most rows keep their offset when the drop
// slot changes, so each offset has one object.
const offsets = new Map<number, typeof stationary>([[0, stationary]]);
function offsetBy(y: number) {
  let offset = offsets.get(y);
  if (!offset) {
    if (offsets.size > 2000) offsets.clear();
    offsets.set(y, (offset = { ...stationary, y }));
  }
  return offset;
}
type Row = Exclude<SidebarListItem, { kind: "marker" }>;
type Layout = Parameters<SortingStrategy>[0];
const isShelfHeader = (item: SidebarListItem | undefined) =>
  item?.kind === "marker" &&
  (item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");

const endsSection = (item: SidebarListItem) =>
  item.kind === "marker" && (item.marker === "pinned-divider" || isShelfHeader(item));

const isCardSection = (section: SidebarSection) =>
  section === "pinned" || section === "active" || section === "working";

const isSectionBoundary = (item: SidebarListItem) =>
  item.kind === "marker" &&
  (item.marker === "pinned-header" ||
    item.marker === "pinned-divider" ||
    item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");

function sidebarRowKind(item: SidebarListItem): SidebarRowKind | null {
  if (item.kind === "marker") return null;
  if (item.rowKind !== undefined) return item.rowKind;
  if (item.kind === "group") return "group";
  if (item.group !== undefined) return "outline";
  return isCardSection(item.section) ? "card" : "slim";
}

function movedThreadRowKind(
  active: Extract<SidebarListItem, { kind: "thread" }>,
  target: { readonly section: SidebarSection; readonly group: string | null },
): SidebarRowKind {
  if (target.group !== null) return "outline";
  const sourceKind = sidebarRowKind(active)!;
  if (sourceKind === "folder" || sourceKind === "folder-multiline") return sourceKind;
  if (target.section === "settled") return "slim";
  return active.cardKind ?? "card";
}

/**
 * The row a dragged group is over. A heading and its member rows move as one block, which can be
 * taller than the room it has to travel. So its leading edge picks the slot: the top edge on the
 * way up, the bottom edge on the way down. Crossing the middle of a row moves the block past it.
 * The block stays in its section, and its own members are not targets.
 */
function groupDragOver(
  items: readonly SidebarListItem[],
  heading: Extract<Row, { kind: "group" }>,
  { droppableRects: rects, collisionRect }: Parameters<CollisionDetection>[0],
  valid: (id: string) => boolean,
) {
  const home = rects.get(heading.key);
  if (!home) return heading.key;
  const start = items.indexOf(heading);
  let end = start + 1;
  let height = home.height;
  for (let item = items[end]; item?.kind === "thread" && item.group === heading.group;) {
    height = Math.max(height, (rects.get(item.key)?.bottom ?? home.bottom) - home.top);
    item = items[++end];
  }
  const up = collisionRect.top < home.top;
  const edge = collisionRect.top + (up ? 0 : height);
  // The rows whose middle the edge crossed, nearest first.
  const crossed: string[] = [];
  for (let index = up ? start - 1 : end; index >= 0 && index < items.length; index += up ? -1 : 1) {
    const item = items[index]!;
    if (endsSection(item)) break;
    const id = sidebarListItemId(item);
    const rect = rects.get(id);
    if (!rect) continue;
    const middle = rect.top + rect.height / 2;
    if (up ? middle < edge : middle > edge) break;
    crossed.push(id);
  }
  return crossed.findLast(valid) ?? heading.key;
}

export function restrictBelowSidebarLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number,
) {
  if (!containerNodeRect || !draggingNodeRect) return transform;
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

/**
 * Keeps the rows a lifted group heading carries above the end of the scroll content, measured at
 * pickup. Carried rows past it grow the scroll range, and autoscroll then chases them without end.
 */
export function restrictCarriedRowsToScrollContent(
  {
    transform,
    draggingNodeRect,
    scrollableAncestors,
    scrollableAncestorRects,
  }: Parameters<Modifier>[0],
  carried: { height: number; contentHeight: number } | null,
) {
  const scroller = scrollableAncestors[0];
  const bounds = scrollableAncestorRects[0];
  if (!carried || !scroller || !bounds || !draggingNodeRect) return transform;
  // Modifiers see the on-screen offset; dnd-kit adds the scroll delta afterwards.
  const contentBottom = bounds.top + carried.contentHeight - scroller.scrollTop;
  const maximumY = contentBottom - carried.height - draggingNodeRect.bottom;
  return transform.y > maximumY ? { ...transform, y: maximumY } : transform;
}

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[];
    activationY?: number | null;
  } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const { items, activationY } = options;
  const dividerId = sidebarMarkerId("pinned-divider");
  const divider = items?.findIndex((item) => sidebarListItemId(item) === dividerId) ?? -1;
  const shelf = items?.findIndex(isShelfHeader) ?? -1;
  const shelfId = items && shelf >= 0 ? sidebarListItemId(items[shelf]!) : null;
  const settledId = sidebarMarkerId("settled-header");
  let previousY = activationY;
  let previousTop: number | undefined;
  let section: "pinned" | "active" | undefined;
  return (args) => {
    const { active, pointerCoordinates: pointer, droppableRects: rects, collisionRect } = args;
    const source = items?.find(
      (item): item is Row => item.kind !== "marker" && item.key === active.id,
    );
    const boundary = args.droppableContainers
      .find((container) => container.id === dividerId)
      ?.node.current?.querySelector(".sidebar-drag-boundary-label")
      ?.getBoundingClientRect();
    let nearest: string | number | undefined;
    const liveTop = (id: string) =>
      args.droppableContainers
        .find((container) => container.id === id)
        ?.node.current?.getBoundingClientRect().top;
    const valid = (id: string) => {
      const known = validity.get(id) ?? isValidTarget(id);
      validity.set(id, known);
      return known;
    };
    if (items && source?.kind === "group")
      return [{ id: groupDragOver(items, source, args, valid) }];
    if (items && pointer && boundary && source && divider >= 0) {
      section ??= source.section === "pinned" ? "pinned" : "active";
      // Scroll moves the pointer through the list too. Opening a gap moves only the label.
      const top = rects.get(sidebarMarkerId("pinned-header"))?.top ?? 0;
      const delta = pointer.y - (previousY ?? pointer.y) - (top - (previousTop ?? top));
      previousY = pointer.y;
      previousTop = top;
      if (delta < 0 && pointer.y <= boundary.bottom) section = "pinned";
      else if (delta > 0 && pointer.y >= boundary.top) section = "active";

      const shelfTop = shelfId === null ? undefined : liveTop(shelfId);
      // The divider itself is a slot on the far side of the source.
      const firstActive = divider + (source.section === "pinned" ? 0 : 1);
      const from = section === "pinned" ? 0 : firstActive;
      const fromShelf = source.section === "settled" || source.section === "snoozed";
      const to = section === "pinned" ? firstActive : shelf + (fromShelf ? 1 : 0);
      if (section === "pinned" || (shelfTop !== undefined && pointer.y < shelfTop)) {
        const y = collisionRect.top + collisionRect.height / 2;
        let distance = Infinity;
        for (let i = from; i < to; i++) {
          const id = sidebarListItemId(items[i]!);
          const rect = rects.get(id);
          if (!rect) continue;
          const next = Math.abs(rect.top + rect.height / 2 - y);
          if (next > distance) break;
          nearest = id;
          distance = next;
        }
      }
    }
    nearest ??= closestCenter(args)[0]?.id;
    if (nearest === undefined) return [];
    if (nearest === active.id || valid(String(nearest))) return [{ id: nearest }];
    // In a short list the card stops at the list's end with its middle still nearer to the shelf
    // above Settled, which takes no drops. The pointer reaches Settled where the card cannot.
    // Settled moves up into the row's own place while it is the target, so that place is left out.
    if (pointer && source && source.section !== "settled" && valid(settledId)) {
      const settledTop = liveTop(settledId);
      const home = rects.get(active.id);
      const atHome = home !== undefined && pointer.y >= home.top && pointer.y <= home.bottom;
      if (settledTop !== undefined && pointer.y >= settledTop && !atHome)
        return [{ id: settledId }];
    }
    return [{ id: active.id }];
  };
}

export function createSidebarSortingStrategy(input: {
  items: readonly SidebarListItem[];
  enabled?: boolean;
  settledOrder: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount?: number;
  routeThreadKey?: string | null;
  snoozedThreadCount?: number;
  cardHeight?: number;
  slimHeight?: number;
}): SortingStrategy {
  if (input.enabled === false) return () => stationary;
  const { items } = input;
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];

  function project({ rects, activeIndex, overIndex }: Layout) {
    const active = items[activeIndex];
    const over = items[overIndex] ?? active;
    if (!active || active.kind === "marker" || !over || !rects[0]) return [];
    const target = resolveSidebarDropTarget(items, active.key, sidebarListItemId(over));
    if (!target) return [];
    // A heading drags its members with it.
    const block: Row[] = [active];
    if (active.kind === "group") {
      for (const item of items.slice(activeIndex + 1)) {
        if (item.kind !== "thread" || item.group !== active.group) break;
        block.push(item);
      }
    }
    const groups: Record<SidebarSection, Row[]> = {
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
    };
    let cardHeight = input.cardHeight;
    let measuredCardHeight: number | undefined;
    let compactCardHeight: number | undefined;
    let slimHeight = input.slimHeight;
    let outlineHeight: number | undefined;
    let groupHeight: number | undefined;
    let folderHeight: number | undefined;
    let folderMultilineHeight: number | undefined;
    let headerScale: number | undefined;
    for (const [index, item] of items.entries()) {
      if (item.kind === "marker") {
        if (isShelfHeader(item)) {
          const height = rects[index]?.height;
          if (height) headerScale ??= height / 32;
        }
        continue;
      }
      if (item.kind === "thread" && item.hidden) continue;
      const kind = sidebarRowKind(item);
      const height = rects[index]?.height;
      if (kind === null || height === undefined || height <= 0) continue;
      switch (kind) {
        case "card":
          measuredCardHeight ??= height;
          cardHeight ??= height;
          break;
        case "card-compact":
          compactCardHeight ??= height;
          break;
        case "slim":
          slimHeight ??= height;
          break;
        case "outline":
          outlineHeight ??= height;
          break;
        case "group":
          groupHeight ??= height;
          break;
        case "folder":
          folderHeight ??= height;
          break;
        case "folder-multiline":
          folderMultilineHeight ??= height;
          break;
      }
      // A heading whose last listed member is leaving has no row after the drop.
      const emptied =
        item.kind === "group" &&
        active.kind === "thread" &&
        active.group === item.group &&
        active.section === item.section &&
        (target.section !== item.section || target.group !== item.group) &&
        !items.some(
          (other) =>
            other.kind === "thread" &&
            other !== active &&
            other.group === item.group &&
            other.section === item.section,
        );
      if (!block.includes(item) && !emptied) groups[item.section].push(item);
    }
    const scale =
      slimHeight !== undefined
        ? slimHeight / 36
        : (headerScale ??
          (measuredCardHeight !== undefined
            ? measuredCardHeight / 82
            : compactCardHeight !== undefined
              ? compactCardHeight / 58
              : folderMultilineHeight !== undefined
                ? folderMultilineHeight / 54
                : input.cardHeight !== undefined
                  ? input.cardHeight / 82
                  : 1));
    cardHeight ??= 82 * scale;
    slimHeight ??= 36 * scale;
    compactCardHeight ??= 58 * scale;
    groupHeight ??= 36 * scale;
    folderHeight ??= 36 * scale;
    folderMultilineHeight ??= 54 * scale;
    const group = groups[target.section];
    const order = target.section === "settled" ? input.settledOrder : target.rows;
    const ranks = new Map(order.map((key, index) => [key, index]));
    const rank = ranks.get(active.key) ?? Number.POSITIVE_INFINITY;
    // The settled order has no headings. There, a thread that sorts first in a group goes above it.
    let index = group.findIndex(
      (item) =>
        (ranks.get(item.key) ?? (item.kind === "group" ? -1 : Number.POSITIVE_INFINITY)) > rank,
    );
    const heading = group[index - 1];
    if (target.section === "settled" && heading?.kind === "group" && heading.group !== target.group)
      index -= 1;
    group.splice(
      index < 0 ? group.length : index,
      0,
      ...block.flatMap((item) =>
        item.kind === "thread" && item.hidden ? [] : [{ ...item, section: target.section }],
      ),
    );
    const settledOrder = (
      input.settledOrder.length > 0 ? input.settledOrder : groups.settled.map((item) => item.key)
    ).filter((key) => key !== active.key || target.section === "settled");
    const visible = input.settledExpanded
      ? settledOrder.slice(0, input.settledVisibleCount ?? settledOrder.length)
      : [];
    const routeKey = input.routeThreadKey;
    if (routeKey && settledOrder.includes(routeKey) && !visible.includes(routeKey)) {
      visible.push(routeKey);
    }
    // The settled order names threads only, so a shelf with group headings keeps its rows as listed.
    if (!groups.settled.some((item) => item.kind === "group")) {
      const sourceByKey = new Map(
        items.flatMap((item) => (item.kind === "thread" ? [[item.key, item] as const] : [])),
      );
      groups.settled = visible.map((key) => {
        const source = sourceByKey.get(key);
        return {
          kind: "thread" as const,
          key,
          section: "settled" as const,
          ...(source?.rowKind === undefined ? {} : { rowKind: source.rowKind }),
          ...(source?.cardKind === undefined ? {} : { cardKind: source.cardKind }),
        };
      });
    }
    const projected: SidebarListItem[] = [];
    const marker = (name: SidebarListMarker) => projected.push({ kind: "marker", marker: name });
    const section = (name: "active" | "settled") => {
      if (groups[name].length > 0) projected.push(...groups[name]);
      else marker(`${name}-placeholder`);
    };
    marker("pinned-header");
    projected.push(...groups.pinned);
    marker("pinned-divider");
    section("active");
    if (items.some((item) => item.kind === "marker" && item.marker === "working-header")) {
      marker("working-header");
      projected.push(...groups.working);
    }
    if (
      groups.snoozed.length > 0 ||
      ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&
        items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))
    ) {
      marker("snoozed-header");
      projected.push(...groups.snoozed);
    }
    marker("settled-header");
    section("settled");
    const activeThread = active.kind === "thread" ? active : null;
    const movedKind = activeThread === null ? null : movedThreadRowKind(activeThread, target);
    const activeGroup = activeThread?.group ?? null;
    const targetGroup = target.group ?? null;
    const movedChanged =
      activeThread !== null &&
      movedKind !== null &&
      (target.section !== active.section ||
        sidebarRowKind(activeThread) !== movedKind ||
        activeGroup !== targetGroup);
    const movedIndex =
      activeThread === null || movedKind === null
        ? -1
        : projected.findIndex((item) => item.kind === "thread" && item.key === activeThread.key);
    const dragDown = overIndex > activeIndex;
    const collapsedTargetGroup =
      movedKind === "outline" &&
      movedChanged &&
      targetGroup !== null &&
      projected.some(
        (item) =>
          item.kind === "group" &&
          item.section === target.section &&
          item.group === targetGroup &&
          item.collapsed === true,
      );
    const sameKindNeighborHeight = (kind: SidebarRowKind, startIndex: number, group?: string) => {
      const steps = dragDown ? [-1, 1] : [1, -1];
      for (const step of steps) {
        for (
          let cursor = startIndex + step;
          cursor >= 0 && cursor < projected.length;
          cursor += step
        ) {
          const item = projected[cursor]!;
          if (isSectionBoundary(item)) break;
          if (item.kind === "marker") continue;
          if (item.kind === "thread" && item.hidden) continue;
          if (sidebarRowKind(item) !== kind) continue;
          if (group !== undefined && (item.kind !== "thread" || item.group !== group)) continue;
          const index = indices.get(sidebarListItemId(item));
          const rect = index === undefined ? undefined : rects[index];
          if (rect !== undefined && rect.height > 0) return rect.height;
        }
      }
      return undefined;
    };
    const fallbackForKind = (kind: SidebarRowKind): number | undefined => {
      switch (kind) {
        case "card-compact":
          return compactCardHeight!;
        case "card":
          return cardHeight!;
        case "slim":
          return slimHeight!;
        case "outline":
          return outlineHeight;
        case "group":
          return groupHeight!;
        case "folder":
          return folderHeight!;
        case "folder-multiline":
          return folderMultilineHeight!;
      }
    };
    let movedHeight: number | undefined;
    if (movedChanged && movedKind !== null && movedIndex >= 0) {
      if (movedKind === "outline") {
        if (collapsedTargetGroup) {
          movedHeight = 0;
        } else {
          movedHeight = sameKindNeighborHeight(movedKind, movedIndex, targetGroup ?? undefined);
          if (movedHeight === undefined) return [];
        }
      } else {
        movedHeight = sameKindNeighborHeight(movedKind, movedIndex) ?? fallbackForKind(movedKind);
      }
    }
    const heights: number[] = [];
    for (const item of projected) {
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
      ) {
        // Each boundary cancels the list's 1px gap with a negative margin.
        heights.push((rect?.height ?? 0) - 1);
        continue;
      }
      // A group drag shows no drop hints, so its placeholders keep their empty height.
      if (item.kind === "marker" && item.marker.endsWith("placeholder")) {
        heights.push(active.kind === "group" ? (rect?.height ?? 0) : slimHeight!);
        continue;
      }
      const moved =
        movedChanged &&
        activeThread !== null &&
        item.kind === "thread" &&
        item.key === activeThread.key;
      if (moved) {
        if (movedHeight === undefined) return [];
        heights.push(movedHeight);
        continue;
      }
      if (rect) {
        heights.push(rect.height);
        continue;
      }
      const kind = sidebarRowKind(item);
      const fallback = kind === null ? slimHeight! : fallbackForKind(kind);
      if (fallback === undefined) return [];
      heights.push(fallback);
    }
    const firstShelf = items.findIndex(isShelfHeader);
    const shelfRect = rects[firstShelf];
    // Collapsed group members mount no row, so their rects are holes.
    const beforeShelf = rects.slice(0, firstShelf).findLast(Boolean);
    const lastRect = rects.findLast(Boolean);
    let shelfSpace =
      shelfRect && beforeShelf && lastRect && shelfRect.top > beforeShelf.bottom + 1
        ? Math.max(
            0,
            lastRect.bottom - rects[0].top - heights.reduce((sum, height) => sum + height + 1, -1),
          )
        : 0;
    const result = items.map(() => hidden);
    let top = rects[0].top;
    for (const [projectedIndex, item] of projected.entries()) {
      if (isShelfHeader(item)) {
        top += shelfSpace;
        shelfSpace = 0;
      }
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (index !== undefined && rect) result[index] = offsetBy(top - rect.top);
      top += heights[projectedIndex]! + 1;
    }
    result[activeIndex] = stationary;
    return result;
  }

  return (args) => {
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = project(args);
    }
    return transforms[args.index] ?? stationary;
  };
}
