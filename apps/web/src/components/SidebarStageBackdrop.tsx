import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentIdentificationMode } from "@t3tools/contracts/settings";
import { useId } from "react";

import { APP_STAGE_LABEL } from "../branding";
import { resolveServerBackedAppStageLabel } from "../branding.logic";
import { primaryServerConfigAtom } from "../state/server";

export type SidebarStageBackdropVariant = "nightly" | "dev";
export type EnvironmentIdentificationPillLabel = "Dev" | "Nightly";

const STAGE_BACKDROP_VIEW_BOX = "0 0 8192 96";
const VECTOR_COMET_VIEW_BOX = "0 0 480 96";

export function resolveSidebarStageBackdropVariant(
  stageLabel: string,
  mode: EnvironmentIdentificationMode = "artwork",
): SidebarStageBackdropVariant | null {
  if (mode === "nightly-artwork") return "nightly";
  if (mode === "dev-artwork") return "dev";
  if (mode !== "artwork") return null;
  const normalized = stageLabel.trim().toLowerCase();
  if (normalized === "nightly") return "nightly";
  if (normalized === "dev") return "dev";
  return null;
}

export function resolveEnvironmentIdentificationPillLabel(
  stageLabel: string,
): EnvironmentIdentificationPillLabel | null {
  const normalized = stageLabel.trim().toLowerCase();
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (normalized === "dev") return "Dev";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- release channel names
  if (normalized === "nightly") return "Nightly";
  return null;
}

export function useEnvironmentStageLabel(): string {
  const primaryServerVersion = useAtomValue(
    primaryServerConfigAtom,
    (config) => config?.environment.serverVersion ?? null,
  );

  return resolveServerBackedAppStageLabel({
    primaryServerVersion,
    fallbackStageLabel: APP_STAGE_LABEL,
  });
}

export function useSidebarStageBackdropVariant(
  mode: EnvironmentIdentificationMode,
): SidebarStageBackdropVariant | null {
  return resolveSidebarStageBackdropVariant(useEnvironmentStageLabel(), mode);
}

export function SidebarStageBackdrop({ variant }: { variant: SidebarStageBackdropVariant }) {
  return (
    <div
      aria-hidden
      className="sidebar-stage-backdrop pointer-events-none absolute inset-x-0 top-0 z-0 h-20 select-none overflow-hidden"
    >
      <StageBackdropArt variant={variant} />
    </div>
  );
}

function StageBackdropArt({ variant }: { variant: SidebarStageBackdropVariant }) {
  return variant === "nightly" ? <NightlySkyArt /> : <VectorCometArt />;
}

export function StageBackdropButtonArt({ variant }: { variant: SidebarStageBackdropVariant }) {
  return variant === "nightly" ? <NightlySkyArt compact /> : <VectorCometArt compact />;
}

const NIGHTLY_STARS: ReadonlyArray<{
  cx: number;
  cy: number;
  r: number;
  opacity: number;
}> = [
  { cx: 14, cy: 10, r: 0.6, opacity: 0.85 },
  { cx: 38, cy: 22, r: 0.4, opacity: 0.55 },
  { cx: 58, cy: 8, r: 0.5, opacity: 0.7 },
  { cx: 84, cy: 16, r: 0.4, opacity: 0.5 },
  { cx: 104, cy: 7, r: 0.6, opacity: 0.8 },
  { cx: 126, cy: 20, r: 0.4, opacity: 0.55 },
  { cx: 148, cy: 11, r: 0.5, opacity: 0.7 },
  { cx: 170, cy: 24, r: 0.4, opacity: 0.5 },
  { cx: 192, cy: 9, r: 0.6, opacity: 0.8 },
  { cx: 214, cy: 18, r: 0.4, opacity: 0.55 },
  { cx: 236, cy: 8, r: 0.5, opacity: 0.7 },
  { cx: 258, cy: 20, r: 0.45, opacity: 0.6 },
  { cx: 278, cy: 11, r: 0.55, opacity: 0.75 },
  { cx: 26, cy: 34, r: 0.4, opacity: 0.45 },
  { cx: 118, cy: 34, r: 0.4, opacity: 0.45 },
  { cx: 202, cy: 32, r: 0.4, opacity: 0.5 },
  { cx: 268, cy: 34, r: 0.4, opacity: 0.45 },
];

