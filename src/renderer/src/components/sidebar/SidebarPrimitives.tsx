import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactElement, ReactNode } from 'react'
import { ChevronRight, Command, PanelLeft, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

type SidebarFrameProps = {
  title: string
  children: ReactNode
  footer?: ReactNode
  onCollapse?: () => void
  className?: string
}

type SidebarTitlebarToggleButtonProps = {
  title: string
  ariaLabel?: string
  onClick: () => void
  className?: string
  children?: ReactNode
}

export function SidebarTitlebarToggleButton({
  title,
  ariaLabel,
  onClick,
  className,
  children
}: SidebarTitlebarToggleButtonProps): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={ariaLabel ?? title}
      className={cx('ds-titlebar-sidebar-toggle ds-no-drag', className)}
    >
      {children ?? <PanelLeft className="h-4 w-4" strokeWidth={1.75} />}
    </button>
  )
}

export function SidebarFrame({
  title,
  children,
  footer,
  onCollapse,
  className
}: SidebarFrameProps): ReactElement {
  const { t } = useTranslation('common')
  return (
    <aside
      aria-label={title}
      className={cx(
        'ds-drag ds-sidebar-shell relative flex h-full w-full min-w-0 shrink-0 flex-col overflow-hidden px-3 pb-3',
        className
      )}
    >
      <div className="ds-sidebar-titlebar-spacer shrink-0 pb-2 pt-2.5">
        <div className="ds-sidebar-titlebar-row flex min-h-[32px] items-center justify-between">
          <div aria-hidden className="ds-titlebar-safe-block min-w-[82px]" />
          {onCollapse ? (
            <SidebarTitlebarToggleButton
              onClick={onCollapse}
              title={t('sidebarCollapse')}
              ariaLabel={t('sidebarCollapse')}
              className="ds-sidebar-titlebar-toggle"
            />
          ) : null}
        </div>
      </div>

      <div className="ds-sidebar-content flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
        {children}
      </div>

      {footer ? (
        <div className="ds-sidebar-footer ds-no-drag mt-2 shrink-0 border-t border-[var(--ds-sidebar-divider)] px-1.5 pt-2">
          {footer}
        </div>
      ) : null}
    </aside>
  )
}

type SidebarCommandRowProps = {
  icon: ReactElement
  label: string
  onClick?: () => void
  disabled?: boolean
  disabledHint?: string
  shortcut?: string
  variant?: 'flat' | 'accent' | 'footer'
  trailing?: ReactNode
  active?: boolean
  activeSemantics?: 'current' | 'pressed'
  showChevron?: boolean
  testId?: string
}

export function SidebarCommandRow({
  icon,
  label,
  onClick,
  disabled,
  disabledHint,
  shortcut,
  variant = 'flat',
  trailing,
  active = false,
  activeSemantics = 'current',
  showChevron = false,
  testId
}: SidebarCommandRowProps): ReactElement {
  const accent = variant === 'accent'
  const footer = variant === 'footer'
  return (
    <button
      type="button"
      disabled={disabled}
      title={disabled ? disabledHint : undefined}
      onClick={onClick}
      aria-current={active && activeSemantics === 'current' ? 'page' : undefined}
      aria-pressed={activeSemantics === 'pressed' ? active : undefined}
      data-testid={testId}
      className={cx(
        'group flex min-h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] transition',
        disabled
          ? 'cursor-not-allowed text-ds-faint opacity-50'
          : active
            ? 'bg-[var(--ds-sidebar-row-active)] font-medium text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
            : footer
              ? 'font-normal text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
              : accent
                ? 'font-medium text-ds-ink hover:bg-[var(--ds-sidebar-row-hover)]'
                : 'font-normal text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
      )}
    >
      <span
        className={cx(
          'flex h-5 w-5 shrink-0 items-center justify-center transition-colors',
          active ? 'text-accent' : accent ? 'text-ds-ink' : 'text-ds-faint group-hover:text-ds-ink'
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {shortcut ? (
        <kbd className="ds-kbd hidden shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-ds-faint sm:inline-flex">
          <Command className="h-2.5 w-2.5" strokeWidth={2} />
          {shortcut.replace('⌘', '')}
        </kbd>
      ) : null}
      {trailing ?? null}
      {showChevron ? <ChevronRight className="h-3.5 w-3.5 text-ds-faint" strokeWidth={1.8} /> : null}
    </button>
  )
}

type SidebarSectionHeaderProps = {
  label: string
  actions?: ReactNode
}

export function SidebarSectionHeader({
  label,
  actions
}: SidebarSectionHeaderProps): ReactElement {
  return (
    <div className="flex items-center justify-between px-2.5 pb-1.5 pt-4">
      <span className="min-w-0 truncate text-[11.5px] font-medium text-ds-faint">
        {label}
      </span>
      {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  )
}

type SidebarIconButtonProps = {
  title: string
  children: ReactNode
  onClick?: () => void
  ariaLabel?: string
  disabled?: boolean
  active?: boolean
  tone?: 'default' | 'accent' | 'danger'
  className?: string
  stopPropagation?: boolean
}

export function SidebarIconButton({
  title,
  children,
  onClick,
  ariaLabel,
  disabled,
  active,
  tone = 'default',
  className,
  stopPropagation = false
}: SidebarIconButtonProps): ReactElement {
  const toneClass =
    tone === 'danger'
      ? 'hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-300'
      : 'hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(event) => {
        if (stopPropagation) event.stopPropagation()
      }}
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation()
        onClick?.()
      }}
      className={cx(
        'ds-no-drag inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent text-ds-faint transition disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'bg-[var(--ds-sidebar-row-active)] text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]' : toneClass,
        className
      )}
      title={title}
      aria-label={ariaLabel ?? title}
      aria-pressed={active}
    >
      {children}
    </button>
  )
}

