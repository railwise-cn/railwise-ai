import { useMemo, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DESIGN_STROKE_DASH_PRESETS,
  formatSvgColor,
  type DesignConnectorAnchor,
  type DesignConnectorRouting,
  type DesignElement,
  type DesignLineMarker
} from '@shared/design-document'
import { DEFAULT_DESIGN_FONT_FAMILY } from '@shared/design-svg-serializer'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { DesignAlignToolbar } from './DesignAlignToolbar'

const FONT_FAMILY_OPTIONS = [
  { value: DEFAULT_DESIGN_FONT_FAMILY, label: '系统中文默认 (PingFang / 微软雅黑)' },
  { value: '"Songti SC", "SimSun", serif', label: '宋体 (Songti / SimSun)' },
  { value: '"Kaiti SC", "KaiTi", serif', label: '楷体 (Kaiti)' },
  { value: '"Heiti SC", "SimHei", sans-serif', label: '黑体 (Heiti / SimHei)' },
  { value: '"Helvetica Neue", Arial, sans-serif', label: 'Helvetica / Arial' },
  { value: 'Georgia, "Times New Roman", serif', label: 'Georgia / Times' },
  { value: '"SF Mono", Menlo, Consolas, monospace', label: 'Monospace' }
]

const DASH_STYLE_OPTIONS = [
  { value: '', label: '实线 (Solid)' },
  { value: DESIGN_STROKE_DASH_PRESETS.dashed, label: '虚线 (Dashed)' },
  { value: DESIGN_STROKE_DASH_PRESETS.dashdot, label: '点划线 (Dash-Dot)' },
  { value: DESIGN_STROKE_DASH_PRESETS.centerline, label: '工程中心线 (Centerline)' }
]

const MARKER_OPTIONS: Array<{ value: DesignLineMarker; label: string }> = [
  { value: 'none', label: '无' },
  { value: 'arrow', label: '实心箭头' },
  { value: 'open-arrow', label: '空心箭头' },
  { value: 'dot', label: '圆点' },
  { value: 'dimension-tick', label: '尺寸斜线' }
]

const ROUTING_OPTIONS: Array<{ value: DesignConnectorRouting; label: string }> = [
  { value: 'straight', label: '直线 (Straight)' },
  { value: 'orthogonal', label: '正交折线 (Orthogonal)' },
  { value: 'curved', label: '平滑曲线 (Curved)' }
]

const ANCHOR_OPTIONS: Array<{ value: DesignConnectorAnchor; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'top', label: '顶部' },
  { value: 'right', label: '右侧' },
  { value: 'bottom', label: '底部' },
  { value: 'left', label: '左侧' },
  { value: 'center', label: '中心' }
]

/**
 * 属性面板：编辑选中元素（含 V2 圆角、线型、端符、渐变、投影、智能连线）或当前画页属性。
 */
