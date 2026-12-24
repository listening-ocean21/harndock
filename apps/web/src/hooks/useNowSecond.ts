import { secondTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

import { useOwnerWindow } from "../lib/ownerWindow";
import { visibleClock } from "../lib/visibleClock";

const subscribeNever = () => () => {};
const getZero = () => 0;

export function useNowSecond(live = true): number {
  const clock = visibleClock(secondTick, useOwnerWindow());
  return useSyncExternalStore(
    live ? clock.subscribe : subscribeNever,
    live ? clock.getSnapshot : getZero,
    live ? clock.getSnapshot : getZero,
  );
}
