import { createCloudLinkCommands } from "@t3tools/client-runtime/cloud-link";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime";
import { resolveCloudPublicConfig } from "./publicConfig";
import { ensureRelayClientAvailable } from "./relayClientInstall";
import { getMessages } from "~/i18n/messages";

export const cloudLinkCommands = createCloudLinkCommands(
  connectionAtomRuntime,
  "web",
  Effect.map(
    Effect.promise(() => getMessages()),
    (m) => ({
      relayUrl: resolveCloudPublicConfig().relayUrl,
      m,
      prepareTunnel: ensureRelayClientAvailable,
    }),
  ),
);

export const {
  link: linkEnvironment,
  unlink: unlinkEnvironment,
  updatePreferences: updateEnvironmentPreferences,
  checkReachability,
  readLinkState,
} = cloudLinkCommands;