export function DesignPropertiesPanel(): ReactElement {
  const { t } = useTranslation('common')
  const selectedElementIds = useDesignWorkspaceStore((s) => s.selectedElementIds)
  const activePage = useDesignWorkspaceStore((s) => s.getActivePage())
  const updateSelectedElements = useDesignWorkspaceStore((s) => s.updateSelectedElements)
  const updatePageBackground = useDesignWorkspaceStore((s) => s.updatePageBackground)
  const resizePage = useDesignWorkspaceStore((s) => s.resizePage)
  const beginTransientChange = useDesignWorkspaceStore((s) => s.beginTransientChange)
  const endTransientChange = useDesignWorkspaceStore((s) => s.endTransientChange)
  const selectedElements = useMemo(
    () =>
      selectedElementIds
        .map((id) => activePage?.elements.find((element) => element.id === id))
        .filter((element): element is DesignElement => Boolean(element)),
    [activePage, selectedElementIds]
  )

  if (selectedElements.length === 0) {
    return (
      <div className="flex h-full min-w-0 flex-col">
        <PanelHeader title={t('designProperties')} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {activePage ? (
            <>
              <Section title={t('designPageCanvas')}>
                <div className="mb-2 grid grid-cols-2 gap-2">
                  <NumberField
                    label={t('designWidth')}
                    value={activePage.width}
                    onChange={(w) => resizePage(activePage.id, Math.max(64, w), activePage.height)}
                  />
                  <NumberField
                    label={t('designHeight')}
                    value={activePage.height}
                    onChange={(h) => resizePage(activePage.id, activePage.width, Math.max(64, h))}
                  />
                </div>
                <ColorField
                  label={t('designPageBackground')}
                  value={activePage.background ?? 'FFFFFF'}
                  onBeginTransient={beginTransientChange}
                  onEndTransient={endTransientChange}
                  onChange={(v) => updatePageBackground(activePage.id, v)}
                />
              </Section>
              <div className="mt-6 text-center text-[11.5px] text-ds-faint">
                {t('designPropertiesEmpty')}
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center p-4 text-center text-[12px] text-ds-faint">
              {t('designPropertiesEmpty')}
            </div>
          )}
        </div>
      </div>
    )
  }

  const isSingle = selectedElements.length === 1
  const first = selectedElements[0]!
  const hasLockedSelection = selectedElements.some((element) => element.locked)

  const sharedX = allSame(selectedElements, 'x') ? first.x : null
  const sharedY = allSame(selectedElements, 'y') ? first.y : null
  const sharedW = allSame(selectedElements, 'w') ? first.w : null
  const sharedH = allSame(selectedElements, 'h') ? first.h : null
  const sharedRotation = allSame(selectedElements, 'rotation') ? first.rotation : null
  const sharedFill = allSame(selectedElements, 'fill') ? first.fill : null
  const sharedOpacity = allSame(selectedElements, 'opacity') ? first.opacity : null

  return (
    <div className="flex h-full min-w-0 flex-col">
      <PanelHeader title={t('designProperties')} />
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!isSingle ? (
          <div className="mb-3 space-y-2">
            <div className="rounded-lg bg-accent/8 px-3 py-2 text-[11.5px] text-accent">
              {t('designSelectedCount', { count: selectedElements.length })}
            </div>
            <DesignAlignToolbar compact />
          </div>
        ) : null}
        {hasLockedSelection ? (
          <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11.5px] text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-200">
            {t('designLockedSelectionNotice')}
          </div>
        ) : null}

        {/* 位置、尺寸与旋转 */}
        <Section title={t('designGeometry')}>
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="X"
              value={sharedX}
              disabled={hasLockedSelection}
              onChange={(v) => updateSelectedElements({ x: v })}
            />
            <NumberField
              label="Y"
              value={sharedY}
              disabled={hasLockedSelection}
              onChange={(v) => updateSelectedElements({ y: v })}
            />
            <NumberField
              label={t('designWidth')}
              value={sharedW}
              disabled={hasLockedSelection}
              onChange={(v) => updateSelectedElements({ w: Math.max(1, v) })}
            />
            <NumberField
              label={t('designHeight')}
              value={sharedH}
              disabled={hasLockedSelection}
              onChange={(v) => updateSelectedElements({ h: Math.max(1, v) })}
            />
            <NumberField
              label={t('designRotationDeg')}
              value={sharedRotation}
              disabled={hasLockedSelection}
              onChange={(v) => updateSelectedElements({ rotation: ((v % 360) + 360) % 360 })}
            />
            {isSingle && first.type === 'rect' ? (
              <NumberField
                label={t('designCornerRadius', { defaultValue: '圆角半径' })}
                value={first.rx ?? 0}
                disabled={hasLockedSelection}
                onChange={(v) => {
                  const r = Math.max(0, v)
                  updateSelectedElements({ rx: r, ry: r })
                }}
              />
            ) : null}
          </div>
        </Section>

        {/* 填充色与线性渐变 */}
        {(!isSingle || (first.type !== 'line' && first.type !== 'connector')) ? (
          <Section title={t('designFill')}>
            <ColorField
              value={sharedFill ?? undefined}
              disabled={hasLockedSelection}
              onBeginTransient={beginTransientChange}
              onEndTransient={endTransientChange}
              onChange={(v) => updateSelectedElements({ fill: v })}
            />
            {isSingle && (first.type === 'rect' || first.type === 'ellipse' || first.type === 'path' || first.type === 'preset') ? (
              <div className="mt-2 rounded-lg border border-ds-border-muted bg-ds-main p-2">
                <label className="flex items-center justify-between text-[11px] font-medium text-ds-ink">
                  <span>{t('designLinearGradient', { defaultValue: '线性渐变' })}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(first.gradient)}
                    disabled={hasLockedSelection}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const base = first.fill ?? '1E3A5F'
                        updateSelectedElements({
                          gradient: {
                            type: 'linear',
                            angle: 90,
                            stops: [
                              { offset: 0, color: base },
                              { offset: 100, color: '38BDF8' }
                            ]
                          }
                        })
                      } else {
                        updateSelectedElements({ gradient: undefined })
                      }
                    }}
                  />
                </label>
                {first.gradient ? (
                  <div className="mt-2 space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <ColorField
                        label={t('designGradientStart', { defaultValue: '起色' })}
                        value={first.gradient.stops[0]?.color ?? '1E3A5F'}
                        disabled={hasLockedSelection}
                        onBeginTransient={beginTransientChange}
                        onEndTransient={endTransientChange}
                        onChange={(c) => {
                          const stops = [...first.gradient!.stops]
                          stops[0] = { ...stops[0]!, color: c }
                          updateSelectedElements({ gradient: { ...first.gradient!, stops } })
                        }}
                      />
                      <ColorField
                        label={t('designGradientEnd', { defaultValue: '止色' })}
                        value={first.gradient.stops[first.gradient.stops.length - 1]?.color ?? '38BDF8'}
                        disabled={hasLockedSelection}
                        onBeginTransient={beginTransientChange}
                        onEndTransient={endTransientChange}
                        onChange={(c) => {
                          const stops = [...first.gradient!.stops]
                          stops[stops.length - 1] = { ...stops[stops.length - 1]!, color: c }
                          updateSelectedElements({ gradient: { ...first.gradient!, stops } })
                        }}
                      />
                    </div>
                    <NumberField
                      label={t('designGradientAngle', { defaultValue: '渐变角度 (°)' })}
                      value={first.gradient.angle}
                      disabled={hasLockedSelection}
                      onChange={(angle) =>
                        updateSelectedElements({
                          gradient: { ...first.gradient!, angle: ((angle % 360) + 360) % 360 }
                        })
                      }
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
          </Section>
        ) : null}

        {/* 不透明度 */}
        <Section title={t('designOpacity')}>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={sharedOpacity ?? 1}
            disabled={hasLockedSelection}
            onPointerDown={beginTransientChange}
            onPointerUp={endTransientChange}
            onBlur={endTransientChange}
            onChange={(e) => updateSelectedElements({ opacity: Number(e.target.value) })}
            className="w-full"
          />
          <div className="mt-1 text-[11px] text-ds-faint">
            {Math.round((sharedOpacity ?? 1) * 100)}%
          </div>
        </Section>

        {/* 单选时的类型特有属性 */}
        {isSingle && first ? (
          <TypeSpecificProps
            element={first}
            onUpdate={updateSelectedElements}
            onBeginTransient={beginTransientChange}
            onEndTransient={endTransientChange}
            disabled={first.locked === true}
          />
        ) : null}

        {/* 柔和投影效果 */}
        {isSingle && first && first.type !== 'line' && first.type !== 'connector' ? (
          <Section title={t('designShadow', { defaultValue: '柔和阴影' })}>
            <div className="rounded-lg border border-ds-border-muted bg-ds-main p-2">
              <label className="flex items-center justify-between text-[11px] font-medium text-ds-ink">
                <span>{t('designEnableShadow', { defaultValue: '启用投影' })}</span>
                <input
                  type="checkbox"
                  checked={Boolean(first.shadow)}
                  disabled={hasLockedSelection}
                  onChange={(e) => {
                    if (e.target.checked) {
                      updateSelectedElements({
                        shadow: { offsetX: 0, offsetY: 4, blur: 10, color: '0F172A', opacity: 0.2 }
                      })
                    } else {
                      updateSelectedElements({ shadow: undefined })
                    }
                  }}
                />
              </label>
              {first.shadow ? (
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <NumberField
                    label="X 偏移"
                    value={first.shadow.offsetX}
                    disabled={hasLockedSelection}
                    onChange={(offsetX) => updateSelectedElements({ shadow: { ...first.shadow!, offsetX } })}
                  />
                  <NumberField
                    label="Y 偏移"
                    value={first.shadow.offsetY}
                    disabled={hasLockedSelection}
                    onChange={(offsetY) => updateSelectedElements({ shadow: { ...first.shadow!, offsetY } })}
                  />
                  <NumberField
                    label="模糊"
                    value={first.shadow.blur}
                    disabled={hasLockedSelection}
                    onChange={(blur) => updateSelectedElements({ shadow: { ...first.shadow!, blur: Math.max(0, blur) } })}
                  />
                  <FloatNumberField
                    label="透明度"
                    value={first.shadow.opacity}
                    step={0.05}
                    min={0}
                    max={1}
                    disabled={hasLockedSelection}
                    onChange={(opacity) => updateSelectedElements({ shadow: { ...first.shadow!, opacity } })}
                  />
                </div>
              ) : null}
            </div>
          </Section>
        ) : null}
      </div>
    </div>
  )
}

