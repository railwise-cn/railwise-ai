import { useEffect, useId, useRef, type ReactElement } from 'react'
import { AlertTriangle, CheckCircle2, ShieldAlert, X } from 'lucide-react'

export interface ConfirmablePlanStep {
  id: string
  title: string
  tool: string
  risk: string
  expectedOutputs?: string[]
  reversibility?: string
}

export interface EngineeringPlanConfirmDialogProps {
  open: boolean
  goal: string
  steps: readonly ConfirmablePlanStep[]
  locale?: string
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Consequential pre-execution confirmation gate built with the native `<dialog>` element
 * (Modern Web Guidance: showModal(), level-1 heading with aria-labelledby, autofocus on the
 * safe Cancel action, no redundant role="dialog"/aria-modal, reset returnValue on close).
 */
export function EngineeringPlanConfirmDialog({
  open,
  goal,
  steps,
  locale = 'zh-CN',
  busy = false,
  onConfirm,
  onCancel
}: EngineeringPlanConfirmDialogProps): ReactElement {
  const zh = locale.startsWith('zh')
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
        cancelBtnRef.current?.focus()
      }
    } else if (dialog.open) {
      dialog.close('')
    }
  }, [open])

  const highImpactSteps = steps.filter((s) => s.risk !== 'read')
  const exportCount = steps.filter((s) => s.risk === 'export').length
  const writeCount = steps.filter((s) => s.risk === 'write').length

  const handleClose = (): void => {
    const dialog = dialogRef.current
    if (!dialog) return
    const choice = dialog.returnValue
    dialog.returnValue = ''
    if (choice === 'confirm') {
      onConfirm()
    } else {
      onCancel()
    }
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="engineering-plan-confirm-dialog"
      aria-labelledby={titleId}
      onClose={handleClose}
      onCancel={(event) => {
        event.preventDefault()
        dialogRef.current?.close('cancel')
      }}
      className="engineering-confirm-dialog m-auto w-[min(520px,calc(100vw-32px))] rounded-2xl border border-ds-border bg-ds-card p-0 text-ds-ink shadow-2xl backdrop:bg-black/45"
    >
      <div className="flex items-start justify-between gap-3 border-b border-ds-border-muted px-5 py-4">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h1 id={titleId} className="text-[15px] font-semibold text-ds-ink">
              {zh ? '执行前确认闸门（批量工程计划）' : 'Pre-Execution Confirmation Gate'}
            </h1>
            <p className="mt-0.5 text-[12px] text-ds-muted">
              {zh
                ? `即将一次性授权并执行 ${highImpactSteps.length} 个写入/导出步骤（共 ${steps.length} 步），请核对目标范围。`
                : `About to approve and execute ${highImpactSteps.length} write/export steps (${steps.length} total).`}
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label={zh ? '关闭确认弹窗' : 'Close confirmation dialog'}
          onClick={() => dialogRef.current?.close('cancel')}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="max-h-[55vh] space-y-3 overflow-y-auto px-5 py-4 text-[12px]">
        <div className="rounded-lg border border-ds-border-muted bg-ds-main px-3 py-2">
          <div className="text-[11px] font-medium text-ds-muted">{zh ? '执行目标' : 'Plan Goal'}</div>
          <p className="mt-0.5 break-words font-medium text-ds-ink">{goal}</p>
        </div>

        <div className="flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-md bg-amber-500/12 px-2 py-0.5 font-medium text-amber-800 dark:text-amber-300">
            {zh ? `写入步骤：${writeCount}` : `Write steps: ${writeCount}`}
          </span>
          <span className="rounded-md bg-sky-500/12 px-2 py-0.5 font-medium text-sky-800 dark:text-sky-300">
            {zh ? `导出成果：${exportCount}` : `Export steps: ${exportCount}`}
          </span>
        </div>

        <ul className="space-y-1.5">
          {steps.map((step, index) => (
            <li
              key={step.id}
              data-testid={`confirm-dialog-step-${step.id}`}
              className="flex items-start justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-main/70 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="font-medium text-ds-ink">
                  {index + 1}. {step.title}
                </div>
                {step.expectedOutputs?.length ? (
                  <div className="mt-0.5 text-[10.5px] text-ds-muted">
                    {zh ? `预计产出：${step.expectedOutputs.join(' · ')}` : `Expected outputs: ${step.expectedOutputs.join(' · ')}`}
                  </div>
                ) : null}
              </div>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                  step.risk === 'read'
                    ? 'bg-ds-subtle text-ds-muted'
                    : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                }`}
              >
                {step.risk === 'read'
                  ? (zh ? '只读' : 'Read')
                  : step.risk === 'export'
                    ? (zh ? '导出写入' : 'Export')
                    : (zh ? '状态写入' : 'Write')}
              </span>
            </li>
          ))}
        </ul>

        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {zh
              ? 'AI 执行产生的计算与报告成果仅供工程辅助参考，最终交付前仍须由责任工程师复核确认，不替代法定签章。'
              : 'AI execution outputs are engineering decision aids and do not replace licensed engineer verification or statutory sign-off.'}
          </span>
        </div>
      </div>

      <form
        method="dialog"
        className="flex items-center justify-end gap-2 border-t border-ds-border-muted px-5 py-3.5"
      >
        <button
          ref={cancelBtnRef}
          type="submit"
          value="cancel"
          autoFocus
          data-testid="engineering-plan-confirm-cancel"
          className="inline-flex h-8 items-center rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
        >
          {zh ? '取消，返回核对' : 'Cancel'}
        </button>
        <button
          type="submit"
          value="confirm"
          disabled={busy}
          data-testid="engineering-plan-confirm-submit"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{zh ? '确认风险并执行计划' : 'Confirm & Execute'}</span>
        </button>
      </form>
    </dialog>
  )
}
