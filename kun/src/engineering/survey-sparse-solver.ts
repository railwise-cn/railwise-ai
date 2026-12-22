/**
 * Sparse Geodetic Normal-Equation Solver
 *
 * Clean-room pure TypeScript implementation of published sparse direct methods
 * tailored for large terrestrial, traverse, leveling, and CPIII strip networks:
 *  1. Analytical O(m) Schur complement elimination of strictly diagonal
 *     station-orientation blocks N_omega_omega
 *  2. George-Liu pseudo-peripheral node selection + Reverse Cuthill-McKee (RCM)
 *     bandwidth-reducing symmetric permutation
 *  3. Variable-band (Skyline / Envelope) symmetric LDL^T factorization with
 *     optional Levenberg-Marquardt diagonal damping
 *  4. Exact Takahashi selected-inverse recursion on the skyline envelope for
 *     point covariances, relative edge covariances, orientation variances, and
 *     observation redundancy numbers in O(n * b^2)
 *  5. Exact bordered KKT solver (dense and sparse) for minimal-constraint and
 *     linearly constrained adjustment systems
 */

export type SparseEntry = Readonly<{
  index: number
  value: number
}>

export type SparsePlaneObservationRow = Readonly<{
  coordEntries: ReadonlyArray<SparseEntry>
  orientationIndex?: number
  orientationCoeff?: number
  misclosure: number
  weight: number
}>

export type RcmOrderingResult = Readonly<{
  perm: Int32Array
  invPerm: Int32Array
  originalBandwidth: number
  reducedBandwidth: number
  componentCount: number
}>

export type SkylineFactorization = Readonly<{
  n: number
  firstCol: Int32Array
  rowPtr: Int32Array
  lValues: Float64Array
  dValues: Float64Array
  envelopeSize: number
  maxHalfBandwidth: number
}>

export type SkylineFactorOutcome =
  | Readonly<{ ok: true; factor: SkylineFactorization; minAbsPivot: number; maxAbsPivot: number }>
  | Readonly<{ ok: false; failedRow: number; rank: number; reason: 'non-positive-pivot' | 'singular-pivot' | 'non-finite' }>

export type TakahashiSelectedInverse = Readonly<{
  n: number
  firstCol: Int32Array
  rowPtr: Int32Array
  zValues: Float64Array
  /** Query (i, j) in the permuted space; returns undefined if outside envelope. */
  getPermuted: (i: number, j: number) => number | undefined
}>

export type SchurEliminationResult = Readonly<{
  coordCount: number
  orientationCount: number
  reducedMatrix: SparseSymmetricBuilder
  reducedRhs: Float64Array
  orientationDiag: Float64Array
  orientationRhs: Float64Array
  couplingColumns: ReadonlyArray<ReadonlyArray<SparseEntry>>
  singularOrientations: number[]
}>

export type SparseSymmetricSolveResult = Readonly<{
  ok: true
  solution: Float64Array
  ordering: RcmOrderingResult
  factor: SkylineFactorization
  selectedInverse?: TakahashiSelectedInverse
  /** Query inverse entry in original (unpermuted) index space. */
  getInverseEntry: (i: number, j: number) => number | undefined
  minAbsPivot: number
  maxAbsPivot: number
}> | Readonly<{
  ok: false
  reason: 'non-positive-pivot' | 'singular-pivot' | 'non-finite'
  rank: number
  failedRow: number
}>

/**
 * Symmetric sparse matrix accumulator storing lower-triangular entries (row >= col).
 */
export class SparseSymmetricBuilder {
  readonly n: number
  private readonly lowerRows: Array<Map<number, number>>

  constructor(n: number) {
    this.n = n
    this.lowerRows = Array.from({ length: n }, () => new Map<number, number>())
  }

  /** Add value to symmetric entry (i, j) and (j, i). */
  add(i: number, j: number, value: number): void {
    if (value === 0 || !Number.isFinite(value)) return
    const row = i >= j ? i : j
    const col = i >= j ? j : i
    const map = this.lowerRows[row]!
    const next = (map.get(col) ?? 0) + value
    if (next === 0) map.delete(col)
    else map.set(col, next)
  }

  /** Add weight * v * v^T for a sparse row vector v. */
  addRank1(entries: ReadonlyArray<SparseEntry>, weight: number): void {
    if (weight === 0) return
    const len = entries.length
    for (let a = 0; a < len; a += 1) {
      const ea = entries[a]!
      const ia = ea.index
      const wa = ea.value * weight
      for (let b = a; b < len; b += 1) {
        const eb = entries[b]!
        this.add(ia, eb.index, wa * eb.value)
      }
    }
  }

  /** Get entry (i, j). */
  get(i: number, j: number): number {
    const row = i >= j ? i : j
    const col = i >= j ? j : i
    return this.lowerRows[row]?.get(col) ?? 0
  }

  /** Read diagonal vector. */
  diagonal(): Float64Array {
    const diag = new Float64Array(this.n)
    for (let i = 0; i < this.n; i += 1) {
      diag[i] = this.lowerRows[i]!.get(i) ?? 0
    }
    return diag
  }

  /** Lower-triangular nonzero rows for skyline construction or adjacency. */
  getLowerRows(): ReadonlyArray<ReadonlyMap<number, number>> {
    return this.lowerRows
  }

