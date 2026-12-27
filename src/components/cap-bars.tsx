/** A small bar chart with a numbered list under it. Each bar is one step, and its height is the number of patients or rows left. */
export interface Bar {
  label: string;
  /** Null when showing the number would reveal a small group. */
  value: number | null;
}

export function CapBars({ bars }: { bars: Bar[] }) {
  const most = Math.max(1, ...bars.map((b) => b.value ?? 0));
  const height = (b: Bar) => Math.max(3, ((b.value ?? 0) / most) * 100);
  const show = (b: Bar) => b.value?.toLocaleString("en") ?? "Hidden";
  return (
    <div>
      <div aria-hidden className="relative mt-5 h-40 border-b-2 border-black pt-1">
        <div className="relative h-full">
          {bars.map((bar, i) => (
            <div key={i}>
              <div className="rise absolute right-0 border-t border-dashed border-black/70" style={{ left: `${(i / bars.length) * 100}%`, bottom: `${height(bar)}%`, animationDelay: `${150 + i * 110}ms` }} />
              <div className="grow-up absolute bottom-0 border-t-[6px] border-black bg-black/15" style={{ animationDelay: `${150 + i * 110}ms`, left: `${(i / bars.length) * 100}%`, width: `calc(${100 / bars.length}% - 2px)`, height: `${height(bar)}%` }}>
                <span className={`absolute left-1/2 z-10 -translate-x-1/2 px-1 text-sm font-semibold tabular-nums ${height(bar) < 25 ? "bottom-full mb-2 bg-(--card)" : "top-1.5"}`}>{compact(bar)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
      <ol className="mt-1">
        {bars.map((bar, i) => (
          <li key={i} className="flex gap-3 border-b border-black/15 py-2 text-sm last:border-0">
            <span className="w-3 shrink-0 tabular-nums">{i + 1}</span>
            <span className="grow font-medium">{bar.label}</span>
            <span className="font-semibold tabular-nums">{show(bar)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const compact = (bar: Bar) => (bar.value === null ? "?" : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(bar.value));