const NIGHTLY_SPARKLES: ReadonlyArray<{ x: number; y: number }> = [
  { x: 70, y: 28 },
  { x: 160, y: 36 },
  { x: 246, y: 26 },
];

function NightlySkyArt({ compact = false }: { compact?: boolean }) {
  const idPrefix = useId().replaceAll(":", "");
  const skyId = `${idPrefix}-stage-night-sky`;
  const glowId = `${idPrefix}-stage-night-glow`;
  const cloudId = `${idPrefix}-stage-night-cloud`;
  const softId = `${idPrefix}-stage-night-soft`;
  const starsId = `${idPrefix}-stage-night-stars`;
  const glowsId = `${idPrefix}-stage-night-glows`;

  return (
    <svg
      data-stage-art="nightly"
      className="h-full w-full"
      fill="none"
      preserveAspectRatio="xMinYMin slice"
      viewBox={compact ? "96 0 8192 96" : STAGE_BACKDROP_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          id={skyId}
          x1="24"
          y1="0"
          x2="264"
          y2="96"
          gradientUnits="userSpaceOnUse"
          spreadMethod="reflect"
        >
          <stop style={{ stopColor: "var(--stage-night-bottom)" }} />
          <stop offset="0.5" style={{ stopColor: "var(--stage-night-mid)" }} />
          <stop offset="1" style={{ stopColor: "var(--stage-night-top)" }} />
        </linearGradient>
        <radialGradient
          id={glowId}
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(216 18) rotate(137) scale(120 84)"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-night-glow-highlight)" }} stopOpacity="0.4" />
          <stop
            offset="0.5"
            style={{ stopColor: "var(--stage-night-glow-secondary)" }}
            stopOpacity="0.16"
          />
          <stop offset="1" style={{ stopColor: "var(--stage-night-bottom)" }} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={cloudId} x1="0" y1="60" x2="288" y2="96" gradientUnits="userSpaceOnUse">
          <stop style={{ stopColor: "var(--stage-night-highlight)" }} stopOpacity="0.5" />
          <stop
            offset="0.52"
            style={{ stopColor: "var(--stage-night-secondary)" }}
            stopOpacity="0.62"
          />
          <stop offset="1" style={{ stopColor: "var(--stage-night-tertiary)" }} stopOpacity="0.5" />
        </linearGradient>
        <filter id={softId} x="-24" y="-24" width="336" height="144" filterUnits="userSpaceOnUse">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <pattern id={starsId} width="288" height="96" patternUnits="userSpaceOnUse">
          <g style={{ fill: "var(--stage-night-line)" }}>
            {NIGHTLY_STARS.map((star) => (
              <circle
                key={`${star.cx}-${star.cy}`}
                cx={star.cx}
                cy={star.cy}
                r={star.r}
                fillOpacity={star.opacity}
              />
            ))}
          </g>
          <g
            style={{ stroke: "var(--stage-night-sparkle)" }}
            strokeLinecap="round"
            strokeOpacity="0.7"
            strokeWidth="0.6"
          >
            {NIGHTLY_SPARKLES.map((sparkle) => (
              <g key={`${sparkle.x}-${sparkle.y}`}>
                <path d={`M${sparkle.x - 1.5} ${sparkle.y}H${sparkle.x + 1.5}`} />
                <path d={`M${sparkle.x} ${sparkle.y - 1.5}V${sparkle.y + 1.5}`} />
              </g>
            ))}
          </g>
        </pattern>
        <pattern id={glowsId} width="640" height="96" patternUnits="userSpaceOnUse">
          <rect width="640" height="96" fill={`url(#${glowId})`} />
        </pattern>
      </defs>

      <rect width="100%" height="96" fill={`url(#${skyId})`} />
      <rect width="100%" height="96" fill={`url(#${glowsId})`} />
      <rect width="100%" height="96" fill={`url(#${starsId})`} />

      <g filter={`url(#${softId})`}>
        <path
          d="M-12 88C-12 74 0 63 14 63C18 50 30 41 44 41C58 41 70 49 74 62C79 57 86 54 94 54C110 54 123 66 124 82C132 83 138 88 141 96H-12V88Z"
          fill={`url(#${cloudId})`}
        />
      </g>
      <g filter={`url(#${softId})`}>
        <path
          d="M150 96C151 84 161 75 173 75C176 64 186 57 198 57C210 57 220 64 223 75C231 75 238 80 241 87C250 87 257 91 260 96H150Z"
          fill={`url(#${cloudId})`}
          fillOpacity="0.8"
        />
      </g>
    </svg>
  );
}