  /** Build symmetric undirected adjacency lists (excluding self-loops). */
  buildAdjacency(): number[][] {
    const adj: number[][] = Array.from({ length: this.n }, () => [])
    for (let row = 0; row < this.n; row += 1) {
      for (const [col, val] of this.lowerRows[row]!) {
        if (col === row || val === 0) continue
        adj[row]!.push(col)
        adj[col]!.push(row)
      }
    }
    return adj
  }

  /** Half-bandwidth max |i - j| over nonzero entries. */
  bandwidth(): number {
    let bw = 0
    for (let row = 0; row < this.n; row += 1) {
      for (const [col, val] of this.lowerRows[row]!) {
        if (val !== 0 && row - col > bw) bw = row - col
      }
    }
    return bw
  }

  /** Count of lower-triangular nonzeros. */
  nnzLower(): number {
    let count = 0
    for (let row = 0; row < this.n; row += 1) count += this.lowerRows[row]!.size
    return count
  }

  /** Clone into an independent builder (useful for trial damping steps). */
  clone(): SparseSymmetricBuilder {
    const copy = new SparseSymmetricBuilder(this.n)
    for (let row = 0; row < this.n; row += 1) {
      const dst = copy.lowerRows[row]!
      for (const [col, val] of this.lowerRows[row]!) {
        dst.set(col, val)
      }
    }
    return copy
  }

  /** Multiply y = A * x. */
  multiplyVector(x: ArrayLike<number>): Float64Array {
    const y = new Float64Array(this.n)
    for (let row = 0; row < this.n; row += 1) {
      const xr = x[row] ?? 0
      for (const [col, val] of this.lowerRows[row]!) {
        if (col === row) {
          y[row]! += val * xr
        } else {
          y[row]! += val * (x[col] ?? 0)
          y[col]! += val * xr
        }
      }
    }
    return y
  }

  /** Export to dense n x n matrix. */
  toDense(): number[][] {
    const mat = Array.from({ length: this.n }, () => new Array<number>(this.n).fill(0))
    for (let row = 0; row < this.n; row += 1) {
      for (const [col, val] of this.lowerRows[row]!) {
        mat[row]![col] = val
        mat[col]![row] = val
      }
    }
    return mat
  }

  /** Build from a dense symmetric matrix. */
  static fromDense(mat: ReadonlyArray<ReadonlyArray<number>>, tol = 0): SparseSymmetricBuilder {
    const n = mat.length
    const builder = new SparseSymmetricBuilder(n)
    for (let i = 0; i < n; i += 1) {
      const row = mat[i]!
      for (let j = 0; j <= i; j += 1) {
        const v = row[j]!
        if (Math.abs(v) > tol) builder.add(i, j, v)
      }
    }
    return builder
  }
}

/**
 * Analytical O(m) Schur-complement elimination of strictly diagonal
 * station orientation unknowns omega_j:
 *   N_red = N_xx - N_xw * N_ww^-1 * N_wx
 *   b_red = b_x  - N_xw * N_ww^-1 * b_w
 */
export function schurEliminateOrientations(
  coordCount: number,
  orientationCount: number,
  rows: ReadonlyArray<SparsePlaneObservationRow>
): SchurEliminationResult {
  const reducedMatrix = new SparseSymmetricBuilder(coordCount)
  const reducedRhs = new Float64Array(coordCount)
  const orientationDiag = new Float64Array(orientationCount)
  const orientationRhs = new Float64Array(orientationCount)
  const couplingMaps: Array<Map<number, number>> = Array.from(
    { length: orientationCount },
    () => new Map<number, number>()
  )

  for (let r = 0; r < rows.length; r += 1) {
    const obs = rows[r]!
    const w = obs.weight
    if (!(w > 0) || !Number.isFinite(w)) continue
    const entries = obs.coordEntries
    const lr = obs.misclosure

    // Accumulate N_xx and b_x
    reducedMatrix.addRank1(entries, w)
    for (let a = 0; a < entries.length; a += 1) {
      const ea = entries[a]!
      reducedRhs[ea.index]! += ea.value * w * lr
    }

    // Accumulate diagonal N_ww, b_w, and sparse coupling column c_j = (N_xw)_{:, j}
    if (obs.orientationIndex !== undefined && obs.orientationCoeff !== undefined && obs.orientationCoeff !== 0) {
      const j = obs.orientationIndex
      const aw = obs.orientationCoeff
      const wAw = w * aw
      orientationDiag[j]! += wAw * aw
      orientationRhs[j]! += wAw * lr
      const colMap = couplingMaps[j]!
      for (let a = 0; a < entries.length; a += 1) {
        const ea = entries[a]!
        colMap.set(ea.index, (colMap.get(ea.index) ?? 0) + wAw * ea.value)
      }
    }
  }

  const couplingColumns: Array<Array<SparseEntry>> = new Array(orientationCount)
  const singularOrientations: number[] = []

  for (let j = 0; j < orientationCount; j += 1) {
    const d = orientationDiag[j]!
    const entries: SparseEntry[] = []
    for (const [index, value] of couplingMaps[j]!) {
      if (value !== 0) entries.push({ index, value })
    }
    couplingColumns[j] = entries
    if (!Number.isFinite(d) || Math.abs(d) <= 1e-18) {
      singularOrientations.push(j)
      continue
    }
    const invD = 1 / d
    const bwj = orientationRhs[j]!
    // N_red -= (1 / d_j) * c_j * c_j^T
    reducedMatrix.addRank1(entries, -invD)
    // b_red -= (b_w[j] / d_j) * c_j
    const rhsScale = bwj * invD
    for (let a = 0; a < entries.length; a += 1) {
      const ea = entries[a]!
      reducedRhs[ea.index]! -= rhsScale * ea.value
    }
  }

  return {
    coordCount,
    orientationCount,
    reducedMatrix,
    reducedRhs,
    orientationDiag,
    orientationRhs,
    couplingColumns,
    singularOrientations
  }
}