function TypeSpecificProps({
  element,
  onUpdate,
  onBeginTransient,
  onEndTransient,
  disabled = false
}: {
  element: DesignElement
  onUpdate: (patch: Partial<DesignElement>) => void
  onBeginTransient: () => void
  onEndTransient: () => void
  disabled?: boolean
}): ReactElement | null {
  const { t } = useTranslation('common')

  if (element.type === 'text') {
    const currentFont = element.fontFamily ?? DEFAULT_DESIGN_FONT_FAMILY
    const fontOptions = FONT_FAMILY_OPTIONS.some((opt) => opt.value === currentFont)
      ? FONT_FAMILY_OPTIONS
      : [{ value: currentFont, label: currentFont }, ...FONT_FAMILY_OPTIONS]
    return (
      <Section title={t('designText')}>
        <textarea
          value={element.text ?? ''}
          onChange={(e) => onUpdate({ text: e.target.value })}
          className="w-full resize-y rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[12.5px] text-ds-ink outline-none focus:border-accent"
          rows={3}
          placeholder={t('designTextContent')}
          readOnly={disabled}
        />
        <div className="mt-2 space-y-2">
          <SelectField
            label={t('designFontFamily')}
            value={currentFont}
            disabled={disabled}
            onChange={(v) => onUpdate({ fontFamily: v })}
            options={fontOptions}
          />
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label={t('designFontSize')}
              value={element.fontSize ?? 24}
              disabled={disabled}
              onChange={(v) => onUpdate({ fontSize: Math.max(1, v) })}
            />
            <SelectField
              label={t('designFontWeight')}
              value={element.fontWeight ?? '400'}
              disabled={disabled}
              onChange={(v) => onUpdate({ fontWeight: v })}
              options={[
                { value: '400', label: t('designFontWeightRegular') },
                { value: '500', label: t('designFontWeightMedium') },
                { value: '600', label: t('designFontWeightSemibold') },
                { value: '700', label: t('designFontWeightBold') }
              ]}
            />
            <SelectField
              label={t('designTextAlign')}
              value={element.textAlign ?? 'left'}
              disabled={disabled}
              onChange={(v) => onUpdate({ textAlign: v as DesignElement['textAlign'] })}
              options={[
                { value: 'left', label: t('designAlignLeft') },
                { value: 'center', label: t('designAlignCenter') },
                { value: 'right', label: t('designAlignRight') }
              ]}
            />
            <FloatNumberField
              label={t('designLineHeight')}
              value={element.lineHeight ?? 1.35}
              step={0.1}
              min={0.8}
              max={3}
              disabled={disabled}
              onChange={(v) => onUpdate({ lineHeight: v })}
            />
            <FloatNumberField
              label={t('designLetterSpacing')}
              value={element.letterSpacing ?? 0}
              step={0.5}
              min={-10}
              max={40}
              disabled={disabled}
              onChange={(v) => onUpdate({ letterSpacing: v })}
            />
          </div>
        </div>
      </Section>
    )
  }

  const showStrokeDashAndMarkers =
    element.type === 'line' || element.type === 'path' || element.type === 'connector'
  const showStroke =
    showStrokeDashAndMarkers ||
    element.type === 'rect' ||
    element.type === 'ellipse' ||
    element.type === 'preset'

  if (!showStroke) return null

  return (
    <>
      <Section title={t('designStroke')}>
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <ColorField
              label={t('designStrokeColor')}
              value={element.stroke}
              disabled={disabled}
              onBeginTransient={onBeginTransient}
              onEndTransient={onEndTransient}
              onChange={(v) => onUpdate({ stroke: v })}
            />
            <NumberField
              label={t('designStrokeWidth')}
              value={element.strokeWidth ?? 0}
              disabled={disabled}
              onChange={(v) => onUpdate({ strokeWidth: Math.max(0, v) })}
            />
          </div>
          <SelectField
            label={t('designStrokeDash', { defaultValue: '线型样式' })}
            value={element.strokeDasharray ?? ''}
            disabled={disabled}
            onChange={(v) => onUpdate({ strokeDasharray: v || undefined })}
            options={DASH_STYLE_OPTIONS}
          />
          {showStrokeDashAndMarkers ? (
            <div className="grid grid-cols-2 gap-2">
              <SelectField
                label={t('designMarkerStart', { defaultValue: '起点端符' })}
                value={element.markerStart ?? 'none'}
                disabled={disabled}
                onChange={(v) => onUpdate({ markerStart: v as DesignLineMarker })}
                options={MARKER_OPTIONS}
              />
              <SelectField
                label={t('designMarkerEnd', { defaultValue: '终点端符' })}
                value={element.markerEnd ?? 'none'}
                disabled={disabled}
                onChange={(v) => onUpdate({ markerEnd: v as DesignLineMarker })}
                options={MARKER_OPTIONS}
              />
            </div>
          ) : null}
        </div>
      </Section>

      {element.type === 'connector' ? (
        <Section title={t('designConnector', { defaultValue: '智能连线路由' })}>
          <div className="space-y-2">
            <SelectField
              label={t('designConnectorRouting', { defaultValue: '连线模式' })}
              value={element.routing ?? 'orthogonal'}
              disabled={disabled}
              onChange={(v) => onUpdate({ routing: v as DesignConnectorRouting })}
              options={ROUTING_OPTIONS}
            />
            <div className="grid grid-cols-2 gap-2">
              <SelectField
                label={t('designFromAnchor', { defaultValue: '起点锚向' })}
                value={element.fromAnchor ?? 'auto'}
                disabled={disabled}
                onChange={(v) => onUpdate({ fromAnchor: v as DesignConnectorAnchor })}
                options={ANCHOR_OPTIONS}
              />
              <SelectField
                label={t('designToAnchor', { defaultValue: '终点锚向' })}
                value={element.toAnchor ?? 'auto'}
                disabled={disabled}
                onChange={(v) => onUpdate({ toAnchor: v as DesignConnectorAnchor })}
                options={ANCHOR_OPTIONS}
              />
            </div>
          </div>
        </Section>
      ) : null}

      {element.type === 'path' ? (
        <Section title={t('designPathData')}>
          <textarea
            value={element.pathData ?? ''}
            onChange={(e) => onUpdate({ pathData: e.target.value })}
            className="w-full resize-none rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
            rows={3}
            readOnly={disabled}
          />
        </Section>
      ) : null}
    </>
  )
}

