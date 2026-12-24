import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '11-v072-hardening-stress-and-offline'
export const SCENARIO_TITLE = 'v0.7.2 架构加固与 A1-A3 旗舰打磨实测：中文工程量程 ~ 零误删线、全文防哈希碰撞、行内红波浪规范胶囊、写作助手一键修正上下文路由、应用内互链返回栈与逐条文精准插入'

async function startHardeningMockServer() {
  let seq = 0
  const capturedWriteFixRequests = []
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
      } else if (/请按现行有效工程规范修订上一条回答中的不合规引用/.test(promptText)) {
        capturedWriteFixRequests.push({
          seq,
          hasWriteContext: promptText.includes('[写作上下文]'),
          mentionsActiveDoc: promptText.includes('04-快速编辑压测.md'),
          preview: promptText.slice(0, 320)
        })
        reply = '已按现行国家标准《工程测量标准》（GB 50026-2020）与《建筑基坑支护技术规程》（JGJ 120-2012）完成本方案引用修正。'
      } else if (/写作助手引用修正测试/.test(promptText)) {
        reply = '本方案初稿暂引用《工程测量规范》（GB 50026-2007）与 JGJ 120-99 作为复测依据，请进一步核验。'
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
    capturedWriteFixRequests,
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
          '04-快速编辑压测.md': [
            '# 深基坑支护方案草稿',
            '',
            '1. 控制网测量暂按《工程测量规范》（GB 50026—2007）执行。',
            '2. 基坑支护设计参照 JGJ 120-99 及上海地标 DG/TJ 08-2001-2016。',
            '3. 岩土勘察依据 GB 50021-2001(2009)，另附待核验编号 GB 99999-2099。',
            ''
          ].join('\n')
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
        // TEST 3 (A1): Write Editor Inline Superseded Red-Wavy Pills + Full Standard
        //         Regex (JGJ 120-99, GB 50026—2007, DG/TJ 08-2001-2016, GB 50021-2001(2009))
        //         + Clicking inline superseded pill opens 规范体检 & syncs GB 99999-2099!
        // =====================================================================
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })
        await driver.clickByText('04-快速编辑压测', { selector: 'button, [role="treeitem"], [role="button"]', timeoutMs: 15_000 })
        await driver.waitFor(
          `document.querySelectorAll('.cm-citation-pill-superseded').length >= 2`,
          'Inline superseded red-wavy pills rendered immediately in Write editor',
          12_000
        )
        const inlinePills = await driver.evaluate(`(() => {
          const all = [...document.querySelectorAll('.cm-citation-pill')].map((el) => ({
            code: el.getAttribute('data-citation-standard') || '',
            status: el.getAttribute('data-citation-status') || '',
            replacement: el.getAttribute('data-citation-replacement') || '',
            superseded: el.classList.contains('cm-citation-pill-superseded'),
            text: (el.textContent || '').trim()
          }));
          return {
            codes: all.map((p) => p.code),
            hasIntactJgj12099: all.some((p) => p.code === 'JGJ 120-99' && p.superseded && p.replacement === 'JGJ 120-2012'),
            hasIntactGb5002607: all.some((p) => p.code === 'GB 50026-2007' && p.superseded && p.replacement === 'GB 50026-2020'),
            hasIntactDgTj: all.some((p) => p.code === 'DG/TJ 08-2001-2016'),
            hasIntactGb50021Rev: all.some((p) => p.code === 'GB 50021-2001(2009)')
          };
        })()`)
        record(
          'write-inline-pills-intact-and-superseded-red-wavy',
          inlinePills.hasIntactJgj12099 && inlinePills.hasIntactGb5002607 && inlinePills.hasIntactDgTj && inlinePills.hasIntactGb50021Rev,
          JSON.stringify(inlinePills)
        )

        // Click inline red-wavy JGJ 120-99 pill -> opens floating Quick-Fix Popover right beside the pill!
        await driver.evaluate(`document.querySelector('.cm-citation-pill-superseded[data-citation-standard="JGJ 120-99"]')?.click()`)
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="write-inline-quickfix-popover"]')) && Boolean(document.querySelector('[data-testid="write-inline-quickfix-replace-btn"]'))`,
          'Clicking inline superseded pill opened floating Quick-Fix Popover',
          10_000
        )
        if (options.screenshots) await driver.captureScreenshot('s11-03a-write-inline-quickfix-popover')

        // Click 1-step in-place replace inside Quick-Fix Popover -> upgrades JGJ 120-99 -> JGJ 120-2012 immediately!
        await driver.clickByTestId('write-inline-quickfix-replace-btn')
        await driver.waitFor(
          `!document.querySelector('[data-testid="write-inline-quickfix-popover"]') && !document.querySelector('.cm-citation-pill-superseded[data-citation-standard="JGJ 120-99"]') && Boolean(document.querySelector('.cm-citation-pill[data-citation-standard="JGJ 120-2012"]'))`,
          'Inline Quick-Fix replaced JGJ 120-99 with JGJ 120-2012 in place',
          10_000
        )
        record('write-inline-quickfix-replaces-superseded-in-place', true, 'Upgraded JGJ 120-99 -> JGJ 120-2012 via 1-click inline popover')

        // Click GB 50026-2007 pill -> click "全文体检" inside Quick-Fix Popover -> opens audit drawer & syncs GB 99999-2099!
        await driver.evaluate(`document.querySelector('.cm-citation-pill-superseded[data-citation-standard="GB 50026-2007"]')?.click()`)
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="write-inline-quickfix-open-audit-btn"]'))`, 'Quick-Fix open-audit CTA ready', 8_000)
        await driver.clickByTestId('write-inline-quickfix-open-audit-btn')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="write-citation-audit-panel"]')) && Boolean(document.querySelector('.cm-citation-pill-unverified[data-citation-standard="GB 99999-2099"]'))`,
          'Quick-Fix Full Audit CTA opened 规范体检 and synced unverified GB 99999-2099 pill',
          15_000
        )
        record('write-inline-pill-click-opens-audit-and-syncs-unverified', true, 'Opened write-citation-audit-panel & highlighted GB 99999-2099 inline')
        if (options.screenshots) await driver.captureScreenshot('s11-03-write-inline-superseded-wavy-pills')

        // =====================================================================
        // TEST 4 (A2): Write Assistant 1-Click Citation Fix Routes Through sendWritePrompt
        //         (preserving [写作上下文] and active doc 04-快速编辑压测.md!)
        //         AND verify WriteDocumentToolsPanel stays >=260px when both open!
        // =====================================================================
        const assistantOpen = await driver.evaluate(`Boolean(document.querySelector('.write-assistant-panel'))`)
        if (!assistantOpen) {
          await driver.evaluate(`(() => {
            const btn = [...document.querySelectorAll('button')].find((b) =>
              /切换 AI 面板|Toggle AI panel|写作助手|AI 助手|Write assistant/i.test(
                [b.getAttribute('aria-label') || '', b.getAttribute('title') || '', b.textContent || ''].join(' ')
              )
            );
            btn?.click();
          })()`)
          await driver.waitFor(`Boolean(document.querySelector('.write-assistant-panel'))`, 'Write assistant panel opened', 10_000)
        }
        const drawerWidthWithAssistant = await driver.evaluate(`(() => {
          const drawer = document.querySelector('.write-tools-drawer');
          return drawer ? Math.round(drawer.getBoundingClientRect().width) : 0;
        })()`)
        record(
          'write-tools-drawer-never-collapses-when-assistant-open',
          drawerWidthWithAssistant >= 260,
          `drawerWidth=${drawerWidthWithAssistant}px`
        )
        // Close the floating 规范体检 drawer so Write Assistant is completely unobstructed
        await driver.evaluate(`document.querySelector('.write-tools-drawer button[aria-label*="关闭"], .write-tools-drawer button[aria-label*="Close"]')?.click()`)
        await driver.waitUntilSettled({ timeoutMs: 4000, quietMs: 200 })
        await driver.evaluate(`(() => {
          const ta = document.querySelector('.write-assistant-panel textarea');
          if (!ta) throw new Error('Write assistant textarea not found');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '写作助手引用修正测试：请检查本方案引用规范');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
        })()`)
        await driver.waitFor(
          `(() => { const b = document.querySelector('.write-assistant-panel button[aria-label*="发送"], .write-assistant-panel button[aria-label*="Send"]'); return Boolean(b && !b.disabled); })()`,
          'Write assistant send enabled',
          8_000
        )
        await driver.evaluate(`document.querySelector('.write-assistant-panel button[aria-label*="发送"], .write-assistant-panel button[aria-label*="Send"]')?.click()`)
        await driver.waitFor(
          `Boolean(document.querySelector('.write-assistant-panel [data-testid="citation-fix-all-btn"]'))`,
          'Write assistant warning badge with 1-click Fix button rendered',
          25_000
        )
        await driver.evaluate(`document.querySelector('.write-assistant-panel [data-testid="citation-fix-all-btn"]')?.click()`)
        await driver.waitFor(
          `document.querySelectorAll('.write-assistant-panel [data-testid="citation-verify-badge"][data-status="verified"]').length >= 1`,
          'Write assistant 1-click fix upgraded reply to verified green',
          25_000
        )
        const writeFixReq = mockModel.capturedWriteFixRequests[mockModel.capturedWriteFixRequests.length - 1]
        record(
          'write-assistant-citation-fix-preserves-write-context',
          Boolean(writeFixReq && writeFixReq.hasWriteContext && writeFixReq.mentionsActiveDoc),
          JSON.stringify(writeFixReq ?? null)
        )

        // =====================================================================
        // TEST 5: Knowledge Hub '/' Shortcut + Per-Clause Precision Insert
        // =====================================================================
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

        await driver.clickByTestId('knowledge-cat-geotech')
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        await driver.evaluate(`(() => {
          const card = document.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]');
          const btn = card?.querySelector('button[aria-expanded]');
          if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
        })()`)
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="kb-clause-insert-JGJ120-2012:4.2.4"]'))`, 'Clause 4.2.4 insert button', 10_000)
        await driver.clickByTestId('kb-clause-insert-JGJ120-2012:4.2.4')

        await driver.waitFor(
          `(document.body.innerText || '').includes('第 4.2.4 条') && (document.body.innerText || '').includes('1.80')`,
          'Exact clause 4.2.4 inserted into active Write document',
          15_000
        )
        record('per-clause-precision-insert-appends-exact-section-4-2-4', true, 'JGJ 120-2012 §4.2.4 inserted into 04-快速编辑压测.md')

        // =====================================================================
        // TEST 6 (A3): PublicKbDocDrawer Copy Markdown + In-App kb.railwise.cn
        //         Link Interception + Back/Forward History Stack + 404 Error Guard
        // =====================================================================
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-hub-search-input"]'))`, 'Knowledge Hub returned', 15_000)
        await driver.evaluate(`(() => {
          const input = document.querySelector('[data-testid="knowledge-hub-search-input"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, '保护区监测方案设计');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const form = input?.closest('form');
          const submitBtn = form?.querySelector('button[type="submit"]');
          if (submitBtn) submitBtn.click();
        })()`)
        await driver.waitFor(`document.querySelectorAll('[data-testid^="kb-wiki-read-"]').length >= 1`, 'Wiki search results loaded', 20_000)
        await driver.waitUntilSettled({ timeoutMs: 6000, quietMs: 300 })

        // Find a live Wiki doc that has an internal https://kb.railwise.cn/... cross-link
        const candidateReadIds = await driver.evaluate(`
          [...document.querySelectorAll('[data-testid^="kb-wiki-read-"]')].slice(0, 6).map((el) => el.getAttribute('data-testid'))
        `)
        let inAppNavResult = null
        let copyMdState = ''
        for (const testId of candidateReadIds) {
          await driver.clickByTestId(testId)
          await driver.waitFor(
            `Boolean(document.querySelector('[data-testid="public-kb-doc-body"] article') || document.querySelector('[data-testid="public-kb-doc-error"]'))`,
            'Drawer content settled',
            20_000
          )
          await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 300 })

          if (!copyMdState) {
            const copyEnabled = await driver.evaluate(`(() => { const b = document.querySelector('[data-testid="kb-doc-copy-markdown"]'); return Boolean(b && !b.disabled); })()`)
            if (copyEnabled) {
              await driver.clickByTestId('kb-doc-copy-markdown')
              copyMdState = await driver.evaluate(`document.querySelector('[data-testid="kb-doc-copy-markdown"]')?.innerText?.trim() || ''`)
            }
          }

          const internalLinkHref = await driver.evaluate(`(() => {
            const curSlug = document.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent?.trim() || '';
            const links = [...document.querySelectorAll('[data-testid="public-kb-doc-body"] a[href]')];
            for (const a of links) {
              const href = a.getAttribute('href') || '';
              if (href.startsWith('https://kb.railwise.cn/') && !href.includes('/api/')) {
                const pathPart = href.slice('https://kb.railwise.cn/'.length).replace(/[?#].*$/, '').replace(/^\\/+|\\/+$/g, '');
                if (pathPart.includes('/') && pathPart !== curSlug) {
                  return { curSlug, href };
                }
              }
            }
            return null;
          })()`)

          if (internalLinkHref) {
            await driver.evaluate(`((href) => {
              const a = [...document.querySelectorAll('[data-testid="public-kb-doc-body"] a[href]')].find((el) => el.getAttribute('href') === href);
              a?.click();
            })(${JSON.stringify(internalLinkHref.href)})`)
            await driver.waitFor(
              `(() => {
                const slug = document.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent?.trim() || '';
                const depth = document.querySelector('[data-testid="kb-doc-history-depth"]')?.textContent?.trim() || '';
                return slug && slug !== ${JSON.stringify(internalLinkHref.curSlug)} && depth === '2/2';
              })()`,
              'Internal kb.railwise.cn link navigated in-app with 2/2 history stack',
              15_000
            )
            await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
            if (options.screenshots) await driver.captureScreenshot('s11-04-drawer-in-app-navigation-back-stack')

            const slugAfterJump = await driver.evaluate(`document.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent?.trim() || ''`)
            await driver.clickByTestId('kb-doc-back-btn')
            await driver.waitFor(
              `document.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent?.trim() === ${JSON.stringify(internalLinkHref.curSlug)}`,
              'Back button returned to original doc (1/2)',
              10_000
            )
            const depthAfterBack = await driver.evaluate(`document.querySelector('[data-testid="kb-doc-history-depth"]')?.textContent?.trim() || ''`)
            await driver.clickByTestId('kb-doc-forward-btn')
            await driver.waitFor(
              `document.querySelector('[data-testid="kb-doc-current-slug"]')?.textContent?.trim() === ${JSON.stringify(slugAfterJump)}`,
              'Forward button returned to linked doc (2/2)',
              10_000
            )
            inAppNavResult = {
              fromSlug: internalLinkHref.curSlug,
              toSlug: slugAfterJump,
              depthAfterBack
            }
            break
          }

          await driver.clickByTestId('public-kb-doc-drawer-close')
          await driver.waitUntilSettled({ timeoutMs: 4000, quietMs: 200 })
        }

        record('public-kb-drawer-copy-markdown-works', copyMdState.includes('已复制') || copyMdState.includes('Copied') || copyMdState.includes('复制正文'), copyMdState)
        record(
          'public-kb-drawer-in-app-link-navigation-and-back-forward-stack',
          Boolean(inAppNavResult && inAppNavResult.depthAfterBack === '1/2'),
          JSON.stringify(inAppNavResult)
        )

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
