import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isValidThreadTag, MAX_THREAD_TAGS } from "@t3tools/contracts/threadTags";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, msg } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentScope } from "../state/session";
import { readThreadShell } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import {
  closeThreadTagDialog,
  getThreadTagDialogRequest,
  subscribeThreadTagDialog,
  type QuickTagRequest,
} from "./threadTagDialogStore";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";

export function ThreadTagDialogHost() {
  const request = useSyncExternalStore(subscribeThreadTagDialog, getThreadTagDialogRequest);
  if (!request) return null;
  return <ThreadTagDialog request={request} close={closeThreadTagDialog} />;
}

function ThreadTagDialog(props: { readonly request: QuickTagRequest; readonly close: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const [tagText, setTagText] = useState("");
  const [busy, setBusy] = useState(false);

  const trimmed = tagText.trim();
  const valid = trimmed.length > 0 && isValidThreadTag(trimmed);

  const handleSubmit = async () => {
    if (!valid || busy) return;
    const { threadRef } = props.request;
    const shell = readThreadShell(threadRef);
    const currentTags = shell?.tags ?? [];
    if (currentTags.length >= MAX_THREAD_TAGS && !currentTags.includes(trimmed)) {
      toastManager.add({
        type: "error",
        title: m(msg("Tag limit reached")),
        description: m(msg`A thread can have at most ${{ count: MAX_THREAD_TAGS }} tags.`),
      });
      return;
    }

    setBusy(true);
    try {
      const canWriteSettings = readEnvironmentScope(
        threadRef.environmentId,
        AuthSettingsWriteScope,
      );
      if (canWriteSettings) {
        await runAtomCommand(appAtomRegistry, serverEnvironment.updateThreadTagPresets, {
          environmentId: threadRef.environmentId,
          input: { type: "add", tag: trimmed },
        });
      }
      const result = await runAtomCommand(appAtomRegistry, threadEnvironment.setTag, {
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          tag: trimmed,
          tagged: true,
          expectedTags: currentTags,
        },
      });
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: m(msg("Failed to add tag")),
          description: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      props.close();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && props.close()}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Add tag</T>
          </DialogTitle>
          <DialogDescription>
            <T>Create a tag for this thread. If permitted, it is also saved to your tag presets.</T>
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <DialogPanel>
            <Input
              autoFocus
              value={tagText}
              maxLength={64}
              onChange={(event) => setTagText(event.target.value)}
              placeholder={gt`Tag name`}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={props.close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              <T>Add</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
