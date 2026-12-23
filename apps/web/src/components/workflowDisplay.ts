import type { Msg } from "gt-react";
import { msg } from "gt-react";

import type {
  WorkflowAgentDisplayState,
  WorkflowRunDisplayStatus,
} from "@t3tools/client-runtime/state/workflow-details";

const active = msg({ context: "workflow status" })`Active`;
const running = msg({ context: "workflow agent status" })`Running`;
const queued = msg({ context: "workflow agent status" })`Queued`;
const completed = msg({ context: "workflow status" })`Completed`;
const failed = msg({ context: "workflow status" })`Failed`;
const stopped = msg({ context: "workflow status" })`Stopped`;
const idle = msg({ context: "workflow status" })`Idle`;

export const WORKFLOW_STATUS_MSG = {
  active,
  completed,
  failed,
  stopped,
  neutral: idle,
} satisfies Record<WorkflowRunDisplayStatus, string | Msg>;

export const WORKFLOW_AGENT_STATE_MSG = {
  queued,
  running,
  completed,
  failed,
  stopped,
} satisfies Record<WorkflowAgentDisplayState, string | Msg>;

export const WORKFLOW_STATUS_DOT_CLASS: Record<WorkflowRunDisplayStatus, string> = {
  active: "bg-primary",
  completed: "bg-success",
  failed: "bg-destructive",
  stopped: "bg-muted-foreground",
  neutral: "bg-muted-foreground/45",
};

export const WORKFLOW_AGENT_STATE_DOT_CLASS: Record<WorkflowAgentDisplayState, string> = {
  queued: "bg-muted-foreground/45",
  running: "bg-primary",
  completed: "bg-success",
  failed: "bg-destructive",
  stopped: "bg-muted-foreground",
};
