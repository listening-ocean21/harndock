import { describe, expect, it } from "vite-plus/test";
import { type CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

type ThreadListItem = Extract<SidebarListItem, { kind: "thread" }>;
type GroupListItem = Extract<SidebarListItem, { kind: "group" }>;

const thread = (
  key: string,
  section: SidebarSection,
  extra: Partial<Omit<ThreadListItem, "kind" | "key" | "section">> = {},
): SidebarListItem => ({
  kind: "thread",
  key,
  section,
  ...extra,
});
const heading = (
  key: string,
  section: SidebarSection,
  group: string,
  extra: Partial<Omit<GroupListItem, "kind" | "key" | "section" | "group">> = {},
): SidebarListItem => ({ kind: "group", key, section, group, rowKind: "group", ...extra });
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
  rowHeight?: (item: SidebarListItem) => number | undefined,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const measured = rowHeight?.(item);
    const height =
      measured !== undefined
        ? measured * scale
        : item.kind === "group" || (item.kind === "thread" && item.group !== undefined)
          ? 36 * scale
          : item.kind === "thread"
            ? (item.section === "pinned" || item.section === "active" ? cardHeight : 36) * scale
            : boundary
              ? 24 * scale
              : (item.marker.endsWith("placeholder") ? 0 : 32) * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

function preview(
  input: Parameters<typeof createSidebarSortingStrategy>[0],
  active: string,
  over: string,
  scale = 1,
  rowHeight?: (item: SidebarListItem) => number | undefined,
) {
  const strategy = createSidebarSortingStrategy(input);
  const args = layout(input.items, active, over, scale, 82, rowHeight);
  return new Map(
    input.items.map((item, index) => [sidebarListItemId(item), strategy({ ...args, index })]),
  );
}

const rowHeightLookup =
  (entries: Readonly<Record<string, number>>) =>
  (item: SidebarListItem): number | undefined =>
    item.kind === "marker" ? undefined : entries[item.key];

describe("sidebar collision detection", () => {
  function collisionArgs(blockedAboveSource = false) {
    const rows = [thread("source", "active"), thread("blocked", "active")];
    const items = [
      pinnedHeader,
      divider,
      ...(blockedAboveSource ? rows.toReversed() : rows),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "blocked");
    const collisionRect = rects[overIndex]!;
    return {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: rects[index]! },
      })),
      pointerCoordinates: null,
    } satisfies Parameters<CollisionDetection>[0];
  }

  // regression: a group taller than the rows above it could not reach the first slot, because
  // the label clamp stops its heading before the middle of the block gets near the first row.
  it("moves a group by its leading edge and skips its own members", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      marker("active-placeholder"),
      thread("a", "active"),
      thread("b", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      ...["g1", "g2", "g3", "g4"].map((key): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group: "G",
      })),
      thread("c", "active"),
      settledHeader,
    ];
    const { rects, activeIndex } = layout(items, "heading", "heading");
    const home = rects[activeIndex]!;
    const rectOf = (id: string) =>
      rects[items.findIndex((item) => sidebarListItemId(item) === id)]!;
    const checked: string[] = [];
    const detect = createSidebarCollisionDetection(
      (id) => {
        checked.push(id);
        return true;
      },
      { items },
    );
    const over = (top: number) => {
      const collisionRect = { ...home, top, bottom: top + home.height };
      return detect({
        active: {
          id: "heading",
          data: { current: {} },
          rect: { current: { initial: home, translated: collisionRect } },
        },
        collisionRect,
        droppableRects: new Map(
          items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
        ),
        droppableContainers: [],
        pointerCoordinates: null,
      })[0]?.id;
    };
    expect(over(home.top + 20)).toBe("heading");
    expect(checked).toEqual([]);
    // The top edge passes the middle of the row above: one row up.
    expect(over(rectOf("b").top + 40)).toBe("b");
    // The heading rests on the first row while the middle of the block is still far below it.
    expect(over(rectOf("a").top)).toBe(sidebarMarkerId("active-placeholder"));
    // The bottom edge passes the middle of the row below the last member.
    expect(over(home.top + 42)).toBe("c");
    expect(checked).not.toContain("g1");
  });

  // The shelves sit at the end of the list, where the lifted card stops with its middle nearer to
  // Snoozed than to Settled. Snoozed takes no drops, so the card could not be settled.
  it("settles by the pointer where the lifted card cannot reach, except over its own place", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("last", "active"),
      marker("snoozed-header"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "last");
    const last = rects[overIndex]!;
    const home = rects[activeIndex]!;
    const end = rects.at(-1)!.bottom;
    const atEnd = { ...home, top: end - home.height, bottom: end };
    const detect = createSidebarCollisionDetection(
      (id) => resolveSidebarDropTarget(items, "source", id) !== null,
      { items },
    );
    const over = (y: number, settledTop: number, collisionRect = atEnd) =>
      detect({
        ...collisionArgs(),
        active: {
          id: "source",
          data: { current: {} },
          rect: { current: { initial: home, translated: collisionRect } },
        },
        collisionRect,
        pointerCoordinates: { x: 130, y },
        droppableRects: new Map(
          items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
        ),
        droppableContainers: items.map((item, index) => ({
          id: sidebarListItemId(item),
          key: sidebarListItemId(item),
          disabled: false,
          data: { current: {} },
          node: {
            current:
              item === settledHeader
                ? ({ getBoundingClientRect: () => ({ top: settledTop }) } as unknown as HTMLElement)
                : null,
          },
          rect: { current: rects[index]! },
        })),
      })[0]?.id;
    const settledTop = rects[items.indexOf(settledHeader)]!.top;
    expect(over(settledTop - 1, settledTop)).toBe("source");
    expect(over(settledTop, settledTop)).toBe(sidebarListItemId(settledHeader));
    // While Settled is the target, its heading moves up over the place the row left.
    expect(over(home.bottom, home.top)).toBe("source");
    // It also covers the last row's slot, which still takes the card on the way back.
    expect(over(last.top + 41, last.top, last)).toBe("last");
  });

  it.each([
    { sourceSection: "active", pins: 0 },
    { sourceSection: "active", pins: 1 },
    { sourceSection: "pinned", pins: 1 },
    { sourceSection: "settled", pins: 1 },
  ] as const)(
    "switches on crossing the divider row from $sourceSection with $pins pins",
    ({ sourceSection, pins }) => {
      const items = [
        pinnedHeader,
        ...(pins ? [thread("p", "pinned")] : []),
        ...(sourceSection === "pinned" ? [thread("source", "pinned")] : []),
        divider,
        thread("a", "active"),
        ...(sourceSection === "active" ? [thread("source", "active")] : []),
        settledHeader,
        ...(sourceSection === "settled" ? [thread("source", "settled")] : []),
      ];
      const { rects, activeIndex } = layout(items, "source", "a");
      const sourceRect = rects[activeIndex]!;
      let boundaryTop = 300;
      const boundaryNode = {
        querySelector: () => ({
          getBoundingClientRect: () => ({
            top: boundaryTop,
            bottom: boundaryTop + 16,
            left: 0,
            right: 260,
          }),
        }),
      } as unknown as HTMLElement;
      const detector = createSidebarCollisionDetection(() => true, {
        items,
        activationY: sourceSection === "pinned" ? 200 : 600,
      });
      const at = (center: number) => {
        const collisionRect = {
          ...sourceRect,
          top: center - sourceRect.height / 2,
          bottom: center + sourceRect.height / 2,
        };
        const args = {
          ...collisionArgs(),
          active: {
            id: "source",
            data: { current: {} },
            rect: { current: { initial: sourceRect, translated: collisionRect } },
          },
          collisionRect,
          pointerCoordinates: { x: 130, y: center },
          droppableRects: new Map(
            items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
          ),
          droppableContainers: items.map((item, index) => ({
            id: sidebarListItemId(item),
            key: sidebarListItemId(item),
            disabled: false,
            data: { current: {} },
            node: {
              current:
                item === divider
                  ? boundaryNode
                  : item === settledHeader
                    ? ({ getBoundingClientRect: () => ({ top: 600 }) } as unknown as HTMLElement)
                    : null,
            },
            rect: { current: rects[index]! },
          })),
        };
        const over = detector(args)[0];
        return over ? resolveSidebarDropTarget(items, "source", String(over.id))?.section : null;
      };
      expect(at(330)).toBe("active");
      expect(at(317)).toBe("active");
      expect(at(316)).toBe("pinned");
      boundaryTop = 400;
      expect(at(316)).toBe("pinned");
      expect(at(399)).toBe("pinned");
      expect(at(400)).toBe("active");
      boundaryTop = 300;
      expect(at(400)).toBe("active");
      expect(at(317)).toBe("active");
      // Autoscroll carries the divider past a stationary pointer.
      for (const rect of rects) rect.top += 10;
      boundaryTop += 10;
      expect(at(317)).toBe("pinned");
    },
  );
});

