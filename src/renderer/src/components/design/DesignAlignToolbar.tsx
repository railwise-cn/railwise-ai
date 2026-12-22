import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  ArrowDown,
  ArrowUp,
  MoveHorizontal,
  MoveVertical
} from 'lucide-react'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'

export type DesignAlignToolbarProps = {
  /** Compact 2-row layout for embedding inside the Properties sidebar. */
  compact?: boolean
  className?: string
}

/**
 * 多选对齐、等距分布、等宽/等高与层级微调工具栏。
 * 工作区采用不透明卡片表面（遵循 AGENTS.md UI 可读性规范）。
 */
export function DesignAlignToolbar({
  compact = false,
  className = ''
}: DesignAlignToolbarProps): ReactElement | null {
  const { t } = useTranslation('common')
  const selectedCount = useDesignWorkspaceStore((s) => s.selectedElementIds.length)
  const alignSelectedElements = useDesignWorkspaceStore((s) => s.alignSelectedElements)
  const distributeSelectedElements = useDesignWorkspaceStore((s) => s.distributeSelectedElements)
  const matchSelectedSize = useDesignWorkspaceStore((s) => s.matchSelectedSize)
  const bringForward = useDesignWorkspaceStore((s) => s.bringForward)
  const sendBackward = useDesignWorkspaceStore((s) => s.sendBackward)

  if (selectedCount < 2) return null

  const btnClass =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:cursor-not-allowed disabled:opacity-35'

  return (
    <div
      data-testid="design-align-toolbar"
      className={`ds-no-drag flex flex-wrap items-center gap-0.5 rounded-lg border border-ds-border bg-ds-card px-1.5 py-1 shadow-sm ${
        compact ? 'w-full justify-between' : ''
      } ${className}`}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {/* 6 向对齐 */}
      <button
        type="button"
        data-testid="design-align-left"
        onClick={() => alignSelectedElements('left')}
        className={btnClass}
        title={t('designAlignObjLeft', { defaultValue: '左对齐' })}
        aria-label={t('designAlignObjLeft', { defaultValue: '左对齐' })}
      >
        <AlignStartVertical className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-align-center-h"
        onClick={() => alignSelectedElements('center-h')}
        className={btnClass}
        title={t('designAlignObjCenterH', { defaultValue: '水平居中对齐' })}
        aria-label={t('designAlignObjCenterH', { defaultValue: '水平居中对齐' })}
      >
        <AlignCenterVertical className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-align-right"
        onClick={() => alignSelectedElements('right')}
        className={btnClass}
        title={t('designAlignObjRight', { defaultValue: '右对齐' })}
        aria-label={t('designAlignObjRight', { defaultValue: '右对齐' })}
      >
        <AlignEndVertical className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-align-top"
        onClick={() => alignSelectedElements('top')}
        className={btnClass}
        title={t('designAlignObjTop', { defaultValue: '顶对齐' })}
        aria-label={t('designAlignObjTop', { defaultValue: '顶对齐' })}
      >
        <AlignStartHorizontal className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-align-center-v"
        onClick={() => alignSelectedElements('center-v')}
        className={btnClass}
        title={t('designAlignObjCenterV', { defaultValue: '垂直居中对齐' })}
        aria-label={t('designAlignObjCenterV', { defaultValue: '垂直居中对齐' })}
      >
        <AlignCenterHorizontal className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-align-bottom"
        onClick={() => alignSelectedElements('bottom')}
        className={btnClass}
        title={t('designAlignObjBottom', { defaultValue: '底对齐' })}
        aria-label={t('designAlignObjBottom', { defaultValue: '底对齐' })}
      >
        <AlignEndHorizontal className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>

      {!compact ? <span className="mx-0.5 h-4 w-px bg-ds-border-muted" /> : null}

      {/* 等距分布（>= 3 个元素） */}
      <button
        type="button"
        data-testid="design-distribute-h"
        onClick={() => distributeSelectedElements('horizontal')}
        disabled={selectedCount < 3}
        className={btnClass}
        title={t('designDistributeH', { defaultValue: '水平等距分布' })}
        aria-label={t('designDistributeH', { defaultValue: '水平等距分布' })}
      >
        <AlignHorizontalDistributeCenter className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-distribute-v"
        onClick={() => distributeSelectedElements('vertical')}
        disabled={selectedCount < 3}
        className={btnClass}
        title={t('designDistributeV', { defaultValue: '垂直等距分布' })}
        aria-label={t('designDistributeV', { defaultValue: '垂直等距分布' })}
      >
        <AlignVerticalDistributeCenter className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>

      {!compact ? <span className="mx-0.5 h-4 w-px bg-ds-border-muted" /> : null}

      {/* 等宽 / 等高 */}
      <button
        type="button"
        data-testid="design-match-width"
        onClick={() => matchSelectedSize('width')}
        className={btnClass}
        title={t('designMatchWidth', { defaultValue: '统一等宽' })}
        aria-label={t('designMatchWidth', { defaultValue: '统一等宽' })}
      >
        <MoveHorizontal className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-match-height"
        onClick={() => matchSelectedSize('height')}
        className={btnClass}
        title={t('designMatchHeight', { defaultValue: '统一等高' })}
        aria-label={t('designMatchHeight', { defaultValue: '统一等高' })}
      >
        <MoveVertical className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>

      {!compact ? <span className="mx-0.5 h-4 w-px bg-ds-border-muted" /> : null}

      {/* 层级上移 / 下移 */}
      <button
        type="button"
        data-testid="design-z-forward"
        onClick={() => bringForward()}
        className={btnClass}
        title={t('designBringForward', { defaultValue: '上移一层 (Cmd+])' })}
        aria-label={t('designBringForward', { defaultValue: '上移一层 (Cmd+])' })}
      >
        <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
      <button
        type="button"
        data-testid="design-z-backward"
        onClick={() => sendBackward()}
        className={btnClass}
        title={t('designSendBackward', { defaultValue: '下移一层 (Cmd+[)' })}
        aria-label={t('designSendBackward', { defaultValue: '下移一层 (Cmd+[)' })}
      >
        <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.85} />
      </button>
    </div>
  )
}
