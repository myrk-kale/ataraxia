import clsx from "clsx";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { RemoteStatus } from "@ataraxia/remote-core";
import { statusLabel } from "../lib/format";

export function Button({
  variant = "secondary",
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  return (
    <button
      {...rest}
      className={clsx(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-[15px] font-medium transition-colors",
        variant === "primary" && "bg-primary text-on-primary active:opacity-80",
        variant === "secondary" && "border border-line-strong bg-panel text-ink active:bg-tint",
        variant === "danger" && "border border-line-strong bg-panel text-red active:bg-del",
        variant === "ghost" && "text-muted-strong active:bg-tint",
        className,
      )}
    />
  );
}

/** A state is words first: the dot only reinforces them. */
export function StatusDot({ status, label = false }: { status: RemoteStatus; label?: boolean }) {
  const color =
    status === "working" || status === "starting"
      ? "bg-accent"
      : status === "waiting-permission"
        ? "bg-amber"
        : status === "failed"
          ? "bg-red"
          : "bg-control";
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-strong">
      <span aria-hidden className={clsx("size-2 rounded-full", color)} />
      {label ? statusLabel(status) : <span className="sr-only">{statusLabel(status)}</span>}
    </span>
  );
}

export function Typing() {
  return (
    <span aria-label="Working" className="inline-flex gap-1 py-2" role="status">
      <span className="typing-dot size-1.5 rounded-full bg-muted" />
      <span className="typing-dot size-1.5 rounded-full bg-muted" />
      <span className="typing-dot size-1.5 rounded-full bg-muted" />
    </span>
  );
}

export function Screen({ children, className }: { children: ReactNode; className?: string }) {
  return <main className={clsx("mx-auto flex h-full w-full max-w-2xl flex-col", className)}>{children}</main>;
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
        "rounded-lg border px-4 py-3 text-[15px]",
        tone === "error" ? "border-red/40 bg-del" : "border-line bg-tint",
      )}
    >
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-1 text-muted-strong">{children}</div> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
