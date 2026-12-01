import { useId } from "react";
import type { ProviderKind } from "../lib/workspace";

/**
 * The agents' own marks, as their makers draw them (Claude Code, Codex and opencode), taken from
 * the MIT-licensed @lobehub/icons-static-svg set. They belong to Anthropic, OpenAI and the
 * opencode project, and stand here only to tell which agent is meant. Decorative: the name is
 * always written where it matters.
 */
const CLAUDE_CODE =
  "M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z";
const CODEX_TILE =
  "M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z";
const CODEX_KNOT =
  "M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z";
const OPENCODE =
  "M16 6H8v12h8V6zm4 16H4V2h16v20z";

// Cursor's own logo is not drawn here: a plain pointer stands for it until the licensed mark is added.
const CURSOR = "M5 3l14 8.5-6.2 1.6L9.5 20.5 5 3z";

// Antigravity's own logo is not drawn here either: a plain arch stands for it until the licensed mark is added.
const ANTIGRAVITY = "M12 3l8.5 17H17l-5-10.2L7 20H3.5L12 3z";

const DEMO_TONE = "bg-cg-mark-demo-bg text-cg-mark-demo-fg";

export function ProviderMark({ provider, size = 20 }: { provider: ProviderKind; size?: number }) {
  const gradient = useId();
  if (provider === "fake") {
    return (
      <span
        aria-hidden="true"
        className={`grid flex-none place-items-center rounded-cg-sm font-mono font-semibold ${DEMO_TONE}`}
        style={{ width: size, height: size, fontSize: Math.round(size * 0.55) }}
      >
        D
      </span>
    );
  }
  return (
    <svg
      aria-hidden="true"
      className={`flex-none ${provider === "opencode" || provider === "cursor" || provider === "antigravity" ? "text-cg-ink" : ""}`}
      focusable="false"
      height={size}
      viewBox="0 0 24 24"
      width={size}
    >
      {provider === "claude" ? <path clipRule="evenodd" d={CLAUDE_CODE} fill="#D97757" fillRule="evenodd" /> : null}
      {provider === "codex" ? (
        <>
          <path d={CODEX_TILE} fill="#fff" />
          <path d={CODEX_KNOT} fill={`url(#${gradient})`} />
          <defs>
            <linearGradient gradientUnits="userSpaceOnUse" id={gradient} x1="12" x2="12" y1="3" y2="21">
              <stop stopColor="#B1A7FF" />
              <stop offset=".5" stopColor="#7A9DFF" />
              <stop offset="1" stopColor="#3941FF" />
            </linearGradient>
          </defs>
        </>
      ) : null}
      {provider === "antigravity" ? <path d={ANTIGRAVITY} fill="currentColor" /> : null}
      {provider === "cursor" ? <path d={CURSOR} fill="currentColor" /> : null}
      {provider === "opencode" ? <path clipRule="evenodd" d={OPENCODE} fill="currentColor" fillRule="evenodd" /> : null}
    </svg>
  );
}
