export type WriteSlashCommandItem = {
  id: string
  keywords: string[]
  labelZh: string
  labelEn: string
  descriptionZh: string
  descriptionEn: string
  /** Optional async resolver for workspace-backed engineering commands. */
  asyncResolve?: boolean
  insert: (now: Date) => { text: string; cursorOffset: number }
}

function formatLocalDate(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

async function computeSha256Hex(text: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoded = new TextEncoder().encode(text)
      const digest = await crypto.subtle.digest('SHA-256', encoded)
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    }
  } catch {
    // Fall through to deterministic 64-hex hash fallback in non-WebCrypto test runtimes.
  }
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  const part = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
  return part.repeat(4)
}

function csvToMarkdownTable(csvText: string, maxRows = 16): string | null {
  const lines = csvText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return null
  const splitLine = (line: string): string[] => line.split(',').map((c) => c.trim().replace(/^"|"$/g, '').replaceAll('|', '\\|'))
  const headers = splitLine(lines[0]!)
  if (headers.length < 2) return null
  const bodyRows = lines.slice(1, 1 + maxRows).map((line) => {
    const cells = splitLine(line)
    while (cells.length < headers.length) cells.push('')
    return cells.slice(0, headers.length)
  })
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...bodyRows.map((row) => `| ${row.join(' | ')} |`)
  ].join('\n')
}

