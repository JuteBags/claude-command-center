// Placeholder rows while the first real data arrives. Never an empty "no agents" message for that.
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="sk-row"><span className="sk-circle" /><span className="sk-lines"><span style={{ width: `${55 + ((i * 17) % 30)}%` }} /><span style={{ width: `${30 + ((i * 11) % 25)}%` }} /></span></div>
      ))}
    </div>
  );
}
