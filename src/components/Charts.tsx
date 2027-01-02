import { formatCurrency } from '../lib/currency';
import React, { useState } from 'react';

interface BarDatum {
  label: string;
  value: number;
  sublabel?: string;
}

export function SimpleBarChart({
  data,
  unit = '',
  barColor = '#0F172A',
  emptyText = 'No chart data available yet.',
}: {
  data: BarDatum[];
  unit?: string;
  barColor?: string;
  emptyText?: string;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!data.length) {
    return (
      <div className="flex h-48 items-center justify-center text-sm text-slate-500">
        {emptyText}
      </div>
    );
  }

  const maxVal = Math.max(1, ...data.map((d) => d.value));

  return (
    <div className="w-full">
      <div className="relative flex h-44 items-end gap-2 pt-6 pb-2 border-b border-slate-200">
        {data.map((item, idx) => {
          const pct = Math.max(4, Math.round((item.value / maxVal) * 100));
          const isHovered = hoveredIdx === idx;
          return (
            <div
              key={`${item.label}-${idx}`}
              className="relative flex-1 flex flex-col items-center justify-end h-full group"
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              {isHovered && (
                <div className="absolute -top-2 z-10 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-sm tabular-nums">
                  {item.label}: {unit.trim() === '\u20B9' ? formatCurrency(item.value) : `${item.value}${unit}`}
                </div>
              )}
              <div
                className="w-full max-w-[36px] rounded-t transition-opacity duration-150"
                style={{
                  height: `${pct}%`,
                  backgroundColor: barColor,
                  opacity: hoveredIdx === null || isHovered ? 1 : 0.45,
                }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        {data.map((item, idx) => (
          <div
            key={`lbl-${item.label}-${idx}`}
            className="flex-1 text-center text-[11px] text-slate-500 truncate tabular-nums"
          >
            {item.label}
          </div>
        ))}
      </div>
    </div>
  );
}

interface ProgressPoint {
  date: string;
  value: number;
}

export function LineTrendChart({
  points,
  color = '#2563EB',
  unit = '',
  label = 'Value',
}: {
  points: ProgressPoint[];
  color?: string;
  unit?: string;
  label?: string;
}) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-sm text-slate-500">
        Record at least one measurement to display the trend.
      </div>
    );
  }

  const width = 560;
  const height = 180;
  const padX = 36;
  const padY = 24;

  const vals = points.map((p) => p.value);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const span = rawMax - rawMin || 4;
  const minVal = rawMin - span * 0.15;
  const maxVal = rawMax + span * 0.15;

  const coords = points.map((p, idx) => {
    const x =
      points.length === 1
        ? width / 2
        : padX + (idx / (points.length - 1)) * (width - padX * 2);
    const y =
      height - padY - ((p.value - minVal) / (maxVal - minVal || 1)) * (height - padY * 2);
    return { x, y, ...p };
  });

  const polyline = coords.map((c) => `${c.x},${c.y}`).join(' ');
  const activePoint = activeIdx !== null ? coords[activeIdx] : coords[coords.length - 1];

  return (
    <div className="w-full">
      <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
        <span>{label}</span>
        {activePoint && (
          <span className="font-mono-tabular font-medium text-slate-900">
            {activePoint.date} · {activePoint.value}
            {unit}
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-48 overflow-visible"
        role="img"
        aria-label={`${label} trend chart`}
      >
        {[0, 0.5, 1].map((ratio, i) => {
          const y = padY + ratio * (height - padY * 2);
          const v = (maxVal - ratio * (maxVal - minVal)).toFixed(1);
          return (
            <g key={i}>
              <line
                x1={padX}
                y1={y}
                x2={width - padX}
                y2={y}
                stroke="#E2E8F0"
                strokeDasharray="3 3"
              />
              <text
                x={padX - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 text-[10px] font-mono"
              >
                {v}
              </text>
            </g>
          );
        })}

        {coords.length > 1 && (
          <polyline
            fill="none"
            stroke={color}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polyline}
          />
        )}

        {coords.map((c, idx) => (
          <g
            key={`${c.date}-${idx}`}
            className="cursor-pointer"
            onMouseEnter={() => setActiveIdx(idx)}
            onMouseLeave={() => setActiveIdx(null)}
          >
            <circle
              cx={c.x}
              cy={c.y}
              r={activeIdx === idx ? 6 : 4}
              fill="#FFFFFF"
              stroke={color}
              strokeWidth={2.5}
            />
            <text
              x={c.x}
              y={height - 4}
              textAnchor="middle"
              className="fill-slate-500 text-[10px] font-mono"
            >
              {c.date.slice(5)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
