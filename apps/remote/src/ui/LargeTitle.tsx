import clsx from "clsx";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePullToRefresh } from "../lib/pullToRefresh";

/**
 * A phone screen in the iOS manner: a frosted compact bar on top, a large title that scrolls away
 * and hands its name to the bar, and a pull at the top to refresh when the screen has live data.
 */
export function LargeTitleScreen({
  title,
  leading,
  trailing,
  below,
  children,
  onRefresh,
  refreshDisabled = false,
  bar,
  className,
}: {
  title: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Under the large title, scrolling with it: a search field, a filter. */
  below?: ReactNode;
  children: ReactNode;
  onRefresh?: () => Promise<unknown>;
  refreshDisabled?: boolean;
  /** Replaces the whole top bar (a selection's Cancel / count / All). */
  bar?: ReactNode;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const large = useRef<HTMLHeadingElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const { pull, refreshing, ready } = usePullToRefresh(scroller, onRefresh ?? (async () => undefined), !onRefresh || refreshDisabled);

  useEffect(() => {
    const target = large.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setCollapsed(entry ? !entry.isIntersecting : false), {
      root: scroller.current,
      threshold: 0,
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const pulling = pull > 0 && !refreshing;
  return (
    <main className={clsx("flex h-full w-full flex-col bg-canvas", className)}>
      <header className="cg-navbar safe-top" data-collapsed={collapsed}>
        {bar ?? (
          <div className="flex min-h-12 items-center gap-1 px-2">
            <div className="flex min-w-0 flex-1 items-center">{leading}</div>
            <p aria-hidden="true" className="cg-navbar-title">
              {title}
            </p>
            <div className="flex min-w-0 flex-1 items-center justify-end">{trailing}</div>
          </div>
        )}
      </header>
      <div className="relative min-h-0 flex-1">
        {onRefresh ? (
          <div
            aria-hidden="true"
            className="cg-pull"
            style={{
              opacity: Math.min(1, pull / 44),
              transform: `translateY(${Math.max(0, pull - 40)}px) scale(${0.8 + Math.min(0.2, pull / 240)})`,
            }}
          >
            <span className="cg-pull-badge">
              <Loader2
                className={clsx("size-4", refreshing && "animate-spin text-accent", ready && !refreshing && "text-accent")}
                style={!refreshing ? { transform: `rotate(${pull * 4}deg)` } : undefined}
              />
            </span>
          </div>
        ) : null}
        <div ref={scroller} className="cg-scroll h-full overflow-y-auto">
          <div className={clsx("cg-pull-content", pulling && "is-pulling")} style={{ transform: pull ? `translateY(${pull}px)` : undefined }}>
            <h1 ref={large} className="px-4 pb-3 pt-1 text-[32px] font-bold leading-[1.12] tracking-[-0.03em] text-ink">
              {title}
            </h1>
            {below}
            {children}
          </div>
        </div>
      </div>
    </main>
  );
}
