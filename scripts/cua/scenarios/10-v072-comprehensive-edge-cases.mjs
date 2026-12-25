import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '10-v072-comprehensive-edge-cases'
export const SCENARIO_TITLE = 'v0.7.2 深度全覆盖测试：Survey AI 真工具调用、知识库全控件矩阵、写作多行/破折号/落盘、应用内阅读与 1100×760 窄屏零溢出'

async function startComprehensiveToolCallMockServer() {
  const trace = []
  let seq = 0

  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-v072-s10', object: 'model' }] }))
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
      const tools = Array.isArray(parsed.tools) ? parsed.tools : []
      const toolNames = tools.map((t) => t?.function?.name || t?.name).filter(Boolean)

      let lastUserIdx = -1
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === 'user') {
          lastUserIdx = i
          break
        }
      }
      const turnMessages = lastUserIdx >= 0 ? messages.slice(lastUserIdx) : messages
      const lastUser = lastUserIdx >= 0 ? messages[lastUserIdx] : null
      const userText = typeof lastUser?.content === 'string'
        ? lastUser.content
        : JSON.stringify(lastUser?.content ?? '')
      const turnToolMessages = turnMessages.filter((m) => m.role === 'tool')
      const calledInTurn = []
      for (const m of turnMessages) {
        if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
          for (const tc of m.tool_calls) {
            if (tc?.function?.name) calledInTurn.push(tc.function.name)
          }
        }
      }

      const isSurveyTurn = /Survey AI 规范核查测试/.test(userText)
      const isPublicKbBadgeTurn = /公开库应用内打开测试/.test(userText)

      trace.push({
        seq,
        isSurveyTurn,
        isPublicKbBadgeTurn,
        hasKbSearch: toolNames.includes('kb_search'),
        hasKbReadPublicDoc: toolNames.includes('kb_read_public_doc'),
        hasKbVerifyCitations: toolNames.includes('kb_verify_citations'),
        hasKbListOfflineStandards: toolNames.includes('kb_list_offline_standards'),
        hasSurveyReadContext: toolNames.includes('survey_read_context'),
        turnToolCount: turnToolMessages.length,
        calledInTurn: [...calledInTurn],
        toolOutputPreview: turnToolMessages.map((m) => String(m.content ?? '').slice(0, 220))
      })

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const writeFrame = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`) }

      const emitToolCalls = (calls) => {
        writeFrame({
          id: `chatcmpl-s10-tc-${seq}`,
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              content: null,
              tool_calls: calls.map((c, idx) => ({
                index: idx,
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.args) }
              }))
            },
            finish_reason: null
          }]
        })
        writeFrame({
          id: `chatcmpl-s10-tc-${seq}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 160, completion_tokens: 40, total_tokens: 200 }
        })
        res.write('data: [DONE]\n\n')
        res.end()
      }

      const emitText = (text) => {
        writeFrame({
          id: `chatcmpl-s10-txt-${seq}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }]
        })
        writeFrame({
          id: `chatcmpl-s10-txt-${seq}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 200, completion_tokens: 90, total_tokens: 290 }
        })
        res.write('data: [DONE]\n\n')
        res.end()
      }

      if (isSurveyTurn) {
        if (turnToolMessages.length === 0 && toolNames.includes('kb_search')) {
          emitToolCalls([
            {
              id: `call_survey_kb_search_${seq}`,
              name: 'kb_search',
              args: { query: 'DB33/T 1139 监测断面间距 基准点', limit: 3, domain: 'engineering' }
            },
            {
              id: `call_survey_kb_verify_${seq}`,
              name: 'kb_verify_citations',
              args: { text: 'DB33/T 1139-2017 第 5.2.2 条 与 JGJ 120-2012 第 4.2.4 条', checkPublicKb: false }
            }
          ])
          return
        }
        emitText(
          [
            '### Survey AI 规范与限值核查结论（真工具实测）',
            '',
            '1. 依据《浙江省城市轨道交通结构安全保护监测技术规程》（DB33/T 1139-2017）第 5.2.2 条，区间自动化监测断面间距宜为 5~10 m（穿越核心区加密至 3~5 m）。',
            '2. 依据《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.4 条，一级基坑抗隆起安全系数 Kb 不应小于 1.80。'
          ].join('\n')
        )
        return
      }

      if (isPublicKbBadgeTurn) {
        emitText(
          [
            '### 强制性工程建设规范引用说明',
            '',
            '本监测项目强制底线执行《工程测量通用规范》（GB 55018-2021）及《城市轨道交通工程项目规范》（GB 55033-2022），并与《工程测量标准》（GB 50026-2020）配套使用。'
          ].join('\n')
        )
        return
      }

      emitText('已按现行《工程测量标准》（GB 50026-2020）处理。')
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
    trace,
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

  const complexDoc = [
    '# 杭州地铁保护区大型深基坑综合监测方案',
    '',
    '## 一、编制依据与复核',
    '',
    '1. 平面控制测量暂按《工程测量规范》（GB 50026—2007）执行（含长破折号变体）。',
    '2. 基坑支护与降水参照 `JGJ 120-99` 及《浙江省城市轨道交通结构安全保护监测技术规程》（DB33/T 1139-2017）。',
    '3. 待核对疑似编造条目：GB 99999-2099。',
    '4. 强制底线参照《工程测量通用规范》（GB 55018-2021）。',
    '',
    '## 二、复测与检核要求',
    '',
    '5. 施工期复测原草稿再次误写 GB 50026-2007，需要同步批量升级。',
    '6. 坑底抗隆起安全系数按 JGJ 120-99 换算后须满足现行标准要求。'
  ].join('\n')

  const mockModel = await startComprehensiveToolCallMockServer()
  try {
    const outcome = await withCuaDriver(
      {
        appPath: options.appPath,
        outputDir: options.screenshots ? options.outputDir : undefined,
        keepTemp: options.keepTemp,
        locale: 'zh',
        theme: 'light',
        seedFiles: {
          '00-空白草稿.md': '',
          '01-日常巡查记录.md': '# 2026-12-24 现场巡查记录\n\n今日天气晴，基坑周边地表无明显裂缝，降水井运行正常，无异常沉降报警。\n',
          '03-大型综合监测方案.md': complexDoc
        },
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-s10',
            baseUrl: mockModel.baseUrl,
            providers: [{
              id: 'mock-s10',
              name: 'Mock S10 Comprehensive',
              endpointFormat: 'chat_completions',
              baseUrl: mockModel.baseUrl,
              apiKey: 'sk-mock-s10',
              models: ['mock-v072-s10']
            }]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-s10',
              endpointFormat: 'chat_completions',
              model: 'mock-v072-s10',
              apiKey: 'sk-mock-s10'
            }
          }
        }
      },
      async (driver) => {
        // Install zero-runtime-error monitor inside renderer
        await driver.evaluate(`(() => {
          window.__rwErrors = [];
          window.addEventListener('error', (e) => window.__rwErrors.push('error: ' + (e.message || String(e.error))));
          window.addEventListener('unhandledrejection', (e) => window.__rwErrors.push('rejection: ' + String(e.reason)));
        })()`)

        // Wait for local agent runtime readiness
        await driver.waitFor(
          `(async () => { try { const r = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET'); return Boolean(r && r.ok); } catch { return false; } })()`,
          'Local agent runtime /v1/knowledge/standards ready',
          25_000
        )

        const hasReleaseDismiss = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
        if (hasReleaseDismiss) {
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
        }

        // =====================================================================
        // PART A: Knowledge Hub Exhaustive Interaction Matrix
        //   - Insert into Write when NO Write file is open yet (graceful fallback)
        //   - All 4 tabs + All 5 category filters + onlyReviewed toggle + quick chip + clear
        //   - PublicKbDocDrawer Escape-key & overlay close
        //   - "提问" prefilling Chat composer
        // =====================================================================
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(
          `document.querySelectorAll('[data-testid^="kb-standard-card-"]').length >= 23 && document.querySelectorAll('[data-testid^="kb-wiki-card-"]').length >= 1`,
          'Knowledge Hub loaded all standards & public Wiki',
          20_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })

        // A1: Click Insert on JGJ 120-2012 BEFORE opening any Write file -> graceful fallback to Write without error
        await driver.clickByTestId('kb-standard-insert-JGJ 120-2012')
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
        const noDocInsertCheck = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          return {
            switchedToWrite: text.includes('默认写作空间') || text.includes('新建文件') || text.includes('写作'),
            errors: (window.__rwErrors || []).length
          };
        })()`)
        record(
          'knowledge-insert-without-open-write-doc-graceful',
          noDocInsertCheck.switchedToWrite && noDocInsertCheck.errors === 0,
          JSON.stringify(noDocInsertCheck)
        )

        // Return to Knowledge Hub
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-hub-view"]'))`, 'Back to Knowledge Hub', 15_000)
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })

        // A2: Exercise all 4 tabs (standards / wiki / superseded / all) & verify 12 superseded replacements
        await driver.clickByTestId('knowledge-tab-superseded')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-superseded-section"]'))`, 'Superseded tab section', 10_000)
        const supersededStats = await driver.evaluate(`(() => {
          const sec = document.querySelector('[data-testid="knowledge-superseded-section"]');
          const cards = sec ? sec.querySelectorAll('article').length : 0;
          const text = sec?.innerText || '';
          return { cards, hasGb50026: text.includes('GB 50026-2007') && text.includes('GB 50026-2020'), hasJgj120: text.includes('JGJ 120-99') };
        })()`)
        record(
          'knowledge-superseded-tab-lists-12-replacements',
          supersededStats.cards >= 12 && supersededStats.hasGb50026 && supersededStats.hasJgj120,
          JSON.stringify(supersededStats)
        )
        if (options.screenshots) await driver.captureScreenshot('s10-01-knowledge-superseded-tab')

        // A3: Standards tab -> test Regional Codes ("地方规程") category showing all 4 regional codes
        await driver.clickByTestId('knowledge-tab-standards')
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        await driver.clickByTestId('knowledge-cat-local')
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        const localCheck = await driver.evaluate(`(() => {
          const cards = [...document.querySelectorAll('[data-testid^="kb-standard-card-"]')].map((c) => c.getAttribute('data-testid'));
          return {
            count: cards.length,
            hasZjPit: cards.includes('kb-standard-card-DB33/T 1096-2014'),
            hasZjRail: cards.includes('kb-standard-card-DB33/T 1139-2017'),
            hasSh: cards.includes('kb-standard-card-DG/TJ 08-2001-2016'),
            hasBj: cards.includes('kb-standard-card-DB11/T 489-2016')
          };
        })()`)
        record(
          'knowledge-local-category-lists-zj-sh-bj-codes',
          localCheck.hasZjPit && localCheck.hasZjRail && localCheck.hasSh && localCheck.hasBj,
          JSON.stringify(localCheck)
        )

        // A4: Switch to Wiki tab -> toggle "官网仅看已复核" -> verify ZERO "待复核" badges appear!
        await driver.clickByTestId('knowledge-tab-wiki')
        await driver.waitUntilSettled({ timeoutMs: 6000, quietMs: 300 })
        await driver.evaluate(`(() => {
          const cb = document.querySelector('[data-testid="knowledge-hub-view"] input[type="checkbox"]');
          if (cb && !cb.checked) cb.click();
        })()`)
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 500 })
        const onlyReviewedAudit = await driver.evaluate(`(() => {
          const cards = [...document.querySelectorAll('[data-testid^="kb-wiki-card-"]')];
          const unreviewed = cards.filter((c) => (c.innerText || '').includes('待复核')).length;
          return { totalCards: cards.length, unreviewed };
        })()`)
        record(
          'knowledge-only-reviewed-filter-hides-unreviewed-wiki',
          onlyReviewedAudit.totalCards >= 1 && onlyReviewedAudit.unreviewed === 0,
          JSON.stringify(onlyReviewedAudit)
        )
        // Uncheck onlyReviewed for subsequent steps
        await driver.evaluate(`(() => {
          const cb = document.querySelector('[data-testid="knowledge-hub-view"] input[type="checkbox"]');
          if (cb && cb.checked) cb.click();
        })()`)
        await driver.clickByTestId('knowledge-tab-all')
        await driver.waitUntilSettled({ timeoutMs: 6000, quietMs: 300 })

        // A5: Click quick-topic chip "基坑抗隆起" -> verify search runs -> then clear search
        await driver.clickByText('基坑抗隆起', { selector: 'button', exact: true })
        await driver.waitFor(
          `(document.querySelector('[data-testid="knowledge-hub-search-input"]')?.value || '') === '基坑抗隆起'`,
          'Quick topic chip populated search input',
          8_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })
        await driver.evaluate(`(() => {
          const clearBtn = document.querySelector('[data-testid="knowledge-hub-view"] button[aria-label="清空检索词"]');
          clearBtn?.click();
        })()`)
        await driver.waitFor(
          `(document.querySelector('[data-testid="knowledge-hub-search-input"]')?.value || '') === ''`,
          'Clear search button cleared input',
          6_000
        )
        record('knowledge-quick-topic-and-clear-search', true, '基坑抗隆起 -> cleared cleanly')

        // A6: Open PublicKbDocDrawer -> test Escape-key close!
        await driver.evaluate(`(() => {
          document.querySelector('[data-testid^="kb-wiki-read-"]')?.click();
        })()`)
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="public-kb-doc-drawer"]'))`, 'Drawer opened', 12_000)
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await driver.waitFor(`!document.querySelector('[data-testid="public-kb-doc-drawer"]')`, 'Drawer closed on Escape key', 6_000)
        record('public-kb-doc-drawer-closes-on-escape-key', true, 'Escape dismissed in-app reader cleanly')

        // A7: Click "提问" on DB33/T 1139-2017 -> opens docked right-side KnowledgeAssistantSidebar in-place,
        //     executes a real isolated Q&A turn auto-saved in Knowledge history, and NEVER pollutes main Chat!
        await driver.clickByTestId('knowledge-cat-local')
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        await driver.clickByTestId('kb-standard-ask-DB33/T 1139-2017')
        await driver.waitFor(
          `(() => {
            const sidebar = document.querySelector('[data-testid="knowledge-assistant-sidebar"]');
            const banner = document.querySelector('[data-testid="kb-qa-context-banner"]');
            const ta = document.querySelector('[data-testid="kb-qa-input"]');
            return Boolean(sidebar && banner && (banner.textContent || '').includes('DB33/T 1139-2017') && ta && (ta.value || '').includes('DB33/T 1139-2017'));
          })()`,
          'Docked KnowledgeAssistantSidebar opened in-place with DB33/T 1139-2017 context & draft',
          12_000
        )
        await driver.clickByTestId('kb-qa-send-btn')
        try {
          await driver.waitFor(
            `(() => {
              const sidebar = document.querySelector('[data-testid="knowledge-assistant-sidebar"]');
              const promoteBtn = document.querySelector('[data-testid="kb-qa-promote-btn"]');
              return Boolean(sidebar && promoteBtn && (sidebar.innerText || '').includes('GB 50026-2020'));
            })()`,
            'Isolated Knowledge Q&A turn completed and auto-saved with Save-to-Chat button',
            25_000
          )
        } catch (err) {
          const diag = await driver.evaluate(`(async () => {
            const sidebar = document.querySelector('[data-testid="knowledge-assistant-sidebar"]');
            const btn = document.querySelector('[data-testid="kb-qa-send-btn"]');
            const regRaw = localStorage.getItem('railwise.knowledge.threads.v1');
            let threadDetail = null;
            try {
              const reg = JSON.parse(regRaw || '{}');
              if (reg.activeThreadId) {
                const r = await window.workwise.runtimeRequest('/v1/threads/' + encodeURIComponent(reg.activeThreadId), 'GET');
                threadDetail = r.ok ? JSON.parse(r.body) : { status: r.status, body: r.body };
              }
            } catch (e) { threadDetail = { err: String(e) }; }
            return {
              sidebarText: sidebar?.innerText || '',
              hasPromoteBtn: Boolean(document.querySelector('[data-testid="kb-qa-promote-btn"]')),
              sendDisabled: btn ? btn.disabled : null,
              reg: regRaw,
              threadItems: (threadDetail?.items || []).map((i) => ({ type: i.type, status: i.status, text: (i.text || '').slice(0, 80) })),
              threadStatus: threadDetail?.status,
              latestSeq: threadDetail?.latestSeq,
              rwErrors: window.__rwErrors || []
            };
          })()`)
          throw new Error(`${err.message} | DIAG=${JSON.stringify(diag)} | TRACE=${JSON.stringify(mockModel.trace)}`)
        }
        if (options.screenshots) await driver.captureScreenshot('s10-01b-knowledge-docked-qa-sidebar-live-reply')
        record('knowledge-ask-opens-docked-isolated-qa-sidebar-and-auto-saves', true, 'DB33/T 1139-2017 answered & auto-saved in docked sidebar without leaving Knowledge Hub')

        // Switch to main Chat -> verify isolated KB Q&A did NOT pollute main Chat thread list!
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })
        const mainChatUnpolluted = await driver.evaluate(`(() => {
          const sidebarText = document.querySelector('.ds-sidebar-shell')?.innerText || '';
          return { hasKbPrefixInMainSidebar: sidebarText.includes('知识库 · ') };
        })()`)
        record('knowledge-isolated-qa-does-not-pollute-main-chat-list', !mainChatUnpolluted.hasKbPrefixInMainSidebar, JSON.stringify(mainChatUnpolluted))

        // =====================================================================
        // PART B: Chat CitationVerifyBadge clicking "查看知识库" opens PublicKbDocDrawer IN-APP!
        // =====================================================================
        await driver.evaluate(`(() => {
          const ta = document.querySelector('textarea');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '公开库应用内打开测试：请列出 GB 55018-2021 强制规范说明');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
        })()`)
        await driver.waitFor(
          `(() => { const b = document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]'); return Boolean(b && !b.disabled); })()`,
          'Send button enabled',
          8_000
        )
        await driver.evaluate(`document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]')?.click()`)
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-verify-badge"]'))`,
          'Chat CitationVerifyBadge mounted for GB 55018-2021',
          25_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        // Expand green badge and click "查看知识库"
        await driver.evaluate(`(() => {
          const toggle = document.querySelector('[data-testid="citation-verify-toggle"]');
          if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
        })()`)
        await driver.waitFor(`Boolean(document.querySelector('[data-testid^="citation-open-kb-"]'))`, 'Chat badge View in KB button', 10_000)
        await driver.evaluate(`document.querySelector('[data-testid^="citation-open-kb-"]')?.click()`)
        await driver.waitFor(
          `(() => {
            const body = document.querySelector('[data-testid="public-kb-doc-body"]');
            return Boolean(body && (body.innerText || '').trim().length > 60 && !(body.innerText || '').includes('正在从 kb.railwise.cn 加载'));
          })()`,
          'Chat CitationVerifyBadge opened PublicKbDocDrawer in-app with live KB Markdown',
          20_000
        )
        record('chat-citation-badge-opens-in-app-kb-drawer', true, 'Opened live kb.railwise.cn doc in-app from Chat badge')
        // Close drawer by clicking overlay backdrop
        await driver.evaluate(`(() => {
          const overlay = document.querySelector('[data-testid="public-kb-doc-drawer-overlay"]');
          overlay?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        })()`)
        await driver.waitFor(`!document.querySelector('[data-testid="public-kb-doc-drawer"]')`, 'Drawer closed on backdrop click', 6_000)
        record('public-kb-doc-drawer-closes-on-backdrop-click', true, 'Backdrop click dismissed drawer cleanly')

        // =====================================================================
        // PART C: Survey AI (`内业`) Real Tool-Calling Roundtrip (kb_search + kb_verify_citations)
        // =====================================================================
        await driver.clickByTestId('nav-mode-engineering')
        await driver.waitUntilSettled({ timeoutMs: 12_000, quietMs: 400 })
        // Create/open Metro Protection project
        await driver.waitFor(`(() => {
          const btns = [...document.querySelectorAll('button')].filter((el) => el.getClientRects().length > 0 && !el.disabled);
          const metroCard = btns.find((btn) => /轨道交通保护区|地保/.test((btn.textContent || '').trim()));
          if (metroCard) { metroCard.click(); return true; }
          const createBtn = document.querySelector('[data-testid="eng-new-task-btn"]:not([disabled])');
          if (createBtn) { createBtn.click(); return true; }
          return false;
        })()`, 'Metro protection project card', 20_000)
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="eng-ai-toggle"]'))`, 'Engineering project opened with Survey AI toggle', 20_000)
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        // Ensure Survey AI drawer is visibly open
        await driver.evaluate(`(() => {
          const toggle = document.querySelector('[data-testid="eng-ai-toggle"]');
          if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
        })()`)
        await driver.waitFor(
          `(() => {
            const drawer = document.querySelector('#engineering-ai-drawer');
            const ta = drawer?.querySelector('textarea');
            return Boolean(ta && ta.getClientRects().length > 0);
          })()`,
          'Survey AI composer textarea visible',
          15_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        await driver.evaluate(`(() => {
          const drawer = document.querySelector('#engineering-ai-drawer');
          const ta = drawer?.querySelector('textarea');
          if (!ta) throw new Error('Survey AI textarea not found');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, 'Survey AI 规范核查测试：请检索 DB33/T 1139-2017 第 5.2.2 条监测断面间距与 JGJ 120-2012 抗隆起要求');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
        })()`)
        await driver.waitFor(
          `(() => {
            const drawer = document.querySelector('#engineering-ai-drawer');
            const btn = drawer?.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]');
            return Boolean(btn && !btn.disabled);
          })()`,
          'Survey AI Send button enabled',
          10_000
        )
        await driver.evaluate(`(() => {
          const drawer = document.querySelector('#engineering-ai-drawer');
          drawer?.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]')?.click();
        })()`)
        await driver.waitFor(
          `(() => {
            const drawer = document.querySelector('#engineering-ai-drawer');
            return Boolean(drawer && (drawer.innerText || '').includes('Survey AI 规范与限值核查结论'));
          })()`,
          'Survey AI real tool-calling reply rendered',
          35_000
        )
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })
        const surveyTraces = mockModel.trace.filter((t) => t.isSurveyTurn)
        record(
          'survey-ai-advertises-and-executes-kb-search-and-verify',
          surveyTraces.length >= 2 &&
            Boolean(surveyTraces[0]?.hasKbSearch && surveyTraces[0]?.hasKbReadPublicDoc && surveyTraces[0]?.hasKbVerifyCitations) &&
            surveyTraces.some((t) => t.calledInTurn.includes('kb_search') && t.calledInTurn.includes('kb_verify_citations')),
          `surveyRounds=${surveyTraces.length}, firstTools=${JSON.stringify({ kbSearch: surveyTraces[0]?.hasKbSearch, kbVerify: surveyTraces[0]?.hasKbVerifyCitations, surveyRead: surveyTraces[0]?.hasSurveyReadContext })}`
        )
        if (options.screenshots) await driver.captureScreenshot('s10-02-survey-ai-real-kb-toolcall')

        // =====================================================================
        // PART D: Write Citation Audit Exhaustive Edge Cases & Disk Save Persistence
        //   - Empty doc + Prose-only doc
        //   - Complex doc with em-dash GB 50026—2007 + multi-line duplicates + backtick JGJ 120-99
        //   - Line jump click + Single replace + Bulk replace + Save to disk verification!
        // =====================================================================
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled({ timeoutMs: 12_000, quietMs: 400 })

        // D1: Empty document
        await driver.clickByText('00-空白草稿', { selector: 'button, [role="treeitem"], [role="button"]', timeoutMs: 15_000 })
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
        await driver.clickByTestId('write-tool-citations')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="write-citation-audit-panel"]'))`, 'Audit panel on empty doc', 10_000)
        const emptyAuditText = await driver.evaluate(`document.querySelector('[data-testid="write-citation-audit-panel"]')?.innerText || ''`)
        record('write-citation-audit-handles-empty-doc-cleanly', emptyAuditText.includes('未检测到规范编号'), emptyAuditText.slice(0, 120))

        // D2: Prose-only document (zero citations, no false alarms)
        await driver.clickByText('01-日常巡查记录', { selector: 'button, [role="treeitem"], [role="button"]', timeoutMs: 15_000 })
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
        await driver.clickByTestId('write-tool-citations')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="write-citation-audit-panel"]'))`, 'Audit panel on prose doc', 10_000)
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })
        const proseAuditText = await driver.evaluate(`document.querySelector('[data-testid="write-citation-audit-panel"]')?.innerText || ''`)
        record('write-citation-audit-zero-false-positives-on-prose', proseAuditText.includes('未检测到规范编号'), proseAuditText.slice(0, 120))

        // D3: Complex stress doc with em-dash GB 50026—2007, multi-line duplicates (L5 & L12), backtick JGJ 120-99
        await driver.clickByText('03-大型综合监测方案', { selector: 'button, [role="treeitem"], [role="button"]', timeoutMs: 15_000 })
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
        await driver.clickByTestId('write-tool-citations')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="write-citation-replace-all-btn"]'))`,
          'Audit panel detected superseded codes in complex doc',
          15_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })
        const complexBefore = await driver.evaluate(`(() => {
          const text = document.querySelector('[data-testid="write-citation-audit-panel"]')?.innerText || '';
          return {
            hasLine5: /第\\s*5\\s*行/.test(text),
            hasLine12: /第\\s*12\\s*行/.test(text),
            hasLine6: /第\\s*6\\s*行/.test(text),
            hasLine13: /第\\s*13\\s*行/.test(text),
            hasGb50026: text.includes('GB 50026-2007'),
            hasJgj120: text.includes('JGJ 120-99')
          };
        })()`)
        record(
          'write-audit-emdash-and-multiline-line-numbers',
          complexBefore.hasLine5 && complexBefore.hasLine12 && complexBefore.hasLine6 && complexBefore.hasLine13 && complexBefore.hasGb50026 && complexBefore.hasJgj120,
          JSON.stringify(complexBefore)
        )

        // Click line jump chip "第 5 行" -> verify zero error
        await driver.evaluate(`(() => {
          const panel = document.querySelector('[data-testid="write-citation-audit-panel"]');
          const btn = [...(panel?.querySelectorAll('button') || [])].find((b) => /第\\s*5\\s*行/.test(b.textContent || ''));
          btn?.click();
        })()`)
        await driver.waitUntilSettled({ timeoutMs: 4000, quietMs: 250 })

        // Single-item replace ONLY GB 50026-2007 (both em-dash line 5 & normal line 12), leaving JGJ 120-99 intact!
        await driver.evaluate(`(() => {
          const panel = document.querySelector('[data-testid="write-citation-audit-panel"]');
          const btn = [...(panel?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('替换为 GB 50026-2020'));
          if (!btn) throw new Error('Single replace GB 50026-2020 button not found');
          btn.click();
        })()`)
        await driver.waitFor(
          `(() => {
            const listText = document.querySelector('[data-testid="write-citation-audit-panel"] ul')?.innerText || '';
            const statusText = document.querySelector('[data-testid="write-citation-audit-panel"] [role="status"]')?.innerText || '';
            return !listText.includes('GB 50026-2007') && listText.includes('GB 50026-2020') && listText.includes('JGJ 120-99') && statusText.includes('2 处');
          })()`,
          'Single replace upgraded both GB 50026-2007 occurrences while preserving JGJ 120-99',
          15_000
        )
        record('write-single-replace-upgrades-emdash-and-duplicates-selectively', true, 'Both L5 em-dash & L12 upgraded; JGJ 120-99 still pending')

        // Now bulk-replace remaining JGJ 120-99 -> JGJ 120-2012
        await driver.clickByTestId('write-citation-replace-all-btn')
        await driver.waitFor(
          `!document.querySelector('[data-testid="write-citation-replace-all-btn"]') && (document.querySelector('[data-testid="write-citation-audit-panel"]')?.innerText || '').includes('JGJ 120-2012')`,
          'Remaining JGJ 120-99 upgraded to JGJ 120-2012',
          15_000
        )

        // Click Save button and verify ACTUAL FILE ON DISK contains upgraded standards!
        await driver.clickByTestId('write-save-btn')
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        const diskContent = await readFile(join(driver.workspace, '03-大型综合监测方案.md'), 'utf8')
        record(
          'write-replaced-citations-persist-cleanly-to-disk',
          diskContent.includes('《工程测量标准》（GB 50026-2020）') &&
            diskContent.includes('JGJ 120-2012') &&
            !diskContent.includes('50026-2007') &&
            !diskContent.includes('50026—2007') &&
            !diskContent.includes('JGJ 120-99'),
          `diskBytes=${diskContent.length}`
        )

        // =====================================================================
        // PART E: Narrow Window (1100x760) Zero-Horizontal-Overflow Audit
        //         across Write Citation Audit, Knowledge Hub, and PublicKbDocDrawer
        // =====================================================================
        await driver.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1100,
          height: 760,
          deviceScaleFactor: 2,
          mobile: false
        })
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })

        const narrowWriteOverflow = await driver.evaluate(`(() => {
          const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          const panel = document.querySelector('[data-testid="write-citation-audit-panel"]');
          const panelOverflow = panel ? panel.scrollWidth - panel.clientWidth : 0;
          return { docOverflow, panelOverflow };
        })()`)
        record(
          'narrow-1100-write-citation-audit-zero-overflow',
          narrowWriteOverflow.docOverflow <= 2 && narrowWriteOverflow.panelOverflow <= 2,
          JSON.stringify(narrowWriteOverflow)
        )
        if (options.screenshots) await driver.captureScreenshot('s10-03-narrow-1100-write-citation-audit')

        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="knowledge-hub-view"]'))`, 'Narrow Knowledge Hub', 15_000)
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        const narrowHubOverflow = await driver.evaluate(`(() => {
          const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          const hub = document.querySelector('[data-testid="knowledge-hub-view"]');
          const hubOverflow = hub ? hub.scrollWidth - hub.clientWidth : 0;
          return { docOverflow, hubOverflow };
        })()`)
        record(
          'narrow-1100-knowledge-hub-zero-overflow',
          narrowHubOverflow.docOverflow <= 2 && narrowHubOverflow.hubOverflow <= 2,
          JSON.stringify(narrowHubOverflow)
        )
        if (options.screenshots) await driver.captureScreenshot('s10-04-narrow-1100-knowledge-hub')

        await driver.evaluate(`document.querySelector('[data-testid^="kb-wiki-read-"]')?.click()`)
        await driver.waitFor(
          `(() => { const b = document.querySelector('[data-testid="public-kb-doc-body"]'); return Boolean(b && (b.innerText || '').trim().length > 60); })()`,
          'Narrow PublicKbDocDrawer rendered',
          15_000
        )
        await driver.waitUntilSettled({ timeoutMs: 6000, quietMs: 300 })
        const narrowDrawerOverflow = await driver.evaluate(`(() => {
          const drawer = document.querySelector('[data-testid="public-kb-doc-drawer"]');
          const rect = drawer?.getBoundingClientRect();
          return { fitsIn1100: Boolean(rect && rect.left >= 0 && rect.right <= 1102), width: Math.round(rect?.width || 0) };
        })()`)
        record(
          'narrow-1100-public-kb-drawer-fits-cleanly',
          narrowDrawerOverflow.fitsIn1100,
          JSON.stringify(narrowDrawerOverflow)
        )
        if (options.screenshots) await driver.captureScreenshot('s10-05-narrow-1100-public-kb-drawer')

        // Final Zero Uncaught Errors Assertion across the ENTIRE scenario!
        const runtimeErrors = await driver.evaluate(`window.__rwErrors || []`)
        record(
          'zero-uncaught-js-errors-or-unhandled-rejections',
          Array.isArray(runtimeErrors) && runtimeErrors.length === 0,
          JSON.stringify(runtimeErrors)
        )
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