/**
 * Recover station orientation corrections from solved coordinate corrections:
 *   delta_omega_j = (b_w[j] - c_j^T * delta_x) / d_j
 */
export function schurBackSubstituteOrientations(
  schur: SchurEliminationResult,
  coordCorrections: ArrayLike<number>
): Float64Array {
  const omega = new Float64Array(schur.orientationCount)
  for (let j = 0; j < schur.orientationCount; j += 1) {
    const d = schur.orientationDiag[j]!
    if (!Number.isFinite(d) || Math.abs(d) <= 1e-18) {
      omega[j] = 0
      continue
    }
    let dot = 0
    const col = schur.couplingColumns[j]!
    for (let a = 0; a < col.length; a += 1) {
      const ea = col[a]!
      dot += ea.value * (coordCorrections[ea.index] ?? 0)
    }
    omega[j] = (schur.orientationRhs[j]! - dot) / d
  }
  return omega
}

/**
 * Exact station orientation cofactor (Q_ww)_{jj} = 1/d_j + (1/d_j^2) * c_j^T Q_xx c_j
 * using only entries of Q_xx within the clique of station j (always present in L's skyline!).
 */
export function computeSchurOrientationCofactor(
  schur: SchurEliminationResult,
  orientationIndex: number,
  getQxx: (i: number, j: number) => number
): number {
  const d = schur.orientationDiag[orientationIndex]!
  if (!Number.isFinite(d) || Math.abs(d) <= 1e-18) return 0
  const col = schur.couplingColumns[orientationIndex]!
  let cQc = 0
  const len = col.length
  for (let a = 0; a < len; a += 1) {
    const ea = col[a]!
    cQc += ea.value * ea.value * getQxx(ea.index, ea.index)
    for (let b = a + 1; b < len; b += 1) {
      const eb = col[b]!
      cQc += 2 * ea.value * eb.value * getQxx(ea.index, eb.index)
    }
  }
  return 1 / d + cQc / (d * d)
}

/**
 * Exact observation cofactor a_k Q a_k^T for an observation touching coordinates
 * and optionally a Schur-eliminated orientation unknown omega_j:
 *   Let w = a_{k,x} - (a_{k,w} / d_j) * c_j.
 *   Then a_k Q a_k^T = w^T Q_xx w + a_{k,w}^2 / d_j.
 */
export function computeSchurObservationCofactor(
  schur: SchurEliminationResult,
  obs: SparsePlaneObservationRow,
  getQxx: (i: number, j: number) => number
): number {
  if (obs.orientationIndex === undefined || obs.orientationCoeff === undefined || obs.orientationCoeff === 0) {
    const entries = obs.coordEntries
    let q = 0
    for (let a = 0; a < entries.length; a += 1) {
      const ea = entries[a]!
      q += ea.value * ea.value * getQxx(ea.index, ea.index)
      for (let b = a + 1; b < entries.length; b += 1) {
        const eb = entries[b]!
        q += 2 * ea.value * eb.value * getQxx(ea.index, eb.index)
      }
    }
    return q
  }

  const j = obs.orientationIndex
  const aw = obs.orientationCoeff
  const d = schur.orientationDiag[j]!
  if (!Number.isFinite(d) || Math.abs(d) <= 1e-18) return 0

  const combined = new Map<number, number>()
  for (const ea of obs.coordEntries) {
    combined.set(ea.index, (combined.get(ea.index) ?? 0) + ea.value)
  }
  const scale = -aw / d
  for (const ec of schur.couplingColumns[j]!) {
    combined.set(ec.index, (combined.get(ec.index) ?? 0) + scale * ec.value)
  }
  const wEntries: SparseEntry[] = []
  for (const [index, value] of combined) {
    if (value !== 0) wEntries.push({ index, value })
  }
  let wQw = 0
  for (let a = 0; a < wEntries.length; a += 1) {
    const ea = wEntries[a]!
    wQw += ea.value * ea.value * getQxx(ea.index, ea.index)
    for (let b = a + 1; b < wEntries.length; b += 1) {
      const eb = wEntries[b]!
      wQw += 2 * ea.value * eb.value * getQxx(ea.index, eb.index)
    }
  }
  return wQw + (aw * aw) / d
}

/**
 * Reverse Cuthill-McKee (RCM) bandwidth-reducing symmetric ordering
 * using George-Liu pseudo-peripheral node selection per connected component.
 */