function PanelHeader({ title }: { title: string }): ReactElement {
  return (
    <div className="shrink-0 border-b border-ds-border-muted px-3 py-2.5 text-[12.5px] font-semibold text-ds-ink">
      {title}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactElement | Array<ReactElement | null> | null }): ReactElement {
  return (
    <div className="mb-4">
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ds-faint">{title}</div>
      {children}
    </div>
  )
}

function NumberField({
  label,
  value,
  onChange,
  disabled
}: {
  label: string
  value: number | null
  onChange: (v: number) => void
  disabled?: boolean
}): ReactElement {
  return (
    <div>
      <label className="mb-0.5 block text-[10.5px] text-ds-faint">{label}</label>
      <input
        type="number"
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (Number.isFinite(v)) onChange(Math.round(v))
        }}
        className="w-full rounded-lg border border-ds-border bg-ds-card px-2 py-1 text-[12px] text-ds-ink outline-none focus:border-accent"
      />
    </div>
  )
}

function FloatNumberField({
  label,
  value,
  step,
  min,
  max,
  onChange,
  disabled
}: {
  label: string
  value: number
  step: number
  min: number
  max: number
  onChange: (v: number) => void
  disabled?: boolean
}): ReactElement {
  return (
    <div>
      <label className="mb-0.5 block text-[10.5px] text-ds-faint">{label}</label>
      <input
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (Number.isFinite(v)) onChange(Math.max(min, Math.min(max, Number(v.toFixed(2)))))
        }}
        className="w-full rounded-lg border border-ds-border bg-ds-card px-2 py-1 text-[12px] text-ds-ink outline-none focus:border-accent"
      />
    </div>
  )
}

