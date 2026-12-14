import clsx from "clsx";
import type { ReactNode } from "react";

/** An inset grouped list, as in the iOS Settings: a small caption, rows in one rounded card, a note under it. */
export function Group({ title, footer, children, className }: { title?: string; footer?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx("mb-6", className)} aria-label={title}>
      {title ? <h2 className="cg-section-title">{title}</h2> : null}
      <div className="cg-group">{children}</div>
      {footer ? <p className="px-8 pt-2 text-[12.5px] leading-snug text-muted">{footer}</p> : null}
    </section>
  );
}

/** One row of a group: a label, and a value or a control on the right. */
export function Row({ label, children, stacked = false, danger = false, onClick }: { label?: ReactNode; children?: ReactNode; stacked?: boolean; danger?: boolean; onClick?: () => void }) {
  const inner = (
    <>
      {label ? <span className={clsx("text-[16px]", danger ? "text-red" : "text-ink", stacked && "text-[13px] font-medium text-muted")}>{label}</span> : null}
      {children ? <span className={clsx("min-w-0 text-[16px] text-muted-strong", stacked ? "w-full" : "text-right")}>{children}</span> : null}
    </>
  );
  const className = clsx("cg-row flex min-h-[52px] w-full gap-3 px-4 py-2.5 text-left", stacked ? "flex-col items-start justify-center" : "items-center justify-between");
  return onClick ? (
    <button type="button" className={className} onClick={onClick}>
      {inner}
    </button>
  ) : (
    <div className={className}>{inner}</div>
  );
}
