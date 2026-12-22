'use client';

import { useMoney } from '@/components/use-money';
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

interface AreaChartProps {
  series: { values: number[]; color: string; fillOpacity?: number }[];
  labels?: string[];
  width?: number;
  height?: number;
  className?: string;
}

export function AreaChart({ series, labels, width = 310, height = 120, className }: AreaChartProps) {
  const max = Math.max(...series.flatMap((s) => s.values), 1);
  const n = Math.max(...series.map((s) => s.values.length), 1);
  const step = width / Math.max(n - 1, 1);
  const h = labels ? height - 14 : height;
  const path = (vals: number[]) =>
    vals
      .map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)} ${(h - (v / max) * (h - 4) - 2).toFixed(1)}`)
      .join(' ');

  return (
    <svg aria-hidden width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} preserveAspectRatio="none">
      {series.map((s, si) => {
        const d = path(s.values);
        return (
          <g key={si}>
            <path d={`${d} L${width} ${h} L0 ${h} Z`} style={{ fill: s.color, opacity: s.fillOpacity ?? 0.12 }} />
            <path d={d} fill="none" style={{ stroke: s.color }} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
          </g>
        );
      })}
      {labels?.map((l, i) => (
        <text key={i} x={i * step} y={height - 2} fontSize="9" style={{ fill: 'var(--muted-foreground)' }} textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>
          {l}
        </text>
      ))}
    </svg>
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
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" style={{ stroke: color }} strokeWidth={stroke}
          strokeLinecap="round" strokeDasharray={`${pct * c} ${c}`} />
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center">{children}</div>}
    </div>
  );
}

interface CalendarHeatmapProps {
  /** Day buckets, oldest-first; each entry is one calendar day. */
  values: { date: string; value: number }[];
  cellSize?: number;
  gap?: number;
  emptyColor?: string;
  color?: string;
  className?: string;
  /** Formats a day's value for its tooltip (pass useMoney's `fmt` for money, so
   *  it carries the currency and privacy mode hides it). */
  format?: (value: number) => string;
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

/**
 * GitHub-contribution-style heatmap: one cell per day, rows = day-of-week,
 * columns = week. Intensity scales linearly from `emptyColor` (value ≤ 0) to
 * fully-saturated `color` (value = max).
 */
export function CalendarHeatmap({
  values,
  cellSize = 11,
  gap = 2,
  emptyColor = 'var(--secondary)',
  color = 'var(--primary)',
  className,
  format,
}: CalendarHeatmapProps) {
  if (!values.length) return null;
  const max = Math.max(...values.map((v) => v.value), 0);
  const firstDow = new Date(`${values[0].date}T00:00`).getDay();
  const cols = Math.ceil((firstDow + values.length) / 7);
  const w = cols * (cellSize + gap) - gap;
  const h = 7 * (cellSize + gap) - gap;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className={className} aria-hidden>
      {values.map((v, i) => {
        const idx = firstDow + i;
        const x = Math.floor(idx / 7) * (cellSize + gap);
        const y = (idx % 7) * (cellSize + gap);
        const t = max > 0 && v.value > 0 ? Math.min(1, v.value / max) : 0;
        return (
          <rect
            key={v.date}
            x={x}
            y={y}
            width={cellSize}
            height={cellSize}
            rx={2}
            fill={t === 0 ? emptyColor : color}
            opacity={t === 0 ? 1 : 0.25 + 0.75 * t}
          >
            {/* One string child: React 19 treats <title> specially and renders
                several text children differently on the server and the client,
                which failed hydration on Insights. */}
            <title>{`${v.date}: ${format ? format(v.value) : v.value.toFixed(2)}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