function ColorField({
  label,
  value,
  onChange,
  onBeginTransient,
  onEndTransient,
  disabled
}: {
  label?: string
  value: string | undefined
  onChange: (v: string) => void
  onBeginTransient?: () => void
  onEndTransient?: () => void
  disabled?: boolean
}): ReactElement {
  return (
    <div>
      {label ? <label className="mb-0.5 block text-[10.5px] text-ds-faint">{label}</label> : null}
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={formatSvgColor(value) ?? '#000000'}
          disabled={disabled}
          onPointerDown={() => onBeginTransient?.()}
          onBlur={() => onEndTransient?.()}
          onChange={(e) => onChange(e.target.value.replace('#', '').toUpperCase())}
          className="h-8 w-8 shrink-0 cursor-pointer rounded border border-ds-border bg-transparent"
        />
        <input
          type="text"
          value={value ?? ''}
          disabled={disabled}
          onChange={(e) => {
            const val = e.target.value.replace(/[^0-9A-Fa-f]/g, '').toUpperCase().slice(0, 6)
            onChange(val)
          }}
          className="min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-card px-2 py-1 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
          placeholder="000000"
        />
      </div>
    </div>
  )
}

function SelectField({
  label,
  value,
  onChange,
  options,
  disabled
}: {
  label: string
  value: string
  onChange: (v: string) => void
  options: Array<{ value: string; label: string }>
  disabled?: boolean
}): ReactElement {
  return (
    <div>
      <label className="mb-0.5 block text-[10.5px] text-ds-faint">{label}</label>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-ds-border bg-ds-card px-2 py-1 text-[12px] text-ds-ink outline-none focus:border-accent"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
    </div>
  )
}

function allSame<K extends keyof DesignElement>(
  elements: DesignElement[],
  key: K
): boolean {
  if (elements.length === 0) return false
  const first = elements[0]![key]
  return elements.every((e) => e[key] === first)
}