describe("sidebar drag projection", () => {
  it.each([["a2", "a1"]])(
    "restores every row and marker when dragging %s out after hovering %s",
    (active, over) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        marker("active-placeholder"),
        thread("a1", "active"),
        thread("a2", "active"),
        marker("snoozed-header"),
        thread("z", "snoozed"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s", "settled"),
      ];
      const input = {
        items,
        settledOrder: ["z", "s"],
        settledExpanded: true,
        snoozedThreadCount: 1,
      };
      const reordered = preview(input, active, over);
      expect([...reordered.values()].some((transform) => transform?.y !== 0)).toBe(true);

      const restored = preview({ ...input, enabled: false }, active, over);
      for (const transform of restored.values()) expect(transform).toEqual(stationary);

      expect(preview({ ...input, enabled: true }, active, over)).toEqual(reordered);
    },
  );

  const pinned = [
    pinnedHeader,
    thread("p1", "pinned"),
    thread("p2", "pinned"),
    divider,
    thread("a1", "active"),
    settledHeader,
    thread("s1", "settled"),
  ];

  it("keeps the pinned header above the gap when a lower pin moves to the top", () => {
    const result = preview(
      { items: pinned, settledOrder: [], settledExpanded: true },
      "p2",
      sidebarMarkerId("pinned-header"),
    );
    expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
    expect(result.get("p1")).toEqual({ ...stationary, y: 83 });
    expect(result.get(sidebarMarkerId("pinned-divider"))).toEqual(stationary);
    expect(result.get("a1")).toEqual(stationary);
  });

  it.each([["a1", -83, 0]] as const)(
    "opens the active pointer slot over %s without adding an empty pinned row",
    (over, a1Offset, a2Offset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "p", over);
      expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(-83);
      expect(result.get("a1")?.y).toBe(a1Offset);
      expect(result.get("a2")?.y).toBe(a2Offset);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(0);
    },
  );

  it("uses the canonical settled rank and the destination's slim height", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a", "active"),
      settledHeader,
      thread("s1", "settled"),
      thread("s2", "settled"),
    ];
    const result = preview(
      { items, settledOrder: ["s1", "a", "s2"], settledExpanded: true },
      "a",
      "s2",
    );
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-46);
    expect(result.get("s1")?.y).toBe(-46);
    expect(result.get("s2")?.y).toBe(-9);
  });

  it.each([["a1", 83]] as const)(
    "reserves a full card at the pointer slot over %s when a slim row enters Active",
    (over, firstOffset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "s", over);
      expect(result.get("a1")?.y).toBe(firstOffset);
      expect(result.get("a2")?.y).toBe(83);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(83);
    },
  );

  it.each(["active", "settled"] as const)(
    "keeps bottom-pinned shelves in place when %s lists a collapsed group",
    (section) => {
      const collapsed: SidebarListItem[] = [
        { kind: "group", key: "heading", section, group: "G" },
        { kind: "thread", key: "g1", section, group: "G", hidden: true },
      ];
      const items = [
        pinnedHeader,
        divider,
        // Groups list above ungrouped threads in Active.
        ...(section === "active" ? collapsed : []),
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s1", "settled"),
        ...(section === "settled" ? collapsed : []),
      ];
      const isHidden = (item: SidebarListItem) => item.kind === "thread" && item.hidden === true;
      const mounted = layout(
        items.filter((item) => !isHidden(item)),
        "a1",
        "a2",
      );
      // Collapsed members mount no row, so dnd-kit leaves holes; the shelf sits 200px lower.
      const rects: typeof mounted.rects = Array(items.length);
      let next = 0;
      for (const [index, item] of items.entries()) {
        if (isHidden(item)) continue;
        const rect = mounted.rects[next++]!;
        rects[index] =
          index >= items.indexOf(settledHeader)
            ? { ...rect, top: rect.top + 200, bottom: rect.bottom + 200 }
            : rect;
      }
      const strategy = createSidebarSortingStrategy({
        items,
        settledOrder: [],
        settledExpanded: true,
      });
      const a2 = items.findIndex((item) => sidebarListItemId(item) === "a2");
      const args = { ...mounted, rects, activeIndex: a2 - 1, overIndex: a2 };
      expect(strategy({ ...args, index: a2 })?.y).toBe(-83);
      for (const id of [sidebarMarkerId("settled-header"), "s1", "heading"]) {
        expect(
          strategy({ ...args, index: items.findIndex((item) => sidebarListItemId(item) === id) }),
        ).toEqual(stationary);
      }
    },
  );

  it("updates the projection when the target or measured geometry changes", () => {
    const strategy = createSidebarSortingStrategy({
      items: pinned,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(pinned, "p1", "p1");
    expect(strategy({ ...args, index: 2 })?.y).toBe(0);
    const moved = strategy({ ...args, index: 2, overIndex: 4 });
    expect(moved?.y).toBe(-83);
    // A row that keeps its offset keeps its transform object, so the row does not render again.
    expect(strategy({ ...args, index: 2, overIndex: 2 })).toBe(moved);
    const smaller = layout(pinned, "p1", "a1", 0.75);
    expect(strategy({ ...smaller, index: 2 })?.y).toBe(-62.5);
  });

  it("keeps a group heading with its members while a thread or the group moves", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      thread("a", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      { kind: "thread", key: "g2", section: "active", group: "G" },
      settledHeader,
      marker("settled-placeholder"),
    ];
    const input = { items, settledOrder: [], settledExpanded: true };
    // The card drops between the members: the heading and the first member close its gap.
    const joined = preview(input, "a", "g1");
    // The dropped card becomes a 36px outline member, so the rows after it rise by 46px.
    expect(["heading", "g1", "g2"].map((id) => joined.get(id)?.y)).toEqual([-83, -83, -46]);
    // The heading drags both members above the card.
    const lifted = preview(input, "heading", "a");
    expect(["a", "g1", "g2"].map((id) => lifted.get(id)?.y)).toEqual([111, -83, -83]);
  });

  // regression: #52953 a group drag counted an empty shelf's hint and lifted the bottom shelves
  it("keeps bottom-pinned shelves in place while a group moves", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      thread("a", "active"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      settledHeader,
      marker("settled-placeholder"),
    ];
    const strategy = createSidebarSortingStrategy({
      items,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(items, "heading", "a");
    // The shelf sits at the bottom of a taller list, below empty space.
    const rects = args.rects.map((rect, index) =>
      index < 5 ? rect : { ...rect, top: rect.top + 300, bottom: rect.bottom + 300 },
    );
    expect(strategy({ ...args, rects, index: 5 })?.y).toBe(0);
  });
});

