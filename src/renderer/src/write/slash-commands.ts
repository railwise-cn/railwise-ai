export type WriteSlashCommandItem = {
  id: string
  keywords: string[]
  labelZh: string
  labelEn: string
  descriptionZh: string
  descriptionEn: string
  insert: (now: Date) => { text: string; cursorOffset: number }
}

function formatLocalDate(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export const WRITE_SLASH_COMMANDS: readonly WriteSlashCommandItem[] = [
  {
    id: 'h1',
    keywords: ['h1', 'heading', 'title', '标题', '一级标题'],
    labelZh: '一级标题',
    labelEn: 'Heading 1',
    descriptionZh: '# 大标题',
    descriptionEn: '# Large section heading',
    insert: () => ({ text: '# ', cursorOffset: 2 })
  },
  {
    id: 'h2',
    keywords: ['h2', 'heading', 'subtitle', '二级标题', '小节'],
    labelZh: '二级标题',
    labelEn: 'Heading 2',
    descriptionZh: '## 章节标题',
    descriptionEn: '## Section heading',
    insert: () => ({ text: '## ', cursorOffset: 3 })
  },
  {
    id: 'h3',
    keywords: ['h3', 'heading', '三级标题'],
    labelZh: '三级标题',
    labelEn: 'Heading 3',
    descriptionZh: '### 子节标题',
    descriptionEn: '### Subsection heading',
    insert: () => ({ text: '### ', cursorOffset: 4 })
  },
  {
    id: 'bullet',
    keywords: ['bullet', 'ul', 'list', '列表', '无序列表'],
    labelZh: '无序列表',
    labelEn: 'Bullet list',
    descriptionZh: '- 要点列表',
    descriptionEn: '- Bulleted list item',
    insert: () => ({ text: '- ', cursorOffset: 2 })
  },
  {
    id: 'ordered',
    keywords: ['ordered', 'ol', 'number', 'numbered', '有序列表', '编号'],
    labelZh: '有序列表',
    labelEn: 'Numbered list',
    descriptionZh: '1. 编号列表',
    descriptionEn: '1. Numbered list item',
    insert: () => ({ text: '1. ', cursorOffset: 3 })
  },
  {
    id: 'todo',
    keywords: ['todo', 'task', 'checkbox', '待办', '清单'],
    labelZh: '待办清单',
    labelEn: 'Task list',
    descriptionZh: '- [ ] 待办事项',
    descriptionEn: '- [ ] Action item',
    insert: () => ({ text: '- [ ] ', cursorOffset: 6 })
  },
  {
    id: 'image',
    keywords: ['image', 'img', 'pic', 'photo', '插图', '图片'],
    labelZh: '插入图片',
    labelEn: 'Image',
    descriptionZh: '![图片说明](图片路径)',
    descriptionEn: '![Alt text](image-path)',
    insert: () => ({ text: '![](assets/)', cursorOffset: 2 })
  },
  {
    id: 'table',
    keywords: ['table', 'grid', '表格'],
    labelZh: '表格',
    labelEn: 'Table',
    descriptionZh: '插入 3 列 Markdown 表格',
    descriptionEn: 'Insert a 3-column Markdown table',
    insert: () => {
      const text = '| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n|  |  |  |\n'
      return { text, cursorOffset: 2 }
    }
  },
  {
    id: 'code',
    keywords: ['code', 'fence', '代码', '代码块'],
    labelZh: '代码块',
    labelEn: 'Code block',
    descriptionZh: '插入带语法高亮的代码块',
    descriptionEn: 'Insert a fenced code block',
    insert: () => ({ text: '```\n\n```', cursorOffset: 4 })
  },
  {
    id: 'quote',
    keywords: ['quote', 'blockquote', '引用'],
    labelZh: '引用块',
    labelEn: 'Blockquote',
    descriptionZh: '> 引用或批注',
    descriptionEn: '> Quoted text or callout',
    insert: () => ({ text: '> ', cursorOffset: 2 })
  },
  {
    id: 'callout',
    keywords: ['callout', 'note', 'tip', '提示', '警示'],
    labelZh: '提示框',
    labelEn: 'Callout',
    descriptionZh: '> [!NOTE] 重点说明',
    descriptionEn: '> [!NOTE] Highlighted note',
    insert: () => ({ text: '> [!NOTE]\n> ', cursorOffset: 12 })
  },
  {
    id: 'math',
    keywords: ['math', 'formula', 'latex', '公式'],
    labelZh: '数学公式块',
    labelEn: 'Math block',
    descriptionZh: '$$ LaTeX 公式 $$',
    descriptionEn: '$$ LaTeX display math $$',
    insert: () => ({ text: '$$\n\n$$', cursorOffset: 3 })
  },
  {
    id: 'mermaid',
    keywords: ['mermaid', 'diagram', 'flowchart', '流程图', '图表'],
    labelZh: 'Mermaid 流程图',
    labelEn: 'Mermaid diagram',
    descriptionZh: '插入可视化流程图代码块',
    descriptionEn: 'Insert a Mermaid diagram block',
    insert: () => {
      const text = '```mermaid\nflowchart LR\n  A[开始] --> B[完成]\n```'
      return { text, cursorOffset: text.length }
    }
  },
  {
    id: 'hr',
    keywords: ['hr', 'divider', 'line', '分割线'],
    labelZh: '分割线',
    labelEn: 'Divider',
    descriptionZh: '--- 水平分割线',
    descriptionEn: '--- Horizontal divider',
    insert: () => ({ text: '---\n', cursorOffset: 4 })
  },
  {
    id: 'date',
    keywords: ['date', 'today', '日期', '今天'],
    labelZh: '今日日期',
    labelEn: "Today's date",
    descriptionZh: '插入 YYYY-MM-DD 日期',
    descriptionEn: 'Insert current YYYY-MM-DD date',
    insert: (now) => {
      const text = formatLocalDate(now)
      return { text, cursorOffset: text.length }
    }
  }
]

export function filterWriteSlashCommands(query: string): WriteSlashCommandItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...WRITE_SLASH_COMMANDS]
  return WRITE_SLASH_COMMANDS.filter((item) =>
    item.id.includes(needle) ||
    item.labelZh.toLowerCase().includes(needle) ||
    item.labelEn.toLowerCase().includes(needle) ||
    item.keywords.some((kw) => kw.toLowerCase().includes(needle))
  )
}