export function computeRcmOrdering(builder: SparseSymmetricBuilder): RcmOrderingResult {
  const n = builder.n
  const originalBandwidth = builder.bandwidth()
  if (n <= 1) {
    const perm = new Int32Array(n)
    const invPerm = new Int32Array(n)
    if (n === 1) {
      perm[0] = 0
      invPerm[0] = 0
    }
    return { perm, invPerm, originalBandwidth, reducedBandwidth: originalBandwidth, componentCount: n }
  }

  const adj = builder.buildAdjacency()
  const degree = new Int32Array(n)
  for (let i = 0; i < n; i += 1) {
    degree[i] = adj[i]!.length
    // Pre-sort neighbor lists by ascending degree (tie-break by node id)
    adj[i]!.sort((a, b) => degree[a]! - degree[b]! || a - b)
  }

  const visited = new Uint8Array(n)
  const levelStamp = new Int32Array(n)
  let currentStamp = 0
  const bfsQueue = new Int32Array(n)

  const findPseudoPeripheral = (seed: number): number => {
    let root = seed
    let bestDepth = -1
    for (let iter = 0; iter < 12; iter += 1) {
      currentStamp += 1
      let head = 0
      let tail = 0
      bfsQueue[tail++] = root
      levelStamp[root] = currentStamp
      let levelStart = 0
      let levelEnd = 1
      let depth = 0
      let lastLevelStart = 0
      let lastLevelEnd = 1

      while (head < tail) {
        lastLevelStart = levelStart
        lastLevelEnd = levelEnd
        levelStart = tail
        while (head < levelEnd) {
          const u = bfsQueue[head++]!
          const nbrs = adj[u]!
          for (let k = 0; k < nbrs.length; k += 1) {
            const v = nbrs[k]!
            if (levelStamp[v] !== currentStamp) {
              levelStamp[v] = currentStamp
              bfsQueue[tail++] = v
            }
          }
        }
        levelEnd = tail
        if (levelEnd > levelStart) depth += 1
      }

      if (depth <= bestDepth) break
      bestDepth = depth
      let nextRoot = bfsQueue[lastLevelStart]!
      let minDeg = degree[nextRoot]!
      for (let i = lastLevelStart + 1; i < lastLevelEnd; i += 1) {
        const cand = bfsQueue[i]!
        if (degree[cand]! < minDeg) {
          minDeg = degree[cand]!
          nextRoot = cand
        }
      }
      root = nextRoot
    }
    return root
  }

  const perm = new Int32Array(n)
  let writePos = 0
  let componentCount = 0

  while (writePos < n) {
    // Pick unvisited node with minimum degree
    let seed = -1
    let minDeg = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < n; i += 1) {
      if (!visited[i] && degree[i]! < minDeg) {
        minDeg = degree[i]!
        seed = i
      }
    }
    if (seed < 0) break
    componentCount += 1

    const startNode = findPseudoPeripheral(seed)
    const compStart = writePos
    let head = compStart
    perm[writePos++] = startNode
    visited[startNode] = 1

    while (head < writePos) {
      const u = perm[head++]!
      const nbrs = adj[u]!
      for (let k = 0; k < nbrs.length; k += 1) {
        const v = nbrs[k]!
        if (!visited[v]) {
          visited[v] = 1
          perm[writePos++] = v
        }
      }
    }

    // Reverse this component (Cuthill-McKee -> Reverse Cuthill-McKee)
    let lo = compStart
    let hi = writePos - 1
    while (lo < hi) {
      const tmp = perm[lo]!
      perm[lo] = perm[hi]!
      perm[hi] = tmp
      lo += 1
      hi -= 1
    }
  }

  const invPerm = new Int32Array(n)
  for (let newIdx = 0; newIdx < n; newIdx += 1) {
    invPerm[perm[newIdx]!] = newIdx
  }

  // Compute reduced bandwidth
  let reducedBandwidth = 0
  const lowerRows = builder.getLowerRows()
  for (let oldRow = 0; oldRow < n; oldRow += 1) {
    const newR = invPerm[oldRow]!
    for (const [oldCol, val] of lowerRows[oldRow]!) {
      if (val === 0) continue
      const diff = Math.abs(newR - invPerm[oldCol]!)
      if (diff > reducedBandwidth) reducedBandwidth = diff
    }
  }

  return { perm, invPerm, originalBandwidth, reducedBandwidth, componentCount }
}

/**
 * Construct a variable-band (skyline) lower-triangular storage from a sparse
 * symmetric builder and permutation invPerm (oldIdx -> newIdx), then factor
 * P A P^T = L D L^T in place.
 */
