import type { EmbeddingProviderKindV1 } from '../contracts/knowledge-library.js'

export const HYBRID_RRF_K = 60
export const BUILTIN_SEMANTIC_PROVIDER_ID: EmbeddingProviderKindV1 = 'local_cjk_semantic'
export const BUILTIN_SEMANTIC_MODEL_ID = 'railwise-geotech-cjk-256d-v1'
export const BUILTIN_SEMANTIC_DIMS = 256

/**
 * Curated rail-transit, surveying, monitoring, and geotechnical domain concept
 * clusters. Mapping synonyms into shared canonical concept tokens lets the
 * built-in zero-download offline embedder recall semantically equivalent
 * engineering phrasing even when exact keywords differ (e.g. "基坑底板顶托失稳"
 * <-> "承压水突涌安全系数").
 */
const DOMAIN_CONCEPT_CLUSTERS: ReadonlyArray<{ id: string; terms: readonly string[] }> = [
  { id: 'c_settlement', terms: ['沉降', '下沉', '竖向位移', '沉陷', '沉降量', '沉降速率', '沉降槽', 'settlement', 'subsidence'] },
  { id: 'c_heave', terms: ['隆起', '抗隆起', '坑底隆起', '坑底抬升', '回弹', '底板隆起', 'heave', 'uplift'] },
  { id: 'c_horizontal', terms: ['水平位移', '测斜', '侧移', '深层水平位移', '墙体位移', '支护变形', 'inclinometer', 'lateral', 'horizontal'] },
  { id: 'c_uplift_artesian', terms: ['突涌', '承压水', '顶托', '底板失稳', '抗突涌', '水头压力', 'artesian', 'hydraulic'] },
  { id: 'c_piping', terms: ['管涌', '流土', '流砂', '渗漏', '涌水', '渗透稳定', '渗透破坏', 'piping', 'seepage'] },
  { id: 'c_shield', terms: ['盾构', '盾构穿越', '掘进', '顶管', 'tbm', '土压平衡', '泥水平衡', '同步注浆', 'shield', 'tunneling'] },
  { id: 'c_convergence', terms: ['收敛', '净空收敛', '净空变化', '椭圆度', '管片变形', '管片张开', '错台', 'convergence', 'clearance'] },
  { id: 'c_pit_support', terms: ['基坑', '深基坑', '支护', '地下连续墙', '地连墙', '围护墙', '灌注桩', '内支撑', '轴力', '锚索', 'pit', 'excavation', 'diaphragm'] },
  { id: 'c_slope', terms: ['边坡', '高边坡', '滑坡', '蠕变', '毕肖普', '条分法', '圆弧滑动', '顺层', '抗滑桩', 'slope', 'bishop', 'landslide'] },
  { id: 'c_metro_protect', terms: ['地铁保护区', '地保', '轨交保护', '控制保护区', '既有隧道', '运营隧道', '轨道交通', 'metro', 'rail'] },
  { id: 'c_survey_net', terms: ['控制网', 'cpii', 'cpiii', '精测网', '导线', '水准', '平差', '严密平差', '闭合差', '中误差', 'gnss', 'leveling', 'adjustment'] },
  { id: 'c_alarm', terms: ['报警', '预警', '消警', '控制值', '限值', '允许值', '黄警', '橙警', '红警', '速率限值', 'alarm', 'threshold', 'warning'] },
  { id: 'c_geology', terms: ['地勘', '勘察', '钻孔', '软土', '淤泥', '淤泥质黏土', '粉砂', '砂层', '液化', '地下水位', 'borehole', 'clay', 'strata'] },
  { id: 'c_track_geom', terms: ['轨距', '高低', '轨向', '水平', '三角坑', 'tqi', '道床', '轨道几何', '限界', 'track', 'gauge'] },
  { id: 'c_instruments', terms: ['全站仪', '静力水准', '自动化监测', '测斜仪', '轴力计', '钢筋计', '水位计', '孔隙水压力', '三维激光扫描', 'prism'] },
  { id: 'c_peck', terms: ['peck', '佩克', '沉降槽', '沉降槽宽度', '地层损失', '地层损失率', '高斯曲线', '高斯沉降槽', '反弯点', 'loganathan'] },
  { id: 'c_fem', terms: ['m法', '弹性地基梁', '有限元', '伺服反演', '反分析', '基床系数', 'winkler', 'fem', 'modulus'] },
  { id: 'c_tender', terms: ['招标', '投标', '技术标', '评分标准', '响应矩阵', '废标', '资质', '实施方案', 'tender', 'bid'] },
  { id: 'c_report', terms: ['日报', '周报', '月报', '快报', '穿越快报', '总结报告', '监测报告', '成果表', '评审回复'] },
  { id: 'c_standard', terms: ['规范', '规程', '标准', '强制性条文', '强条', '地方标准', '实施细则', '现行有效', 'standard', 'code'] }
]

