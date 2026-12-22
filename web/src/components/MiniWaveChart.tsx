import React, { useId } from 'react';

interface MiniWaveChartProps {
  values: number[];
  color?: string;
  height?: number;
}

export const MiniWaveChart: React.FC<MiniWaveChartProps> = React.memo(({
  values,
  color = 'var(--md-primary)',
  height = 56,
}) => {
  const gradId = useId();
  const width = 240;
  const padTop = 6;
  const padBottom = 2;
  const pts = values.length >= 2 ? values : [0, 0];
  const maxVal = Math.max(1024, ...pts);

  const stepX = width / (pts.length - 1);
  const coords = pts.map((v, i) => {
    const x = i * stepX;
    const ratio = Math.min(1, Math.max(0, v / maxVal));
    const y = height - padBottom - ratio * (height - padTop - padBottom);
    return [x, y] as const;
  });

  // Smooth cubic bezier curve (matching FlClash App's soft upload/download wave)
  let line = `M ${coords[0][0].toFixed(1)} ${coords[0][1].toFixed(1)}`;
  for (let i = 1; i < coords.length; i++) {
    const [x0, y0] = coords[i - 1];
    const [x1, y1] = coords[i];
    const cx = ((x0 + x1) / 2).toFixed(1);
    line += ` C ${cx} ${y0.toFixed(1)}, ${cx} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  const area = `${line} L ${width} ${height} L 0 ${height} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="w-full overflow-visible block"
      style={{ height }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.26" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradId})`} />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});
