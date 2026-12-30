import { getMessages as getGtMessages, type M, type Msg } from "gt-react";

import { brandText } from "./brand";

export type MessageResolver = M;

export async function getMessages(): Promise<MessageResolver> {
  const resolve = await getGtMessages();
  return ((message, values) => {
    const rendered = resolve(message, values);
    return typeof rendered === "string" ? brandText(rendered) : rendered;
  }) as MessageResolver;
}

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;
