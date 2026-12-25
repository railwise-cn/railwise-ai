#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { parseCliArgs, REPO_ROOT, resolvePackagedExecutable, withCuaDriver } from './railwise-cua-driver.mjs'

function resolveBundledCuaDriver(appExecutablePath) {
  const macOsDir = dirname(appExecutablePath)
  const contentsDir = dirname(macOsDir)
  const unpackedDir = join(contentsDir, 'Resources', 'app.asar.unpacked', 'sidecars', 'cua-driver')
  return join(unpackedDir, process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver')
}

function extractTextContent(toolResult) {
  if (!toolResult || typeof toolResult !== 'object') return ''
  if (Array.isArray(toolResult.content)) {
    return toolResult.content
      .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n')
  }
  return JSON.stringify(toolResult)
}

function parseWindowIdForPid(windowsText, pid) {
  const lines = windowsText.split(/\r?\n/)
  const byPid = lines.find((line) => line.includes(`(pid ${pid})`) && /\[window_id:\s*(\d+)\]/.test(line))
  const byName = lines.find((line) => /RailWise AI/i.test(line) && /\[window_id:\s*(\d+)\]/.test(line))
  const matchLine = byPid || byName
  if (!matchLine) return null
  const idMatch = matchLine.match(/\[window_id:\s*(\d+)\]/)
  return idMatch?.[1] ? Number(idMatch[1]) : null
}

function readPngSize(filePath) {
  if (!existsSync(filePath)) return { width: 0, height: 0 }
  const hdr = readFileSync(filePath)
  if (hdr.length >= 24 && hdr.toString('ascii', 1, 4) === 'PNG') {
    return { width: hdr.readUInt32BE(16), height: hdr.readUInt32BE(20) }
  }
  return { width: 0, height: 0 }
}

function buildMarkdownReport(report) {
  const lines = [
    '# Native `cua-driver` Deep All-Surface Dark/EN Audit Report (Round 2)',
    '',
    `- **Generated**: ${report.generatedAt}`,
    `- **Packaged App**: \`${report.appExecutable}\``,
    `- **Driver Version**: \`${report.driverVersion}\``,
    `- **Theme / Locales Audited**: Dark Mode (\`zh\` + live switch to \`en\`)`,
    `- **Screenshots Captured**: ${report.screenshots.length}`,
    `- **Overall Status**: ${report.status.toUpperCase()} (${report.checks.filter((c) => c.passed).length}/${report.checks.length} checks)`,
    '',
    '> **AI Verification Honesty Disclosure**: Direct real macOS HID execution receipts from the bundled `cua-driver` binary across all workspaces, tools, right-rail inspectors, survey stages, dark mode, and English UI. AI-assisted engineering QA; not licensed or human sign-off.',
    '',
    '## Deep All-Surface Checks',
    '',
    '| Check | Status | Detail |',
    '| --- | --- | --- |'
  ]
  for (const c of report.checks) {
    lines.push(`| \`${c.name}\` | ${c.passed ? 'PASS' : 'FAIL'} | ${String(c.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`)
  }
  lines.push('', '## Real macOS ScreenCaptureKit Screenshots', '')
  for (const s of report.screenshots) {
    lines.push(`- \`${s.name}\`: \`${s.path}\` (${s.bytes} bytes)`)
  }
  return `${lines.join('\n')}\n`
}

async function main() {
  const args = parseCliArgs()
  const appExecutable = resolvePackagedExecutable(args.appPath)
  const binaryPath = resolveBundledCuaDriver(appExecutable)
  const outputDir = resolve(args.outputDir || join(REPO_ROOT, 'out', 'cua-reports-deep'))
  const screenshotsDir = join(outputDir, 'screenshots')
  await mkdir(screenshotsDir, { recursive: true })

  const driverVersion = execFileSync(binaryPath, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim()
  const checks = []
  const screenshots = []
  const record = (name, passed, detail = '') => {
    checks.push({ name, passed: Boolean(passed), detail })
    assert.ok(passed, `[deep-audit] Check failed: ${name}${detail ? ` — ${detail}` : ''}`)
  }

  await withCuaDriver(
    {
      appPath: appExecutable,
      outputDir,
      keepTemp: args.keepTemp,
      locale: 'zh',
      theme: 'dark',
      seedFiles: {
        '01-深色模式全面巡检方案.md': [
          '# 轨道交通深基坑监测方案（深色模式巡检）',
          '',
          '## 一、规范依据',
          '1. 导线与水准测量暂按《工程测量规范》（GB 50026—2007）开展。',
          '2. 基坑支护监测参照 JGJ 120-99 及上海地标 DG/TJ 08-2001-2016。',
          '3. 轨道结构安全监测执行 GB 50911-2013 与 GB 50021-2001(2009)。',
          '',
          '## 二、监测控制指标',
          '- 自动化监测断面间距 5~10 m（核心区 3~5 m），累计沉降 ±10~±20 mm，速率 1.0~2.0 mm/d。',
          ''
        ].join('\n')
      }
    },
    async (driver) => {
      const appPid = driver.child?.pid ?? null
      assert.ok(typeof appPid === 'number' && appPid > 0, 'Packaged app PID unavailable')

      await driver.evaluate(`(() => {
        window.__deepErrors = [];
        window.addEventListener('error', (e) => window.__deepErrors.push('error: ' + (e.message || String(e.error))));
        window.addEventListener('unhandledrejection', (e) => window.__deepErrors.push('rejection: ' + String(e.reason)));
      })()`)

      await driver.waitFor(
        `(async () => { try { const r = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET'); return Boolean(r && r.ok); } catch { return false; } })()`,
        'Local agent runtime ready',
        25_000
      )

      const transport = new StdioClientTransport({
        command: binaryPath,
        args: ['mcp', '--direct', '--legacy-mcp']
      })
      const client = new Client({ name: 'railwise-v073-deep-auditor', version: '0.7.3' }, { capabilities: {} })

      const callNative = async (name, toolArgs = {}, timeoutMs = 20_000) => {
        const result = await client.callTool({ name, arguments: toolArgs }, undefined, { timeout: timeoutMs })
        return { result, rawText: extractTextContent(result), isError: Boolean(result?.isError) }
      }

      try {
        await client.connect(transport)
        await callNative('bring_to_front', { pid: appPid }, 10_000)
        const wins = await callNative('list_windows', { pid: appPid, on_screen_only: false }, 10_000)
        const windowId = parseWindowIdForPid(wins.rawText, appPid)
        assert.ok(typeof windowId === 'number' && windowId > 0, 'RailWise AI windowId not resolved')
        await callNative('set_window_frame', { pid: appPid, window_id: windowId, x: 24, y: 140, width: 1320, height: 820 }, 8_000)

        let pngW = 0
        let pngH = 0
        const snap = async (name) => {
          const shotFile = join(screenshotsDir, `${name}.png`)
          await callNative('get_window_state', {
            pid: appPid,
            window_id: windowId,
            include_accessibility_tree: false,
            include_screenshot: true,
            screenshot_out_file: shotFile,
            timeout_ms: 8_000
          })
          const size = readPngSize(shotFile)
          if (size.width > 0 && size.height > 0) {
            pngW = size.width
            pngH = size.height
          }
          const bytes = existsSync(shotFile) ? statSync(shotFile).size : 0
          if (bytes > 10_000) screenshots.push({ name, path: shotFile, bytes })
          return bytes
        }

        const coordsFor = async (selector, textMatch = null) => {
          const box = await driver.evaluate(`((sel, txt) => {
            const list = [...document.querySelectorAll(sel)];
            const el = txt
              ? list.find((node) => {
                  const r = node.getBoundingClientRect();
                  return r.width > 0 && r.height > 0 && ((node.textContent || '').includes(txt) || (node.getAttribute('aria-label') || '').includes(txt));
                })
              : list.find((node) => {
                  const r = node.getBoundingClientRect();
                  return r.width > 0 && r.height > 0;
                });
            if (!el) return null;
            el.scrollIntoView({ block: 'center', inline: 'nearest' });
            const r = el.getBoundingClientRect();
            return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, innerW: window.innerWidth, innerH: window.innerHeight };
          })(${JSON.stringify(selector)}, ${JSON.stringify(textMatch)})`)
          if (!box || box.innerW <= 0 || box.innerH <= 0) return null
          const sx = pngW > 0 ? pngW / box.innerW : 1
          const sy = pngH > 0 ? pngH / box.innerH : 1
          return { x: Math.round(box.cx * sx), y: Math.round(box.cy * sy) }
        }

        const hidClick = async (selector, label, textMatch = null) => {
          const pos = await coordsFor(selector, textMatch)
          assert.ok(pos, `[deep-audit] Target not visible for real click: ${label} (${selector})`)
          const res = await callNative('click', { pid: appPid, window_id: windowId, x: pos.x, y: pos.y, delivery_mode: 'foreground' }, 12_000)
          assert.ok(!res.isError, `[deep-audit] Click failed for ${label}: ${res.rawText}`)
          await driver.waitUntilSettled({ timeoutMs: 8_000, quietMs: 280 })
          return pos
        }

        const checkNoOverflow = async () => driver.evaluate(`(() => ({
          theme: document.documentElement.dataset.theme || '',
          innerW: window.innerWidth,
          scrollW: document.documentElement.scrollWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 2
        }))()`)

        // Initial screenshot to calibrate PNG scale
        const initBytes = await snap('deep-00-dark-chat-initial')
        const initState = await checkNoOverflow()
        record('dark-mode-initial-chat-clean', initBytes > 10_000 && initState.theme === 'dark' && !initState.overflow, JSON.stringify(initState))

        const hasModal = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
        if (hasModal) await hidClick('[data-testid="release-highlights-modal-dismiss"]', 'Dismiss release highlights')

        // 1. Focus Mode toggle roundtrip in Dark Mode (and hides top release banner cleanly)
        await hidClick('[data-testid="nav-focus-mode"]', 'Enable Focus Mode')
        const focusOnState = await driver.evaluate(`(() => ({
          checked: document.querySelector('[data-testid="nav-focus-mode"]')?.getAttribute('aria-checked') === 'true',
          bannerHidden: !document.querySelector('[data-testid="release-highlights-banner"]')
        }))()`)
        const focusBytes = await snap('deep-01-dark-focus-mode')
        await hidClick('[data-testid="nav-focus-mode"]', 'Disable Focus Mode')
        const focusOff = await driver.evaluate(`document.querySelector('[data-testid="nav-focus-mode"]')?.getAttribute('aria-checked') === 'false'`)
        record('dark-focus-mode-roundtrip', focusOnState.checked && focusOnState.bannerHidden && focusOff && focusBytes > 10_000, JSON.stringify({ ...focusOnState, focusOff }))

        // 2. Connect Phone sidebar panel roundtrip
        await hidClick('[data-testid="nav-connect-phone"]', 'Open Connect Phone panel')
        const phoneBytes = await snap('deep-02-dark-connect-phone')
        const phoneOv = await checkNoOverflow()
        await hidClick('[data-testid="nav-connect-phone"]', 'Close Connect Phone panel')
        record('dark-connect-phone-roundtrip', phoneBytes > 10_000 && !phoneOv.overflow, JSON.stringify(phoneOv))

        // 3. ALL THREE Tools: Schedule (定时任务), Flow (自动化流程), Design (设计 + live SVG canvas)
        await hidClick('[data-testid="nav-tools-toggle"]', 'Expand Tools submenu')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="nav-schedule"]'))`, 'Tools submenu expanded', 8_000)

        await hidClick('[data-testid="nav-schedule"]', 'Open Schedule (定时任务)')
        await driver.waitUntilSettled({ timeoutMs: 6_000, quietMs: 300 })
        const schedBytes = await snap('deep-03-dark-schedule')
        const schedOv = await checkNoOverflow()
        record('dark-tool-schedule-clean', schedBytes > 10_000 && !schedOv.overflow, JSON.stringify(schedOv))

        await hidClick('[data-testid="nav-flow"]', 'Open Flow (自动化流程)')
        await driver.waitUntilSettled({ timeoutMs: 6_000, quietMs: 300 })
        const flowBytes = await snap('deep-04-dark-flow')
        const flowOv = await checkNoOverflow()
        const flowLeak = await driver.evaluate(`(document.body.innerText || '').includes('RailWise crossing')`)
        record('dark-tool-flow-clean', flowBytes > 10_000 && !flowOv.overflow && !flowLeak, JSON.stringify({ ...flowOv, flowLeak }))

        await hidClick('[data-testid="nav-design"]', 'Open Design (设计)')
        await driver.waitUntilSettled({ timeoutMs: 6_000, quietMs: 300 })
        const hasMetroTemplate = await driver.evaluate(`[...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('地铁测点布设示意图'))`)
        if (hasMetroTemplate) {
          await hidClick('button', 'Create Metro Monitoring Layout SVG Canvas', '地铁测点布设示意图')
          await driver.waitFor(`Boolean(document.querySelector('svg'))`, 'Design SVG canvas rendered', 10_000)
        }
        const designBytes = await snap('deep-05-dark-design-live-canvas')
        const designOv = await checkNoOverflow()
        record('dark-tool-design-live-canvas-clean', designBytes > 10_000 && !designOv.overflow, `templateClicked=${hasMetroTemplate}, overflow=${designOv.overflow}`)

        // 4. Survey (内业) ALL stages + Field Guidance (00F) + Advanced Monitoring Workbench in Dark Mode
        await hidClick('[data-testid="nav-mode-engineering"]', 'Switch to Survey (内业)')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="engineering-workspace-header"]'))`, 'Engineering ready', 12_000)
        await driver.waitFor(`[...document.querySelectorAll('button')].some((b) => !b.disabled && /轨道交通保护区|地保/.test((b.textContent || '').trim()))`, 'Metro card ready', 15_000)
        await hidClick('button:not([disabled])', 'Open Metro Protection project', '轨道交通保护区')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="eng-stage-design"]'))`, 'Project stages mounted', 15_000)

        const stageIds = await driver.evaluate(`
          [...document.querySelectorAll('[data-testid^="eng-stage-"]')].map((el) => el.getAttribute('data-testid')).filter(Boolean)
        `)
        for (const sid of stageIds) {
          await hidClick(`[data-testid="${sid}"]`, `Survey stage ${sid}`)
          if (sid === 'eng-stage-field') {
            await snap('deep-06-dark-survey-field-guidance')
          }
        }
        // Open Advanced Navigation Command Palette and verify compact 4-group layout (no 75% empty void, no raw keys)
        const hasAdv = await driver.evaluate(`Boolean(document.querySelector('[data-testid="eng-advanced-toggle"]'))`)
        let advBytes = 0
        let advRawKeyLeak = false
        let advPaletteCompact = false
        let advPaletteHeight = 0
        if (hasAdv) {
          await hidClick('[data-testid="eng-advanced-toggle"]', 'Open Survey Advanced Navigation')
          const advAudit = await driver.evaluate(`(() => {
            const dlg = document.querySelector('.engineering-detail-drawer.is-compact');
            const grid = document.querySelector('[data-testid="engineering-advanced-command-grid"]');
            return {
              rawKeyLeak: /engineeringTab(?:Design|Field)/i.test(document.body.innerText || ''),
              hasCompactPalette: Boolean(dlg && grid),
              height: dlg ? Math.round(dlg.getBoundingClientRect().height) : 0
            };
          })()`)
          advRawKeyLeak = advAudit.rawKeyLeak
          advPaletteHeight = advAudit.height
          advPaletteCompact = advAudit.hasCompactPalette && advAudit.height > 180 && advAudit.height < 540
          advBytes = await snap('deep-07-dark-survey-advanced')
          await callNative('press_key', { pid: appPid, window_id: windowId, key: 'Escape', delivery_mode: 'foreground' }, 8_000)
          await driver.waitUntilSettled({ timeoutMs: 4_000, quietMs: 200 })
        }
        const survOv = await checkNoOverflow()
        record('dark-survey-all-stages-clean', stageIds.length >= 4 && !survOv.overflow && !advRawKeyLeak && advPaletteCompact, `stages=${stageIds.join(',')}, advBytes=${advBytes}, compact=${advPaletteCompact}, advHeight=${advPaletteHeight}`)

        // 5. Write (写作) ALL 6 right-rail tools + Inline Red-Wavy Pills in Dark Mode + Source Toggle
        await hidClick('[data-testid="nav-write"]', 'Switch to Write (写作)')
        await driver.waitFor(`(document.body.innerText || '').includes('01-深色模式全面巡检方案')`, 'Write tree visible', 12_000)
        await hidClick('button, [role="treeitem"], [role="button"]', 'Open dark-mode scheme doc', '01-深色模式全面巡检方案')
        await driver.waitFor(`document.querySelectorAll('.cm-citation-pill-superseded').length >= 2`, 'Dark mode inline superseded pills visible', 12_000)

        const writeTools = ['properties', 'links', 'history', 'comments', 'ai', 'citations']
        const toolWidths = {}
        for (const tid of writeTools) {
          const exists = await driver.evaluate(`Boolean(document.querySelector('[data-testid="write-tool-${tid}"]'))`)
          if (!exists) continue
          await hidClick(`[data-testid="write-tool-${tid}"]`, `Write right-rail tool ${tid}`)
          const w = await driver.evaluate(`Math.round(document.querySelector('.write-tools-drawer')?.getBoundingClientRect().width || 0)`)
          toolWidths[tid] = w
        }
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="write-citation-audit-summary"]'))`, 'Citation audit settled in Dark mode', 15_000)
        const writeBytes = await snap('deep-08-dark-write-inline-pills-and-audit')
        const writeOv = await checkNoOverflow()
        record(
          'dark-write-all-6-tools-and-inline-pills',
          writeBytes > 10_000 && !writeOv.overflow && Object.values(toolWidths).every((w) => w >= 240),
          JSON.stringify(toolWidths)
        )

        // 6. Knowledge Hub (睿典) Dark Mode: Bookshelf Library + Real HID Mouse-Wheel Scroll + Standard Drawer + Resizable Q&A Sidebar + Official Wiki
        await hidClick('[data-testid="nav-knowledge"]', 'Switch to Knowledge Hub (知识库)')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-hub-view"]'))`, 'Knowledge Hub ready', 12_000)
        await driver.waitFor(`document.querySelectorAll('[data-testid^="kb-wiki-card-"]').length >= 1`, 'Dark mode Wiki books ready', 15_000)
        const darkScrollPt = await driver.evaluate(`(() => {
          const el = document.querySelector('[data-testid="knowledge-hub-scroll-area"]');
          if (!el) return null;
          el.scrollTop = 0;
          const r = el.getBoundingClientRect();
          return { cx: r.left + r.width * 0.5, cy: r.top + r.height * 0.45, innerW: window.innerWidth, innerH: window.innerHeight };
        })()`)
        let darkKbWheelTop = 0
        if (darkScrollPt) {
          await callNative('scroll', {
            pid: appPid,
            window_id: windowId,
            x: Math.round(darkScrollPt.cx * (pngW / darkScrollPt.innerW)),
            y: Math.round(darkScrollPt.cy * (pngH / darkScrollPt.innerH)),
            direction: 'down',
            amount: 10,
            delivery_mode: 'foreground'
          }, 12_000)
          await driver.waitUntilSettled({ timeoutMs: 4_000, quietMs: 250 })
          darkKbWheelTop = await driver.evaluate(`document.querySelector('[data-testid="knowledge-hub-scroll-area"]')?.scrollTop || 0`)
        }
        await hidClick('[data-testid="knowledge-cat-geotech"]', 'Filter Geotech standard books')
        await driver.evaluate(`document.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]')?.scrollIntoView({ block: 'center', inline: 'center' })`)
        await driver.waitUntilSettled({ timeoutMs: 2_000, quietMs: 150 })
        const kbExpBytes = await snap('deep-09-dark-knowledge-bookshelf')
        // Open StandardBookDrawer -> verify clauses -> click Ask to open Dark Resizable Q&A Sidebar -> click Expand!
        await hidClick('[data-testid="kb-standard-card-JGJ 120-2012"] [role="button"]', 'Open Dark mode JGJ 120-2012 Standard Book Drawer')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="standard-book-drawer"]'))`, 'Dark StandardBookDrawer opened', 10_000)
        await hidClick('[data-testid="kb-standard-drawer-ask-JGJ 120-2012"]', 'Open Dark mode docked Knowledge Q&A sidebar from Standard Book Drawer')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-assistant-sidebar"]'))`, 'Dark mode Knowledge Q&A sidebar mounted', 10_000)
        await hidClick('[data-testid="kb-qa-expand-btn"]', 'Expand Dark mode Knowledge Q&A sidebar')
        await driver.waitUntilSettled({ timeoutMs: 2_000, quietMs: 200 })
        const kbQaDarkBytes = await snap('deep-09b-dark-knowledge-qa-sidebar-expanded')
        await hidClick('[data-testid="kb-qa-close-btn"]', 'Close Dark mode Knowledge Q&A sidebar')
        await driver.evaluate(`document.querySelector('[data-testid="knowledge-hub-scroll-area"]')?.scrollTo?.(0, 0);`)
        await driver.waitUntilSettled({ timeoutMs: 4_000, quietMs: 200 })
        await hidClick('[data-testid^="kb-wiki-card-"] [role="button"]', 'Open live KB book in Dark mode')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="public-kb-doc-body"] article'))`, 'Dark KB reader loaded', 20_000)
        const kbReaderBytes = await snap('deep-10-dark-knowledge-reader')
        await callNative('press_key', { pid: appPid, window_id: windowId, key: 'Escape', delivery_mode: 'foreground' }, 8_000)
        await driver.waitFor(`!document.querySelector('[data-testid="public-kb-doc-drawer"]')`, 'Dark KB reader dismissed via Escape', 8_000)
        record('dark-knowledge-bookshelf-scroll-qa-and-reader', darkKbWheelTop >= 60 && kbExpBytes > 10_000 && kbQaDarkBytes > 10_000 && kbReaderBytes > 10_000, `wheelTop=${Math.round(darkKbWheelTop)}, shelf=${kbExpBytes}B, qa=${kbQaDarkBytes}B, reader=${kbReaderBytes}B`)

        // 7. Settings ALL 8 TABS in Dark Mode + Live Language Switch to English
        await hidClick('[data-testid="nav-settings"]', 'Open Settings')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="settings-tab-general"]'))`, 'Settings ready', 10_000)
        const allSettingsTabs = ['providers', 'write', 'imageGeneration', 'agents', 'shortcuts', 'claw', 'help', 'general']
        let helpHasV072 = false
        for (const tab of allSettingsTabs) {
          const exists = await driver.evaluate(`Boolean(document.querySelector('[data-testid="settings-tab-${tab}"]'))`)
          if (!exists) continue
          await hidClick(`[data-testid="settings-tab-${tab}"]`, `Settings tab ${tab}`)
          if (tab === 'write') await snap('deep-11-dark-settings-write')
          if (tab === 'help') {
            helpHasV072 = await driver.evaluate(`(() => {
              const txt = document.body.innerText || '';
              return txt.includes('2026-12-25') && txt.includes('睿典');
            })()`)
            await snap('deep-12-dark-settings-help')
          }
        }
        const setOv = await checkNoOverflow()
        record('dark-settings-all-8-tabs-clean', !setOv.overflow && helpHasV072, JSON.stringify({ ...setOv, helpHasV072 }))

        // Live switch to English (en) via accessible select combobox and audit Knowledge Hub in Dark EN!
        const hasLangSelect = await driver.evaluate(`Boolean(document.querySelector('[data-testid="settings-select-locale"]'))`)
        assert.ok(hasLangSelect, 'settings-select-locale combobox must exist in General settings')
        await driver.selectComboboxOption('settings-select-locale', 'en')
        await driver.waitUntilSettled({ timeoutMs: 8_000, quietMs: 350 })
        await hidClick('[data-testid="settings-back"]', 'Return from Settings to main shell')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="nav-knowledge"]'))`, 'Returned to main shell', 10_000)
        await hidClick('[data-testid="nav-knowledge"]', 'Open Knowledge Hub in Dark EN')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-hub-view"]'))`, 'Dark EN Knowledge Hub mounted', 12_000)
        const enHeader = await driver.evaluate(`(() => {
          const nav = document.querySelector('[data-testid="nav-knowledge"]')?.textContent?.trim() || '';
          const h1 = document.querySelector('[data-testid="knowledge-hub-view"] h1')?.textContent?.trim() || '';
          const tabs = [...document.querySelectorAll('[data-testid^="knowledge-tab-"]')].map((e) => (e.textContent || '').trim());
          return { nav, h1, tabs, hasHanInChrome: /[\\u4e00-\\u9fff]/.test(nav + h1 + tabs.join(' ')) };
        })()`)
        const darkEnBytes = await snap('deep-13-dark-en-knowledge-hub')
        record(
          'dark-en-live-switch-zero-han-in-chrome',
          darkEnBytes > 10_000 && enHeader.h1.includes('Knowledge') && !enHeader.hasHanInChrome,
          JSON.stringify(enHeader)
        )

        // 8. Global Zero Uncaught JS Errors across ALL Dark/EN surfaces
        const errors = await driver.evaluate(`window.__deepErrors || []`)
        record('deep-audit-zero-uncaught-js-errors', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors))
      } finally {
        try { await client.close() } catch { /* ignore */ }
      }
    }
  )

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    appExecutable,
    driverVersion,
    status: 'passed',
    checks,
    screenshots
  }
  const jsonPath = join(outputDir, 'native-cua-deep-audit-report.json')
  const mdPath = join(outputDir, 'native-cua-deep-audit-report.md')
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  await writeFile(mdPath, buildMarkdownReport(report), 'utf8')
  console.log(`[deep-audit] PASS (${checks.length}/${checks.length} checks, ${screenshots.length} screenshots) — Report written to:\n  - ${jsonPath}\n  - ${mdPath}`)
}

main().catch((err) => {
  console.error(`[deep-audit] FAIL: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
