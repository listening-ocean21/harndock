import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import { usageBalancePresentation } from "@t3tools/shared/usageLimitsCopy";
import { msg, T, useMessages } from "gt-react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";

export const DSH_BALANCE_GATEWAY_NOTE = msg(
  "Third-party gateways used through DSH do not expose a balance API yet. Their token usage is still counted in Usage.",
);

export function UsageBalance({
  limits,
  compact = false,
  showGatewayNote = true,
}: {
  readonly limits: ServerProviderUsageLimits;
  readonly compact?: boolean;
  readonly showGatewayNote?: boolean;
}) {
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const presentation = usageBalancePresentation(limits, m);
  if (!presentation) return null;
  const gatewayNote = showGatewayNote ? (
    <p className="text-xs text-muted-foreground">{m(DSH_BALANCE_GATEWAY_NOTE)}</p>
  ) : null;
  if (limits.needsUsageAccess) {
    return (
      <div className={cn("flex flex-col", compact ? "gap-1" : "gap-2")}>
        {presentation.notice ? (
          <p className="text-xs text-warning-foreground">{presentation.notice}</p>
        ) : null}
        {gatewayNote}
      </div>
    );
  }
  const unavailable = m(msg("Unavailable"));
  const updatedAt =
    presentation.status === "stale" && presentation.updatedAt
      ? m(
          msg`Last successful update ${{
            time: formatDateTimeTimestamp(presentation.updatedAt, timestampFormat),
          }}`,
        )
      : null;
  return (
    <div className={cn("flex flex-col", compact ? "gap-1" : "gap-2")}>
      <span className={cn("font-medium text-foreground", compact ? "text-xs" : "text-sm")}>
        <T>Official DeepSeek API balance</T>
      </span>
      <dl className={cn("flex flex-col", compact ? "gap-0.5" : "gap-1")}>
        <div className="flex items-baseline justify-between gap-3 text-xs">
          <dt className="text-muted-foreground">
            <T>Total balance</T>
          </dt>
          <dd
            className={cn(
              "font-medium text-foreground tabular-nums",
              compact ? "text-xs" : "text-base",
            )}
          >
            {presentation.total ?? unavailable}
          </dd>
        </div>
        {presentation.toppedUp !== null ? (
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <dt className="text-muted-foreground">
              <T>Topped-up balance</T>
            </dt>
            <dd className="text-foreground tabular-nums">{presentation.toppedUp}</dd>
          </div>
        ) : null}
        {presentation.granted !== null ? (
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <dt className="text-muted-foreground">
              <T>Granted balance</T>
            </dt>
            <dd className="text-foreground tabular-nums">{presentation.granted}</dd>
          </div>
        ) : null}
      </dl>
      {updatedAt ? <p className="text-xs text-muted-foreground">{updatedAt}</p> : null}
      {presentation.notice ? (
        <p className="text-xs text-warning-foreground">{presentation.notice}</p>
      ) : null}
      {gatewayNote}
    </div>
  );
}
