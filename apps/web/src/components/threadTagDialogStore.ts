import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export interface QuickTagRequest {
  readonly threadRef: ScopedThreadRef;
}

let currentRequest: QuickTagRequest | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function openThreadTagDialog(threadRef: ScopedThreadRef) {
  currentRequest = { threadRef };
  notify();
}

export function closeThreadTagDialog() {
  currentRequest = null;
  notify();
}

export function subscribeThreadTagDialog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getThreadTagDialogRequest(): QuickTagRequest | null {
  return currentRequest;
}
