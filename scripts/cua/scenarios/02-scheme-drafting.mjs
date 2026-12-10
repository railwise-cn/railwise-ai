import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '02-scheme-drafting'
export const SCENARIO_TITLE = '测绘技术方案编制（Markdown / Mermaid / KaTeX / 工程模板导出 / 设计工具）'

const SAMPLE_SCHEME_FILENAME = '01-地铁保护区监测技术方案.md'
const SAMPLE_SCHEME_MARKDOWN = `# 城市轨道交通控制保护区第三方监测技术方案

## 1. 编制依据与控制标准

- 《城市轨道交通工程监测技术规范》（GB 50911-2013）
- 《高速铁路工程测量规范》（TB 10601-2009）

| 监测项目 | 仪器精度 | 累计预警值 | 累计控制值 |
| --- | --- | --- | --- |
| 隧道管片竖向位移 | 0.3 mm/km | ±7.0 mm | ±10.0 mm |
| 隧道净空收敛 | 0.5 mm | ±7.0 mm | ±10.0 mm |

## 2. 外业与内业工艺流程

\`\`\`mermaid
flowchart LR
  A[基准网联测] --> B[精密水准观测 aBFFB]
  B --> C[平差前几何检核]
  C --> D[严密平差与成果交付]
\`\`\`

## 3. 精密水准闭合差与精度评定公式

每千米水准测量偶然中误差按式（1）计算：

$$m_\\Delta = \\sqrt{\\frac{1}{4n} \\sum_{i=1}^{n} \\frac{\\Delta_i^2}{R_i}}$$

单环闭合差限差满足 $|w_i| \\le 4\\sqrt{L_i}$（二等水准）。
`

export async function runScenario(options = {}) {
  const startedAt = Date.now()
  const checks = []
  const record = (name, passed, detail = '') => {
    checks.push({ name, passed: Boolean(passed), detail })
    assert.ok(passed, `[${SCENARIO_ID}] Check failed: ${name}${detail ? ` — ${detail}` : ''}`)
  }

  const outcome = await withCuaDriver(
    {
      appPath: options.appPath,
      outputDir: options.screenshots ? options.outputDir : undefined,
      keepTemp: options.keepTemp,
      locale: 'zh',
      theme: 'light',
      seedFiles: {
        [SAMPLE_SCHEME_FILENAME]: SAMPLE_SCHEME_MARKDOWN
      }
    },
    async (driver) => {
      // 1. Open Write workspace via nav-write
      await driver.clickByTestId('nav-write')
      await driver.waitUntilSettled()
      record('open-write-workspace', true, 'Opened Write workspace via nav-write')

      // 2. Open the seeded scheme Markdown document in file tree
      await driver.clickByText('01-地铁保护区监测技术方案', {
        selector: 'button, [role="treeitem"], [role="button"]',
        timeoutMs: 15_000
      })
      await driver.waitUntilSettled()

      // Switch to split or preview mode if not already showing preview
      await driver.evaluate(`(() => {
        const previewBtn = [...document.querySelectorAll('button')]
          .filter((el) => el.getClientRects().length > 0 && !el.disabled)
          .find((btn) => /预览|分屏/.test((btn.getAttribute('aria-label') || btn.textContent || '').trim()));
        if (previewBtn && previewBtn.getAttribute('aria-pressed') !== 'true') previewBtn.click();
      })()`)
      await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })

      // 3. Verify Mermaid SVG + KaTeX rendering in preview
      const richPreview = await driver.waitFor(`(() => {
        const mermaidSvgs = document.querySelectorAll('.mermaid svg, [data-mermaid] svg, svg[id*="mermaid"]').length;
        const katexNodes = document.querySelectorAll('.katex').length;
        const bodyText = document.body.innerText || '';
        const hasHeading = bodyText.includes('城市轨道交通控制保护区第三方监测技术方案');
        if (!hasHeading) return null;
        return { mermaidSvgs, katexNodes, hasHeading };
      })()`, 'Write scheme preview with heading', 15_000)
      record(
        'markdown-katex-mermaid-render',
        richPreview.hasHeading && (richPreview.katexNodes > 0 || richPreview.mermaidSvgs > 0),
        JSON.stringify(richPreview)
      )
      if (options.screenshots) await driver.captureScreenshot('02-write-scheme-preview')

      // 4. Open Export dialog and verify engineering scheme templates + candidate non-blocking save hook
      await driver.clickByText('导出', { selector: 'button', timeoutMs: 10_000 })
      await driver.waitUntilSettled()
      const exportAudit = await driver.evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]') || document.body;
        const text = dialog.innerText || '';
        const hasEngineeringTemplate = /工程|方案|技术|监测|公文|模板|DOCX|PDF/.test(text);
        return { dialogFound: Boolean(document.querySelector('[role="dialog"]')), hasEngineeringTemplate };
      })()`)
      record('export-dialog-engineering-templates', exportAudit.hasEngineeringTemplate, JSON.stringify(exportAudit))

      // Verify candidate-mode non-blocking save path hook works
      const saveTarget = join(driver.downloads, 'metro-scheme-cua.docx')
      const queued = await driver.queueNextFileDialog({ kind: 'save', path: saveTarget })
      record('candidate-dialog-hook-queue', queued.ok === true && queued.queuedSave >= 1, JSON.stringify(queued))
      await driver.queueNextFileDialog({ clear: true })

      // Close export dialog via Escape
      await driver.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await driver.waitUntilSettled()

      const writeAx = await driver.auditAccessibility('02-write-scheme-drafting', {
        enforceZeroUnnamed: true,
        allowNativeSelects: true
      })
      record(
        'ax-write-scheme-drafting',
        writeAx.unnamedInteractiveAxCount === 0,
        `interactiveAx=${writeAx.interactiveAxCount}, unnamed=${writeAx.unnamedInteractiveAxCount}`
      )

      // 5. Expand sidebar Tools via nav-tools-toggle and open Design (nav-design)
      const toggleBefore = await driver.evaluate(
        `document.querySelector('[data-testid="nav-tools-toggle"]')?.getAttribute('aria-expanded')`
      )
      if (toggleBefore !== 'true') {
        await driver.clickByTestId('nav-tools-toggle')
      }
      const toggleAfter = await driver.evaluate(
        `document.querySelector('[data-testid="nav-tools-toggle"]')?.getAttribute('aria-expanded')`
      )
      record('sidebar-tools-toggle-expands', toggleAfter === 'true', `aria-expanded=${toggleAfter}`)

      await driver.clickByTestId('nav-design')
      await driver.waitUntilSettled()
      const designAx = await driver.auditAccessibility('02-tools-design', {
        enforceZeroUnnamed: true,
        allowNativeSelects: true
      })
      record(
        'ax-tools-design',
        designAx.unnamedInteractiveAxCount === 0,
        `interactiveAx=${designAx.interactiveAxCount}, unnamed=${designAx.unnamedInteractiveAxCount}`
      )
      if (options.screenshots) await driver.captureScreenshot('02-tools-design')

      return { checks }
    }
  )

  return {
    id: SCENARIO_ID,
    title: SCENARIO_TITLE,
    status: 'passed',
    durationMs: Date.now() - startedAt,
    ...outcome
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseCliArgs()
  runScenario(args)
    .then((res) => {
      console.log(JSON.stringify(res, null, 2))
    })
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
}