export function factorSkylineLdlt(
  builder: SparseSymmetricBuilder,
  invPerm?: Int32Array,
  options: Readonly<{
    requirePositiveDefinite?: boolean
    pivotTolerance?: number
    /** Optional Levenberg-Marquardt damping: A_ii <- A_ii + lambda * max(1, |A_ii|). */
    lmLambda?: number
  }> = {}
): SkylineFactorOutcome {
  const n = builder.n
  if (n === 0) {
    return {
      ok: true,
      factor: {
        n: 0,
        firstCol: new Int32Array(0),
        rowPtr: new Int32Array(1),
        lValues: new Float64Array(0),
        dValues: new Float64Array(0),
        envelopeSize: 0,
        maxHalfBandwidth: 0
      },
      minAbsPivot: 1,
      maxAbsPivot: 1
    }
  }

  const firstCol = new Int32Array(n)
  for (let i = 0; i < n; i += 1) firstCol[i] = i

  const lowerRows = builder.getLowerRows()
  for (let oldRow = 0; oldRow < n; oldRow += 1) {
    const pRow = invPerm ? invPerm[oldRow]! : oldRow
    for (const [oldCol, val] of lowerRows[oldRow]!) {
      if (val === 0) continue
      const pCol = invPerm ? invPerm[oldCol]! : oldCol
      const r = pRow >= pCol ? pRow : pCol
      const c = pRow >= pCol ? pCol : pRow
      if (c < firstCol[r]!) firstCol[r] = c
    }
  }

  const rowPtr = new Int32Array(n + 1)
  let maxHalfBandwidth = 0
  for (let i = 0; i < n; i += 1) {
    const span = i - firstCol[i]!
    if (span > maxHalfBandwidth) maxHalfBandwidth = span
    rowPtr[i + 1] = rowPtr[i]! + span + 1
  }
  const envelopeSize = rowPtr[n]!
  const lValues = new Float64Array(envelopeSize)

  // Scatter permuted lower-triangular entries into skyline array
  let maxEntry = 0
  for (let oldRow = 0; oldRow < n; oldRow += 1) {
    const pRow = invPerm ? invPerm[oldRow]! : oldRow
    for (const [oldCol, val] of lowerRows[oldRow]!) {
      if (val === 0) continue
      const pCol = invPerm ? invPerm[oldCol]! : oldCol
      const r = pRow >= pCol ? pRow : pCol
      const c = pRow >= pCol ? pCol : pRow
      const pos = rowPtr[r]! + (c - firstCol[r]!)
      lValues[pos]! += val
      const av = Math.abs(val)
      if (av > maxEntry) maxEntry = av
    }
  }

  const lmLambda = options.lmLambda ?? 0
  if (lmLambda > 0) {
    for (let i = 0; i < n; i += 1) {
      const diagPos = rowPtr[i + 1]! - 1
      const base = Math.abs(lValues[diagPos]!)
      lValues[diagPos]! += lmLambda * Math.max(1e-6, base)
    }
  }

  const requirePD = options.requirePositiveDefinite ?? true
  const pivotTol = options.pivotTolerance ?? Math.max(1e-14, maxEntry * 1e-13)
  const dValues = new Float64Array(n)
  const temp = new Float64Array(maxHalfBandwidth + 1)

  let minAbsPivot = Number.POSITIVE_INFINITY
  let maxAbsPivot = 0

  for (let i = 0; i < n; i += 1) {
    const fcI = firstCol[i]!
    const rpI = rowPtr[i]!
    for (let j = fcI; j < i; j += 1) {
      const fcJ = firstCol[j]!
      const rpJ = rowPtr[j]!
      const kStart = fcI > fcJ ? fcI : fcJ
      let s = lValues[rpI + (j - fcI)]!
      for (let k = kStart; k < j; k += 1) {
        s -= temp[k - fcI]! * lValues[rpJ + (k - fcJ)]!
      }
      temp[j - fcI] = s
    }

    let diag = lValues[rpI + (i - fcI)]!
    for (let j = fcI; j < i; j += 1) {
      const t = temp[j - fcI]!
      const lj = t / dValues[j]!
      lValues[rpI + (j - fcI)] = lj
      diag -= t * lj
    }

    if (!Number.isFinite(diag)) {
      return { ok: false, failedRow: i, rank: i, reason: 'non-finite' }
    }
    if (requirePD) {
      if (diag <= pivotTol) {
        return { ok: false, failedRow: i, rank: i, reason: 'non-positive-pivot' }
      }
    } else if (Math.abs(diag) <= pivotTol) {
      return { ok: false, failedRow: i, rank: i, reason: 'singular-pivot' }
    }

    dValues[i] = diag
    lValues[rpI + (i - fcI)] = 1
    const absDiag = Math.abs(diag)
    if (absDiag < minAbsPivot) minAbsPivot = absDiag
    if (absDiag > maxAbsPivot) maxAbsPivot = absDiag
  }

  return {
    ok: true,
    factor: { n, firstCol, rowPtr, lValues, dValues, envelopeSize, maxHalfBandwidth },
    minAbsPivot: Number.isFinite(minAbsPivot) ? minAbsPivot : 0,
    maxAbsPivot
  }
}

/**
 * Solve (L D L^T) x = b in the permuted space.
 */
export function solveSkylineLdlt(factor: SkylineFactorization, rhs: ArrayLike<number>): Float64Array {
  const { n, firstCol, rowPtr, lValues, dValues } = factor
  const y = new Float64Array(n)

  // Forward substitution: L y = b
  for (let i = 0; i < n; i += 1) {
    const fcI = firstCol[i]!
    const rpI = rowPtr[i]!
    let s = rhs[i] ?? 0
    for (let j = fcI; j < i; j += 1) {
      s -= lValues[rpI + (j - fcI)]! * y[j]!
    }
    y[i] = s
  }

  // Diagonal scaling: D w = y
  for (let i = 0; i < n; i += 1) {
    y[i] = y[i]! / dValues[i]!
  }

  // Backward substitution: L^T x = w (contiguous row-wise scatter)
  for (let i = n - 1; i >= 0; i -= 1) {
    const xi = y[i]!
    if (xi === 0) continue
    const fcI = firstCol[i]!
    const rpI = rowPtr[i]!
    for (let j = fcI; j < i; j += 1) {
      y[j]! -= lValues[rpI + (j - fcI)]! * xi
    }
  }

  return y
}

/**
 * Takahashi selected-inverse recursion on the skyline envelope of L D L^T.
 *
 * Computes the EXACT inverse entries Z = (L D L^T)^-1 for every (i, j) inside
 * the lower skyline envelope (firstCol[i] <= j <= i) in O(n * b^2) time and
 * O(envelopeSize) memory.
 */
