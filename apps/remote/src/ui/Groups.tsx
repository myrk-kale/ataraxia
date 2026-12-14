import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** An inset grouped list: a small caption, rows in one elevated rounded card, and an optional note under it. */
export function Group({ title, footer, children, className }: { title?: string; footer?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx("mb-6", className)} aria-label={title}>
      {title ? <h2 className="cg-section-title">{title}</h2> : null}
      <div className="cg-group">{children}</div>
      {footer ? <p className="px-6 pt-2 text-[12.5px] leading-relaxed text-muted">{footer}</p> : null}
    </section>
  );
}

/** One row of a group: optional leading icon, label, and value or control on the right. */
export function Row({
  label,
  icon,
  children,
  stacked = false,
  danger = false,
  onClick,
}: {
  label?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
  stacked?: boolean;
  danger?: boolean;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <span className={clsx("flex min-w-0 items-center gap-3", stacked && "w-full")}>
        {icon ? (
          <span
            aria-hidden="true"
            className={clsx(
              "grid size-8 shrink-0 place-items-center rounded-xl",
              danger ? "bg-del text-red" : "bg-tint text-muted-strong",
            )}
          >
            {icon}
          </span>
        ) : null}
        {label ? (
          <span
            className={clsx(
              "min-w-0",
              danger ? "font-medium text-red" : "font-medium text-ink",
              stacked ? "text-[13px] font-semibold text-muted" : "text-[15px]",
            )}
          >
            {label}
          </span>
        ) : null}
      </span>
      <span className={clsx("flex min-w-0 items-center gap-2", stacked ? (icon ? "w-full pl-11" : "w-full") : "shrink-0 justify-end")}>
        {children ? (
          <span className={clsx("min-w-0 text-[14.5px] text-muted-strong", stacked ? "w-full leading-relaxed" : "text-right")}>
            {children}
          </span>
        ) : null}
        {onClick && !stacked ? (
          <ChevronRight aria-hidden="true" className={clsx("size-4 shrink-0", danger ? "text-red/70" : "text-control")} />
        ) : null}
      </span>
    </>
  );
  const className = clsx(
    "cg-row flex min-h-[56px] w-full gap-2 px-4 py-3 text-left",
    stacked ? "flex-col items-start justify-center" : "items-center justify-between",
  );
  return onClick ? (
    <button type="button" className={className} onClick={onClick}>
      {inner}
    </button>
  ) : (
    <div className={className}>{inner}</div>
  );
}
