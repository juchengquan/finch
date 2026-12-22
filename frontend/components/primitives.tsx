'use client';

import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { useMoney } from '@/components/use-money';
import { axisLabel, axisOffset, axisScale } from '@/lib/chart-scale';
import { cn } from '@/lib/utils';

interface MoneyProps {
  value: number;
  signed?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export function Money({ value, signed = false, className, style }: MoneyProps) {
  const { fmt } = useMoney();
  return (
    <span className={cn('tabular-nums', className)} style={style}>
      {fmt(value, { signed })}
    </span>
  );
}

interface SparklineProps {
  values: number[];
  height?: number;
  color?: string;
  /** Hold each value until the next one, for a figure that jumps on set days. */
  step?: boolean;
  /** Put a dot on the value at this index. */
  mark?: number;
  /** Draw a dashed line at zero, and make room for it. */
  zeroLine?: boolean;
}

/** A line with a wash under it, as wide as its container. Decorative: whatever it
 *  shows must be said in text beside it. */
export function Sparkline({ values, height = 50, color = 'var(--primary)', step, mark, zeroLine }: SparklineProps) {
  if (values.length === 0) return null;
  // Normalise to the value range so series with negative or large-offset values
  // (e.g. credit-card balances) still fill the band.
  const all = zeroLine ? [...values, 0] : values;
  const min = Math.min(...all);
  const range = Math.max(...all) - min || 1;
  const last = Math.max(values.length - 1, 1);
  const y = (v: number) => height - ((v - min) / range) * (height - 8) - 4;
  const line = values
    .map((v, i) => (i === 0 ? `M0 ${y(v).toFixed(1)}` : step ? `H${i} V${y(v).toFixed(1)}` : `L${i} ${y(v).toFixed(1)}`))
    .join(' ');

  return (
    <div aria-hidden className="relative" style={{ height }}>
      {/* Stretched to the width; the strokes are not. */}
      <svg width="100%" height={height} viewBox={`0 0 ${last} ${height}`} preserveAspectRatio="none" className="block">
        <path d={`${line} L${last} ${height} L0 ${height} Z`} style={{ fill: color, opacity: 0.12 }} />
        {zeroLine && (
          <line x1={0} x2={last} y1={y(0)} y2={y(0)} vectorEffect="non-scaling-stroke" strokeDasharray="3 3" style={{ stroke: 'var(--negative)' }} />
        )}
        <path d={line} fill="none" vectorEffect="non-scaling-stroke" style={{ stroke: color }} strokeWidth={1.5} strokeLinejoin="round" />
      </svg>
      {mark != null && (
        <span
          className="absolute size-1.5 -translate-1/2 rounded-full"
          style={{ left: `${(mark / last) * 100}%`, top: y(values[mark]), background: color }}
        />
      )}
    </div>
  );
}

interface BarChartProps {
  values: number[];
  labels?: string[];
  width?: number;
  height?: number;
  color?: string;
  highlight?: string;
  muted?: string;
  className?: string;
  /** Per-bar fill overrides (e.g. over-budget red); fall back to highlight/muted. */
  barColors?: string[];
  /** Per-bar opacity overrides; default 1. */
  barOpacities?: number[];
  /** Accessible labels used when the bars are interactive (`onBarTap`). */
  barLabels?: string[];
  /** Pressed state per bar (exposed as aria-pressed when interactive). */
  barSelected?: boolean[];
  /** When provided, each bar becomes a keyboard-focusable button. */
  onBarTap?: (index: number) => void;
}

export function BarChart({ values, labels, width = 280, height = 80, color = 'var(--foreground)', highlight = 'var(--primary)', muted = 'var(--border)', className, barColors, barOpacities, barLabels, barSelected, onBarTap }: BarChartProps) {
  const max = Math.max(...values, 1);
  const n = values.length;
  const gap = 4;
  const bw = (width - gap * (n - 1)) / n;

  return (
    <svg
      aria-hidden={onBarTap ? undefined : true}
      role={onBarTap ? 'group' : undefined}
      width={width}
      height={height + 14}
      viewBox={`0 0 ${width} ${height + 14}`}
      className={className}
      preserveAspectRatio={onBarTap ? 'xMidYMid meet' : 'none'}
    >
      {values.map((v, i) => {
        const h = (Math.max(0, Math.min(v, max)) / max) * height;
        const x = i * (bw + gap);
        const isLast = i === n - 1;
        const fill = barColors?.[i] ?? (isLast ? highlight : muted);
        const opacity = barOpacities?.[i] ?? 1;
        const content = (
          <>
            {onBarTap && <rect x={x} y={0} width={bw} height={height} fill="transparent" pointerEvents="all" />}
            <rect x={x} y={height - h} width={bw} height={h} style={{ fill, opacity }} rx={1.5} />
            {onBarTap && (
              <rect
                x={x - 1}
                y={0}
                width={bw + 2}
                height={height}
                rx={2}
                fill="none"
                stroke="var(--ring)"
                strokeWidth={2}
                className="pointer-events-none opacity-0 transition-opacity group-focus-visible:opacity-100"
              />
            )}
            {labels && <text x={x + bw / 2} y={height + 11} fontSize="9" style={{ fill: color }} opacity="0.55" textAnchor="middle" fontFamily="inherit">{labels[i]}</text>}
          </>
        );
        if (!onBarTap) return <g key={i}>{content}</g>;
        return (
          <g
            key={i}
            className="group cursor-pointer"
            role="button"
            tabIndex={0}
            aria-label={barLabels?.[i] ?? `${labels?.[i] ?? i + 1}: ${values[i]}`}
            aria-pressed={barSelected?.[i]}
            onClick={() => onBarTap(i)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onBarTap(i);
              }
            }}
          >
            {content}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Lets the user read a chart one mark at a time, by pointer, touch or arrow keys.
 * The plot is one slider to assistive technology: its value is the mark's name and
 * figures. Nothing picked (`fallback`) is where it starts and returns to.
 */
function useChartCursor(count: number, fallback: number) {
  const [picked, setPicked] = useState<number | null>(null);
  const active = Math.min(picked ?? fallback, count - 1);
  return {
    active,
    pick: setPicked,
    /** Spread on the plot; `keys` is how far each arrow moves. */
    props: (label: string, text: string, keys: Record<string, number>, indexAt: (e: PointerEvent<HTMLElement>) => number | null) => ({
      role: 'slider' as const,
      tabIndex: 0,
      'aria-label': label,
      'aria-valuemin': 1,
      'aria-valuemax': count,
      'aria-valuenow': active + 1,
      'aria-valuetext': text,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
        const to = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : e.key in keys ? active + keys[e.key] : null;
        if (to === null) return;
        e.preventDefault();
        if (to >= 0 && to < count) setPicked(to);
      },
      onBlur: () => setPicked(null),
      onPointerDown: (e: PointerEvent<HTMLElement>) => setPicked(indexAt(e)),
      onPointerMove: (e: PointerEvent<HTMLElement>) => setPicked(indexAt(e)),
      // A finger lifted leaves its mark picked; a mouse gone does not.
      onPointerLeave: (e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse') setPicked(null); },
    }),
  };
}

const PLOT_FOCUS = 'focus-visible:ring-ring/60 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-card';

export interface ChartSeries {
  key: string;
  label: string;
  /** A theme token (`var(--success)`). */
  color: string;
  /** One amount per point, in the ledger's base currency. */
  values: number[];
}

interface MoneyChartProps {
  /** What the chart shows, for a screen reader. */
  label: string;
  /** Left to right. `tick` is under the mark ("Dec"), `name` is it in full ("Dec 2026"). */
  points: { key: string; tick: string; name: string }[];
  series: ChartSeries[];
  /** What the series come to together, said with them and not drawn. */
  total?: { label: string; values: number[] };
  /** `bars` side by side, `stacked` up and down from zero, or `line`. */
  kind?: 'bars' | 'stacked' | 'line';
  className?: string;
}

/**
 * Money over time, with a value axis: the one chart for a figure per month. It is HTML
 * rather than a stretched drawing, so its text and marks keep their shape at any width.
 *
 * Over the plot stand the figures of one point: the last, or the one under the pointer
 * or picked with the arrow keys. So nothing has to be read off the axis, and they are
 * also the legend. The same figures are a table for a screen reader. Amounts convert to
 * the display currency before the axis is laid out; privacy mode masks the figures and
 * leaves the axis blank.
 */
export function MoneyChart({ label, points, series, total, kind = 'bars', className }: MoneyChartProps) {
  const t = useTranslations('charts');
  const { fmt, toDisplay, display, privacy } = useMoney();
  const n = points.length;
  const cursor = useChartCursor(n, n - 1);
  if (n === 0) return null;

  const shown = series.map((s) => ({ ...s, at: s.values.map(toDisplay) }));
  const extent = kind === 'stacked'
    ? points.flatMap((_, i) => [1, -1].map((sign) => shown.reduce((sum, s) => sum + (s.at[i] * sign > 0 ? s.at[i] : 0), 0)))
    : shown.flatMap((s) => s.at);
  const scale = axisScale(extent);
  const zero = axisOffset(0, scale);
  const { active } = cursor;
  const named: { label: string; values: number[]; color?: string }[] = total ? [...series, total] : series;
  const figures = named.map((s) => `${named.length > 1 ? `${s.label} ` : ''}${fmt(s.values[active])}`).join(', ');

  return (
    <div className={className}>
      {named.length === 1 ? (
        <div className="mb-3 flex items-baseline gap-3 text-[13px] whitespace-nowrap" aria-hidden>
          <span className="text-muted-foreground min-w-[4.5rem]">{points[active].name}</span>
          <span className="text-[15px] font-semibold tabular-nums">{fmt(named[0].values[active])}</span>
        </div>
      ) : (
        // Columns of a set width, so the plot doesn't move as the figures change.
        <div className="mb-3 grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-x-2 gap-y-1.5 text-[13px] whitespace-nowrap" aria-hidden>
          <span className="text-muted-foreground">{points[active].name}</span>
          {named.map((s) => (
            <span key={s.label}>
              <span className="text-muted-foreground flex items-center gap-1.5">
                {s.color && <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} />}
                {s.label}
              </span>
              <span className="block font-semibold tabular-nums">{fmt(s.values[active])}</span>
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
        <div
          {...cursor.props(label, `${points[active].name}: ${figures}`, { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }, (e) => {
            const box = e.currentTarget.getBoundingClientRect();
            return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) / box.width) * n)));
          })}
          className={cn('relative h-40 touch-pan-y', PLOT_FOCUS)}
        >
          <span
            aria-hidden
            className="bg-secondary/70 absolute inset-y-0 rounded-sm"
            style={{ left: `${(active / n) * 100}%`, width: `${100 / n}%` }}
          />
          {scale.ticks.map((v) => (
            <span
              key={v}
              aria-hidden
              className={cn('absolute inset-x-0 h-px -translate-y-1/2', v === 0 ? 'bg-muted-foreground/50' : 'bg-border')}
              style={{ top: `${axisOffset(v, scale)}%` }}
            />
          ))}
          {kind === 'line' ? (
            <ChartLines shown={shown} active={active} n={n} top={(v) => axisOffset(v, scale)} zero={zero} />
          ) : (
            <div aria-hidden className="absolute inset-0 flex">
              {points.map((p, i) => (
                <div key={p.key} className="flex min-w-0 flex-1 justify-center">
                  <div className="flex w-3/4 justify-center gap-0.5">
                    {kind === 'stacked' ? (
                      <div className="relative w-full max-w-9">
                        <StackedColumn values={shown.map((s) => s.at[i])} colors={series.map((s) => s.color)} zero={zero} span={scale.max - scale.min} />
                      </div>
                    ) : (
                      shown.map((s) => (
                        <div key={s.key} className="relative w-full max-w-9">
                          <Bar from={0} value={s.at[i]} zero={zero} span={scale.max - scale.min} color={s.color} end />
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        {/* As wide as its widest label: they share one grid cell. */}
        <div aria-hidden className="text-muted-foreground grid h-40 text-[11px] leading-none tabular-nums">
          {!privacy && scale.ticks.map((v) => (
            <span key={v} className="relative h-0 [grid-area:1/1]" style={{ top: `${axisOffset(v, scale)}%` }}>
              <span className="block -translate-y-1/2">{axisLabel(v, scale, display)}</span>
            </span>
          ))}
        </div>
        <div aria-hidden className="text-muted-foreground @container mt-2 text-[11px] leading-none">
          <div className="flex">
            {points.map((p, i) => (
              <span
                key={p.key}
                className={cn(
                  'flex min-w-0 flex-1 justify-center whitespace-nowrap',
                  i === active && 'text-foreground font-semibold',
                  // Twelve names don't fit a phone: every other one, always the last.
                  n > 6 && (n - 1 - i) % 2 === 1 && '@max-[26rem]:invisible',
                )}
              >
                {p.tick}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">{t('period')}</th>
              {named.map((s) => <th key={s.label} scope="col">{s.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={p.key}>
                <th scope="row">{p.name}</th>
                {named.map((s) => <td key={s.label}>{fmt(s.values[i])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** One mark of a bar chart, from `from` to `from + value`, up or down. `zero` is where
 *  the baseline is, in percent from the top; `span` what the whole height stands for. */
function Bar({ from, value, zero, span, color, end }: { from: number; value: number; zero: number; span: number; color: string; end: boolean }) {
  if (value === 0) return null;
  const top = zero - (Math.max(from, from + value) / span) * 100;
  return (
    <span
      className={cn('absolute inset-x-0 min-h-0.5', end && (value > 0 ? 'rounded-t-[4px]' : 'rounded-b-[4px]'))}
      style={{ top: `${top}%`, height: `${(Math.abs(value) / span) * 100}%`, background: color }}
    />
  );
}

function StackedColumn({ values, colors, zero, span }: { values: number[]; colors: string[]; zero: number; span: number }) {
  const lastOf = (sign: number) => values.reduce((last, v, i) => (v * sign > 0 ? i : last), -1);
  const ends = [lastOf(1), lastOf(-1)];
  return values.map((value, i) => {
    const from = values.slice(0, i).reduce((sum, v) => sum + (v * value > 0 ? v : 0), 0);
    return (
      <span key={i} className="contents">
        <Bar from={from} value={value} zero={zero} span={span} color={colors[i]} end={ends.includes(i)} />
        {/* A gap between two segments, in the card's colour. */}
        {from !== 0 && value !== 0 && (
          <span className="bg-card absolute inset-x-0 h-0.5 -translate-y-1/2" style={{ top: `${zero - (from / span) * 100}%` }} />
        )}
      </span>
    );
  });
}

function ChartLines({ shown, active, n, top, zero }: {
  shown: { key: string; color: string; at: number[] }[];
  active: number;
  n: number;
  top: (v: number) => number;
  zero: number;
}) {
  return (
    <div aria-hidden className="absolute inset-0">
      {/* Stretched to the plot; the strokes are not. */}
      <svg width="100%" height="100%" viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" className="block overflow-visible">
        {shown.map((s) => {
          const line = s.at.map((v, i) => `${i ? 'L' : 'M'}${i + 0.5} ${top(v).toFixed(2)}`).join(' ');
          return (
            <g key={s.key}>
              {shown.length === 1 && <path d={`${line} L${n - 0.5} ${zero} L0.5 ${zero} Z`} style={{ fill: s.color, opacity: 0.12 }} />}
              <path d={line} fill="none" vectorEffect="non-scaling-stroke" style={{ stroke: s.color }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
      </svg>
      {shown.map((s) => (
        <span
          key={s.key}
          className="ring-card absolute size-2 -translate-1/2 rounded-full ring-2"
          style={{ left: `${((active + 0.5) / n) * 100}%`, top: `${top(s.at[active])}%`, background: s.color }}
        />
      ))}
    </div>
  );
}

export interface BarListRow {
  key: string;
  name: ReactNode;
  /** A small figure before the amount, such as its share. */
  note?: ReactNode;
  /** Sets the length of the bar. Below zero it runs the other way. */
  value: number;
  figure: ReactNode;
  color: string;
}

/** A list of amounts to compare: each row's name and figure, over a bar as long as it
 *  is large. The words carry everything; the bars are for the eye. */
export function BarList({ rows, className }: { rows: BarListRow[]; className?: string }) {
  const high = Math.max(0, ...rows.map((r) => r.value));
  const low = Math.min(0, ...rows.map((r) => r.value));
  const span = high - low || 1;
  const zero = (-low / span) * 100;
  return (
    <ul className={cn('flex flex-col gap-3', className)}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className="flex items-baseline gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{r.name}</span>
            {r.note != null && <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{r.note}</span>}
            <span className="shrink-0 tabular-nums">{r.figure}</span>
          </div>
          <div aria-hidden className="relative mt-1.5 h-1.5">
            {low < 0 && <span className="bg-border absolute -inset-y-0.5 w-px" style={{ left: `${zero}%` }} />}
            <span
              className="absolute inset-y-0 min-w-0.5 rounded-full"
              style={{
                left: `${r.value < 0 ? zero - (-r.value / span) * 100 : zero}%`,
                width: `${(Math.abs(r.value) / span) * 100}%`,
                background: r.color,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

interface RingProps {
  value: number;
  max?: number;
  size?: number;
  stroke?: number;
  color?: string;
  track?: string;
  children?: React.ReactNode;
}

export function Ring({ value, max = 100, size = 48, stroke = 5, color = 'var(--primary)', track = 'var(--secondary)', children }: RingProps) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, value / max));

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" style={{ stroke: track }} strokeWidth={stroke} />
        {/* A round cap on nothing would still draw a dot. */}
        {pct > 0 && (
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" style={{ stroke: color }} strokeWidth={stroke}
            strokeLinecap="round" strokeDasharray={`${pct * c} ${c}`} />
        )}
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center">{children}</div>}
    </div>
  );
}

interface SankeyNode {
  name: string;
  value: number;
  color?: string;
}

interface SankeyProps {
  /** Source nodes (e.g. income sources). */
  left: SankeyNode[];
  /** Target nodes (e.g. expense categories + a "Remaining" stub for leftovers). */
  right: SankeyNode[];
  width?: number;
  height?: number;
  /** Width of the left + right "node" rectangles. */
  nodeWidth?: number;
  /** Vertical padding between nodes within each column. */
  nodeGap?: number;
  className?: string;
}

/**
 * Single-source-to-many-targets Sankey. The left column is one stack of source
 * nodes; flows fan out to the right column proportionally to the targets'
 * values. When `left` has multiple nodes, flows are distributed pro-rata across
 * sources (each left source contributes the same share to every right target).
 *
 * Designed for income → categories visualisations: `left` is income sources
 * (or a single "Income" node) and `right` is expense categories, with the
 * caller appending a stub like { name: "Saved", value: leftover } so widths
 * sum across the canvas.
 */
export function Sankey({
  left,
  right,
  width = 480,
  height = 200,
  nodeWidth = 8,
  nodeGap = 4,
  className,
}: SankeyProps) {
  const leftTotal = left.reduce((s, n) => s + n.value, 0);
  const rightTotal = right.reduce((s, n) => s + n.value, 0);
  if (leftTotal <= 0 || rightTotal <= 0) {
    return <svg aria-hidden width={width} height={height} className={className} />;
  }
  const total = Math.max(leftTotal, rightTotal);
  // Each pixel of vertical space represents `total / usableH` units of value.
  const leftGaps = nodeGap * (left.length - 1);
  const rightGaps = nodeGap * (right.length - 1);
  const usableH = height - Math.max(leftGaps, rightGaps);

  // Position each node's top + bottom edges. Each top is the cumulative sum of
  // preceding heights + gaps.
  const positionsFor = (nodes: SankeyNode[]) => {
    const heights = nodes.map((n) => (n.value / total) * usableH);
    return nodes.map((node, i) => {
      const top = heights.slice(0, i).reduce((s, h) => s + h + nodeGap, 0);
      return { top, bottom: top + heights[i], height: heights[i], node };
    });
  };
  const leftPositions = positionsFor(left);
  const rightPositions = positionsFor(right);

  const leftEdge = nodeWidth;
  const rightEdge = width - nodeWidth;
  const midA = leftEdge + (width - 2 * nodeWidth) * 0.4;
  const midB = leftEdge + (width - 2 * nodeWidth) * 0.6;

  // Pro-rata distribution: flow_ij = (leftI / leftTotal) × rightJ-height.
  // From the left side, each source bar is divided vertically by the right
  // nodes' shares; from the right side, each target bar is divided by the
  // left nodes' shares. Walking both cursors in the same (j, i) order keeps
  // the ribbon corners aligned.
  const ribbons: { lTop: number; lBot: number; rTop: number; rBot: number; color: string }[] = [];
  const leftCursors = leftPositions.map((lp) => lp.top);
  for (let j = 0; j < rightPositions.length; j++) {
    const rp = rightPositions[j];
    let rCursor = rp.top;
    for (let i = 0; i < leftPositions.length; i++) {
      const lp = leftPositions[i];
      const flowH = lp.height * (rp.node.value / rightTotal);
      const lTop = leftCursors[i];
      const lBot = lTop + flowH;
      const rTop = rCursor;
      const rBot = rTop + flowH;
      ribbons.push({ lTop, lBot, rTop, rBot, color: rp.node.color ?? 'var(--muted-foreground)' });
      leftCursors[i] = lBot;
      rCursor = rBot;
    }
  }

  const ribbonPath = (r: { lTop: number; lBot: number; rTop: number; rBot: number }) =>
    `M ${leftEdge} ${r.lTop.toFixed(2)} ` +
    `C ${midA} ${r.lTop.toFixed(2)}, ${midB} ${r.rTop.toFixed(2)}, ${rightEdge} ${r.rTop.toFixed(2)} ` +
    `L ${rightEdge} ${r.rBot.toFixed(2)} ` +
    `C ${midB} ${r.rBot.toFixed(2)}, ${midA} ${r.lBot.toFixed(2)}, ${leftEdge} ${r.lBot.toFixed(2)} Z`;

  return (
    <svg aria-hidden width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} preserveAspectRatio="none">
      {ribbons.map((r, i) => (
        <path key={i} d={ribbonPath(r)} style={{ fill: r.color, opacity: 0.32 }} />
      ))}
      {leftPositions.map((lp, i) => (
        <rect
          key={`l-${i}`}
          x={0}
          y={lp.top}
          width={nodeWidth}
          height={lp.height}
          style={{ fill: lp.node.color ?? 'var(--foreground)' }}
        />
      ))}
      {rightPositions.map((rp, i) => (
        <rect
          key={`r-${i}`}
          x={width - nodeWidth}
          y={rp.top}
          width={nodeWidth}
          height={rp.height}
          style={{ fill: rp.node.color ?? 'var(--muted-foreground)' }}
        />
      ))}
    </svg>
  );
}

interface CalendarHeatmapProps {
  /** What it shows, for a screen reader. */
  label: string;
  /** Days, oldest first; each entry is one calendar day. Amounts in the ledger's base. */
  values: { date: string; value: number }[];
  /** Names a day in full ("Thu, Dec 17") and its month in short ("Dec"). */
  dayName: (date: string) => string;
  monthName: (date: string) => string;
}

/**
 * A square per day, a column per week, stronger the more was spent. It fills its width
 * with square cells. The day under the pointer, or picked with the arrow keys (up and
 * down by day, left and right by week), is named above it with its amount.
 */
export function CalendarHeatmap({ label, values, dayName, monthName }: CalendarHeatmapProps) {
  const { fmt } = useMoney();
  const cursor = useChartCursor(values.length, values.length - 1);
  if (!values.length) return null;
  const CELL = 11;
  const PITCH = CELL + 2;
  const max = Math.max(...values.map((v) => v.value), 0);
  const firstDow = new Date(`${values[0].date}T00:00:00Z`).getUTCDay();
  const cols = Math.ceil((firstDow + values.length) / 7);
  const w = cols * PITCH - 2;
  const h = 7 * PITCH - 2;
  const day = values[cursor.active];
  // A month is named over the first week that starts in it.
  const weeks = Array.from({ length: cols }, (_, c) => values[Math.max(0, c * 7 - firstDow)].date.slice(0, 7));
  const names = weeks.map((m, c) => (c > 0 && m !== weeks[c - 1] ? m : null));
  return (
    <div className="max-w-md">
      <div className="mb-2 flex items-baseline gap-3 text-[13px]" aria-hidden>
        <span className="text-muted-foreground">{dayName(day.date)}</span>
        <span className="text-[15px] font-semibold tabular-nums">{fmt(day.value)}</span>
      </div>
      <div aria-hidden className="text-muted-foreground relative mb-1 h-3 text-[11px] leading-none">
        {names.map((m, c) => m && <span key={m} className="absolute" style={{ left: `${((c * PITCH) / w) * 100}%` }}>{monthName(m)}</span>)}
      </div>
      <div
        {...cursor.props(label, `${dayName(day.date)}: ${fmt(day.value)}`, { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }, (e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const col = Math.floor((((e.clientX - box.left) / box.width) * (w + 2)) / PITCH);
          const row = Math.floor((((e.clientY - box.top) / box.height) * (h + 2)) / PITCH);
          const i = col * 7 + row - firstDow;
          return i >= 0 && i < values.length ? i : null;
        })}
        className={cn('touch-pan-y', PLOT_FOCUS)}
      >
        <svg viewBox={`0 0 ${w} ${h}`} className="block h-auto w-full" aria-hidden>
          {values.map((v, i) => {
            const idx = firstDow + i;
            const strength = max > 0 && v.value > 0 ? Math.min(1, v.value / max) : 0;
            return (
              <rect
                key={v.date}
                x={Math.floor(idx / 7) * PITCH}
                y={(idx % 7) * PITCH}
                width={CELL}
                height={CELL}
                rx={2}
                style={{
                  fill: strength === 0 ? 'var(--secondary)' : 'var(--primary)',
                  opacity: strength === 0 ? 1 : 0.25 + 0.75 * strength,
                }}
              />
            );
          })}
          <rect
            x={Math.floor((firstDow + cursor.active) / 7) * PITCH}
            y={((firstDow + cursor.active) % 7) * PITCH}
            width={CELL}
            height={CELL}
            rx={2}
            fill="none"
            style={{ stroke: 'var(--foreground)' }}
            strokeWidth={1}
          />
        </svg>
      </div>
    </div>
  );
}
