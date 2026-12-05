import { useMemo, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { formatSvgColor, type DesignElement } from '@shared/design-document'
import { DEFAULT_DESIGN_FONT_FAMILY } from '@shared/design-svg-serializer'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'

const FONT_FAMILY_OPTIONS = [
  { value: DEFAULT_DESIGN_FONT_FAMILY, label: '系统中文默认 (PingFang / 微软雅黑)' },
  { value: '"Songti SC", "SimSun", serif', label: '宋体 (Songti / SimSun)' },
  { value: '"Kaiti SC", "KaiTi", serif', label: '楷体 (Kaiti)' },
  { value: '"Heiti SC", "SimHei", sans-serif', label: '黑体 (Heiti / SimHei)' },
  { value: '"Helvetica Neue", Arial, sans-serif', label: 'Helvetica / Arial' },
  { value: 'Georgia, "Times New Roman", serif', label: 'Georgia / Times' },
  { value: '"SF Mono", Menlo, Consolas, monospace', label: 'Monospace' }
]

/**
 * 属性面板：编辑选中元素或当前画页的属性。
 */
export function DesignPropertiesPanel(): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language)
  const selectedElementIds = useDesignWorkspaceStore((s) => s.selectedElementIds)
  const activePage = useDesignWorkspaceStore((s) => s.getActivePage())
  const updateSelectedElements = useDesignWorkspaceStore((s) => s.updateSelectedElements)
  const updatePageBackground = useDesignWorkspaceStore((s) => s.updatePageBackground)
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
              <Section title={zh ? '页面画布' : 'Page Canvas'}>
                <div className="mb-2 text-[11.5px] text-ds-muted">
                  {activePage.width} × {activePage.height} px
                </div>
                <ColorField
                  label={zh ? '背景色' : 'Background'}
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
  const first = selectedElements[0]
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
          <div className="mb-3 rounded-lg bg-accent/8 px-3 py-2 text-[11.5px] text-accent">
            {t('designSelectedCount', { count: selectedElements.length })}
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
              label={zh ? '旋转 (°)' : 'Rotation (°)'}
              value={sharedRotation}
              disabled={hasLockedSelection}
              onChange={(v) => updateSelectedElements({ rotation: ((v % 360) + 360) % 360 })}
            />
          </div>
        </Section>

        {/* 填充色 */}
        <Section title={t('designFill')}>
          <ColorField
            value={sharedFill ?? undefined}
            disabled={hasLockedSelection}
            onBeginTransient={beginTransientChange}
            onEndTransient={endTransientChange}
            onChange={(v) => updateSelectedElements({ fill: v })}
          />
        </Section>

        {/* 不透明度（拖动时合并为单次撤销记录） */}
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
            zh={zh}
          />
        ) : null}
      </div>
    </div>
  )
}

/** 单选时显示的类型特有属性（text 的文字内容/排版、path 的路径数据、描边等） */
function TypeSpecificProps({
  element,
  onUpdate,
  onBeginTransient,
  onEndTransient,
  disabled = false,
  zh
}: {
  element: DesignElement
  onUpdate: (patch: Partial<DesignElement>) => void
  onBeginTransient: () => void
  onEndTransient: () => void
  disabled?: boolean
  zh: boolean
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
            label={zh ? '字体' : 'Font Family'}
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
              label={zh ? '字重' : 'Weight'}
              value={element.fontWeight ?? '400'}
              disabled={disabled}
              onChange={(v) => onUpdate({ fontWeight: v })}
              options={[
                { value: '400', label: zh ? '常规 (400)' : 'Regular (400)' },
                { value: '500', label: zh ? '中等 (500)' : 'Medium (500)' },
                { value: '600', label: zh ? '半粗 (600)' : 'Semibold (600)' },
                { value: '700', label: zh ? '粗体 (700)' : 'Bold (700)' }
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
              label={zh ? '行高' : 'Line Height'}
              value={element.lineHeight ?? 1.35}
              step={0.1}
              min={0.8}
              max={3}
              disabled={disabled}
              onChange={(v) => onUpdate({ lineHeight: v })}
            />
            <FloatNumberField
              label={zh ? '字间距' : 'Letter Spacing'}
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

  if (element.type === 'path') {
    return (
      <>
        <Section title={t('designStroke')}>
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
        </Section>
        <Section title={t('designPathData')}>
          <textarea
            value={element.pathData ?? ''}
            onChange={(e) => onUpdate({ pathData: e.target.value })}
            className="w-full resize-none rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 font-mono text-[11px] text-ds-ink outline-none focus:border-accent"
            rows={3}
            readOnly={disabled}
          />
        </Section>
      </>
    )
  }

  if (element.type === 'rect' || element.type === 'ellipse' || element.type === 'line' || element.type === 'preset') {
    return (
      <Section title={t('designStroke')}>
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
      </Section>
    )
  }

  return null
}

// --- 内部 UI 组件 ---

function PanelHeader({ title }: { title: string }): ReactElement {
  return (
    <div className="shrink-0 border-b border-ds-border-muted px-3 py-2.5 text-[12.5px] font-semibold text-ds-ink">
      {title}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactElement | ReactElement[] }): ReactElement {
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
  const first = elements[0][key]
  return elements.every((e) => e[key] === first)
}
