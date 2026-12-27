// Restrained glass loading system for Rizzbase Cloud.
// Liquid wave for page loads, dot matrix for sync and upload work,
// shimmer skeleton cards while project lists load. Presentation only.

export function LiquidLoader({ label }: { label: string }) {
  return (
    <div className="glass-loader" role="status" aria-label={label}>
      <span className="glass-loader-pill" aria-hidden="true">
        <span className="glass-loader-liquid" />
      </span>
      <span className="glass-loader-label">{label}</span>
    </div>
  )
}

export function DotMatrixLoader({ label }: { label: string }) {
  return (
    <span className="glass-dotmatrix" role="status" aria-label={label}>
      <span className="glass-dotmatrix-grid" aria-hidden="true">
        {Array.from({ length: 15 }, (_, i) => (
          <i key={i} style={{ animationDelay: `${(i % 5) * 0.12 + Math.floor(i / 5) * 0.08}s` }} />
        ))}
      </span>
      <span className="glass-loader-label">{label}</span>
    </span>
  )
}

export function SkeletonCards({ label, count = 3 }: { label: string; count?: number }) {
  return (
    <div className="glass-skeletons" role="status" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div className="glass-skeleton-card" key={i} aria-hidden="true">
          <span className="glass-skeleton-line w40" />
          <span className="glass-skeleton-line w85" />
          <span className="glass-skeleton-line w60" />
        </div>
      ))}
      <span className="glass-loader-label">{label}</span>
    </div>
  )
}
