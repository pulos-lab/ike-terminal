/** Lista „co: skąd albo dlaczego”, jedna pod drugą. */
export function Facts({ rows, className }: { rows: [string, string][]; className?: string }) {
  return (
    <dl className={className}>
      {rows.map(([term, text]) => (
        <div key={term} className="break-inside-avoid border-t border-border/60 py-1.5">
          <dt className="text-xs text-muted-foreground">{term}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}
