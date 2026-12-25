import { useMemo, useState, type ReactElement } from 'react'
import {
  CheckCircle2,
  Compass,
  Copy,
  Download,
  FilePenLine,
  GitBranch,
  Layers,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Target
} from 'lucide-react'
import { serializeEngineeringSchemeMarkdown } from '@shared/engineering-project-profile'
import { AccessibleSelect, type AccessibleSelectOption } from '../ui/AccessibleSelect'
import {
  buildPresetControlNetwork,
  predictTunnelBreakthroughError,
  preestimateControlNetwork,
  type PreestimationPresetId,
  type ShaftTransferMethod
} from '../../../../../kun/src/engineering/survey-network-preestimation'
import {
  computeHorizontalAlignmentCurve,
  computeVerticalCurveElevation,
  designMonitoringScheme,
  exportStakeoutControllerText,
  type SchemeExternalWorkType,
  type SchemeLineType,
  type SchemeTemplateKind,
  type StakeoutExportFormat
} from '../../../../../kun/src/engineering/survey-scheme-designer'

export interface SchemeWriteHandoffPayload {
  fileName: string
  markdown: string
  templateKind: SchemeTemplateKind
  projectName: string
}

export interface SurveyPreDesignWorkbenchProps {
  defaultProjectName?: string
  locale?: string
  onSendSchemeToWrite?: (payload: SchemeWriteHandoffPayload) => Promise<void> | void
}

type PreDesignSubTab = 'scheme' | 'precision' | 'curve'

const LINE_TYPE_OPTIONS: ReadonlyArray<AccessibleSelectOption<SchemeLineType>> = [
  { value: 'underground-shield', label: '地下盾构区间隧道（地铁/市域）', description: 'ZDC/ZSP/ZSL/GJD + 静力水准' },
  { value: 'underground-station', label: '地下车站主体及附属结构', description: '底板沉降/侧墙位移/裂缝/水位' },
  { value: 'elevated-viaduct', label: '高架桥梁及桥墩结构', description: '墩台沉降/墩顶位移/倾斜/差异沉降' },
  { value: 'hsr-ballastless', label: '高速铁路无砟轨道（CPIII）', description: 'TB 10601 7位编码 + 精密水准 + 轨检' }
]

const EXTERNAL_WORK_OPTIONS: ReadonlyArray<AccessibleSelectOption<SchemeExternalWorkType>> = [
  { value: 'deep-excavation', label: '邻近深基坑开挖工程', description: 'GB 50497 / CJJ/T 202 保护区联动' },
  { value: 'shield-crossing', label: '地下盾构近距穿越工程', description: '穿越期 15min/2h/4h 自动化加密快报' },
  { value: 'pipe-jacking', label: '顶管 / 综合管廊穿越工程', description: '近距穿越实时静力水准与收敛控制' },
  { value: 'pile-foundation', label: '邻近桩基及建构筑物施工', description: '常规保护区结构安全监测' },
  { value: 'operational-longterm', label: '运营期结构长期变形监测', description: '基准网联测 + 监测Ⅱ级水准 aBFFB' }
]

const NETWORK_PRESET_OPTIONS: ReadonlyArray<AccessibleSelectOption<PreestimationPresetId>> = [
  { value: 'metro-traverse', label: '地铁精密导线网（GB/T 50308）', description: '1.2 km 附合导线 · 4 待定点 + 首尾双已知定向边' },
  { value: 'hsr-cpiii', label: '高铁 CPIII 自由设站网（TB 10601）', description: '6 对 60m CPIII + 5 自由测站 + 4 CPII 联测' },
  { value: 'grade2-leveling', label: '二等精密水准网（GB/T 12897）', description: '1.8 km 双基点附合 + 中部闭合环往返测' }
]

const SHAFT_METHOD_OPTIONS: ReadonlyArray<AccessibleSelectOption<ShaftTransferMethod>> = [
  { value: 'gyro-theodolite', label: '陀螺经纬仪定向（±8″）', description: '地铁竖井主流高可靠定向方式' },
  { value: 'two-shaft', label: '两井定向（±5″）', description: '双竖井投点高精度联合定向' },
  { value: 'weisbach-triangle', label: '联系三角形法（±12″）', description: '单竖井双垂球联系测量' },
  { value: 'portal-direct', label: '洞口直接进洞（无竖井）', description: '山岭/明挖洞口直接引入地面控制网' }
]

const GYRO_EDGE_OPTIONS: ReadonlyArray<AccessibleSelectOption<'0' | '1' | '2' | '3'>> = [
  { value: '0', label: '0 条（不加测洞内陀螺边）' },
  { value: '1', label: '1 条（中点加测 1 条陀螺方位角边）' },
  { value: '2', label: '2 条（三等分加测 2 条陀螺边）' },
  { value: '3', label: '3 条（四等分加测 3 条陀螺边）' }
]

const TURN_DIRECTION_OPTIONS: ReadonlyArray<AccessibleSelectOption<'right' | 'left'>> = [
  { value: 'right', label: '右偏（顺时针转向 +α）' },
  { value: 'left', label: '左偏（逆时针转向 -α）' }
]

const EXPORT_FORMAT_OPTIONS: ReadonlyArray<AccessibleSelectOption<StakeoutExportFormat>> = [
  { value: 'csv', label: '通用放样 CSV（含里程/偏距/NE坐标/高程）' },
  { value: 'leica-gsi', label: '徕卡 Leica GSI-16 坐标放样手簿 (.gsi)' },
  { value: 'trimble-csv', label: '天宝 Trimble Access PNEZD (.csv)' }
]

