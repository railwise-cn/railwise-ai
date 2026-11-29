import { isSurveyInstrumentFile } from './survey-file-selection'

export type EngineeringImportKind = 'auto' | 'monitoring' | 'survey'

const MONITORING_POINT_HEADERS = [
  'point', 'point_id', 'pointid', 'station', 'id',
  '测点', '测点编号', '点号', '点名', '监测点', '监测点号', '断面', '断面号', '孔号', '桩号'
]

const MONITORING_VALUE_HEADERS = [
  'value', 'reading', 'delta', 'change', 'current_change', 'cumulative', 'settlement', 'displacement', 'convergence',
  '数值', '观测值', '读数', '当前变化', '本次变化', '本次变化量', '本期变化', '本期变化量',
  '累计变化', '累计变化量', '沉降量', '本次沉降', '累计沉降', '位移量', '收敛值', '实测高程', '本次高程'
]

const MONITORING_TIME_HEADERS = [
  'timestamp', 'time', 'date', 'observed_at', 'observedat', 'datetime',
  '时间', '日期', '观测时间', '监测时间', '测量时间', '采集时间', '观测日期', '监测日期'
]

const SURVEY_OBSERVATION_HEADERS = [
  'from', 'to', 'backsight', 'foresight', 'distance', 'direction', 'height_diff', 'heightdiff', 'azimuth', 'zenith',
  '起点', '终点', '后视', '前视', '后视点', '前视点', '照准点', '高差', '观测高差', '往测高差', '返测高差', '平距', '斜距', '边长', '方向值', '盘左', '盘右'
]

function normalizeHeaderToken(raw: string): string {
  return raw
    .trim()
    .replace(/^"|"$/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

function matchesAnyHeader(fields: string[], candidates: readonly string[]): boolean {
  return fields.some((field) =>
    candidates.some((candidate) => field === candidate || (candidate.length >= 2 && field.includes(candidate)))
  )
}

/** Routing only. Parsing, units, datum and admission remain runtime decisions. */
export async function engineeringImportKind(
  file: File,
  selected: EngineeringImportKind,
  projectTaskType?: string
): Promise<'monitoring' | 'survey'> {
  if (selected !== 'auto') return selected
  if (isSurveyInstrumentFile(file)) return 'survey'

  if (/\.xlsx$/i.test(file.name)) {
    const looksMonitoringName = /(?:监测|沉降|收敛|位移|水位|轴力|倾斜|日报|周报|快报|monitor|settlement|deform)/i.test(file.name)
    const looksSurveyName = /(?:水准|导线|控制网|平差|基线|测站|leveling|traverse|network|baseline|gnss)/i.test(file.name)
    if (looksSurveyName && !looksMonitoringName) return 'survey'
    if (projectTaskType && projectTaskType !== 'deformation' && !looksMonitoringName) return 'survey'
    return 'monitoring'
  }

  if (/\.(csv|tsv|txt)$/i.test(file.name)) {
    const sample = (await file.slice(0, 16384).text()).replace(/^\uFEFF/, '')
    const lines = sample.split(/\r?\n/).slice(0, 15)
    for (const line of lines) {
      if (!line.trim()) continue
      const fields = line.split(/[,\t;]/).map(normalizeHeaderToken).filter(Boolean)
      if (fields.length < 2) continue
      if (matchesAnyHeader(fields, SURVEY_OBSERVATION_HEADERS) && !matchesAnyHeader(fields, MONITORING_TIME_HEADERS)) {
        return 'survey'
      }
      if (
        matchesAnyHeader(fields, MONITORING_POINT_HEADERS) &&
        (matchesAnyHeader(fields, MONITORING_VALUE_HEADERS) || matchesAnyHeader(fields, MONITORING_TIME_HEADERS))
      ) {
        return 'monitoring'
      }
    }
    if (projectTaskType === 'deformation') return 'monitoring'
  }

  return 'survey'
}
