import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { memo } from "react";

import type { AppModelOption } from "../../modelSelection";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  resolveProviderInstanceInitials,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { cn } from "~/lib/utils";
import { providerClients } from "../settings/providerDriverMeta";
import { Badge } from "../ui/badge";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { useComposerMenuState } from "./useComposerMenuState";

interface AgentGroup {
  readonly key: string;
  readonly label: string;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly representative: ProviderInstanceEntry;
}

function groupKeyForEntry(entry: ProviderInstanceEntry): string {
  if (entry.driverKind === "acpRegistry") {
    return entry.acpRegistryAgentId
      ? `acpRegistry:${entry.acpRegistryAgentId}`
      : `acpRegistry:instance:${entry.instanceId}`;
  }
  return entry.driverKind;
}

function groupLabelForEntries(entries: ReadonlyArray<ProviderInstanceEntry>): string {
  const first = entries[0]!;
  if (entries.length === 1) return first.displayName;
  if (first.driverKind === "acpRegistry") {
    return first.displayName;
  }
  return providerClients.get(first.driverKind)?.label ?? first.displayName;
}

function isEntryCompatibleWithLock(
  entry: ProviderInstanceEntry,
  lockedProvider: ProviderDriverKind | null,
  lockedContinuationGroupKey: string | null,
): boolean {
  if (lockedProvider === null) return true;
  if (lockedContinuationGroupKey !== null && entry.continuationGroupKey !== undefined) {
    return entry.continuationGroupKey === lockedContinuationGroupKey;
  }
  return entry.driverKind === lockedProvider;
}

function resolvePreferredModelForEntry(
  entry: ProviderInstanceEntry,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null,
): string | null {
  const options = modelOptionsByInstance.get(entry.instanceId) ?? [];
  const selectable = options.filter(
    (option) =>
      !option.isUnavailable &&
      !(entry.driverKind === "antigravity" && option.slug === ANTIGRAVITY_DEFAULT_MODEL) &&
      (getModelDisabledReason?.(entry.instanceId, option.slug) ?? null) === null,
  );
  const preferred =
    selectable.find((option) => option.isDefault) ??
    selectable[0] ??
    options.find((option) => option.isDefault && !option.isUnavailable) ??
    options[0];
  return (
    preferred?.slug ??
    entry.models.find((model) => model.isDefault)?.slug ??
    entry.models[0]?.slug ??
    null
  );
}

