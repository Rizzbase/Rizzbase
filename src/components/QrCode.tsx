import { useMemo } from "react"
import { qrMatrix } from "./qr"

// Scannable QR for the MFA setup URI, drawn as inline SVG from the
// matrix computed in memory. White quiet zone and black modules in
// both themes, because authenticator cameras need the contrast.
// Renders nothing when the URI is too long to encode, leaving the
// setup key and open authenticator button as the fallback.
export default function QrCode({ value, label }: { value: string; label: string }) {
  const matrix = useMemo(() => (value ? qrMatrix(value) : null), [value])
  if (!matrix) return null
  const size = matrix.length
  const quiet = 4
  const total = size + quiet * 2
  let path = ""
  matrix.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x + quiet} ${y + quiet}h1v1h-1z`
    })
  })
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${total} ${total}`}
      style={{
        display: "block",
        width: "min(232px, 68vw)",
        height: "auto",
        background: "#ffffff",
        borderRadius: 16,
        padding: 0,
        boxShadow: "0 10px 30px rgba(0, 0, 0, 0.22)",
      }}
      shapeRendering="crispEdges"
    >
      <rect width={total} height={total} fill="#ffffff" />
      <path d={path} fill="#0b1220" />
    </svg>
  )
}
