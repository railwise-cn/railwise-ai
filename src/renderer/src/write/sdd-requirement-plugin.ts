import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view'

type SddReqStatus = 'pending' | 'in_progress' | 'done'

class SddStatusBadgeWidget extends WidgetType {
  constructor(private readonly status: SddReqStatus) {
    super()
  }

  eq(other: SddStatusBadgeWidget): boolean {
    return other.status === this.status
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-write-sdd-badge'
    span.dataset.status = this.status
    span.textContent =
      this.status === 'done' ? '已完成' : this.status === 'in_progress' ? '进行中' : '待处理'
    return span
  }
}

const REQ_LINE_PATTERN = /\bREQ-\d+\b.*?(?:\[(pending|in_progress|done|completed)\]|<!--\s*status:\s*(pending|in_progress|done|completed)\s*-->)/i

function buildSddBadgeDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    let pos = from
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos)
      const match = line.text.match(REQ_LINE_PATTERN)
      if (match) {
        const raw = (match[1] ?? match[2] ?? 'pending').toLowerCase()
        const status: SddReqStatus =
          raw === 'done' || raw === 'completed'
            ? 'done'
            : raw === 'in_progress'
              ? 'in_progress'
              : 'pending'
        builder.add(line.to, line.to, Decoration.widget({ widget: new SddStatusBadgeWidget(status), side: 1 }))
      }
      pos = line.to + 1
    }
  }
  return builder.finish()
}

export function sddRequirementBadgeExtension(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = buildSddBadgeDecorations(view)
      }
      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildSddBadgeDecorations(update.view)
        }
      }
    },
    { decorations: (value) => value.decorations }
  )
}
