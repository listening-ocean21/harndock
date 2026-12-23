import { secondTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};
const getZero = () => 0;

export function useNowSecond(live = true): number {
  return useSyncExternalStore(
    live ? secondTick.subscribe : subscribeNever,
    live ? secondTick.getSnapshot : getZero,
    live ? secondTick.getSnapshot : getZero,
  );
}