export function takahashiSkylineInverse(factor: SkylineFactorization): TakahashiSelectedInverse {
  const { n, firstCol, rowPtr, lValues, dValues, envelopeSize } = factor
  const zValues = new Float64Array(envelopeSize)

  // Build column-wise list of rows i > j where firstCol[i] <= j (strictly below diagonal in col j)
  const colCounts = new Int32Array(n)
  for (let i = 0; i < n; i += 1) {
    const fc = firstCol[i]!
    for (let j = fc; j < i; j += 1) {
      colCounts[j]! += 1
    }
  }
  const colPtr = new Int32Array(n + 1)
  for (let j = 0; j < n; j += 1) colPtr[j + 1] = colPtr[j]! + colCounts[j]!
  const colRows = new Int32Array(colPtr[n]!)
  const colCursor = new Int32Array(colPtr)
  for (let i = 0; i < n; i += 1) {
    const fc = firstCol[i]!
    for (let j = fc; j < i; j += 1) {
      colRows[colCursor[j]!] = i
      colCursor[j]! += 1
    }
  }

  // Compute Z backwards column by column (j = n-1 .. 0)
  for (let j = n - 1; j >= 0; j -= 1) {
    const cStart = colPtr[j]!
    const cEnd = colPtr[j + 1]!

    // Off-diagonal entries Z[i, j] for all rows i in column j's envelope (i > j)
    for (let idxI = cEnd - 1; idxI >= cStart; idxI -= 1) {
      const i = colRows[idxI]!
      const fcI = firstCol[i]!
      const rpI = rowPtr[i]!
      let sum = 0
      for (let idxK = cStart; idxK < cEnd; idxK += 1) {
        const k = colRows[idxK]!
        const lkj = lValues[rowPtr[k]! + (j - firstCol[k]!)]!
        if (lkj === 0) continue
        // Z[k, i] is always in lower envelope: if k >= i then (k, i), else (i, k)
        const zki = k >= i
          ? zValues[rowPtr[k]! + (i - firstCol[k]!)]!
          : zValues[rpI + (k - fcI)]!
        sum += lkj * zki
      }
      zValues[rpI + (j - fcI)] = -sum
    }

    // Diagonal entry Z[j, j] = 1/D_j - sum_{k > j} L[k, j] * Z[k, j]
    let diagSum = 0
    for (let idxK = cStart; idxK < cEnd; idxK += 1) {
      const k = colRows[idxK]!
      const posKJ = rowPtr[k]! + (j - firstCol[k]!)
      diagSum += lValues[posKJ]! * zValues[posKJ]!
    }
    zValues[rowPtr[j + 1]! - 1] = 1 / dValues[j]! - diagSum
  }

  const getPermuted = (i: number, j: number): number | undefined => {
    const r = i >= j ? i : j
    const c = i >= j ? j : i
    if (r < 0 || r >= n || c < firstCol[r]!) return undefined
    return zValues[rowPtr[r]! + (c - firstCol[r]!)]!
  }

  return { n, firstCol, rowPtr, zValues, getPermuted }
}

/**
 * High-level sparse symmetric direct solver:
 * RCM ordering -> Skyline LDL^T -> forward/back solve -> optional Takahashi inverse.
 */
export function solveSparseSymmetricSystem(
  builder: SparseSymmetricBuilder,
  rhs: ArrayLike<number>,
  options: Readonly<{
    ordering?: RcmOrderingResult
    computeSelectedInverse?: boolean
    requirePositiveDefinite?: boolean
    pivotTolerance?: number
    lmLambda?: number
  }> = {}
): SparseSymmetricSolveResult {
  const n = builder.n
  const ordering = options.ordering ?? computeRcmOrdering(builder)
  const { perm, invPerm } = ordering

  const factored = factorSkylineLdlt(builder, invPerm, {
    requirePositiveDefinite: options.requirePositiveDefinite,
    pivotTolerance: options.pivotTolerance,
    lmLambda: options.lmLambda
  })
  if (!factored.ok) {
    return factored
  }

  const permRhs = new Float64Array(n)
  for (let newIdx = 0; newIdx < n; newIdx += 1) {
    permRhs[newIdx] = rhs[perm[newIdx]!] ?? 0
  }
  const permSol = solveSkylineLdlt(factored.factor, permRhs)
  const solution = new Float64Array(n)
  for (let newIdx = 0; newIdx < n; newIdx += 1) {
    solution[perm[newIdx]!] = permSol[newIdx]!
  }

  const selectedInverse = options.computeSelectedInverse ? takahashiSkylineInverse(factored.factor) : undefined

  const getInverseEntry = (i: number, j: number): number | undefined => {
    if (!selectedInverse) return undefined
    return selectedInverse.getPermuted(invPerm[i]!, invPerm[j]!)
  }

  return {
    ok: true,
    solution,
    ordering,
    factor: factored.factor,
    selectedInverse,
    getInverseEntry,
    minAbsPivot: factored.minAbsPivot,
    maxAbsPivot: factored.maxAbsPivot
  }
}

/**
 * Dense exact KKT bordered solver for constrained normal equations:
 *   [ N   C^T ] [ x  ] = [ b ]
 *   [ C    0  ] [ mu ]   [ w ]
 *
 * Returns exact solution x, Lagrange multipliers mu, and exact parameter
 * cofactor matrix Q_xx (top-left n x n block of the bordered inverse).
 */
