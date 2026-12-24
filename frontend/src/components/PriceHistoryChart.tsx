import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  currencyPerM2Unit,
  currencySymbol,
  fmtNum,
  fmtShortDate,
  fmtShortPrice,
} from '../format';
import type { PricePoint } from '../types';

interface PriceHistoryChartProps {
  history: PricePoint[];
  currency: string | null | undefined;
  areaM2: number | null | undefined;
  firstSeenAt: string;
  lastSeenAt: string;
}

function niceFlatBand(v: number): number {
  if (v <= 0) return 1000;
  const raw = v * 0.15;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
  return Math.max(step * mag, 1);
}

export function PriceHistoryChart({
  history,
  currency,
  areaM2,
  firstSeenAt,
  lastSeenAt,
}: PriceHistoryChartProps) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const gradId = useId();
  const chartRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(540);
  const hasHistory = history.length > 0;

  // Match the viewBox to the panel so the labels stay readable on small screens.
  useLayoutEffect(() => {
    const svg = chartRef.current;
    if (!svg) return;
    const resize = () => setWidth(Math.max(220, svg.clientWidth));
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(svg);
    return () => observer.disconnect();
  }, [hasHistory]);

  const sym = currencySymbol(currency);
  const unit = currencyPerM2Unit(currency);
  const firstLabel = fmtShortDate(firstSeenAt);
  const lastLabel = fmtShortDate(lastSeenAt);

  if (!hasHistory) {
    return (
      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[var(--text-primary)]">Price history</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Price on request — no price history recorded since{' '}
          <span className="text-[var(--text-primary)]">{firstLabel}</span>.
        </p>
      </section>
    );
  }

  const chartPts: PricePoint[] =
    history.length >= 2
      ? history
      : [
          history[0],
          {
            ...history[0],
            date: lastLabel === firstLabel ? 'Current' : lastLabel,
            iso: lastSeenAt,
          },
        ];

  const vals = chartPts.map((p) => p.value);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const hasChange = history.length >= 2 && maxVal !== minVal;

  const selIdx =
    hasChange && selectedIdx != null && selectedIdx >= 0 && selectedIdx < chartPts.length
      ? selectedIdx
      : chartPts.length - 1;
  const selPt = chartPts[selIdx];
  const prevPt = hasChange && selIdx > 0 ? chartPts[selIdx - 1] : null;
  const stepDiff = prevPt ? selPt.value - prevPt.value : 0;
  const stepPct = prevPt && prevPt.value > 0 ? ((stepDiff / prevPt.value) * 100).toFixed(1) : null;

  const selPpm =
    areaM2 && areaM2 > 0 ? `${fmtNum(Math.round(selPt.value / areaM2))}${unit}` : '';

  const H = width < 420 ? 158 : 196;
  const x1 = width - 14;
  const y0 = 20;
  const y1 = H - 38;

  let yLo: number;
  let yHi: number;
  let ticks: number[];
  if (hasChange) {
    const span = maxVal - minVal || 1;
    const pad = Math.max(span * 0.16, 1);
    yLo = Math.max(0, minVal - pad);
    yHi = maxVal + pad;
    ticks = [maxVal, (maxVal + minVal) / 2, minVal];
  } else {
    const band = niceFlatBand(maxVal);
    const lowTick = Math.max(0, maxVal - band);
    const hiTick = maxVal + band;
    yLo = Math.max(0, lowTick - band * 0.18);
    yHi = hiTick + band * 0.18;
    ticks = [hiTick, maxVal, lowTick];
  }

  const tickLabels = ticks.map(v => fmtShortPrice(Math.round(v), currency));
  const x0 = Math.max(54, ...tickLabels.map(label => label.length * 7.5 + 10));
  const ySpan = yHi - yLo || 1;
  const xAt = (i: number) =>
    chartPts.length <= 1 ? x0 : x0 + (i / (chartPts.length - 1)) * (x1 - x0);
  const yAt = (v: number) => y0 + (1 - (v - yLo) / ySpan) * (y1 - y0);

  let stepD = '';
  chartPts.forEach((pt, i) => {
    const x = xAt(i);
    const y = yAt(pt.value);
    if (i === 0) stepD += `M ${x.toFixed(1)} ${y.toFixed(1)}`;
    else stepD += ` H ${x.toFixed(1)} V ${y.toFixed(1)}`;
  });
  const areaD = `${stepD} V ${y1.toFixed(1)} H ${x0.toFixed(1)} Z`;
  const focusX = xAt(selIdx);

  const flatDateRange =
    firstLabel === lastLabel ? `Since ${firstLabel}` : `${firstLabel} – ${lastLabel}`;

  return (
    <section className="space-y-4">
      <h2 className="text-base font-semibold text-[var(--text-primary)]">Price history</h2>

      <div className="price-chart rounded-[18px] p-4 sm:p-5 space-y-3 tabular">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-semibold text-[var(--text-secondary)]">
              {hasChange ? selPt.date : flatDateRange}
            </span>
            <span className="text-base font-bold text-[var(--text-primary)] tabular">
              {fmtNum(selPt.value)} {sym}
            </span>
            {!hasChange ? (
              <span className="text-xs text-[var(--text-muted)]">Unchanged</span>
            ) : prevPt == null ? (
              <span className="text-xs font-medium text-[var(--text-accent)]">Listed</span>
            ) : stepDiff < 0 ? (
              <span className="text-xs font-semibold text-[var(--text-positive)] tabular">
                −{fmtNum(Math.abs(stepDiff))} {sym} · {stepPct}%
              </span>
            ) : stepDiff > 0 ? (
              <span className="text-xs font-semibold text-[var(--text-warning)] tabular">
                +{fmtNum(stepDiff)} {sym} · +{stepPct}%
              </span>
            ) : (
              <span className="text-xs text-[var(--text-muted)]">No change</span>
            )}
          </div>
          {selPpm && <span className="text-[var(--text-muted)] tabular">{selPpm}</span>}
        </div>

        <svg
          ref={chartRef}
          viewBox={`0 0 ${width} ${H}`}
          className="w-full block"
          role="img"
          aria-label="Price history chart"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-stroke)" stopOpacity="0.16" />
              <stop offset="100%" stopColor="var(--chart-stroke)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {ticks.map((tv, i) => {
            const ty = yAt(tv);
            return (
              <g key={i}>
                <line x1={x0} y1={ty} x2={x1} y2={ty} stroke="var(--chart-grid)" strokeWidth={1} />
                <text
                  x={x0 - 8}
                  y={ty + 4}
                  textAnchor="end"
                  fontSize="12"
                  fontFamily="inherit"
                  fill="var(--chart-axis)"
                >
                  {tickLabels[i]}
                </text>
              </g>
            );
          })}

          <path d={areaD} fill={`url(#${gradId})`} />

          {hasChange && (
            <line
              x1={focusX}
              y1={y0}
              x2={focusX}
              y2={y1}
              stroke="var(--chart-guide)"
              strokeWidth={1}
              strokeDasharray="3,3"
            />
          )}

          <path
            d={stepD}
            fill="none"
            stroke="var(--chart-stroke)"
            strokeWidth={2.6}
            strokeLinejoin="round"
          />

          {chartPts.map((pt, i) => {
            const tx = xAt(i);
            const anchor = i === 0 ? 'start' : i === chartPts.length - 1 ? 'end' : 'middle';
            const isSel = hasChange && i === selIdx;
            if (i !== 0 && i !== chartPts.length - 1) {
              if (tx - x0 < 68 || x1 - tx < 68) return null;
              if (xAt(1) - x0 < 56 && !isSel) return null;
            }
            return (
              <text
                key={`lbl-${i}`}
                x={tx}
                y={H - 12}
                textAnchor={anchor}
                fontSize="12"
                fontFamily="inherit"
                fontWeight={isSel ? 700 : 400}
                fill={isSel ? 'var(--text-primary)' : 'var(--chart-axis)'}
              >
                {pt.date}
              </text>
            );
          })}

          {chartPts.map((pt, i) => {
            const cx = xAt(i);
            const cy = yAt(pt.value);
            const prev = i > 0 ? chartPts[i - 1].value : pt.value;
            const col =
              !hasChange || i === 0
                ? 'var(--chart-stroke)'
                : pt.value < prev
                  ? '#16A34A'
                  : pt.value > prev
                    ? '#D97706'
                    : 'var(--chart-stroke)';
            const isSel = hasChange && i === selIdx;
            return (
              <g
                key={`dot-${i}`}
                onClick={hasChange ? () => setSelectedIdx(i) : undefined}
                className={hasChange ? 'cursor-pointer' : undefined}
              >
                {hasChange && (
                  <circle cx={cx} cy={cy} r={14} fill="var(--chart-stroke)" fillOpacity={0} />
                )}
                {isSel && <circle cx={cx} cy={cy} r={9} fill={col} fillOpacity={0.22} />}
                <circle
                  cx={cx}
                  cy={cy}
                  r={4.5}
                  fill={col}
                  stroke="var(--chart-dot-ring)"
                  strokeWidth={1.8}
                />
              </g>
            );
          })}
        </svg>
      </div>

      {hasChange && (
        <div className="space-y-1">
          {[...history]
            .map((pt, i) => ({ pt, i }))
            .reverse()
            .map(({ pt, i }) => {
              const prev = i > 0 ? history[i - 1] : null;
              const diff = prev ? pt.value - prev.value : 0;
              const pct = prev && prev.value > 0 ? ((diff / prev.value) * 100).toFixed(1) : null;
              const dotCol =
                i === 0
                  ? 'bg-[var(--chart-stroke)]'
                  : diff < 0
                    ? 'bg-[#16A34A]'
                    : diff > 0
                      ? 'bg-[#D97706]'
                      : 'bg-[#94A3B8]';
              const isSel = i === selIdx;
              return (
                <button
                  key={`row-${i}`}
                  type="button"
                  onClick={() => setSelectedIdx(i)}
                  className={`w-full px-3 py-2 rounded-lg text-left flex flex-wrap items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-[var(--bg-accent-soft)]'
                      : 'bg-transparent hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span className={`w-2.5 h-2.5 rounded-full ${dotCol} shrink-0`} />
                    <span className="text-xs text-[var(--text-secondary)] w-14 shrink-0">
                      {pt.date}
                    </span>
                    {i === 0 ? (
                      <span className="text-xs text-[var(--text-muted)]">Listed</span>
                    ) : diff < 0 ? (
                      <span className="text-xs font-semibold text-[var(--text-positive)] tabular">
                        −{fmtNum(Math.abs(diff))} {sym} · {pct}%
                      </span>
                    ) : diff > 0 ? (
                      <span className="text-xs font-semibold text-[var(--text-warning)] tabular">
                        +{fmtNum(diff)} {sym} · +{pct}%
                      </span>
                    ) : (
                      <span className="text-xs text-[var(--text-muted)]">Unchanged</span>
                    )}
                  </span>
                  <span
                    className={`text-xs sm:text-sm tabular shrink-0 ${
                      isSel ? 'font-bold' : 'font-semibold'
                    } text-[var(--text-primary)]`}
                  >
                    {fmtNum(pt.value)} {sym}
                  </span>
                </button>
              );
            })}
        </div>
      )}
    </section>
  );
}

export function PriceSparkline({
  currentPrice,
  initialPrice,
  currency,
  firstSeenAt,
}: {
  currentPrice: number | null;
  initialPrice: number | null;
  currency: string | null;
  firstSeenAt: string;
}) {
  const sym = currencySymbol(currency);
  const w = 220;
  const h = 36;
  if (
    currentPrice == null ||
    initialPrice == null ||
    Number(initialPrice) <= 0 ||
    Number(currentPrice) === Number(initialPrice)
  ) {
    return (
      <div className="space-y-1">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full block" style={{ maxHeight: h }}>
          <line
            x1="8"
            y1="18"
            x2={w - 8}
            y2="18"
            stroke="var(--chart-stroke)"
            strokeWidth="2"
            strokeOpacity="0.45"
          />
          <circle cx="8" cy="18" r="3" fill="var(--chart-stroke)" fillOpacity="0.65" />
          <circle cx={w - 8} cy="18" r="3.5" fill="var(--chart-stroke)" />
        </svg>
        <div className="text-xs font-mono text-[var(--text-muted)]">
          Steady since {fmtShortDate(firstSeenAt)}
        </div>
      </div>
    );
  }

  const init = Number(initialPrice);
  const cur = Number(currentPrice);
  const dropped = cur < init;
  const y0 = dropped ? 8 : 28;
  const y1 = dropped ? 28 : 8;
  const endCol = dropped ? '#16A34A' : '#D97706';
  const pct = Math.abs(Math.round(((cur - init) / init) * 100));

  return (
    <div className="space-y-1">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full block" style={{ maxHeight: h }}>
        <path
          d={`M 8 ${y0} H 110 V ${y1} H ${w - 8} V ${h - 1} H 8 Z`}
          fill="var(--chart-stroke)"
          fillOpacity="0.12"
        />
        <path
          d={`M 8 ${y0} H 110 V ${y1} H ${w - 8}`}
          fill="none"
          stroke="var(--chart-stroke)"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        <circle cx="8" cy={y0} r="2.5" fill="var(--chart-stroke)" />
        <circle cx={w - 8} cy={y1} r="3.8" fill={endCol} />
      </svg>
      <div className="flex items-center justify-between text-xs font-mono tabular text-[var(--text-secondary)]">
        <span>
          {fmtShortPrice(init, currency).replace(` ${sym}`, '')} → {fmtShortPrice(cur, currency)}
        </span>
        <span className={dropped ? 'text-[var(--text-positive)]' : 'text-[var(--text-warning)]'}>
          {dropped ? '−' : '+'}
          {pct}%
        </span>
      </div>
    </div>
  );
}