function parsePositive(raw: string, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function parseFinite(raw: string, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

function sanitizeFileStem(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '_').trim()
  return cleaned || '轨道交通监测实施方案'
}

export function SurveyPreDesignWorkbench({
  defaultProjectName,
  locale = 'zh-CN',
  onSendSchemeToWrite
}: SurveyPreDesignWorkbenchProps): ReactElement {
  const isZh = locale.startsWith('zh')
  const [subTab, setSubTab] = useState<PreDesignSubTab>('scheme')

  // -------------------- Sub-tab 1: Scheme Designer State --------------------
  const [projectName, setProjectName] = useState(
    defaultProjectName?.trim() || '轨道交通 3 号线控制保护区深基坑第三方监测'
  )
  const [projectCode, setProjectCode] = useState('RW-MON-2026-001')
  const [lineType, setLineType] = useState<SchemeLineType>('underground-shield')
  const [externalWorkType, setExternalWorkType] = useState<SchemeExternalWorkType>('deep-excavation')
  const [minClearanceStr, setMinClearanceStr] = useState('8.5')
  const [excavationDepthStr, setExcavationDepthStr] = useState('14.0')
  const [influenceLengthStr, setInfluenceLengthStr] = useState('150')
  const [startMileage, setStartMileage] = useState('K12+100')
  const [spacingParamStr, setSpacingParamStr] = useState('1.2')

  // -------------------- Sub-tab 2: Precision & Breakthrough State --------------------
  const [networkPresetId, setNetworkPresetId] = useState<PreestimationPresetId>('metro-traverse')
  const [angleSigmaStr, setAngleSigmaStr] = useState('1.8')
  const [distConstStr, setDistConstStr] = useState('1.5')
  const [distPpmStr, setDistPpmStr] = useState('1.5')
  const [levelSigmaStr, setLevelSigmaStr] = useState('1.0')
  const [roundsStr, setRoundsStr] = useState('4')

  const [tunnelLengthStr, setTunnelLengthStr] = useState('2000')
  const [legCountStr, setLegCountStr] = useState('10')
  const [shaftMethod, setShaftMethod] = useState<ShaftTransferMethod>('gyro-theodolite')
  const [shaftAzErrStr, setShaftAzErrStr] = useState('8.0')
  const [tunnelAngleErrStr, setTunnelAngleErrStr] = useState('2.5')
  const [gyroEdgeCountStr, setGyroEdgeCountStr] = useState<'0' | '1' | '2' | '3'>('2')
  const [limitLateralStr, setLimitLateralStr] = useState('50')
  const [limitVerticalStr, setLimitVerticalStr] = useState('25')

  // -------------------- Sub-tab 3: Horizontal & Vertical Curve State --------------------
  const [jdXStr, setJdXStr] = useState('3456200.000')
  const [jdYStr, setJdYStr] = useState('512400.000')
  const [jdChainageStr, setJdChainageStr] = useState('1500')
  const [startAzStr, setStartAzStr] = useState('35.0')
  const [deflectionStr, setDeflectionStr] = useState('36.0')
  const [turnDirection, setTurnDirection] = useState<'right' | 'left'>('right')
  const [radiusStr, setRadiusStr] = useState('400')
  const [ls1Str, setLs1Str] = useState('80')
  const [ls2Str, setLs2Str] = useState('80')
  const [stationStepStr, setStationStepStr] = useState('40')
  const [offsetsStr, setOffsetsStr] = useState('-3.1, 0, 3.1')

  const [vpiChainageStr, setVpiChainageStr] = useState('1500')
  const [vpiElevStr, setVpiElevStr] = useState('18.500')
  const [grade1Str, setGrade1Str] = useState('12.0')
  const [grade2Str, setGrade2Str] = useState('-8.0')
  const [rvStr, setRvStr] = useState('4000')
  const [exportFormat, setExportFormat] = useState<StakeoutExportFormat>('csv')

  const [sending, setSending] = useState(false)
  const [handoffMessage, setHandoffMessage] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const handlePresetChange = (nextPreset: PreestimationPresetId): void => {
    setNetworkPresetId(nextPreset)
    const preset = buildPresetControlNetwork(nextPreset)
    const spec = preset.input.instrumentSpec
    if (spec?.angleSigmaArcsec !== undefined) setAngleSigmaStr(String(spec.angleSigmaArcsec))
    if (spec?.distanceConstMm !== undefined) setDistConstStr(String(spec.distanceConstMm))
    if (spec?.distancePpm !== undefined) setDistPpmStr(String(spec.distancePpm))
    if (spec?.levelingSigmaMmPerKm !== undefined) setLevelSigmaStr(String(spec.levelingSigmaMmPerKm))
    const sampleRounds = preset.input.observations[0]?.rounds ?? 2
    setRoundsStr(String(sampleRounds))
  }

  // -------------------- Live Deterministic Computation --------------------
  const schemeResult = useMemo(() => {
    const minClearanceM = Math.max(0, parseFinite(minClearanceStr, 8.5))
    const excavationDepthM =
      externalWorkType === 'deep-excavation' ? parsePositive(excavationDepthStr, 14) : undefined
    const influenceLengthM = parsePositive(influenceLengthStr, 150)
    const spacingNum = parsePositive(spacingParamStr, lineType === 'hsr-ballastless' ? 60 : 1.2)
    return designMonitoringScheme({
      projectName,
      projectCode,
      lineType,
      externalWorkType,
      minClearanceM,
      excavationDepthM,
      influenceLengthM,
      startMileage,
      ringWidthM: lineType === 'hsr-ballastless' ? 1.2 : spacingNum,
      cp3SpacingM: lineType === 'hsr-ballastless' ? spacingNum : 60
    })
  }, [
    projectName,
    projectCode,
    lineType,
    externalWorkType,
    minClearanceStr,
    excavationDepthStr,
    influenceLengthStr,
    startMileage,
    spacingParamStr
  ])

  const networkPreset = useMemo(() => buildPresetControlNetwork(networkPresetId), [networkPresetId])

  const networkResult = useMemo(() => {
    const rounds = Math.max(1, Math.round(parsePositive(roundsStr, 4)))
    const observations = networkPreset.input.observations.map((obs) => ({
      ...obs,
      rounds
    }))
    return preestimateControlNetwork({
      ...networkPreset.input,
      observations,
      instrumentSpec: {
        angleSigmaArcsec: parsePositive(angleSigmaStr, 1.8),
        directionSigmaArcsec: parsePositive(angleSigmaStr, 1.8),
        distanceConstMm: Math.max(0, parseFinite(distConstStr, 1.5)),
        distancePpm: Math.max(0, parseFinite(distPpmStr, 1.5)),
        levelingSigmaMmPerKm: parsePositive(levelSigmaStr, 1.0)
      }
    })
  }, [networkPreset, angleSigmaStr, distConstStr, distPpmStr, levelSigmaStr, roundsStr])

  const breakthroughResult = useMemo(() => {
    return predictTunnelBreakthroughError({
      tunnelLengthM: parsePositive(tunnelLengthStr, 2000),
      legCount: Math.max(1, Math.round(parsePositive(legCountStr, 10))),
      shaftTransferMethod: shaftMethod,
      shaftAzimuthErrorArcsec: Math.max(0, parseFinite(shaftAzErrStr, 8)),
      angleErrorArcsec: parsePositive(tunnelAngleErrStr, 2.5),
      gyroEdgeCount: Number(gyroEdgeCountStr),
      breakthroughLimitLateralMm: parsePositive(limitLateralStr, 50),
      breakthroughLimitVerticalMm: parsePositive(limitVerticalStr, 25)
    })
  }, [
    tunnelLengthStr,
    legCountStr,
    shaftMethod,
    shaftAzErrStr,
    tunnelAngleErrStr,
    gyroEdgeCountStr,
    limitLateralStr,
    limitVerticalStr
  ])

  const curveBundle = useMemo(() => {
    try {
      const parsedOffsets = offsetsStr
        .split(/[,，\s]+/)
        .map((token) => Number(token.trim()))
        .filter((n) => Number.isFinite(n))
      const offsets = parsedOffsets.length > 0 ? parsedOffsets : [0]

      const horizontal = computeHorizontalAlignmentCurve({
        jdX: parseFinite(jdXStr, 3456200),
        jdY: parseFinite(jdYStr, 512400),
        jdChainageM: parseFinite(jdChainageStr, 1500),
        startAzimuthDeg: parseFinite(startAzStr, 35),
        deflectionAngleDeg: Math.min(175, Math.max(1, parsePositive(deflectionStr, 36))),
        turnDirection,
        radiusM: parsePositive(radiusStr, 400),
        spiralLength1M: Math.max(0, parseFinite(ls1Str, 80)),
        spiralLength2M: Math.max(0, parseFinite(ls2Str, 80)),
        stationIntervalM: parsePositive(stationStepStr, 40),
        lateralOffsetsM: offsets
      })

      const uniqueChainages = [...new Set(horizontal.points.map((p) => p.chainageM))]
      const vertical = computeVerticalCurveElevation({
        vpiChainageM: parseFinite(vpiChainageStr, 1500),
        vpiElevationM: parseFinite(vpiElevStr, 18.5),
        grade1Permille: parseFinite(grade1Str, 12),
        grade2Permille: parseFinite(grade2Str, -8),
        radiusM: parsePositive(rvStr, 4000),
        chainagesM: uniqueChainages
      })

      const elevMap = new Map(vertical.points.map((p) => [p.chainageM, p.designElevationM]))
      const exportText = exportStakeoutControllerText(
        horizontal.points.map((pt) => ({
          pointId: pt.pointId,
          chainageFormatted: pt.chainageFormatted,
          offsetM: pt.offsetM,
          x: pt.x,
          y: pt.y,
          elevationM: elevMap.get(pt.chainageM),
          azimuthDeg: pt.azimuthDeg,
          code: pt.segment
        })),
        exportFormat
      )

      return { ok: true as const, horizontal, vertical, elevMap, exportText }
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }, [
    jdXStr,
    jdYStr,
    jdChainageStr,
    startAzStr,
    deflectionStr,
    turnDirection,
    radiusStr,
    ls1Str,
    ls2Str,
    stationStepStr,
    offsetsStr,
    vpiChainageStr,
    vpiElevStr,
    grade1Str,
    grade2Str,
    rvStr,
    exportFormat
  ])

  const buildCombinedSchemeMarkdown = (): string => {
    const baseSchemeMd = serializeEngineeringSchemeMarkdown(
      schemeResult.projectProfile,
      schemeResult.templateKind
    )
    const netSummaryLines = networkResult.valid
      ? [
          `- **预演控制网模板**：${networkPreset.labelZh}`,
          `- **最弱点先验精度**：${networkResult.weakestPoint?.pointId ?? '—'}（${
            networkResult.networkKind === 'leveling'
              ? `M_H = ±${networkResult.weakestPoint?.mhMm?.toFixed(2) ?? '—'} mm`
              : `M_P = ±${networkResult.weakestPoint?.mpMm?.toFixed(2) ?? '—'} mm`
          }）`,
          ...(networkResult.weakestEdge && networkResult.networkKind === 'plane'
            ? [
                `- **最弱边相对中误差**：${networkResult.weakestEdge.from}-${networkResult.weakestEdge.to}（1:${networkResult.weakestEdge.relativePrecisionDenominator.toLocaleString()}）`
              ]
            : []),
          `- **规范限差预演结论**：${networkResult.gradeCompliance?.passed ? '符合规范限差要求' : '存在超限风险，需按建议优化'}`
        ]
      : [`- **控制网预演诊断**：${networkResult.diagnostics.join('；')}`]

    const btLines = [
      `- **隧道贯通误差预计**：全长 ${breakthroughResult.tunnelLengthM} m，加测陀螺边 ${breakthroughResult.gyroEdgeCount} 条`,
      `  - 横向贯通中误差：$m_q = \\pm ${breakthroughResult.m_q_total.toFixed(1)}\\text{ mm}$（限值 ±${breakthroughResult.breakthroughLimitLateralMm} mm，${breakthroughResult.lateralPassed ? '满足要求' : '超限'}）`,
      `  - 竖向贯通中误差：$m_h = \\pm ${breakthroughResult.m_h_total.toFixed(1)}\\text{ mm}$（限值 ±${breakthroughResult.breakthroughLimitVerticalMm} mm，${breakthroughResult.verticalPassed ? '满足要求' : '超限'}）`,
      '',
      '| 陀螺边数 | 独立分段数 | 地面控制 (mm) | 竖井/陀螺定向 (mm) | 洞内测角 (mm) | 预计横向中误差 (mm) | 达标判定 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...breakthroughResult.whatIfGyroTable.map(
        (row) =>
          `| ${row.gyroEdgeCount} | ${row.sectionCount} | ${row.m_q_surface.toFixed(1)} | ${row.m_q_shaft.toFixed(1)} | ${row.m_q_underground_angle.toFixed(1)} | ${row.m_q_total.toFixed(1)} | ${row.lateralPassed ? '满足' : '超限'} |`
      )
    ]

    return [
      baseSchemeMd.trimEnd(),
      '',
      '## 8 控制网精度预演、贯通误差预计与布点附表',
      '',
      '### 8.1 先验精度预演与贯通误差预计摘要',
      '',
      ...netSummaryLines,
      ...btLines,
      '',
      schemeResult.markdownTables.combinedAppendixMarkdown,
      ''
    ].join('\n')
  }

  const handleSendToWrite = async (): Promise<void> => {
    if (!onSendSchemeToWrite || sending) return
    setSending(true)
    setHandoffMessage(null)
    try {
      const markdown = buildCombinedSchemeMarkdown()
      const fileName = `${sanitizeFileStem(schemeResult.projectName)}_实施方案.md`
      await onSendSchemeToWrite({
        fileName,
        markdown,
        templateKind: schemeResult.templateKind,
        projectName: schemeResult.projectName
      })
      setHandoffMessage(
        isZh
          ? `已生成「${fileName}」并推送至写作台，可直接开展校审与导出。`
          : `Generated "${fileName}" and sent to Write workspace.`
      )
    } catch (error) {
      setHandoffMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }

  const handleExportStakeout = async (): Promise<void> => {
    if (!curveBundle.ok) return
    setExportNotice(null)
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(curveBundle.exportText)
        setExportNotice(
          isZh
            ? `已复制 ${curveBundle.horizontal.points.length} 条 ${exportFormat.toUpperCase()} 放样手簿数据到剪贴板。`
            : `Copied ${curveBundle.horizontal.points.length} ${exportFormat.toUpperCase()} stakeout rows.`
        )
        return
      }
      setExportNotice(
        isZh
          ? `已生成 ${curveBundle.horizontal.points.length} 条 ${exportFormat.toUpperCase()} 放样手簿数据（见下方预览区）。`
          : `Generated ${curveBundle.horizontal.points.length} ${exportFormat.toUpperCase()} stakeout rows.`
      )
    } catch {
      setExportNotice(
        isZh
          ? `已生成 ${curveBundle.horizontal.points.length} 条 ${exportFormat.toUpperCase()} 放样手簿数据（见下方预览区）。`
          : `Generated ${curveBundle.horizontal.points.length} ${exportFormat.toUpperCase()} stakeout rows.`
      )
    }
  }

  const gradeBadgeClass =
    schemeResult.protectionGradeCode === 'special'
      ? 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200'
      : schemeResult.protectionGradeCode === 'grade-1'
        ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200'
        : 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200'

  return (
    <section
      className="mx-auto max-w-6xl space-y-4 p-4 sm:p-5"
      data-testid="survey-predesign-workbench"
    >
      {/* Top Workbench Header & Primary Write Handoff CTA */}
      <div className="engineering-studio-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted bg-ds-subtle px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-semibold text-accent">
                <Compass className="h-3.5 w-3.5" />
                {isZh ? '00 方案与设计' : '00 Pre-Design'}
              </span>
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ds-ink">
                {isZh
                  ? '工程建档布点 · 无观测值控制网精度预演与贯通预计 · 平竖曲线放样'
                  : 'Scheme Layout · A-Priori Network & Breakthrough Pre-Estimation · Curve Stakeout'}
              </h2>
            </div>
            <p className="mt-0.5 text-[12px] text-ds-muted">
              {isZh
                ? '全部采用确定性测绘算法与现行国标/行标（CJJ/T 202 · GB 50911 · GB/T 50308 · TB 10601），零观测文件即可完成外业前技术设计。'
                : 'Deterministic surveying pre-design engine aligned with current GB/TB/CJJ standards before field observation.'}
            </p>
          </div>
          <button
            type="button"
            data-testid="predesign-send-to-write-btn"
            disabled={sending}
            onClick={() => void handleSendToWrite()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
          >
            {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePenLine className="h-3.5 w-3.5" />}
            <span>{isZh ? '推送至写作台生成实施方案' : 'Generate Scheme & Send to Write'}</span>
          </button>
        </div>

        {/* Sub-Tab Strip */}
        <div className="flex flex-wrap items-center gap-1.5 bg-ds-card px-5 py-2.5" role="tablist">
          {(
            [
              ['scheme', isZh ? '工程建档与布点向导' : 'Scheme & Point Layout', Layers],
              ['precision', isZh ? '控制网精度预演与贯通预计' : 'Network Qxx & Breakthrough', Target],
              ['curve', isZh ? '平竖曲线与放样表' : 'Alignment Curve & Stakeout', GitBranch]
            ] as const
          ).map(([tabId, label, Icon]) => {
            const active = subTab === tabId
            return (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`predesign-tab-${tabId}`}
                onClick={() => setSubTab(tabId)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[12px] font-medium transition ${
                  active
                    ? 'bg-accent text-white shadow-2xs hover:brightness-105'
                    : 'border border-ds-border-muted bg-ds-subtle text-ds-muted hover:text-ds-ink'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {handoffMessage ? (
        <div
          role="status"
          data-testid="predesign-handoff-status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-[12px] text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200"
        >
          {handoffMessage}
        </div>
      ) : null}

      {/* ==================== SUB-TAB 1: SCHEME & POINT LAYOUT WIZARD ==================== */}
      {subTab === 'scheme' ? (
        <div className="space-y-4" data-testid="predesign-panel-scheme">
          <div className="engineering-studio-card p-5">
            <h3 className="text-[13.5px] font-semibold text-ds-ink">
              {isZh ? '工程概况与保护区参数配置' : 'Project Profile & Protection Zone Parameters'}
            </h3>
            <div className="mt-3.5 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {isZh ? '工程名称' : 'Project Name'}
                <input
                  data-testid="predesign-project-name-input"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {isZh ? '工程编号' : 'Project Code'}
                <input
                  value={projectCode}
                  onChange={(e) => setProjectCode(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <div className="block text-[11.5px] font-medium text-ds-muted">
                <span>{isZh ? '既有线结构类型' : 'Existing Line Type'}</span>
                <AccessibleSelect<SchemeLineType>
                  ariaLabel={isZh ? '既有线结构类型' : 'Existing Line Type'}
                  testId="predesign-line-type-select"
                  value={lineType}
                  options={LINE_TYPE_OPTIONS}
                  onChange={(next) => {
                    setLineType(next)
                    setSpacingParamStr(next === 'hsr-ballastless' ? '60' : '1.2')
                  }}
                  className="mt-1"
                />
              </div>
              <div className="block text-[11.5px] font-medium text-ds-muted">
                <span>{isZh ? '外部作业 / 监测工况' : 'External Work / Condition'}</span>
                <AccessibleSelect<SchemeExternalWorkType>
                  ariaLabel={isZh ? '外部作业 / 监测工况' : 'External Work / Condition'}
                  testId="predesign-work-type-select"
                  value={externalWorkType}
                  options={EXTERNAL_WORK_OPTIONS}
                  onChange={setExternalWorkType}
                  className="mt-1"
                />
              </div>
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {isZh ? '最小净距 (m)' : 'Min Clearance (m)'}
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  data-testid="predesign-clearance-input"
                  value={minClearanceStr}
                  onChange={(e) => setMinClearanceStr(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {isZh ? '基坑开挖深度 (m，基坑工况有效)' : 'Excavation Depth (m)'}
                <input
                  type="number"
                  step="0.5"
                  min="1"
                  value={excavationDepthStr}
                  onChange={(e) => setExcavationDepthStr(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {isZh ? '影响区段长度 (m)' : 'Influence Length (m)'}
                <input
                  type="number"
                  step="10"
                  min="20"
                  value={influenceLengthStr}
                  onChange={(e) => setInfluenceLengthStr(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {isZh ? '起始里程' : 'Start Mileage'}
                <input
                  value={startMileage}
                  onChange={(e) => setStartMileage(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block text-[11.5px] font-medium text-ds-muted">
                {lineType === 'hsr-ballastless'
                  ? isZh
                    ? 'CPIII 纵向点对间距 (m)'
                    : 'CPIII Spacing (m)'
                  : isZh
                    ? '盾构管片环宽 (m)'
                    : 'Ring Width (m)'}
                <input
                  type="number"
                  step={lineType === 'hsr-ballastless' ? '10' : '0.1'}
                  min="0.5"
                  value={spacingParamStr}
                  onChange={(e) => setSpacingParamStr(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                />
              </label>
            </div>
          </div>

          {/* Summary KPI Strip */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="engineering-studio-card p-3.5">
              <p className="text-[11px] font-medium text-ds-muted">{isZh ? '判定保护等级' : 'Protection Grade'}</p>
              <div className="mt-1.5 flex items-center gap-2">
                <span
                  data-testid="predesign-protection-grade-badge"
                  className={`inline-flex rounded-md border px-2 py-0.5 text-[13px] font-semibold ${gradeBadgeClass}`}
                >
                  {schemeResult.protectionGrade}保护
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-4 text-ds-faint">{schemeResult.protectionGradeBasisZh}</p>
            </div>
            <div className="engineering-studio-card p-3.5">
              <p className="text-[11px] font-medium text-ds-muted">{isZh ? '总布设测点规模' : 'Total Planned Points'}</p>
              <p className="mt-1.5 tabular-nums text-[22px] font-semibold text-ds-ink" data-testid="predesign-total-points">
                {schemeResult.workloadSummary.totalPoints}
              </p>
              <p className="mt-1 text-[11px] text-ds-faint">
                监测点 {schemeResult.workloadSummary.totalMonitoringPoints} · 控制点 {schemeResult.workloadSummary.controlPoints} · 基准点 {schemeResult.workloadSummary.benchmarkPoints}
              </p>
            </div>
            <div className="engineering-studio-card p-3.5">
              <p className="text-[11px] font-medium text-ds-muted">{isZh ? '估算总工作量' : 'Estimated Workload'}</p>
              <p className="mt-1.5 tabular-nums text-[22px] font-semibold text-ds-ink">
                {schemeResult.workloadSummary.totalPointEpochs.toLocaleString()}
              </p>
              <p className="mt-1 text-[11px] text-ds-faint">
                点·次（按 {schemeResult.workloadSummary.estimatedDurationDays} 天工期估算）
              </p>
            </div>
            <div className="engineering-studio-card p-3.5">
              <p className="text-[11px] font-medium text-ds-muted">{isZh ? '影响里程范围' : 'Mileage Range'}</p>
              <p
                title={`${schemeResult.mileageRange.startMileage} ~ ${schemeResult.mileageRange.endMileage}`}
                className="mt-1.5 break-words tabular-nums text-[13.5px] font-semibold leading-snug text-ds-ink"
              >
                {schemeResult.mileageRange.startMileage} ~ {schemeResult.mileageRange.endMileage}
              </p>
              <p className="mt-1 text-[11px] text-ds-faint">
                依据 {schemeResult.standards.length} 项现行规范（0 废止旧规）
              </p>
            </div>
          </div>

          {/* Generated Monitoring Items Table */}
          <div className="engineering-studio-card min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-subtle px-5 py-3">
              <h3 className="text-[13px] font-semibold text-ds-ink">
                {isZh ? '自动生成的监测项目、布点编号、三级限值与频率配置' : 'Generated Monitoring Items & Thresholds'}
              </h3>
              <span className="text-[11px] text-ds-faint">
                {isZh ? '可左右滚动查看完整频率与仪器配置' : 'Scroll horizontally for full frequencies & instruments'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-[11.5px]">
                <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11px] text-ds-muted">
                  <tr>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">编号</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">监测项目</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">点号范围 (点数)</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">间距</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">预警 / 报警 / 控制</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">速率控值</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">常规 / 关键 / 穿越频率</th>
                    <th className="whitespace-nowrap px-3 py-2 font-medium">仪器配置</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ds-border-muted/70">
                  {schemeResult.monitoringItems.map((item) => (
                    <tr key={item.code} className="bg-ds-card">
                      <td className="whitespace-nowrap px-3 py-2 font-semibold text-accent">{item.code}</td>
                      <td className="min-w-[156px] px-3 py-2 text-ds-ink">
                        <span className="font-medium">{item.name}</span>
                        <span className="ml-1.5 whitespace-nowrap rounded bg-ds-subtle px-1.5 py-0.5 text-[10px] text-ds-muted">
                          {item.mandatory ? '必测' : '选测'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-ds-ink">
                        {item.pointIds[0]} ~ {item.pointIds[item.pointIds.length - 1]}{' '}
                        <span className="text-ds-muted">({item.pointCount})</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ds-muted">
                        {item.sectionSpacingM} m
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ds-ink">
                        {item.warningValue} / {item.alarmValue} / <strong>{item.controlValue}</strong> {item.unit}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-ds-muted">
                        {item.rateControlMmPerDay} {item.unit}/d
                      </td>
                      <td className="min-w-[164px] whitespace-nowrap px-3 py-2 text-[11px] text-ds-muted">
                        {item.frequencyNormal} · {item.frequencyCritical} · {item.frequencyCrossing}
                      </td>
                      <td className="min-w-[164px] px-3 py-2 text-[11px] text-ds-muted">
                        {item.instrumentSpec}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* ==================== SUB-TAB 2: NETWORK Q_XX & BREAKTHROUGH PREDICTOR ==================== */}
      {subTab === 'precision' ? (
        <div className="space-y-4" data-testid="predesign-panel-precision">
          {/* A. Observation-free Control Network A-Priori Q_xx Simulator */}
          <div className="engineering-studio-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted bg-ds-subtle px-5 py-3">
              <div>
                <h3 className="text-[13.5px] font-semibold text-ds-ink">
                  {isZh ? '无观测值控制网先验精度预演（Q_xx = (Aᵀ P A)⁻¹）' : 'Observation-Free A-Priori Network Precision'}
                </h3>
                <p className="mt-0.5 text-[11.5px] text-ds-muted">{networkPreset.descriptionZh}</p>
              </div>
              {networkResult.gradeCompliance ? (
                <span
                  data-testid="predesign-network-verdict"
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px] font-semibold ${
                    networkResult.gradeCompliance.passed
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-200'
                      : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-200'
                  }`}
                >
                  {networkResult.gradeCompliance.passed ? (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5" />
                  )}
                  {networkResult.gradeCompliance.passed ? '符合规范限差' : '超限需优化'}
                </span>
              ) : null}
            </div>

            <div className="space-y-4 p-5">
              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-6">
                <div className="sm:col-span-2">
                  <span className="block text-[11.5px] font-medium text-ds-muted">
                    {isZh ? '网形预设模板' : 'Network Preset'}
                  </span>
                  <AccessibleSelect<PreestimationPresetId>
                    ariaLabel={isZh ? '网形预设模板' : 'Network Preset'}
                    testId="predesign-network-preset-select"
                    value={networkPresetId}
                    options={NETWORK_PRESET_OPTIONS}
                    onChange={handlePresetChange}
                    className="mt-1"
                  />
                </div>
                {networkResult.networkKind === 'plane' ? (
                  <>
                    <label className="block text-[11.5px] font-medium text-ds-muted">
                      测角/方向精度 (″)
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        data-testid="predesign-angle-sigma-input"
                        value={angleSigmaStr}
                        onChange={(e) => setAngleSigmaStr(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                      />
                    </label>
                    <label className="block text-[11.5px] font-medium text-ds-muted">
                      测距固定误差 a (mm)
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={distConstStr}
                        onChange={(e) => setDistConstStr(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                      />
                    </label>
                    <label className="block text-[11.5px] font-medium text-ds-muted">
                      比例误差 b (ppm)
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={distPpmStr}
                        onChange={(e) => setDistPpmStr(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                      />
                    </label>
                  </>
                ) : (
                  <label className="block text-[11.5px] font-medium text-ds-muted sm:col-span-3">
                    每千米高差中误差 (mm/√km)
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      value={levelSigmaStr}
                      onChange={(e) => setLevelSigmaStr(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                )}
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  测回数 / 往返组数
                  <input
                    type="number"
                    step="1"
                    min="1"
                    data-testid="predesign-rounds-input"
                    value={roundsStr}
                    onChange={(e) => setRoundsStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
              </div>

              {networkResult.valid ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                      <p className="text-[11px] text-ds-muted">最弱点先验中误差</p>
                      <p className="mt-1 tabular-nums text-[18px] font-semibold text-ds-ink" data-testid="predesign-weakest-point">
                        {networkResult.networkKind === 'leveling'
                          ? `±${networkResult.weakestPoint?.mhMm?.toFixed(2) ?? '—'} mm`
                          : `±${networkResult.weakestPoint?.mpMm?.toFixed(2) ?? '—'} mm`}
                      </p>
                      <p className="mt-0.5 text-[11px] text-ds-faint">
                        点号：{networkResult.weakestPoint?.pointId ?? '—'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                      <p className="text-[11px] text-ds-muted">
                        {networkResult.networkKind === 'leveling' ? '最弱测段相邻高差精度' : '最弱边相对中误差'}
                      </p>
                      <p className="mt-1 tabular-nums text-[18px] font-semibold text-ds-ink">
                        {networkResult.networkKind === 'leveling'
                          ? `±${networkResult.weakestAdjacentPair?.adjacentMhMm?.toFixed(2) ?? '—'} mm`
                          : `1:${networkResult.weakestEdge?.relativePrecisionDenominator.toLocaleString() ?? '—'}`}
                      </p>
                      <p className="mt-0.5 text-[11px] text-ds-faint">
                        {networkResult.weakestEdge ? `${networkResult.weakestEdge.from} - ${networkResult.weakestEdge.to}` : '—'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                      <p className="text-[11px] text-ds-muted">最弱相邻相对点位误差</p>
                      <p className="mt-1 tabular-nums text-[18px] font-semibold text-ds-ink">
                        {networkResult.networkKind === 'leveling'
                          ? `±${networkResult.weakestAdjacentPair?.adjacentMhMm?.toFixed(2) ?? '—'} mm`
                          : `±${networkResult.weakestAdjacentPair?.adjacentMpMm?.toFixed(2) ?? '—'} mm`}
                      </p>
                      <p className="mt-0.5 text-[11px] text-ds-faint">
                        {networkResult.weakestAdjacentPair
                          ? `${networkResult.weakestAdjacentPair.from} - ${networkResult.weakestAdjacentPair.to}`
                          : '—'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                      <p className="text-[11px] text-ds-muted">观测数 / 多余观测数 r</p>
                      <p className="mt-1 tabular-nums text-[18px] font-semibold text-ds-ink">
                        {networkResult.observationCount} / r={networkResult.degreesOfFreedom}
                      </p>
                      <p className="mt-0.5 text-[11px] text-ds-faint">
                        已知 {networkResult.knownPointCount} 点 · 待定 {networkResult.unknownPointCount} 点
                      </p>
                    </div>
                  </div>

                  {/* Per-point table */}
                  <div className="overflow-x-auto rounded-xl border border-ds-border-muted">
                    <table className="min-w-full text-left text-[12px]">
                      <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                        <tr>
                          <th className="px-3 py-2 font-medium">待定点号</th>
                          {networkResult.networkKind === 'plane' ? (
                            <>
                              <th className="px-3 py-2 font-medium">m_x (mm)</th>
                              <th className="px-3 py-2 font-medium">m_y (mm)</th>
                              <th className="px-3 py-2 font-medium">点位中误差 Mp (mm)</th>
                              <th className="px-3 py-2 font-medium">误差椭圆长半轴 E (mm)</th>
                              <th className="px-3 py-2 font-medium">误差椭圆短半轴 F (mm)</th>
                              <th className="px-3 py-2 font-medium">长轴方位角 (°)</th>
                            </>
                          ) : (
                            <th className="px-3 py-2 font-medium">高程先验中误差 M_H (mm)</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ds-border-muted/70">
                        {networkResult.points.slice(0, 12).map((pt) => (
                          <tr key={pt.pointId} className="bg-ds-card">
                            <td className="px-3 py-2 font-mono font-medium text-ds-ink">{pt.pointId}</td>
                            {networkResult.networkKind === 'plane' ? (
                              <>
                                <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.mxMm?.toFixed(2)}</td>
                                <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.myMm?.toFixed(2)}</td>
                                <td className="px-3 py-2 tabular-nums font-semibold text-ds-ink">{pt.mpMm?.toFixed(2)}</td>
                                <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.errorEllipse?.majorMm.toFixed(2)}</td>
                                <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.errorEllipse?.minorMm.toFixed(2)}</td>
                                <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.errorEllipse?.azimuthDeg.toFixed(1)}°</td>
                              </>
                            ) : (
                              <td className="px-3 py-2 tabular-nums font-semibold text-ds-ink">{pt.mhMm?.toFixed(2)}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-[12px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200">
                  {networkResult.diagnostics.join('；')}
                </div>
              )}

              {networkResult.recommendations.length > 0 ? (
                <ul className="space-y-1 rounded-xl border border-ds-border-muted bg-ds-subtle px-4 py-2.5 text-[12px] text-ds-muted">
                  {networkResult.recommendations.map((rec, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                      <span>{rec}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>

          {/* B. Tunnel Breakthrough Error Budget + Gyro Sensitivity Table */}
          <div className="engineering-studio-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted bg-ds-subtle px-5 py-3">
              <div>
                <h3 className="text-[13.5px] font-semibold text-ds-ink">
                  {isZh ? '隧道横向 / 竖向贯通误差预计与陀螺边加测敏感性分析' : 'Tunnel Breakthrough Error Budget & Gyro Sensitivity'}
                </h3>
                <p className="mt-0.5 text-[11.5px] text-ds-muted">
                  GB/T 50308-2017 / TB 10601-2022 地面控制 + 竖井定向 + 洞内导线测角/测距 + 高程贯通中误差全链预算
                </p>
              </div>
              <span
                data-testid="predesign-breakthrough-verdict"
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px] font-semibold ${
                  breakthroughResult.overallPassed
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/15 dark:text-emerald-200'
                    : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/35 dark:bg-rose-500/15 dark:text-rose-200'
                }`}
              >
                {breakthroughResult.overallPassed ? '横向 & 竖向均满足限值' : '贯通误差超限，建议加测陀螺边'}
              </span>
            </div>

            <div className="space-y-4 p-5">
              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  隧道贯通长度 L (m)
                  <input
                    type="number"
                    step="100"
                    min="100"
                    data-testid="predesign-tunnel-length-input"
                    value={tunnelLengthStr}
                    onChange={(e) => setTunnelLengthStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  洞内导线边数 n
                  <input
                    type="number"
                    step="1"
                    min="2"
                    value={legCountStr}
                    onChange={(e) => setLegCountStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <div>
                  <span className="block text-[11.5px] font-medium text-ds-muted">竖井定向方式</span>
                  <AccessibleSelect<ShaftTransferMethod>
                    ariaLabel="竖井定向方式"
                    testId="predesign-shaft-method-select"
                    value={shaftMethod}
                    options={SHAFT_METHOD_OPTIONS}
                    onChange={(next) => {
                      setShaftMethod(next)
                      const defaults: Record<ShaftTransferMethod, string> = {
                        'gyro-theodolite': '8.0',
                        'two-shaft': '5.0',
                        'weisbach-triangle': '12.0',
                        'portal-direct': '0'
                      }
                      setShaftAzErrStr(defaults[next])
                    }}
                    className="mt-1"
                  />
                </div>
                <div>
                  <span className="block text-[11.5px] font-medium text-ds-muted">洞内加测陀螺边数</span>
                  <AccessibleSelect<'0' | '1' | '2' | '3'>
                    ariaLabel="洞内加测陀螺边数"
                    testId="predesign-gyro-edges-select"
                    value={gyroEdgeCountStr}
                    options={GYRO_EDGE_OPTIONS}
                    onChange={setGyroEdgeCountStr}
                    className="mt-1"
                  />
                </div>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  竖井定向中误差 (″)
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={shaftAzErrStr}
                    onChange={(e) => setShaftAzErrStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  洞内导线测角中误差 (″)
                  <input
                    type="number"
                    step="0.1"
                    min="0.3"
                    value={tunnelAngleErrStr}
                    onChange={(e) => setTunnelAngleErrStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  横向贯通中误差限值 (mm)
                  <input
                    type="number"
                    step="5"
                    min="10"
                    value={limitLateralStr}
                    onChange={(e) => setLimitLateralStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  竖向贯通中误差限值 (mm)
                  <input
                    type="number"
                    step="5"
                    min="5"
                    value={limitVerticalStr}
                    onChange={(e) => setLimitVerticalStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
              </div>

              {/* Error Budget Cards */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <p className="text-[11px] text-ds-muted">预计横向贯通中误差 m_q</p>
                  <p className="mt-1 tabular-nums text-[20px] font-semibold text-ds-ink" data-testid="predesign-mq-total">
                    ±{breakthroughResult.m_q_total.toFixed(1)} mm
                  </p>
                  <p className="mt-0.5 text-[11px] text-ds-faint">
                    限值 ±{breakthroughResult.breakthroughLimitLateralMm} mm · 2σ=±{breakthroughResult.predictedLimitErrorLateralMm.toFixed(1)} mm
                  </p>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <p className="text-[11px] text-ds-muted">预计竖向贯通中误差 m_h</p>
                  <p className="mt-1 tabular-nums text-[20px] font-semibold text-ds-ink" data-testid="predesign-mh-total">
                    ±{breakthroughResult.m_h_total.toFixed(1)} mm
                  </p>
                  <p className="mt-0.5 text-[11px] text-ds-faint">
                    地面 {breakthroughResult.m_h_surface} · 传高 {breakthroughResult.m_h_shaft} · 洞内 {breakthroughResult.m_h_underground} mm
                  </p>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <p className="text-[11px] text-ds-muted">竖井/陀螺定向误差项</p>
                  <p className="mt-1 tabular-nums text-[18px] font-semibold text-ds-ink">
                    ±{breakthroughResult.m_q_shaft.toFixed(1)} mm
                  </p>
                  <p className="mt-0.5 text-[11px] text-ds-faint">
                    地面控制 ±{breakthroughResult.m_q_surface.toFixed(1)} mm
                  </p>
                </div>
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle p-3">
                  <p className="text-[11px] text-ds-muted">洞内测角误差项</p>
                  <p className="mt-1 tabular-nums text-[18px] font-semibold text-ds-ink">
                    ±{breakthroughResult.m_q_underground_angle.toFixed(1)} mm
                  </p>
                  <p className="mt-0.5 text-[11px] text-ds-faint">
                    建议最少陀螺边：{breakthroughResult.recommendedMinGyroEdges ?? '需升级仪器'} 条
                  </p>
                </div>
              </div>

              {/* Automatic Gyro What-If Sensitivity Table */}
              <div className="overflow-x-auto rounded-xl border border-ds-border-muted">
                <table className="min-w-full text-left text-[12px]" data-testid="predesign-gyro-whatif-table">
                  <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                    <tr>
                      <th className="px-3 py-2 font-medium">洞内加测陀螺边数</th>
                      <th className="px-3 py-2 font-medium">独立定向分段</th>
                      <th className="px-3 py-2 font-medium">定向误差 (mm)</th>
                      <th className="px-3 py-2 font-medium">洞内测角 (mm)</th>
                      <th className="px-3 py-2 font-medium">总横向中误差 m_q (mm)</th>
                      <th className="px-3 py-2 font-medium">2σ 极限误差 (mm)</th>
                      <th className="px-3 py-2 font-medium">规范判定</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ds-border-muted/70">
                    {breakthroughResult.whatIfGyroTable.map((row) => {
                      const isRecommended = row.gyroEdgeCount === breakthroughResult.recommendedMinGyroEdges
                      return (
                        <tr
                          key={row.gyroEdgeCount}
                          className={isRecommended ? 'bg-accent/[0.06]' : 'bg-ds-card'}
                        >
                          <td className="px-3 py-2 font-semibold text-ds-ink">
                            {row.gyroEdgeCount} 条
                            {isRecommended ? (
                              <span className="ml-1.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10.5px] text-accent">
                                推荐最少配置
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 tabular-nums text-ds-muted">{row.sectionCount} 段</td>
                          <td className="px-3 py-2 tabular-nums text-ds-muted">{row.m_q_shaft.toFixed(1)}</td>
                          <td className="px-3 py-2 tabular-nums text-ds-muted">{row.m_q_underground_angle.toFixed(1)}</td>
                          <td className="px-3 py-2 tabular-nums font-semibold text-ds-ink">{row.m_q_total.toFixed(1)}</td>
                          <td className="px-3 py-2 tabular-nums text-ds-muted">{row.predictedLimitErrorLateralMm.toFixed(1)}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                row.lateralPassed
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              }`}
                            >
                              {row.lateralPassed ? '满足' : '超限'}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* ==================== SUB-TAB 3: HORIZONTAL / VERTICAL CURVE & STAKEOUT ==================== */}
      {subTab === 'curve' ? (
        <div className="space-y-4" data-testid="predesign-panel-curve">
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Horizontal Curve Form */}
            <div className="engineering-studio-card p-5">
              <h3 className="text-[13.5px] font-semibold text-ds-ink">
                平曲线要素配置（直线 → 缓和曲线 Ls1 → 圆曲线 R → 缓和曲线 Ls2）
              </h3>
              <p className="mt-0.5 text-[11.5px] text-ds-muted">
                严格执行中国工程测量 NE 坐标系（X=北向，Y=东向，方位角顺时针起算，边桩左负右正）
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  交点 JD 北坐标 X (m)
                  <input
                    value={jdXStr}
                    onChange={(e) => setJdXStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  交点 JD 东坐标 Y (m)
                  <input
                    value={jdYStr}
                    onChange={(e) => setJdYStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  交点 JD 里程 (m)
                  <input
                    value={jdChainageStr}
                    onChange={(e) => setJdChainageStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  起始切线方位角 α₁ (°)
                  <input
                    value={startAzStr}
                    onChange={(e) => setStartAzStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  线路偏角 α (°)
                  <input
                    data-testid="predesign-deflection-input"
                    value={deflectionStr}
                    onChange={(e) => setDeflectionStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <div>
                  <span className="block text-[11.5px] font-medium text-ds-muted">转向</span>
                  <AccessibleSelect<'right' | 'left'>
                    ariaLabel="平曲线转向"
                    testId="predesign-turn-dir-select"
                    value={turnDirection}
                    options={TURN_DIRECTION_OPTIONS}
                    onChange={setTurnDirection}
                    className="mt-1"
                  />
                </div>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  圆曲线半径 R (m)
                  <input
                    value={radiusStr}
                    onChange={(e) => setRadiusStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  放样步长 (m)
                  <input
                    value={stationStepStr}
                    onChange={(e) => setStationStepStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  第一缓和曲线 Ls1 (m)
                  <input
                    value={ls1Str}
                    onChange={(e) => setLs1Str(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted">
                  第二缓和曲线 Ls2 (m)
                  <input
                    value={ls2Str}
                    onChange={(e) => setLs2Str(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
                <label className="block text-[11.5px] font-medium text-ds-muted sm:col-span-2">
                  横断面偏距列表 (m，逗号分隔，左负右正)
                  <input
                    value={offsetsStr}
                    onChange={(e) => setOffsetsStr(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                  />
                </label>
              </div>
            </div>

            {/* Vertical Curve & Export Controls */}
            <div className="engineering-studio-card flex flex-col justify-between p-5">
              <div>
                <h3 className="text-[13.5px] font-semibold text-ds-ink">竖曲线参数（抛物线设计高程）</h3>
                <p className="mt-0.5 text-[11.5px] text-ds-muted">
                  自动联动平曲线桩号计算各点切线高程、竖曲线外距改正与设计轨面高程
                </p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="block text-[11.5px] font-medium text-ds-muted">
                    变坡点 VPI 里程 (m)
                    <input
                      value={vpiChainageStr}
                      onChange={(e) => setVpiChainageStr(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block text-[11.5px] font-medium text-ds-muted">
                    变坡点 VPI 高程 (m)
                    <input
                      value={vpiElevStr}
                      onChange={(e) => setVpiElevStr(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block text-[11.5px] font-medium text-ds-muted">
                    前坡度 i₁ (‰)
                    <input
                      value={grade1Str}
                      onChange={(e) => setGrade1Str(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block text-[11.5px] font-medium text-ds-muted">
                    后坡度 i₂ (‰)
                    <input
                      value={grade2Str}
                      onChange={(e) => setGrade2Str(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block text-[11.5px] font-medium text-ds-muted sm:col-span-2">
                    竖曲线半径 R_v (m)
                    <input
                      value={rvStr}
                      onChange={(e) => setRvStr(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none focus:border-accent"
                    />
                  </label>
                </div>
              </div>

              <div className="mt-4 space-y-2.5 border-t border-ds-border-muted pt-3.5">
                <div className="flex flex-wrap items-end gap-2.5">
                  <div className="min-w-[200px] flex-1">
                    <span className="block text-[11.5px] font-medium text-ds-muted">手簿导出格式</span>
                    <AccessibleSelect<StakeoutExportFormat>
                      ariaLabel="放样手簿导出格式"
                      testId="predesign-export-format-select"
                      value={exportFormat}
                      options={EXPORT_FORMAT_OPTIONS}
                      onChange={setExportFormat}
                      className="mt-1"
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="predesign-export-stakeout-btn"
                    disabled={!curveBundle.ok}
                    onClick={() => void handleExportStakeout()}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                  >
                    {exportFormat === 'leica-gsi' ? (
                      <Download className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>导出 / 复制手簿文本</span>
                  </button>
                </div>
                {exportNotice ? (
                  <p role="status" className="text-[11.5px] text-emerald-700 dark:text-emerald-300">
                    {exportNotice}
                  </p>
                ) : null}
              </div>
            </div>
          </div>

          {!curveBundle.ok ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[12px] text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200">
              曲线几何参数无效：{curveBundle.error}
            </div>
          ) : (
            <>
              {/* Key Stations Summary Strip */}
              <div className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-6" data-testid="predesign-curve-elements">
                {(
                  [
                    ['ZH 直缓', curveBundle.horizontal.keyStations.ZH.chainageFormatted, `T₁=${curveBundle.horizontal.elements.tangent1M}m`],
                    ['HY 缓圆', curveBundle.horizontal.keyStations.HY.chainageFormatted, `β₀₁=${curveBundle.horizontal.elements.beta01Deg.toFixed(3)}°`],
                    ['QZ 曲中', curveBundle.horizontal.keyStations.QZ.chainageFormatted, `E=${curveBundle.horizontal.elements.externalDistanceM}m`],
                    ['YH 圆缓', curveBundle.horizontal.keyStations.YH.chainageFormatted, `Ly=${curveBundle.horizontal.elements.circularArcLengthM}m`],
                    ['HZ 缓直', curveBundle.horizontal.keyStations.HZ.chainageFormatted, `L=${curveBundle.horizontal.elements.totalCurveLengthM}m`],
                    [
                      `竖曲线 (${curveBundle.vertical.curveType === 'crest' ? '凸形' : curveBundle.vertical.curveType === 'sag' ? '凹形' : '直线'})`,
                      `E=${(curveBundle.vertical.externalDistanceM * 1000).toFixed(1)}mm`,
                      `L=${curveBundle.vertical.curveLengthM}m`
                    ]
                  ] as const
                ).map(([label, primary, sub]) => (
                  <div key={label} className="engineering-studio-card px-3 py-2.5">
                    <p className="text-[11px] text-ds-muted">{label}</p>
                    <p className="mt-0.5 truncate tabular-nums text-[13px] font-semibold text-ds-ink">{primary}</p>
                    <p className="mt-0.5 truncate text-[11px] text-ds-faint">{sub}</p>
                  </div>
                ))}
              </div>

              {/* Stakeout Coordinate Table */}
              <div className="engineering-studio-card overflow-hidden">
                <div className="border-b border-ds-border-muted bg-ds-subtle px-5 py-2.5">
                  <h3 className="text-[13px] font-semibold text-ds-ink">
                    逐桩放样坐标表（共 {curveBundle.horizontal.points.length} 点，展示前 18 点）
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-[12px]">
                    <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                      <tr>
                        <th className="px-3 py-2 font-medium">点号</th>
                        <th className="px-3 py-2 font-medium">里程</th>
                        <th className="px-3 py-2 font-medium">偏距 (m)</th>
                        <th className="px-3 py-2 font-medium">X 北坐标 (m)</th>
                        <th className="px-3 py-2 font-medium">Y 东坐标 (m)</th>
                        <th className="px-3 py-2 font-medium">设计高程 H (m)</th>
                        <th className="px-3 py-2 font-medium">切线方位角 (°)</th>
                        <th className="px-3 py-2 font-medium">线元</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ds-border-muted/70">
                      {curveBundle.horizontal.points.slice(0, 18).map((pt) => (
                        <tr key={`${pt.pointId}-${pt.chainageM}-${pt.offsetM}`} className="bg-ds-card">
                          <td className="px-3 py-2 font-mono font-medium text-ds-ink">{pt.pointId}</td>
                          <td className="px-3 py-2 tabular-nums text-ds-ink">{pt.chainageFormatted}</td>
                          <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.offsetM.toFixed(2)}</td>
                          <td className="px-3 py-2 font-mono tabular-nums text-ds-ink">{pt.x.toFixed(4)}</td>
                          <td className="px-3 py-2 font-mono tabular-nums text-ds-ink">{pt.y.toFixed(4)}</td>
                          <td className="px-3 py-2 font-mono tabular-nums text-ds-ink">
                            {(curveBundle.elevMap.get(pt.chainageM) ?? 0).toFixed(4)}
                          </td>
                          <td className="px-3 py-2 tabular-nums text-ds-muted">{pt.azimuthDeg.toFixed(4)}°</td>
                          <td className="px-3 py-2 text-[11px] text-ds-faint">{pt.segment}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Controller Text Preview */}
              <div className="engineering-studio-card overflow-hidden">
                <div className="border-b border-ds-border-muted bg-ds-subtle px-5 py-2">
                  <span className="text-[12px] font-semibold text-ds-ink">
                    手簿导出预览（{exportFormat.toUpperCase()}）
                  </span>
                </div>
                <pre
                  data-testid="predesign-stakeout-preview"
                  className="max-h-44 overflow-auto bg-ds-card px-4 py-3 font-mono text-[11.5px] leading-5 text-ds-muted"
                >
                  {curveBundle.exportText}
                </pre>
              </div>
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}