export function solveKktBorderedDense(
  N: ReadonlyArray<ReadonlyArray<number>>,
  b: ReadonlyArray<number>,
  C: ReadonlyArray<ReadonlyArray<number>>,
  w: ReadonlyArray<number>
): Readonly<{
  ok: true
  solution: number[]
  multipliers: number[]
  covariance: number[][]
}> | Readonly<{ ok: false }> {
  const n = N.length
  const m = C.length
  const dim = n + m
  if (dim === 0) return { ok: true, solution: [], multipliers: [], covariance: [] }

  // Equilibrate constraint scaling so C rows have norm comparable to N diagonal
  let nScale = 0
  for (let i = 0; i < n; i += 1) {
    const v = Math.abs(N[i]![i]!)
    if (v > nScale) nScale = v
  }
  if (!(nScale > 0)) nScale = 1
  const cRowScales = new Array<number>(m).fill(1)
  for (let r = 0; r < m; r += 1) {
    let rowNorm = 0
    for (let j = 0; j < n; j += 1) rowNorm += C[r]![j]! * C[r]![j]!
    rowNorm = Math.sqrt(rowNorm)
    cRowScales[r] = rowNorm > 1e-15 ? Math.sqrt(nScale) / rowNorm : 1
  }

  // Build equilibrated bordered matrix M
  const M = Array.from({ length: dim }, () => new Array<number>(dim).fill(0))
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      M[i]![j] = N[i]![j]!
    }
  }
  for (let r = 0; r < m; r += 1) {
    const s = cRowScales[r]!
    for (let j = 0; j < n; j += 1) {
      const v = C[r]![j]! * s
      M[n + r]![j] = v
      M[j]![n + r] = v
    }
  }

  // Gauss-Jordan with partial pivoting on M to get exact inverse
  const inv = Array.from({ length: dim }, (_, i) => Array.from({ length: dim }, (__, j) => (i === j ? 1 : 0)))
  for (let col = 0; col < dim; col += 1) {
    let pivotRow = col
    let maxVal = Math.abs(M[col]![col]!)
    for (let r = col + 1; r < dim; r += 1) {
      const av = Math.abs(M[r]![col]!)
      if (av > maxVal) {
        maxVal = av
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-13 * Math.max(1, nScale)) {
      return { ok: false }
    }
    if (pivotRow !== col) {
      ;[M[col], M[pivotRow]] = [M[pivotRow]!, M[col]!]
      ;[inv[col], inv[pivotRow]] = [inv[pivotRow]!, inv[col]!]
    }
    const diag = M[col]![col]!
    for (let j = 0; j < dim; j += 1) {
      M[col]![j]! /= diag
      inv[col]![j]! /= diag
    }
    for (let r = 0; r < dim; r += 1) {
      if (r === col) continue
      const factor = M[r]![col]!
      if (factor === 0) continue
      for (let j = 0; j < dim; j += 1) {
        M[r]![j]! -= factor * M[col]![j]!
        inv[r]![j]! -= factor * inv[col]![j]!
      }
    }
  }

  const rhsScaled = new Array<number>(dim).fill(0)
  for (let i = 0; i < n; i += 1) rhsScaled[i] = b[i]!
  for (let r = 0; r < m; r += 1) rhsScaled[n + r] = w[r]! * cRowScales[r]!

  const solution = new Array<number>(n).fill(0)
  for (let i = 0; i < n; i += 1) {
    let sum = 0
    for (let j = 0; j < dim; j += 1) sum += inv[i]![j]! * rhsScaled[j]!
    solution[i] = sum
  }
  const multipliers = new Array<number>(m).fill(0)
  for (let r = 0; r < m; r += 1) {
    let sum = 0
    for (let j = 0; j < dim; j += 1) sum += inv[n + r]![j]! * rhsScaled[j]!
    multipliers[r] = sum * cRowScales[r]!
  }

  // Symmetrize top-left n x n covariance block Q_xx (invariant to constraint scaling!)
  const covariance = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => 0.5 * (inv[i]![j]! + inv[j]![i]!))
  )

  return { ok: true, solution, multipliers, covariance }
}

/**
 * Exact sparse KKT solver for sparse linear constraints C * x = w using
 * augmented-normal stabilization M = N + alpha * C^T C (preserves sparsity
 * whenever each constraint row touches only a few unknowns, e.g. 1-azimuth
 * minimal constraint!):
 *   Q_xx = M^-1 - M^-1 C^T (C M^-1 C^T)^-1 C M^-1
 *   x    = M^-1 (b + alpha C^T w) - M^-1 C^T (C M^-1 C^T)^-1 (C M^-1 (b + alpha C^T w) - w)
 */