describe("mixed-height drag projection", () => {
  const compactCard = (key: string, section: SidebarSection) =>
    thread(key, section, { rowKind: "card-compact", cardKind: "card-compact" });
  const card = (key: string, section: SidebarSection) =>
    thread(key, section, { rowKind: "card", cardKind: "card" });
  const outline = (
    key: string,
    section: SidebarSection,
    group: string,
    cardKind: "card" | "card-compact",
  ) => thread(key, section, { group, rowKind: "outline", cardKind });
  const slim = (key: string, section: SidebarSection, cardKind: "card" | "card-compact") =>
    thread(key, section, { rowKind: "slim", cardKind });
  const heights = (entries: Readonly<Record<string, number>>) => rowHeightLookup(entries);
  const spine = [pinnedHeader, divider];

  it("takes 82px from a provider card, not the neighbouring compact card or outline", () => {
    const items = [
      ...spine,
      heading("G", "active", "G"),
      outline("o1", "active", "G", "card"),
      outline("o2", "active", "G", "card"),
      compactCard("compact", "active"),
      card("provider", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "o1",
      "compact",
      1,
      heights({ G: 36, o1: 54, o2: 54, compact: 58, provider: 82 }),
    );
    expect(result.get("o1")).toEqual(stationary);
    expect(result.get("compact")?.y).toBe(-55);
    expect(result.get("provider")?.y).toBe(28);
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(28);
  });

  it("takes 58px for a compact destination, not the neighbouring provider card", () => {
    const items = [
      ...spine,
      heading("G", "active", "G"),
      outline("o1", "active", "G", "card-compact"),
      outline("o2", "active", "G", "card-compact"),
      card("provider", "active"),
      compactCard("compact", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "o1",
      "provider",
      1,
      heights({ G: 36, o1: 54, o2: 54, provider: 82, compact: 58 }),
    );
    expect(result.get("o1")).toEqual(stationary);
    expect(result.get("provider")?.y).toBe(-55);
    expect(result.get("compact")?.y).toBe(4);
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(4);
  });

  it.each([
    { name: "compact directory card", cardKind: "card-compact" as const, height: 58 },
    { name: "provider card", cardKind: "card" as const, height: 82 },
  ])("uses the destination $name height when a settled slim row enters Active", (row) => {
    const items = [
      ...spine,
      thread("target", "active", { rowKind: row.cardKind, cardKind: row.cardKind }),
      settledHeader,
      slim("s1", "settled", row.cardKind),
      slim("s2", "settled", row.cardKind),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "s1",
      "target",
      1,
      heights({ target: row.height, s1: 36, s2: 36 }),
    );
    expect(result.get("s1")).toEqual(stationary);
    expect(result.get("target")?.y).toBe(row.height + 1);
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(row.height + 1);
    expect(result.get("s2")?.y).toBe(row.height - 36);
  });

  it("drops an outline row out of its group using the destination compact card height", () => {
    const items = [
      ...spine,
      heading("G", "active", "G"),
      outline("o1", "active", "G", "card-compact"),
      compactCard("compact", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "o1",
      "compact",
      1,
      heights({ G: 36, o1: 54, compact: 58 }),
    );
    expect(result.get("compact")?.y).toBe(-92);
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-33);
  });

  it.each([
    { name: "meta line", height: 54, memberOffset: 55, settledOffset: -4 },
    { name: "frameless", height: 36, memberOffset: 37, settledOffset: -22 },
  ])("joins an expanded group using the measured $name outline height", (row) => {
    const items = [
      ...spine,
      heading("G", "active", "G"),
      outline("o1", "active", "G", "card-compact"),
      compactCard("compact", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "compact",
      "o1",
      1,
      heights({ G: 36, o1: row.height, compact: 58 }),
    );
    expect(result.get("compact")).toEqual(stationary);
    expect(result.get("o1")?.y).toBe(row.memberOffset);
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(row.settledOffset);
  });

  it("finds the nearest same-kind row in the drag direction when over the pinned header", () => {
    const items = [
      pinnedHeader,
      card("provider", "pinned"),
      compactCard("compact", "pinned"),
      divider,
      settledHeader,
      slim("s", "settled", "card-compact"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "s",
      sidebarMarkerId("pinned-header"),
      1,
      heights({ provider: 82, compact: 58, s: 36 }),
    );
    expect(result.get("provider")?.y).toBe(59);
    expect(result.get("compact")?.y).toBe(59);
    expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(59);
  });

  it.each([
    { name: "compact directory card", cardKind: "card-compact" as const, height: 58 },
    { name: "provider card", cardKind: "card" as const, height: 82 },
  ])("falls back to the scaled $name height when Pinned has no rows", (row) => {
    const items = [pinnedHeader, divider, settledHeader, slim("s", "settled", row.cardKind)];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "s",
      sidebarMarkerId("pinned-header"),
      1,
      heights({ s: 36 }),
    );
    expect(result.get("s")).toEqual(stationary);
    expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(row.height + 1);
  });

  it("uses zero height when a thread drops into a collapsed group", () => {
    const items = [
      ...spine,
      heading("G", "active", "G", { collapsed: true }),
      compactCard("compact", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "compact",
      "G",
      1,
      heights({ G: 36, compact: 58 }),
    );
    expect(result.get("compact")).toEqual(stationary);
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-58);
  });

  it("waits for measurement instead of borrowing another group's outline height", () => {
    const items = [
      ...spine,
      heading("G", "active", "G"),
      heading("H", "active", "H"),
      outline("h1", "active", "H", "card-compact"),
      compactCard("compact", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview(
      { items, settledOrder: [], settledExpanded: true },
      "compact",
      "G",
      1,
      heights({ G: 36, H: 36, h1: 54, compact: 58 }),
    );
    for (const transform of result.values()) expect(transform).toEqual(stationary);
  });
});

describe("lifted card clearance", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  const apply = (cardTop: number, cardHeight: number, y: number, listTop = 136, offset = 32) =>
    restrictBelowSidebarLabel(
      {
        transform: { ...stationary, y },
        containerNodeRect: rect(listTop, 500),
        draggingNodeRect: rect(cardTop, cardHeight),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      },
      offset,
    );

  // regression: #10453 the label clamp must not swallow drags that are already below it
  it("preserves pointer movement below the label", () => {
    expect(apply(511, 36, -200).y).toBe(-200);
  });
});

describe("carried group rows", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  // A 416px viewport at y=100 over 520px of content; the heading starts at y=442.
  const apply = (y: number, scrollTop: number, carriedHeight = 74) =>
    restrictCarriedRowsToScrollContent(
      {
        transform: { ...stationary, y },
        containerNodeRect: null,
        draggingNodeRect: rect(442, 36),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [{ scrollTop } as Element],
        scrollableAncestorRects: [rect(100, 416)],
        windowRect: null,
      },
      { height: carriedHeight, contentHeight: 520 },
    );

  // regression: #52953 members carried past the content end grew the scroll range without limit
  it("stops the heading where its members reach the end of the scroll content", () => {
    expect(apply(200, 0).y).toBe(620 - 74 - 478);
    expect(apply(200, 104).y).toBe(516 - 74 - 478);
  });

  it("lets a group whose members already run past the fold follow the pointer", () => {
    expect(apply(40, 0).y).toBe(40);
    expect(apply(-40, 0).y).toBe(-40);
  });
});
