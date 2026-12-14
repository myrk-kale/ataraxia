import clsx from "clsx";
import { Check, CircleX, Loader2, ShieldAlert } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { RemoteStatus } from "@ataraxia/remote-core";
import { statusLabel } from "../lib/format";

type Variant = "primary" | "secondary" | "quiet" | "danger" | "ghost";
type Size = "md" | "sm";

const VARIANTS: Record<Variant, string> = {
  primary:
    "border border-primary bg-primary font-semibold text-on-primary hover:bg-primary-hover active:translate-y-px disabled:opacity-40 disabled:active:translate-y-0",
  secondary:
    "border border-line-strong bg-panel font-medium text-ink hover:bg-tint active:bg-line disabled:opacity-40",
  quiet:
    "border border-line bg-panel font-medium text-muted-strong hover:border-line-strong hover:text-ink active:bg-line disabled:opacity-40",
  danger:
    "border border-red bg-red font-semibold text-on-primary hover:opacity-90 active:opacity-80 disabled:opacity-40",
  ghost:
    "border border-transparent bg-transparent font-medium text-muted-strong hover:bg-tint hover:text-ink active:bg-line disabled:opacity-40",
};

const SIZES: Record<Size, string> = {
  md: "min-h-11 px-4 py-2 text-[14px]",
  sm: "min-h-9 px-3 py-1.5 text-[13px]",
};

/** Mirrors Ataraxia desktop's Button variants (`apps/desktop/src/ui/Button.tsx`). */
export function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return (
    <button
      type={type}
      {...rest}
      className={clsx(
        "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md transition-colors",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    />
  );
}

/** Ataraxia's geometric A emblem from `favicon.svg`. */
export function AtaraxiaMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={clsx("shrink-0", className)}
      height={size}
      viewBox="0 0 64 64"
      width={size}
    >
      <rect fill="var(--cg-primary)" height="64" rx="14" width="64" />
      <g
        fill="none"
        stroke="var(--cg-on-primary)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="9"
        transform="translate(11.25 7) scale(0.5)"
      >
        <path d="M0 100 L41.5 0 L83 100" />
        <path d="M14.94 64 L68.06 64" />
      </g>
    </svg>
  );
}

/** Leading status glyph for session rows — mirrors desktop `SessionsPanel.tsx:RowMark`. */
export function RowMark({ status, selected = false }: { status: RemoteStatus; selected?: boolean }) {
  if (status === "working" || status === "starting" || status === "stopping") {
    return <Loader2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-strong" />;
  }
  if (status === "waiting-permission") {
    return <ShieldAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-amber-text" />;
  }
  if (status === "failed") {
    return <CircleX aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-del-fg" />;
  }
  if (selected) {
    return <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-accent" />;
  }
  return <span aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />;
}

/** A state is words first: the dot only reinforces them (matches desktop `StatusDot`). */
export function StatusDot({ status, label = false }: { status: RemoteStatus; label?: boolean }) {
  const color =
    status === "working" || status === "starting"
      ? "bg-accent"
      : status === "waiting-permission"
        ? "bg-amber"
        : status === "failed"
          ? "bg-red"
          : status === "ready"
            ? "bg-green"
            : "bg-control";
  return (
    <span className="inline-flex items-center gap-1.5 text-[12.5px] text-muted">
      <span aria-hidden="true" className={clsx("size-1.5 rounded-full", color)} />
      {label ? statusLabel(status) : <span className="sr-only">{statusLabel(status)}</span>}
    </span>
  );
}

/** Desktop Ataraxia 3-dot wave loader (`apps/desktop/src/chat/Loader.tsx`). */
export function Loader({ label = "Working" }: { label?: string }) {
  return (
    <span aria-label={label} className="cg-loader text-muted" role="status">
      <span />
      <span />
      <span />
    </span>
  );
}

export function Screen({ children, className }: { children: ReactNode; className?: string }) {
  return <main className={clsx("flex h-full w-full flex-col bg-panel", className)}>{children}</main>;
}

export function Notice({
  tone = "neutral",
  title,
  children,
  action,
}: {
  tone?: "neutral" | "error";
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={clsx(
        "rounded-lg border px-4 py-3 text-[14px]",
        tone === "error" ? "border-red/30 bg-del text-del-fg" : "border-line bg-tint text-ink",
      )}
    >
      <p className="font-semibold">{title}</p>
      {children ? <div className={clsx("mt-1 text-[13.5px]", tone === "error" ? "text-del-fg" : "text-muted-strong")}>{children}</div> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