const VECTOR_COMET_STARS: ReadonlyArray<{
  cx: number;
  cy: number;
  r: number;
  opacity: number;
}> = [
  { cx: 24, cy: 15, r: 0.55, opacity: 0.42 },
  { cx: 58, cy: 37, r: 0.4, opacity: 0.3 },
  { cx: 92, cy: 18, r: 0.5, opacity: 0.36 },
  { cx: 126, cy: 43, r: 0.4, opacity: 0.28 },
  { cx: 150, cy: 12, r: 0.55, opacity: 0.42 },
  { cx: 184, cy: 33, r: 0.4, opacity: 0.38 },
  { cx: 214, cy: 8, r: 0.5, opacity: 0.5 },
  { cx: 256, cy: 49, r: 0.45, opacity: 0.36 },
  { cx: 286, cy: 16, r: 0.5, opacity: 0.46 },
  { cx: 324, cy: 66, r: 0.4, opacity: 0.32 },
  { cx: 392, cy: 14, r: 0.55, opacity: 0.5 },
  { cx: 430, cy: 41, r: 0.65, opacity: 0.46 },
  { cx: 456, cy: 19, r: 0.45, opacity: 0.42 },
  { cx: 444, cy: 78, r: 0.4, opacity: 0.26 },
];

function VectorCometArt({ compact = false }: { compact?: boolean }) {
  const idPrefix = useId().replaceAll(":", "");
  const skyId = `${idPrefix}-stage-comet-sky`;
  const haloId = `${idPrefix}-stage-comet-halo`;
  const violetId = `${idPrefix}-stage-comet-violet`;
  const tailLongId = `${idPrefix}-stage-comet-tail-long`;
  const tailTopId = `${idPrefix}-stage-comet-tail-top`;
  const tailBottomId = `${idPrefix}-stage-comet-tail-bottom`;
  const orbId = `${idPrefix}-stage-comet-orb`;
  const streakId = `${idPrefix}-stage-comet-streak`;

  return (
    <svg
      data-stage-art="vector-comet"
      className="h-full w-full"
      fill="none"
      preserveAspectRatio={compact ? "xMidYMid slice" : "xMinYMid slice"}
      viewBox={compact ? "330 0 64 64" : VECTOR_COMET_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={skyId} x1="0" y1="8" x2="480" y2="96" gradientUnits="userSpaceOnUse">
          <stop style={{ stopColor: "var(--stage-comet-sky-base)" }} />
          <stop offset="0.54" style={{ stopColor: "var(--stage-comet-sky-mid)" }} />
          <stop offset="1" style={{ stopColor: "var(--stage-comet-sky-edge)" }} />
        </linearGradient>
        <radialGradient
          id={haloId}
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(362 27) rotate(116) scale(134 86)"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-halo-highlight)" }} stopOpacity="0.36" />
          <stop
            offset="0.42"
            style={{ stopColor: "var(--stage-comet-halo-secondary)" }}
            stopOpacity="0.17"
          />
          <stop offset="1" style={{ stopColor: "var(--stage-comet-fade)" }} stopOpacity="0" />
        </radialGradient>
        <radialGradient
          id={violetId}
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(154 84) rotate(-12) scale(190 76)"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-violet-start)" }} stopOpacity="0.25" />
          <stop
            offset="0.55"
            style={{ stopColor: "var(--stage-comet-violet-mid)" }}
            stopOpacity="0.09"
          />
          <stop offset="1" style={{ stopColor: "var(--stage-comet-fade)" }} stopOpacity="0" />
        </radialGradient>
        <linearGradient
          id={tailLongId}
          x1="156"
          y1="63"
          x2="372"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-tail-long-start)" }} stopOpacity="0.2" />
          <stop
            offset="0.42"
            style={{ stopColor: "var(--stage-comet-tail-long-mid)" }}
            stopOpacity="0.58"
          />
          <stop
            offset="0.72"
            style={{ stopColor: "var(--stage-comet-tail-rose)" }}
            stopOpacity="0.8"
          />
          <stop
            offset="1"
            style={{ stopColor: "var(--stage-comet-tail-gold)" }}
            stopOpacity="0.94"
          />
        </linearGradient>
        <linearGradient
          id={tailTopId}
          x1="204"
          y1="24"
          x2="362"
          y2="22"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-tail-top-start)" }} stopOpacity="0.1" />
          <stop
            offset="0.58"
            style={{ stopColor: "var(--stage-comet-tail-top-mid)" }}
            stopOpacity="0.62"
          />
          <stop
            offset="1"
            style={{ stopColor: "var(--stage-comet-tail-gold)" }}
            stopOpacity="0.8"
          />
        </linearGradient>
        <linearGradient
          id={tailBottomId}
          x1="228"
          y1="68"
          x2="372"
          y2="32"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-tail-bottom-start)" }} stopOpacity="0.18" />
          <stop
            offset="0.62"
            style={{ stopColor: "var(--stage-comet-tail-rose)" }}
            stopOpacity="0.65"
          />
          <stop
            offset="1"
            style={{ stopColor: "var(--stage-comet-tail-bottom-end)" }}
            stopOpacity="0.8"
          />
        </linearGradient>
        <linearGradient
          id={streakId}
          x1="186"
          y1="67"
          x2="346"
          y2="35"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-streak-start)" }} stopOpacity="0.1" />
          <stop
            offset="0.55"
            style={{ stopColor: "var(--stage-comet-streak-mid)" }}
            stopOpacity="0.7"
          />
          <stop offset="1" style={{ stopColor: "var(--stage-comet-gold)" }} stopOpacity="0.85" />
        </linearGradient>
        <radialGradient
          id={orbId}
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(358 23) rotate(48) scale(19)"
          gradientUnits="userSpaceOnUse"
        >
          <stop style={{ stopColor: "var(--stage-comet-white)" }} />
          <stop offset="0.42" style={{ stopColor: "var(--stage-comet-orb-mid)" }} />
          <stop offset="0.78" style={{ stopColor: "var(--stage-comet-orb-warm)" }} />
          <stop offset="1" style={{ stopColor: "var(--stage-comet-orb-end)" }} />
        </radialGradient>
      </defs>

      <rect width="480" height="96" fill={`url(#${skyId})`} />
      <rect width="480" height="96" fill={`url(#${violetId})`} />
      <rect width="480" height="96" fill={`url(#${haloId})`} />

      <g style={{ fill: "var(--stage-comet-star)" }}>
        {VECTOR_COMET_STARS.map((star) => (
          <circle
            key={`${star.cx}-${star.cy}`}
            cx={star.cx}
            cy={star.cy}
            r={star.r}
            fillOpacity={star.opacity}
          />
        ))}
      </g>

      <path
        d="M362 17.5C318 27 251 36 156 63C222 59 289 54 349 38C359 35 368 31 374 25L362 17.5Z"
        fill={`url(#${tailLongId})`}
      />
      <path
        d="M363 19C322 14 270 14 204 24C262 23 316 27 361 30L363 19Z"
        fill={`url(#${tailTopId})`}
      />
      <path
        d="M368 29C327 42 286 53 228 68C282 61 332 49 378 34L368 29Z"
        fill={`url(#${tailBottomId})`}
      />
      <path
        d="M346 35C292 45 234 54 186 67"
        stroke={`url(#${streakId})`}
        strokeLinecap="round"
        strokeOpacity="0.52"
        strokeWidth="0.8"
      />

      <circle
        cx="362"
        cy="27"
        r="22"
        style={{ fill: "var(--stage-comet-glow)" }}
        fillOpacity="0.07"
      />
      <circle cx="362" cy="27" r="10.5" fill={`url(#${orbId})`} />
      <circle
        cx="359"
        cy="23.5"
        r="2.3"
        style={{ fill: "var(--stage-comet-white)" }}
        fillOpacity="0.66"
      />

      <path
        d="M238 4C240 13 244 17 253 18C244 19 240 23 238 32C236 23 232 19 223 18C232 17 236 13 238 4Z"
        style={{ fill: "var(--stage-comet-gold)" }}
        fillOpacity="0.82"
      />
      <path
        d="M442 56C443 61 445 62 450 63C445 64 443 65 442 70C441 65 439 64 434 63C439 62 441 61 442 56Z"
        style={{ fill: "var(--stage-comet-gold)" }}
        fillOpacity="0.42"
      />
    </svg>
  );
}