type SidebarSearchFieldProps = {
  value: string
  placeholder: string
  clearLabel: string
  onChange: (value: string) => void
}

export function SidebarSearchField({
  value,
  placeholder,
  clearLabel,
  onChange
}: SidebarSearchFieldProps): ReactElement {
  return (
    <label className="relative min-w-0 flex-1">
      <Search
        className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-faint"
        strokeWidth={1.8}
      />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-8 w-full rounded-lg border border-transparent bg-[var(--ds-sidebar-field-bg)] pl-7 pr-7 text-[13px] text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-ds-border focus:bg-[var(--ds-sidebar-field-focus)]"
      />
      {value.trim() ? (
        <button
          type="button"
          onClick={() => onChange('')}
          className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-ds-faint transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
          title={clearLabel}
          aria-label={clearLabel}
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.9} />
        </button>
      ) : null}
    </label>
  )
}

type SidebarTreeRowProps = {
  children: ReactNode
  onClick?: () => void
  title?: string
  ariaLabel?: string
  onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void
  disabled?: boolean
  active?: boolean
  activeVariant?: 'rail' | 'outline'
  trailing?: ReactNode
  actions?: ReactNode
  actionsVisibility?: 'hidden' | 'subtle' | 'visible'
  actionsLayout?: 'inline' | 'overlay'
  className?: string
  buttonClassName?: string
  buttonStyle?: CSSProperties
}

export function SidebarTreeRow({
  children,
  onClick,
  title,
  ariaLabel,
  onContextMenu,
  disabled,
  active = false,
  activeVariant = 'rail',
  trailing,
  actions,
  actionsVisibility = 'subtle',
  actionsLayout = 'inline',
  className,
  buttonClassName,
  buttonStyle
}: SidebarTreeRowProps): ReactElement {
  const outlined = active && activeVariant === 'outline'
  const rail = activeVariant === 'rail'
  const actionsClass =
    actionsVisibility === 'hidden'
      ? 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100'
      : actionsVisibility === 'visible'
        ? 'opacity-100'
        : 'opacity-55 group-hover:opacity-100 focus-within:opacity-100'
  const actionsWrapClass =
    actionsLayout === 'overlay'
      ? 'pointer-events-none absolute inset-y-0 right-1 flex items-center gap-0.5'
      : 'mr-1.5 flex shrink-0 items-center gap-0.5'
  const overlayBackdropClass =
    actionsLayout === 'overlay'
      ? active
        ? 'rounded-md bg-[#e8ecf2] pl-1.5 shadow-[-14px_0_12px_-2px_#e8ecf2] dark:bg-[#2a2a2c] dark:shadow-[-14px_0_12px_-2px_#2a2a2c]'
        : 'rounded-md bg-[#eef1f6] pl-1.5 shadow-[-14px_0_12px_-2px_#eef1f6] dark:bg-[#232325] dark:shadow-[-14px_0_12px_-2px_#232325]'
      : ''
  const trailingWrapClass =
    actionsLayout === 'overlay'
      ? 'mr-1.5 flex shrink-0 items-center gap-0.5 transition group-hover:opacity-0'
      : 'flex shrink-0 items-center gap-0.5'

  return (
    <div
      className={cx(
        'group relative flex w-full items-center overflow-hidden rounded-lg text-[13px] transition',
        outlined || active
          ? 'bg-[var(--ds-sidebar-row-active)] font-medium text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
          : 'font-normal text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink',
        className
      )}
      title={title}
      onContextMenu={onContextMenu}
    >
      {rail ? (
        <span
          aria-hidden
          className={cx(
            'absolute bottom-1 left-0 top-1 w-[2px] rounded-full transition',
            active ? 'bg-transparent opacity-0' : 'bg-transparent opacity-0'
          )}
        />
      ) : null}
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        className={cx(
          'flex min-w-0 flex-1 text-left disabled:cursor-not-allowed',
          buttonClassName ?? 'items-center gap-2 px-2.5 py-2'
        )}
        style={buttonStyle}
      >
        {children}
      </button>
      {trailing ? <div className={trailingWrapClass}>{trailing}</div> : null}
      {actions ? (
        <div className={actionsWrapClass}>
          <div className={cx('flex shrink-0 items-center gap-0.5 transition', overlayBackdropClass, actionsClass)}>
            {actions}
          </div>
        </div>
      ) : null}
    </div>
  )
}
