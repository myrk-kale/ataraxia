import clsx from "clsx";
import { AlertCircle, Check, CircleX, Info, Loader2, ShieldAlert } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { RemoteStatus } from "@ataraxia/remote-core";
import { statusLabel } from "../lib/format";

type Variant = "primary" | "secondary" | "quiet" | "danger" | "ghost";
type Size = "md" | "sm";

const VARIANTS: Record<Variant, string> = {
  primary:
    "cg-btn-primary border border-primary bg-primary font-semibold text-on-primary hover:bg-primary-hover active:scale-[0.98] disabled:opacity-40 disabled:shadow-none disabled:active:scale-100",
  secondary:
    "border border-line-strong bg-panel font-medium text-ink shadow-lift hover:bg-tint active:scale-[0.98] active:bg-line disabled:opacity-40 disabled:shadow-none disabled:active:scale-100",
  quiet:
    "border border-line bg-tint/60 font-medium text-muted-strong hover:border-line-strong hover:bg-tint hover:text-ink active:scale-[0.98] disabled:opacity-40 disabled:active:scale-100",
  danger:
    "cg-btn-primary border border-red bg-red font-semibold text-on-primary hover:opacity-95 active:scale-[0.98] active:opacity-85 disabled:opacity-40 disabled:shadow-none disabled:active:scale-100",
  ghost:
    "border border-transparent bg-transparent font-medium text-muted-strong hover:bg-tint hover:text-ink active:scale-[0.98] active:bg-line disabled:opacity-40 disabled:active:scale-100",
};

const SIZES: Record<Size, string> = {
  md: "min-h-12 rounded-2xl px-5 py-2.5 text-[15px]",
  sm: "min-h-11 rounded-xl px-4 py-2 text-[13.5px]",
};

/** Tactile mobile-first button with subtle inner specular highlight and spring press feedback. */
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
        "inline-flex items-center justify-center gap-2 whitespace-nowrap transition-[background-color,border-color,color,opacity,transform] duration-150",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    />
  );
}

/** Ataraxia's geometric A emblem (the in-app mark, not the app icon). */
export function AtaraxiaMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={clsx("shrink-0", className)}
      height={size}
      viewBox="0 0 64 64"
      width={size}
    >
      <rect fill="var(--cg-primary)" height="64" rx="16" width="64" />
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
    return <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-accent" />;
  }
  if (status === "waiting-permission") {
    return <ShieldAlert aria-hidden="true" className="size-3.5 shrink-0 text-amber-text" />;
  }
  if (status === "failed") {
    return <CircleX aria-hidden="true" className="size-3.5 shrink-0 text-del-fg" />;
  }
  if (selected) {
    return <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent" />;
  }
  return <span aria-hidden="true" className="size-3.5 shrink-0" />;
}

/** A state is words first: the dot only reinforces them (matches desktop `StatusDot`). */
export function StatusDot({ status, label = false }: { status: RemoteStatus; label?: boolean }) {
  const color =
    status === "working" || status === "starting"
      ? "bg-accent text-accent cg-live-pulse"
      : status === "waiting-permission"
        ? "bg-amber text-amber cg-live-pulse"
        : status === "failed"
          ? "bg-red"
          : status === "ready"
            ? "bg-green"
            : "bg-control";
  return (
    <span className="inline-flex items-center gap-2 text-[12.5px] font-medium text-muted">
      <span aria-hidden="true" className={clsx("size-2 rounded-full", color)} />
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
  const Icon = tone === "error" ? AlertCircle : Info;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={clsx(
        "rounded-2xl border p-4 text-[14px] shadow-lift",
        tone === "error"
          ? "border-red/25 bg-del text-del-fg"
          : "border-line bg-panel text-ink",
      )}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={clsx(
            "mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl",
            tone === "error" ? "bg-red/12 text-del-fg" : "bg-tint text-muted-strong",
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-snug">{title}</p>
          {children ? (
            <div className={clsx("mt-1 text-[13.5px] leading-relaxed", tone === "error" ? "text-del-fg/90" : "text-muted-strong")}>
              {children}
            </div>
          ) : null}
          {action ? <div className="mt-4">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}