const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff]+/g
const ASCII_TOKEN_RE = /[a-z0-9]+(?:[./_-][a-z0-9]+)*/gi

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function l2Normalize(vec: Float32Array): { vector: Float32Array; norm: number } {
  let sumSq = 0
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i]!
    sumSq += v * v
  }
  const norm = Math.sqrt(sumSq)
  if (norm > 1e-12) {
    const inv = 1 / norm
    for (let i = 0; i < vec.length; i += 1) {
      vec[i] = vec[i]! * inv
    }
  }
  return { vector: vec, norm }
}

/**
 * Computes a deterministic 256-dimensional unit-normalized Float32 embedding
 * using two orthogonal subspaces so document length never dilutes domain
 * concept recall:
 * - Dims [0..63]: Engineering domain concept cluster subspace (weight 0.65 when active)
 * - Dims [64..255]: Lexical CJK bigram/trigram + standard-code/ASCII subspace
 */
export function computeBuiltinSemanticEmbedding(
  text: string,
  dims: number = BUILTIN_SEMANTIC_DIMS
): Float32Array {
  const vec = new Float32Array(dims)
  const normalized = text.normalize('NFKC').toLowerCase().trim()
  if (!normalized) return vec

  const conceptDims = Math.min(64, Math.floor(dims / 4))
  const lexicalDims = dims - conceptDims
  const conceptVec = new Float32Array(conceptDims)
  const lexicalVec = new Float32Array(lexicalDims)

  const accumulateInto = (target: Float32Array, feature: string, weight: number): void => {
    const size = target.length
    const h1 = fnv1a32(feature, 0x811c9dc5)
    const h2 = fnv1a32(feature, 0x9e3779b1)
    const idx1 = h1 % size
    const sign1 = (h1 & 0x80000000) === 0 ? 1 : -1
    const idx2 = h2 % size
    const sign2 = (h2 & 0x80000000) === 0 ? 1 : -1
    target[idx1] = target[idx1]! + sign1 * weight
    target[idx2] = target[idx2]! + sign2 * (weight * 0.5)
  }

  // 1. Domain concept activation (orthogonal subspace, length-invariant)
  let conceptHitsTotal = 0
  for (const cluster of DOMAIN_CONCEPT_CLUSTERS) {
    let hits = 0
    for (const term of cluster.terms) {
      if (normalized.includes(term)) {
        hits += 1
      }
    }
    if (hits > 0) {
      conceptHitsTotal += 1
      accumulateInto(conceptVec, `concept:${cluster.id}`, 1 + Math.log1p(hits - 1) * 0.35)
    }
  }

  // 2. ASCII & standard code tokens
  for (const match of normalized.matchAll(ASCII_TOKEN_RE)) {
    const raw = match[0]
    if (!raw) continue
    const collapsed = raw.replace(/[./_-]+/g, '')
    if (collapsed.length >= 2) {
      accumulateInto(lexicalVec, `asc:${collapsed}`, 1.5)
    }
    for (const part of raw.split(/[./_-]+/)) {
      if (part.length >= 2 && part !== collapsed) {
        accumulateInto(lexicalVec, `asc:${part}`, 1.0)
      }
    }
  }

  // 3. CJK bigrams & trigrams
  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    const run = match[0]
    if (run.length === 1) {
      accumulateInto(lexicalVec, `c1:${run}`, 0.7)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      accumulateInto(lexicalVec, `c2:${run.slice(i, i + 2)}`, 1.0)
    }
    for (let i = 0; i < run.length - 2; i += 1) {
      accumulateInto(lexicalVec, `c3:${run.slice(i, i + 3)}`, 1.15)
    }
  }

  const conceptNorm = l2Normalize(conceptVec).norm
  const lexicalNorm = l2Normalize(lexicalVec).norm

  const hasConcept = conceptHitsTotal > 0 && conceptNorm > 1e-12
  const hasLexical = lexicalNorm > 1e-12
  const conceptScale = hasConcept ? (hasLexical ? Math.sqrt(0.62) : 1) : 0
  const lexicalScale = hasLexical ? (hasConcept ? Math.sqrt(0.38) : 1) : 0

  for (let i = 0; i < conceptDims; i += 1) {
    vec[i] = conceptVec[i]! * conceptScale
  }
  for (let i = 0; i < lexicalDims; i += 1) {
    vec[conceptDims + i] = lexicalVec[i]! * lexicalScale
  }

  return l2Normalize(vec).vector
}

export function cosineSimilarityNormalized(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 0
  let dot = 0
  for (let i = 0; i < len; i += 1) {
    dot += a[i]! * b[i]!
  }
  return dot
}

export function serializeFloat32Vector(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength)
}

export function deserializeFloat32Vector(blob: Buffer | Uint8Array, dims: number): Float32Array {
  const expectedBytes = dims * 4
  if (blob.byteLength < expectedBytes) {
    return new Float32Array(dims)
  }
  // Copy into aligned ArrayBuffer so Float32Array view never throws on odd byteOffset
  const copy = new Uint8Array(expectedBytes)
  copy.set(blob.subarray(0, expectedBytes))
  return new Float32Array(copy.buffer)
}

