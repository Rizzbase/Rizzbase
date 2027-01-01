// Minimal QR encoder for the MFA setup URI.
//
// Byte mode, error correction level M, versions 1 to 10. That covers
// otpauth URIs up to 213 bytes, far beyond a Rizzbase setup URI, and
// keeps the bundle free of a QR dependency. The matrix is computed in
// memory from the URI the server already returned; nothing is stored
// or sent anywhere by this module. Returns null when the text is too
// long, so the caller can fall back to the setup key alone.

// Per version 1..10: error correction codewords per block, then block
// groups as [block count, data codewords per block].
const ECC_M: ReadonlyArray<readonly [number, ReadonlyArray<readonly [number, number]>]> = [
  [10, [[1, 16]]],
  [16, [[1, 28]]],
  [26, [[1, 44]]],
  [18, [[2, 32]]],
  [24, [[2, 43]]],
  [16, [[4, 27]]],
  [18, [[4, 31]]],
  [22, [[2, 38], [2, 39]]],
  [22, [[3, 36], [2, 37]]],
  [26, [[4, 43], [1, 44]]],
]

const ALIGNMENT: ReadonlyArray<ReadonlyArray<number>> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
]

const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0]

// 18 bit version information for versions 7..10.
const VERSION_INFO: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
}

// Galois field tables for Reed Solomon over GF(256), primitive 0x11d.
const GF_EXP = new Array<number>(512)
const GF_LOG = new Array<number>(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function reedSolomonDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root)
      if (j + 1 < result.length) result[j] ^= result[j + 1]
    }
    root = gfMul(root, 0x02)
  }
  return result
}

function reedSolomonRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0)
  for (const byte of data) {
    const factor = byte ^ result.shift()!
    result.push(0)
    divisor.forEach((coef, i) => {
      result[i] ^= gfMul(coef, factor)
    })
  }
  return result
}

class BitBuffer {
  bits: number[] = []
  append(value: number, length: number) {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1)
  }
  get length() {
    return this.bits.length
  }
}

function dataCodewords(bytes: number[], version: number, capacity: number): number[] {
  const bb = new BitBuffer()
  bb.append(0b0100, 4) // byte mode
  bb.append(bytes.length, version < 10 ? 8 : 16)
  for (const b of bytes) bb.append(b, 8)
  const capacityBits = capacity * 8
  bb.append(0, Math.min(4, capacityBits - bb.length)) // terminator
  while (bb.length % 8 !== 0) bb.append(0, 1)
  for (let pad = 0xec; bb.length < capacityBits; pad ^= 0xec ^ 0x11) bb.append(pad, 8)
  const out: number[] = []
  for (let i = 0; i < bb.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bb.bits[i + j]
    out.push(byte)
  }
  return out
}

function interleave(data: number[], version: number): number[] {
  const [ecPerBlock, groups] = ECC_M[version - 1]
  const divisor = reedSolomonDivisor(ecPerBlock)
  const blocks: number[][] = []
  const ecBlocks: number[][] = []
  let offset = 0
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + size)
      offset += size
      blocks.push(block)
      ecBlocks.push(reedSolomonRemainder(block, divisor))
    }
  }
  const out: number[] = []
  const longest = Math.max(...blocks.map((b) => b.length))
  for (let i = 0; i < longest; i++) {
    for (const block of blocks) if (i < block.length) out.push(block[i])
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of ecBlocks) out.push(block[i])
  }
  return out
}

type Module = boolean | null

function blankMatrix(version: number): { size: number; modules: Module[][] } {
  const size = version * 4 + 17
  const modules: Module[][] = Array.from({ length: size }, () =>
    new Array<Module>(size).fill(null),
  )
  const set = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && x < size && y >= 0 && y < size) modules[y][x] = dark
  }

  // Timing patterns.
  for (let i = 0; i < size; i++) {
    set(i, 6, i % 2 === 0)
    set(6, i, i % 2 === 0)
  }

  // Finder patterns with separators.
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        set(cx + dx, cy + dy, dist !== 2 && dist !== 4)
      }
    }
  }
  finder(3, 3)
  finder(size - 4, 3)
  finder(3, size - 4)

  // Alignment patterns, skipping the three finder corners.
  const centers = ALIGNMENT[version - 1]
  for (const cy of centers) {
    for (const cx of centers) {
      const corner =
        (cx === centers[0] && cy === centers[0]) ||
        (cx === centers[0] && cy === centers[centers.length - 1]) ||
        (cx === centers[centers.length - 1] && cy === centers[0])
      if (corner) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  // Reserve format information cells and the dark module.
  for (let i = 0; i <= 5; i++) set(8, i, false)
  set(8, 7, false)
  set(8, 8, false)
  set(7, 8, false)
  for (let i = 9; i < 15; i++) set(14 - i, 8, false)
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, false)
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, false)
  set(8, size - 8, true) // dark module

  // Version information areas for version 7 and up.
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      set(size - 11 + (i % 3), Math.floor(i / 3), false)
      set(Math.floor(i / 3), size - 11 + (i % 3), false)
    }
  }

  return { size, modules }
}