export function solveKktSparse(
  builder: SparseSymmetricBuilder,
  rhs: ArrayLike<number>,
  constraints: ReadonlyArray<{ entries: ReadonlyArray<SparseEntry>; rhs: number }>,
  options: Readonly<{
    ordering?: RcmOrderingResult
    computeSelectedInverse?: boolean
    lmLambda?: number
  }> = {}
): Readonly<{
  ok: true
  solution: Float64Array
  ordering: RcmOrderingResult
  getInverseEntry: (i: number, j: number) => number | undefined
}> | Readonly<{ ok: false }> {
  const n = builder.n
  const m = constraints.length
  if (m === 0) {
    const res = solveSparseSymmetricSystem(builder, rhs, options)
    if (!res.ok) return { ok: false }
    return {
      ok: true,
      solution: res.solution,
      ordering: res.ordering,
      getInverseEntry: res.getInverseEntry
    }
  }

  const diag = builder.diagonal()
  let maxDiag = 1
  for (let i = 0; i < n; i += 1) {
    const av = Math.abs(diag[i]!)
    if (av > maxDiag) maxDiag = av
  }

  const aug = builder.clone()
  const augRhs = new Float64Array(n)
  for (let i = 0; i < n; i += 1) augRhs[i] = rhs[i] ?? 0

  const alphas: number[] = []
  for (let r = 0; r < m; r += 1) {
    const row = constraints[r]!
    let norm2 = 0
    for (const e of row.entries) norm2 += e.value * e.value
    const alpha = norm2 > 1e-18 ? maxDiag / norm2 : 1
    alphas.push(alpha)
    aug.addRank1(row.entries, alpha)
    for (const e of row.entries) {
      augRhs[e.index]! += alpha * e.value * row.rhs
    }
  }

  const solved = solveSparseSymmetricSystem(aug, augRhs, {
    ordering: options.ordering,
    computeSelectedInverse: options.computeSelectedInverse,
    lmLambda: options.lmLambda
  })
  if (!solved.ok) return { ok: false }

  const { perm, invPerm } = solved.ordering
  const xAug = solved.solution

  // Solve V = M^-1 C^T (m sparse triangular solves)
  const V: Float64Array[] = []
  for (let r = 0; r < m; r += 1) {
    const permC = new Float64Array(n)
    for (const e of constraints[r]!.entries) {
      permC[invPerm[e.index]!] = e.value
    }
    const permV = solveSkylineLdlt(solved.factor, permC)
    const vCol = new Float64Array(n)
    for (let newIdx = 0; newIdx < n; newIdx += 1) {
      vCol[perm[newIdx]!] = permV[newIdx]!
    }
    V.push(vCol)
  }

  // Form m x m Schur matrix S = C * V = C M^-1 C^T and residual d = C x_aug - w
  const S = Array.from({ length: m }, () => new Array<number>(m).fill(0))
  const d = new Array<number>(m).fill(0)
  for (let r = 0; r < m; r += 1) {
    const row = constraints[r]!
    let cx = 0
    for (const e of row.entries) cx += e.value * xAug[e.index]!
    d[r] = cx - row.rhs
    for (let c = 0; c < m; c += 1) {
      let sum = 0
      const vc = V[c]!
      for (const e of row.entries) sum += e.value * vc[e.index]!
      S[r]![c] = sum
    }
  }

  // Invert tiny m x m matrix S
  const sInv = invertSmallMatrix(S)
  if (!sInv) return { ok: false }

  // mu = S^-1 * d; solution = xAug - V * mu
  const mu = new Array<number>(m).fill(0)
  for (let r = 0; r < m; r += 1) {
    let sum = 0
    for (let c = 0; c < m; c += 1) sum += sInv[r]![c]! * d[c]!
    mu[r] = sum
  }
  const solution = new Float64Array(xAug)
  for (let r = 0; r < m; r += 1) {
    const vr = V[r]!
    const mr = mu[r]!
    for (let i = 0; i < n; i += 1) solution[i]! -= vr[i]! * mr
  }

  const getInverseEntry = (i: number, j: number): number | undefined => {
    const base = solved.getInverseEntry(i, j)
    if (base === undefined) return undefined
    let corr = 0
    for (let a = 0; a < m; a += 1) {
      const vai = V[a]![i]!
      for (let b = 0; b < m; b += 1) {
        corr += vai * sInv[a]![b]! * V[b]![j]!
      }
    }
    return base - corr
  }

  return { ok: true, solution, ordering: solved.ordering, getInverseEntry }
}

function invertSmallMatrix(mat: ReadonlyArray<ReadonlyArray<number>>): number[][] | null {
  const m = mat.length
  const a = mat.map((row) => [...row])
  const inv = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (__, j) => (i === j ? 1 : 0)))
  for (let col = 0; col < m; col += 1) {
    let pivotRow = col
    let maxVal = Math.abs(a[col]![col]!)
    for (let r = col + 1; r < m; r += 1) {
      const av = Math.abs(a[r]![col]!)
      if (av > maxVal) {
        maxVal = av
        pivotRow = r
      }
    }
    if (!Number.isFinite(maxVal) || maxVal <= 1e-15) return null
    if (pivotRow !== col) {
      ;[a[col], a[pivotRow]] = [a[pivotRow]!, a[col]!]
      ;[inv[col], inv[pivotRow]] = [inv[pivotRow]!, inv[col]!]
    }
    const diag = a[col]![col]!
    for (let j = 0; j < m; j += 1) {
      a[col]![j]! /= diag
      inv[col]![j]! /= diag
    }
    for (let r = 0; r < m; r += 1) {
      if (r === col) continue
      const f = a[r]![col]!
      if (f === 0) continue
      for (let j = 0; j < m; j += 1) {
        a[r]![j]! -= f * a[col]![j]!
        inv[r]![j]! -= f * inv[col]![j]!
      }
    }
  }
  return inv
}