export interface EmbeddingProvider {
  readonly providerId: EmbeddingProviderKindV1
  readonly modelId: string
  readonly dims: number
  readonly offlineReady: boolean
  embedBatch(texts: readonly string[]): Promise<Float32Array[]>
}

export function createBuiltinSemanticEmbeddingProvider(): EmbeddingProvider {
  return {
    providerId: BUILTIN_SEMANTIC_PROVIDER_ID,
    modelId: BUILTIN_SEMANTIC_MODEL_ID,
    dims: BUILTIN_SEMANTIC_DIMS,
    offlineReady: true,
    async embedBatch(texts: readonly string[]): Promise<Float32Array[]> {
      return texts.map((text) => computeBuiltinSemanticEmbedding(text, BUILTIN_SEMANTIC_DIMS))
    }
  }
}

export interface OpenAiCompatibleEmbeddingOptions {
  baseUrl: string
  apiKey?: string
  model: string
  dims?: number
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export function createOpenAiCompatibleEmbeddingProvider(
  options: OpenAiCompatibleEmbeddingOptions
): EmbeddingProvider {
  const cleanBase = options.baseUrl.replace(/\/+$/, '')
  const endpoint = cleanBase.endsWith('/embeddings') ? cleanBase : `${cleanBase}/embeddings`
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = Math.max(2_000, Math.min(60_000, options.timeoutMs ?? 20_000))
  let resolvedDims = options.dims ?? 512

  return {
    providerId: 'openai_compatible',
    modelId: options.model,
    get dims() {
      return resolvedDims
    },
    offlineReady: cleanBase.includes('127.0.0.1') || cleanBase.includes('localhost'),
    async embedBatch(texts: readonly string[]): Promise<Float32Array[]> {
      if (texts.length === 0) return []
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      }
      if (options.apiKey?.trim()) {
        headers.Authorization = `Bearer ${options.apiKey.trim()}`
      }
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: options.model,
          input: texts
        }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!response.ok) {
        throw new Error(`Embedding API returned HTTP ${response.status}`)
      }
      const payload = (await response.json()) as {
        data?: Array<{ index?: number; embedding?: number[] }>
      }
      if (!Array.isArray(payload.data) || payload.data.length !== texts.length) {
        throw new Error('Embedding API returned unexpected vector count')
      }
      const ordered = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      return ordered.map((entry) => {
        const raw = entry.embedding ?? []
        if (raw.length > 0) resolvedDims = raw.length
        const arr = Float32Array.from(raw)
        return l2Normalize(arr).vector
      })
    }
  }
}

export interface RrfRankedCandidate {
  id: string
  rank: number // 1-based
}

export interface RrfFusedEntry {
  id: string
  rrfScore: number
  ftsRank?: number
  vectorRank?: number
  retrievalMode: 'hybrid_rrf' | 'fts_only' | 'vector_only'
}

/**
 * Combines FTS5 BM25 and vector cosine ranked candidate lists using standard
 * Reciprocal Rank Fusion (RRF, k = 60).
 */
export function fuseReciprocalRank(
  ftsRanked: readonly RrfRankedCandidate[],
  vectorRanked: readonly RrfRankedCandidate[],
  k: number = HYBRID_RRF_K
): RrfFusedEntry[] {
  const safeK = Math.max(1, Math.floor(k))
  const byId = new Map<string, { ftsRank?: number; vectorRank?: number; score: number }>()

  for (const item of ftsRanked) {
    const cur = byId.get(item.id) ?? { score: 0 }
    cur.ftsRank = item.rank
    cur.score += 1 / (safeK + item.rank)
    byId.set(item.id, cur)
  }

  for (const item of vectorRanked) {
    const cur = byId.get(item.id) ?? { score: 0 }
    cur.vectorRank = item.rank
    cur.score += 1 / (safeK + item.rank)
    byId.set(item.id, cur)
  }

  const fused: RrfFusedEntry[] = []
  for (const [id, entry] of byId.entries()) {
    const retrievalMode: RrfFusedEntry['retrievalMode'] =
      entry.ftsRank !== undefined && entry.vectorRank !== undefined
        ? 'hybrid_rrf'
        : entry.ftsRank !== undefined
          ? 'fts_only'
          : 'vector_only'
    fused.push({
      id,
      rrfScore: Number(entry.score.toFixed(6)),
      ...(entry.ftsRank !== undefined ? { ftsRank: entry.ftsRank } : {}),
      ...(entry.vectorRank !== undefined ? { vectorRank: entry.vectorRank } : {}),
      retrievalMode
    })
  }

  fused.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore
    return (a.ftsRank ?? 9999) - (b.ftsRank ?? 9999)
  })

  return fused
}