function drawFormat(modules: Module[][], size: number, mask: number) {
  // Level M indicator is 00, so the five data bits are just the mask.
  const data = mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const bits = ((data << 10) | rem) ^ 0x5412
  const get = (i: number) => ((bits >>> i) & 1) !== 0
  for (let i = 0; i <= 5; i++) modules[i][8] = get(i)
  modules[7][8] = get(6)
  modules[8][8] = get(7)
  modules[8][7] = get(8)
  for (let i = 9; i < 15; i++) modules[8][14 - i] = get(i)
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = get(i)
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = get(i)
  modules[size - 8][8] = true
}

function drawVersion(modules: Module[][], size: number, version: number) {
  if (version < 7) return
  const bits = VERSION_INFO[version]
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0
    modules[Math.floor(i / 3)][size - 11 + (i % 3)] = dark
    modules[size - 11 + (i % 3)][Math.floor(i / 3)] = dark
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0
    case 1: return y % 2 === 0
    case 2: return x % 3 === 0
    case 3: return (x + y) % 3 === 0
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0
    case 5: { const p = x * y; return p % 2 + p % 3 === 0 }
    case 6: { const p = x * y; return (p % 2 + p % 3) % 2 === 0 }
    default: return ((x + y) % 2 + (x * y) % 3) % 2 === 0
  }
}

function placeData(
  base: Module[][],
  size: number,
  codewords: number[],
  version: number,
  mask: number,
): boolean[][] {
  const modules = base.map((row) => row.slice())
  const bits: number[] = []
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((byte >>> i) & 1)
  }
  for (let i = 0; i < REMAINDER_BITS[version - 1]; i++) bits.push(0)

  let index = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (modules[y][x] === null) {
          let dark = index < bits.length && bits[index] === 1
          index++
          if (maskBit(mask, x, y)) dark = !dark
          modules[y][x] = dark
        }
      }
    }
  }
  drawFormat(modules, size, mask)
  drawVersion(modules, size, version)
  return modules.map((row) => row.map((cell) => cell === true))
}

// Standard mask penalty scoring, so the chosen mask scans well.
function penalty(m: boolean[][]): number {
  const size = m.length
  let score = 0
  const runs = (line: boolean[]) => {
    let total = 0
    let runColor = line[0]
    let runLength = 1
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === runColor) {
        runLength++
      } else {
        if (runLength >= 5) total += runLength - 2
        if (i < size) {
          runColor = line[i]
          runLength = 1
        }
      }
    }
    return total
  }
  for (let y = 0; y < size; y++) {
    score += runs(m[y])
    score += runs(m.map((row) => row[y]))
  }
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = m[y][x]
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) score += 3
    }
  }
  const finderLike = [true, false, true, true, true, false, true, false, false, false, false]
  const finderLikeRev = finderLike.slice().reverse()
  const matchesAt = (line: boolean[], start: number, pattern: boolean[]) =>
    pattern.every((bit, i) => line[start + i] === bit)
  for (let y = 0; y < size; y++) {
    const row = m[y]
    const col = m.map((r) => r[y])
    for (let i = 0; i + 11 <= size; i++) {
      if (matchesAt(row, i, finderLike) || matchesAt(row, i, finderLikeRev)) score += 40
      if (matchesAt(col, i, finderLike) || matchesAt(col, i, finderLikeRev)) score += 40
    }
  }
  const dark = m.flat().filter(Boolean).length
  const percent = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(percent - 50) / 5) * 10
  return score
}

export function qrMatrix(text: string): boolean[][] | null {
  const bytes = Array.from(new TextEncoder().encode(text))
  let version = 0
  let capacity = 0
  for (let v = 1; v <= 10; v++) {
    const cap = ECC_M[v - 1][1].reduce((sum, [count, size]) => sum + count * size, 0)
    const headerBits = 4 + (v < 10 ? 8 : 16)
    if (headerBits + bytes.length * 8 <= cap * 8) {
      version = v
      capacity = cap
      break
    }
  }
  if (version === 0) return null

  const codewords = interleave(dataCodewords(bytes, version, capacity), version)
  const { size, modules } = blankMatrix(version)
  let best: boolean[][] | null = null
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const candidate = placeData(modules, size, codewords, version, mask)
    const score = penalty(candidate)
    if (score < bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return best
}
