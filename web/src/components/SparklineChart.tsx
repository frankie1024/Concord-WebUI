import React from 'react';
import type { TrafficTick } from '../types';

interface Props {
  data: TrafficTick[];
  height?: number;
}

export const SparklineChart: React.FC<Props> = ({ data, height = 116 }) => {
  const width = 460;
  const padY = 10;
  const points = data.length >= 2 ? data : [{ up: 0, down: 0 }, { up: 0, down: 0 }];
  const maxVal = Math.max(
    1024,
    ...points.map((d) => Math.max(d.up, d.down))
  );

  const buildPath = (selector: (d: TrafficTick) => number) => {
    const stepX = width / (points.length - 1);
    const coords = points.map((d, i) => {
      const x = i * stepX;
      const ratio = selector(d) / maxVal;
      const y = height - padY - ratio * (height - padY * 2);
      return [x, y] as const;
    });

    const line = coords
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
      .join(' ');
    const area = `${line} L ${width} ${height} L 0 ${height} Z`;
    return { line, area };
  };

  const down = buildPath((d) => d.down);
  const up = buildPath((d) => d.up);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="w-full overflow-visible"
      style={{ height }}
      aria-label="Real-time traffic speed chart"
    >
      <defs>
        <linearGradient id="downFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--md-primary)" stopOpacity="0.32" />
          <stop offset="100%" stopColor="var(--md-primary)" stopOpacity="0.01" />
        </linearGradient>
        <linearGradient id="upFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10b981" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
        </linearGradient>
      </defs>

      {[0.25, 0.5, 0.75].map((r) => (
        <line
          key={r}
          x1="0"
          x2={width}
          y1={height * r}
          y2={height * r}
          stroke="var(--md-outline-variant)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />
      ))}

      <path d={down.area} fill="url(#downFill)" />
      <path d={up.area} fill="url(#upFill)" />

      <path
        d={down.line}
        fill="none"
        stroke="var(--md-primary)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d={up.line}
        fill="none"
        stroke="#10b981"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};
