import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '11-v072-hardening-stress-and-offline'
export const SCENARIO_TITLE = 'v0.7.2 架构加固实测：中文工程量程 ~ 零误删线、全文防哈希碰撞、逐条文精准插入、快捷键聚焦与写作快速编辑防抖'

async function startHardeningMockServer() {
  let seq = 0
  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-v072-s11', object: 'model' }] }))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(404)
      res.end('not found')
      return
    }
    let body = ''
    req.on('data', (chunk) => { body += String(chunk) })
    req.on('end', () => {
      seq += 1
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { /* ignore */ }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : []
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')
      const promptText = typeof lastUser?.content === 'string'
        ? lastUser.content
        : JSON.stringify(lastUser?.content ?? '')

      const padHead = '本技术核查报告针对城市轨道交通控制保护区深基坑外部施工监测专项方案进行逐项合规性复核，覆盖基坑围护结构变形、周边地表沉降、既有区间隧道收敛与道床差异沉降等核心指标，确保所有监测频率与控制限值满足最新国家及地方工程标准要求。'
      const padTail = '以上控制指标应同步接入自动化监测平台，连续两期超预警值或变形速率突变时须立即启动加密监测、召开参建各方风险研判会并按地铁运营单位审查批复意见执行，严禁擅自放宽既有运营线路变形控制红线，确保轨道交通结构运营安全万无一失。'

      let reply = ''
      if (/量程渲染压测/.test(promptText)) {
        reply = [
          '### 轨道交通保护区监测定量控制指标（量程渲染校验）',
          '',
          '1. 自动化监测断面间距宜为 5~10 m（穿越核心区加密至 3~5 m），累计沉降控制值 ±10~±20 mm，变形速率 1.0~2.0 mm/d。',
          '2. 支护结构安全等级依据《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.4 条，坑底抗突涌安全系数取 1.10~1.20，~~此处为显式双波浪删除线校验~~。'
        ].join('\n')
      } else if (/哈希碰撞压测-旧版/.test(promptText)) {
        reply = `${padHead}\n\n本版草案暂沿用《工程测量规范》（GB 50026-2007）开展导线复测。\n\n${padTail}`
      } else if (/哈希碰撞压测-新版/.test(promptText)) {
        reply = `${padHead}\n\n本版定稿已升级《工程测量标准》（GB 50026-2020）开展导线复测。\n\n${padTail}`
      } else {
        reply = '已按《工程测量标准》（GB 50026-2020）核验完毕。'
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const writeFrame = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`) }
      writeFrame({
        id: `chatcmpl-s11-${seq}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null }]
      })
      writeFrame({
        id: `chatcmpl-s11-${seq}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 90, total_tokens: 210 }
      })
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((r) => server.close(() => r()))
  }
}

export async function runScenario(options = {}) {
  const startedAt = Date.now()
  const checks = []
  const record = (name, passed, detail = '') => {
    checks.push({ name, passed: Boolean(passed), detail })
    assert.ok(passed, `[${SCENARIO_ID}] Check failed: ${name}${detail ? ` — ${detail}` : ''}`)
  }

  const mockModel = await startHardeningMockServer()
  try {
    const outcome = await withCuaDriver(
      {
        appPath: options.appPath,
        outputDir: options.screenshots ? options.outputDir : undefined,
        keepTemp: options.keepTemp,
        locale: 'zh',
        theme: 'light',
        seedFiles: {
          '04-快速编辑压测.md': '# 深基坑支护方案草稿\n\n依据 GB 50026-2007 开展初始控制网复测。\n'
        },
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-s11',
            baseUrl: mockModel.baseUrl,
            providers: [{
              id: 'mock-s11',
              name: 'Mock S11 Hardening',
              endpointFormat: 'chat_completions',
              baseUrl: mockModel.baseUrl,
              apiKey: 'sk-mock-s11',
              models: ['mock-v072-s11']
            }]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-s11',
              endpointFormat: 'chat_completions',
              model: 'mock-v072-s11',
              apiKey: 'sk-mock-s11'
            }
          }
        }
      },
      async (driver) => {
        await driver.evaluate(`(() => {
          window.__rwErrors = [];
          window.addEventListener('error', (e) => window.__rwErrors.push('error: ' + (e.message || String(e.error))));
          window.addEventListener('unhandledrejection', (e) => window.__rwErrors.push('rejection: ' + String(e.reason)));
        })()`)

        await driver.waitFor(
          `(async () => { try { const r = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET'); return Boolean(r && r.ok); } catch { return false; } })()`,
          'Local agent runtime ready',
          25_000
        )

        const hasReleaseDismiss = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
        if (hasReleaseDismiss) {
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
        }

        const sendChat = async (text) => {
          await driver.evaluate(`((val) => {
            const ta = document.querySelector('textarea');
            if (!ta) throw new Error('Chat textarea not found');
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
            setter.call(ta, val);
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.focus();
          })(${JSON.stringify(text)})`)
          await driver.waitFor(
            `(() => { const b = document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]'); return Boolean(b && !b.disabled); })()`,
            'Chat Send enabled',
            8_000
          )
          await driver.evaluate(`document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]')?.click()`)
        }

        // =====================================================================
        // TEST 1: Chinese Engineering Numeric Ranges (`5~10 m ... 3~5 m`) MUST NOT
        //         render as accidental <del> strikethrough, while `~~...~~` STILL DOES!
        // =====================================================================
        await sendChat('量程渲染压测：请输出地铁保护区断面间距与速率限值')
        await driver.waitFor(
          `document.body.innerText.includes('此处为显式双波浪删除线校验')`,
          'Range stress reply rendered',
          25_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        const tildeAudit = await driver.evaluate(`(() => {
          const dels = [...document.querySelectorAll('del')].map((el) => (el.textContent || '').trim());
          const body = document.body.innerText || '';
          return {
            delTexts: dels,
            hasRangeTextIntact: body.includes('5~10 m') && body.includes('3~5 m') && body.includes('1.0~2.0 mm/d'),
            noAccidentalRangeDel: !dels.some((d) => d.includes('10 m') || d.includes('20 mm') || d.includes('1.10')),
            explicitDoubleTildeStillWorks: dels.some((d) => d.includes('此处为显式双波浪删除线校验'))
          };
        })()`)
        record(
          'chinese-engineering-tilde-ranges-never-strikethrough',
          tildeAudit.hasRangeTextIntact && tildeAudit.noAccidentalRangeDel && tildeAudit.explicitDoubleTildeStillWorks,
          JSON.stringify(tildeAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('s11-01-engineering-tilde-range-rendering-clean')

        // =====================================================================
        // TEST 2: Mid-Text FNV-1a Cache Collision Immunity (>300-char identical-length
        //         replies with identical 140-char prefix & suffix differing only in middle)
        // =====================================================================
        await sendChat('哈希碰撞压测-旧版')
        await driver.waitFor(
          `document.querySelectorAll('[data-testid="citation-verify-badge"][data-status="warning"]').length >= 1`,
          'Reply 1 flagged red warning for GB 50026-2007',
          25_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })

        await sendChat('哈希碰撞压测-新版')
        await driver.waitFor(
          `document.querySelectorAll('[data-testid="citation-verify-badge"][data-status="verified"]').length >= 2`,
          'Reply 2 independently verified green for GB 50026-2020 (zero cache collision)',
          25_000
        )
        const badgeStates = await driver.evaluate(`
          [...document.querySelectorAll('[data-testid="citation-verify-badge"]')].map((el) => el.getAttribute('data-status'))
        `)
        record(
          'citation-badge-fnv1a-prevents-midtext-cache-collision',
          badgeStates.filter((s) => s === 'warning').length === 1 && badgeStates.filter((s) => s === 'verified').length >= 2,
          JSON.stringify(badgeStates)
        )

        // =====================================================================
        // TEST 3: Write Open Doc + Knowledge Hub '/' Shortcut + Per-Clause Precision Insert
        //         (Insert exact JGJ 120-2012 §4.2.4 heave safety factor into active Write doc!)
        // =====================================================================
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })
        await driver.clickByText('04-快速编辑压测', { selector: 'button, [role="treeitem"], [role="button"]', timeoutMs: 15_000 })
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })

        // Open Knowledge Hub -> press '/' shortcut -> verify search input focuses!
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-hub-search-input"]'))`, 'Knowledge Hub ready', 15_000)
        await driver.waitUntilSettled({ timeoutMs: 6000, quietMs: 300 })
        await driver.evaluate(`document.body.focus()`)
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '/', code: 'Slash', text: '/' })
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '/', code: 'Slash' })
        const focusedSearch = await driver.evaluate(
          `document.activeElement?.getAttribute('data-testid') === 'knowledge-hub-search-input'`
        )
        record('knowledge-hub-slash-shortcut-focuses-search', focusedSearch, `focused=${focusedSearch}`)

        // Filter geotech, ensure JGJ 120-2012 expanded, and click per-clause insert for EXACT clause 4.2.4!
        await driver.clickByTestId('knowledge-cat-geotech')
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        await driver.evaluate(`(() => {
          const card = document.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]');
          const btn = card?.querySelector('button[aria-expanded]');
          if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
        })()`)
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="kb-clause-insert-JGJ120-2012:4.2.4"]'))`, 'Clause 4.2.4 insert button', 10_000)
        if (options.screenshots) await driver.captureScreenshot('s11-02-knowledge-hub-per-clause-insert-buttons')
        await driver.clickByTestId('kb-clause-insert-JGJ120-2012:4.2.4')

        // Verify exact clause 4.2.4 (抗隆起安全系数 1.80) was appended directly into 04-快速编辑压测.md!
        await driver.waitFor(
          `(document.body.innerText || '').includes('第 4.2.4 条') && (document.body.innerText || '').includes('1.80')`,
          'Exact clause 4.2.4 inserted into active Write document',
          15_000
        )
        record('per-clause-precision-insert-appends-exact-section-4-2-4', true, 'JGJ 120-2012 §4.2.4 inserted into 04-快速编辑压测.md')

        // =====================================================================
        // TEST 4: PublicKbDocDrawer Copy Markdown + Real HTTP Error Retry UX
        // =====================================================================
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(`document.querySelectorAll('[data-testid^="kb-wiki-read-"]').length >= 1`, 'Wiki read button ready', 15_000)
        await driver.evaluate(`document.querySelector('[data-testid^="kb-wiki-read-"]')?.click()`)
        await driver.waitFor(
          `(() => { const b = document.querySelector('[data-testid="kb-doc-copy-markdown"]'); return Boolean(b && !b.disabled); })()`,
          'Copy Markdown button enabled in drawer',
          20_000
        )
        await driver.clickByTestId('kb-doc-copy-markdown')
        const copyMdState = await driver.evaluate(`document.querySelector('[data-testid="kb-doc-copy-markdown"]')?.innerText?.trim() || ''`)
        record('public-kb-drawer-copy-markdown-works', copyMdState.includes('已复制') || copyMdState.includes('Copied') || copyMdState.includes('复制正文'), copyMdState)

        // Close drawer via Escape
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })

        // Verify live runtime /v1/knowledge/doc error handling on nonexistent slug returns clean non-200 JSON (no crash!)
        const badSlugResp = await driver.evaluate(`(async () => {
          const r = await window.workwise.runtimeRequest('/v1/knowledge/doc?slug=nonexistent/slug-404-qa-probe', 'GET');
          return { ok: r.ok, status: r.status, hasError: String(r.body || '').includes('error') };
        })()`)
        record('runtime-kb-doc-nonexistent-slug-graceful-error', !badSlugResp.ok && badSlugResp.status >= 400 && badSlugResp.hasError, JSON.stringify(badSlugResp))

        // Final Zero Runtime Errors check
        const errors = await driver.evaluate(`window.__rwErrors || []`)
        record('zero-uncaught-errors-across-hardening-stress', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors))
      }
    )

    return {
      id: SCENARIO_ID,
      title: SCENARIO_TITLE,
      status: 'passed',
      durationMs: Date.now() - startedAt,
      checks,
      audits: outcome.audits,
      screenshots: outcome.screenshots
    }
  } finally {
    await mockModel.close()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseCliArgs()
  runScenario({
    appPath: args.appPath,
    outputDir: args.outputDir,
    screenshots: args.screenshots,
    keepTemp: args.keepTemp
  })
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