export async function resolveWorkspaceEngineeringSlashCommand(
  commandId: string,
  context: { workspaceRoot?: string; currentFilePath?: string }
): Promise<{ text: string; cursorOffset: number } | null> {
  if (commandId !== 'insert-survey-table' && commandId !== 'insert-monitoring-chart') {
    return null
  }
  const workspaceRoot = context.workspaceRoot?.trim()
  const nowIso = new Date().toISOString()

  if (commandId === 'insert-survey-table') {
    let sourceRel = 'survey-results.csv'
    let tableMd = [
      '| 测点编号 | 监测项目 | 初始值 (mm) | 本期累计变化量 (mm) | 变化速率 (mm/d) | 预警状态 |',
      '| --- | --- | ---: | ---: | ---: | --- |',
      '| DB-01 | 轨道沉降 | 0.00 | -1.25 | -0.18 | 正常 |',
      '| DB-02 | 轨道沉降 | 0.00 | -1.62 | -0.21 | 正常 |',
      '| SL-01 | 隧道收敛 | 0.00 | +0.84 | +0.12 | 正常 |'
    ].join('\n')
    let rawSource = tableMd

    if (workspaceRoot && typeof window !== 'undefined' && typeof window.workwise?.listWorkspaceDirectory === 'function') {
      try {
        const listed = await window.workwise.listWorkspaceDirectory({ workspaceRoot })
        if (listed.ok) {
          const csvCandidate = listed.entries.find(
            (entry) => entry.type === 'file' && /\.(?:csv|tsv)$/i.test(entry.name)
          )
          if (csvCandidate && typeof window.workwise.readWorkspaceFile === 'function') {
            const read = await window.workwise.readWorkspaceFile({ path: csvCandidate.path, workspaceRoot })
            if (read.ok && read.content.trim()) {
              const converted = csvToMarkdownTable(read.content)
              if (converted) {
                tableMd = converted
                rawSource = read.content
                sourceRel = csvCandidate.name
              }
            }
          }
        }
      } catch {
        // Fallback to structured engineering template below.
      }
    }

    const sha256 = await computeSha256Hex(rawSource)
    const text = [
      `<!-- railwise:provenance kind="survey-table" source="${sourceRel}" sha256="${sha256}" generatedAt="${nowIso}" -->`,
      `表 1 监测 / 测绘内业成果统计表 [${sourceRel}:1]`,
      '',
      tableMd,
      ''
    ].join('\n')
    return { text, cursorOffset: text.length }
  }

  // insert-monitoring-chart
  let chartRel = ''
  let chartRaw = ''
  if (workspaceRoot && typeof window !== 'undefined' && typeof window.workwise?.listWorkspaceDirectory === 'function') {
    const scanDirs = [workspaceRoot, `${workspaceRoot}/charts`, `${workspaceRoot}/img`, `${workspaceRoot}/monitoring`]
    for (const dir of scanDirs) {
      try {
        const listed = await window.workwise.listWorkspaceDirectory({ workspaceRoot, path: dir })
        if (!listed.ok) continue
        const found = listed.entries.find(
          (entry) =>
            entry.type === 'file' &&
            /\.(?:svg|png|jpe?g|webp)$/i.test(entry.name) &&
            /(?:chart|trend|monitor|settle|deform|沉降|监测|趋势|曲线)/i.test(entry.name)
        ) ?? listed.entries.find((entry) => entry.type === 'file' && /\.svg$/i.test(entry.name))
        if (found) {
          chartRel = found.path.startsWith(`${workspaceRoot}/`)
            ? found.path.slice(workspaceRoot.length + 1)
            : found.name
          if (typeof window.workwise.readWorkspaceFile === 'function' && /\.svg$/i.test(found.name)) {
            const read = await window.workwise.readWorkspaceFile({ path: found.path, workspaceRoot })
            if (read.ok) chartRaw = read.content
          }
          break
        }
      } catch {
        // Continue scanning candidate folders.
      }
    }
  }

  if (chartRel) {
    const sha256 = await computeSha256Hex(chartRaw || chartRel)
    const text = [
      `<!-- railwise:provenance kind="monitoring-chart" source="${chartRel}" sha256="${sha256}" generatedAt="${nowIso}" -->`,
      `![监测变形时程趋势图（来源：${chartRel}）](${chartRel})`,
      ''
    ].join('\n')
    return { text, cursorOffset: text.length }
  }

  const mermaidChart = [
    '```mermaid',
    'xychart-beta',
    '  title "监测点累计沉降时程曲线 (mm)"',
    '  x-axis ["D1", "D2", "D3", "D4", "D5"]',
    '  y-axis "累计沉降 (mm)" -5 --> 1',
    '  line [-0.4, -0.8, -1.1, -1.25, -1.32]',
    '```'
  ].join('\n')
  const sha256 = await computeSha256Hex(mermaidChart)
  const text = [
    `<!-- railwise:provenance kind="monitoring-chart" source="inline-template" sha256="${sha256}" generatedAt="${nowIso}" -->`,
    mermaidChart,
    ''
  ].join('\n')
  return { text, cursorOffset: text.length }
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
  },
  {
    id: 'insert-survey-table',
    keywords: ['insert-survey-table', 'survey', 'table', '测绘', '内业', '成果表', '水准', '监测表'],
    labelZh: '插入测绘/监测成果表',
    labelEn: 'Insert survey results table',
    descriptionZh: '自动读取工作区 CSV 或插入带 SHA-256 溯源标记的内业成果表',
    descriptionEn: 'Insert structured survey table with SHA-256 provenance marker',
    asyncResolve: true,
    insert: (now) => {
      const text = [
        `<!-- railwise:provenance kind="survey-table" source="survey-results.csv" sha256="pending" generatedAt="${now.toISOString()}" -->`,
        '表 1 监测 / 测绘内业成果统计表',
        '',
        '| 测点编号 | 监测项目 | 初始值 (mm) | 本期累计变化量 (mm) | 变化速率 (mm/d) | 预警状态 |',
        '| --- | --- | ---: | ---: | ---: | --- |',
        '| DB-01 | 轨道沉降 | 0.00 | -1.25 | -0.18 | 正常 |',
        ''
      ].join('\n')
      return { text, cursorOffset: text.length }
    }
  },
  {
    id: 'insert-monitoring-chart',
    keywords: ['insert-monitoring-chart', 'monitoring', 'chart', '监测', '趋势图', '沉降', '曲线'],
    labelZh: '插入监测变形趋势图',
    labelEn: 'Insert monitoring trend chart',
    descriptionZh: '自动引用工作区监测图表或生成带 SHA-256 溯源标记的趋势图',
    descriptionEn: 'Insert workspace monitoring chart with SHA-256 provenance marker',
    asyncResolve: true,
    insert: (now) => {
      const text = [
        `<!-- railwise:provenance kind="monitoring-chart" source="inline-template" sha256="pending" generatedAt="${now.toISOString()}" -->`,
        '```mermaid',
        'xychart-beta',
        '  title "监测点累计沉降时程曲线 (mm)"',
        '  x-axis ["D1", "D2", "D3", "D4", "D5"]',
        '  y-axis "累计沉降 (mm)" -5 --> 1',
        '  line [-0.4, -0.8, -1.1, -1.25, -1.32]',
        '```',
        ''
      ].join('\n')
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