export const ComposerAgentPicker = memo(function ComposerAgentPicker(props: {
  activeInstanceId: ProviderInstanceId;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey: string | null;
  multipleModelsEnabled: boolean;
  multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  routeKind: "draft" | "server";
  size?: ComposerControlSize;
  hidden?: boolean;
  disabled?: boolean;
  iconClassName?: string;
  instanceIndicatorBackground?: string;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onSelectAgent: (instanceId: ProviderInstanceId, model: string) => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  onAddProvider?: () => void;
}) {
  const gt = useGT();
  const size = props.size ?? "sm";
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);

  const visibleEntries = props.instanceEntries.filter(
    (entry) =>
      isProviderInstancePickerVisible(entry) || entry.instanceId === props.activeInstanceId,
  );

  const groups: ReadonlyArray<AgentGroup> = (() => {
    const byKey = new Map<string, ProviderInstanceEntry[]>();
    for (const entry of visibleEntries) {
      const key = groupKeyForEntry(entry);
      const bucket = byKey.get(key);
      if (bucket) bucket.push(entry);
      else byKey.set(key, [entry]);
    }
    return [...byKey.entries()].map(([key, entries]) => ({
      key,
      label: groupLabelForEntries(entries),
      entries,
      representative:
        entries.find((entry) => entry.instanceId === props.activeInstanceId) ??
        entries.find((entry) => entry.isDefault) ??
        entries[0]!,
    }));
  })();

  const activeEntry =
    visibleEntries.find((entry) => entry.instanceId === props.activeInstanceId) ??
    props.instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId) ??
    null;

  const multiAgentEntries = (() => {
    if (
      !props.multipleModelsEnabled ||
      !props.multipleModelSelections ||
      props.multipleModelSelections.length <= 1
    ) {
      return null;
    }
    const seen = new Set<ProviderInstanceId>();
    const entries: ProviderInstanceEntry[] = [];
    for (const selection of props.multipleModelSelections) {
      if (seen.has(selection.instanceId)) continue;
      seen.add(selection.instanceId);
      const entry = props.instanceEntries.find(
        (candidate) => candidate.instanceId === selection.instanceId,
      );
      if (entry) entries.push(entry);
    }
    return entries.length > 1 ? entries : null;
  })();

  if (!activeEntry && !multiAgentEntries) return null;

  const showInstanceBadge =
    activeEntry !== null && shouldShowInstanceBadge(activeEntry, props.instanceEntries);
  const instanceBadgeText =
    activeEntry !== null && showInstanceBadge
      ? resolveProviderInstanceInitials(activeEntry, props.instanceEntries)
      : undefined;
  const triggerLabel = multiAgentEntries
    ? gt`${plural(
        { count: multiAgentEntries.length },
        {
          one: part`${{ count: multiAgentEntries.length }} agent`,
          other: part`${{ count: multiAgentEntries.length }} agents`,
        },
      )}`
    : (activeEntry?.displayName ?? gt`Agent`);

  const handlePickEntry = (entry: ProviderInstanceEntry) => {
    if (props.disabled) return;
    if (!isProviderInstancePickerReady(entry)) {
      props.onOpenProviderSetup?.(entry.instanceId);
      setOpen(false);
      return;
    }
    const model = resolvePreferredModelForEntry(
      entry,
      props.modelOptionsByInstance,
      props.getModelDisabledReason,
    );
    if (model === null) {
      props.onOpenProviderSetup?.(entry.instanceId);
      setOpen(false);
      return;
    }
    props.onSelectAgent(entry.instanceId, model);
    setOpen(false);
  };

  const renderInstanceItem = (entry: ProviderInstanceEntry) => {
    const isSelected = !multiAgentEntries && entry.instanceId === props.activeInstanceId;
    const isReady = isProviderInstancePickerReady(entry);
    const isLockedOut = !isEntryCompatibleWithLock(
      entry,
      props.lockedProvider,
      props.lockedContinuationGroupKey,
    );
    const entryShowBadge = shouldShowInstanceBadge(entry, props.instanceEntries);
    const entryBadgeText = entryShowBadge
      ? resolveProviderInstanceInitials(entry, props.instanceEntries)
      : undefined;

    return (
      <MenuItem
        key={entry.instanceId}
        disabled={isLockedOut}
        onClick={() => handlePickEntry(entry)}
      >
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          accentColor={entry.accentColor}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          showBadge={entryShowBadge}
          badgeText={entryBadgeText}
          size="compact"
          className="size-4"
          iconClassName="size-4 mx-0!"
          indicatorBackground="var(--popover)"
        />
        <span className="min-w-0 flex-1 truncate">{entry.displayName}</span>
        {!isReady ? (
          <Badge variant="outline" size="sm" className="shrink-0">
            {entry.status === "error" ? <T>Unavailable</T> : <T>Not ready</T>}
          </Badge>
        ) : null}
        {isSelected ? (
          <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />
        ) : null}
      </MenuItem>
    );
  };

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  data-composer-agent-picker="true"
                  size={size}
                  disabled={props.disabled}
                  className="ps-1.5"
                  aria-label={gt`Agent: ${{ agent: triggerLabel }}`}
                />
              }
            />
          }
        >
          {multiAgentEntries ? (
            <span className="flex shrink-0 items-center -space-x-1" aria-hidden="true">
              {multiAgentEntries.slice(0, 3).map((entry) => (
                <ProviderInstanceIcon
                  key={entry.instanceId}
                  driverKind={entry.driverKind}
                  displayName={entry.displayName}
                  accentColor={entry.accentColor}
                  acpRegistryAgentId={entry.acpRegistryAgentId}
                  acpRegistryIconUrl={entry.acpRegistryIconUrl}
                  size="compact"
                  className="size-4 rounded-full bg-(--chat-composer-glass-surface,var(--background)) ring-2 ring-(--chat-composer-glass-surface,var(--background))"
                  iconClassName="size-3.5 mx-0!"
                />
              ))}
            </span>
          ) : activeEntry ? (
            <ProviderInstanceIcon
              driverKind={activeEntry.driverKind}
              displayName={activeEntry.displayName}
              accentColor={activeEntry.accentColor}
              acpRegistryAgentId={activeEntry.acpRegistryAgentId}
              acpRegistryIconUrl={activeEntry.acpRegistryIconUrl}
              showBadge={showInstanceBadge}
              badgeText={instanceBadgeText}
              size="compact"
              className="h-4"
              iconClassName={cn("size-4 mx-0!", props.iconClassName)}
              indicatorBackground={props.instanceIndicatorBackground ?? "var(--contrast-input)"}
            />
          ) : null}
          <span data-composer-control-label className="max-w-32 truncate">
            {triggerLabel}
          </span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
        </TooltipTrigger>
        <TooltipPopup side="top">{gt`Switch agent: ${{ agent: triggerLabel }}`}</TooltipPopup>
      </Tooltip>

      <MenuPopup align="start" className="min-w-56" {...composerFloatingLayerProps}>
        <MenuGroup>
          <MenuGroupLabel>
            <T>Agent</T>
          </MenuGroupLabel>
          {groups.map((group) => {
            if (group.entries.length === 1) {
              return renderInstanceItem(group.entries[0]!);
            }
            const hasSelected =
              !multiAgentEntries &&
              group.entries.some((entry) => entry.instanceId === props.activeInstanceId);
            const allLockedOut = group.entries.every(
              (entry) =>
                !isEntryCompatibleWithLock(
                  entry,
                  props.lockedProvider,
                  props.lockedContinuationGroupKey,
                ),
            );
            return (
              <MenuSub key={group.key}>
                <MenuSubTrigger disabled={allLockedOut}>
                  <ProviderInstanceIcon
                    driverKind={group.representative.driverKind}
                    displayName={group.label}
                    acpRegistryAgentId={group.representative.acpRegistryAgentId}
                    acpRegistryIconUrl={group.representative.acpRegistryIconUrl}
                    size="compact"
                    className="size-4"
                    iconClassName="size-4 mx-0!"
                    indicatorBackground="var(--popover)"
                  />
                  <span className="min-w-0 flex-1 truncate">{group.label}</span>
                  {hasSelected ? (
                    <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />
                  ) : null}
                </MenuSubTrigger>
                <MenuSubPopup className="min-w-48">
                  {group.entries.map((entry) => renderInstanceItem(entry))}
                </MenuSubPopup>
              </MenuSub>
            );
          })}
        </MenuGroup>

        {props.onAddProvider ? (
          <>
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                setOpen(false);
                props.onAddProvider?.();
              }}
            >
              <PlusIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <span className="text-muted-foreground">
                <T>Add provider</T>
              </span>
            </MenuItem>
          </>
        ) : null}

        <MenuSeparator />
        <div className="px-2 py-1 text-2xs leading-snug text-muted-foreground">
          {props.routeKind === "draft" ? (
            <T>New conversations will use the selected agent.</T>
          ) : (
            <T>Switch agent for this conversation.</T>
          )}
        </div>
      </MenuPopup>
    </Menu>
  );
});
