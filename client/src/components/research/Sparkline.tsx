import { formatChange } from '@/lib/research-metrics';

const W = 300;
const H = 52;
const PAD = 2;

/** Miniatura kursu z ostatniego roku; kolor = zmiana w tym okresie. */
export function Sparkline({
  points,
  className = 'h-[52px] w-full',
}: {
  points: number[];
  className?: string;
}) {
  if (points.length < 2) return <div className={className} />;
  const low = Math.min(...points);
  const span = Math.max(...points) - low || 1;
  const change = points[points.length - 1] / points[0] - 1;
  const d = points
    .map((v, i) => {
      const x = (i / (points.length - 1)) * W;
      const y = H - PAD - ((v - low) / span) * (H - 2 * PAD);
      return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join('');
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Kurs przez ostatni rok: ${formatChange(change)}`}
      className={`block ${className} ${change >= 0 ? 'text-gain' : 'text-loss'}`}
    >
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
