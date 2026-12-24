import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '09-v072-real-toolcall-and-knowledge-hub'
export const SCENARIO_TITLE = 'v0.7.2 全链路真工具调用（kb_search/kb_read_public_doc/kb_verify_citations）、睿典知识库与写作全文规范体检闭环'

/**
 * Real OpenAI Chat Completions streaming mock that emits genuine `tool_calls`
 * and verifies that `kun` actually executes `kb_search`, `kb_read_public_doc`,
 * and `kb_verify_citations` against live `kb.railwise.cn` & offline catalog,
 * returning real `role: "tool"` outputs across Chat, 1-Click Fix, and Plan mode.
 */
async function startRealToolCallingMockServer() {
  const trace = []
  let requestSeq = 0

  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-toolcall-v072', object: 'model' }] }))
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
      requestSeq += 1
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { /* ignore */ }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : []
      const tools = Array.isArray(parsed.tools) ? parsed.tools : []
      const toolNames = tools.map((t) => t?.function?.name || t?.name).filter(Boolean)

      // Slice messages belonging to the CURRENT user turn (after the latest user message)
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
      const turnToolNamesCalled = []
      for (const m of turnMessages) {
        if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
          for (const tc of m.tool_calls) {
            if (tc?.function?.name) turnToolNamesCalled.push(tc.function.name)
          }
        }
      }

      const systemPromptText = messages
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')))
        .join('\n')

      const isPlanTurn = /Plan Mode|规划模式|\/plan|请按规划模式/i.test(userText) || /plan mode|create_plan/i.test(systemPromptText)
      const isFixTurn = /请按现行有效工程规范修订上一条回答|revise the previous answer to fix the flagged standard/i.test(userText)
      const isKbInitialTurn = /真工具调用闭环测试/.test(userText)

      const recordEntry = {
        seq: requestSeq,
        advertisedToolCount: toolNames.length,
        hasKbSearch: toolNames.includes('kb_search'),
        hasKbReadPublicDoc: toolNames.includes('kb_read_public_doc'),
        hasKbVerifyCitations: toolNames.includes('kb_verify_citations'),
        hasKbListOfflineStandards: toolNames.includes('kb_list_offline_standards'),
        systemPromptMentionsKb: systemPromptText.includes('kb_search') && systemPromptText.includes('kb_verify_citations'),
        isPlanTurn,
        isFixTurn,
        isKbInitialTurn,
        turnToolMessagesCount: turnToolMessages.length,
        turnToolNamesCalled: [...turnToolNamesCalled],
        toolOutputs: turnToolMessages.map((m) => ({
          tool_call_id: m.tool_call_id,
          preview: String(m.content ?? '').slice(0, 320)
        })),
        userPreview: userText.slice(0, 180)
      }
      trace.push(recordEntry)

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const writeFrame = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`) }

      const emitToolCalls = (calls) => {
        writeFrame({
          id: `chatcmpl-tc-${requestSeq}`,
          object: 'chat.completion.chunk',
          choices: [
            {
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
            }
          ]
        })
        writeFrame({
          id: `chatcmpl-tc-${requestSeq}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 180, completion_tokens: 65, total_tokens: 245 }
        })
        res.write('data: [DONE]\n\n')
        res.end()
      }

      const emitText = (text) => {
        writeFrame({
          id: `chatcmpl-txt-${requestSeq}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }]
        })
        writeFrame({
          id: `chatcmpl-txt-${requestSeq}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 240, completion_tokens: 120, total_tokens: 360 }
        })
        res.write('data: [DONE]\n\n')
        res.end()
      }

      // 1) Initial Chat Turn: 2-stage REAL tool-calling loop:
      //    Stage A -> parallel kb_search + kb_verify_citations
      //    Stage B -> kb_read_public_doc using real live slug returned by kb_search!
      //    Stage C -> synthesize answer referencing live KB doc + intentional GB 50026-2007 to test 1-click Fix
      if (isKbInitialTurn) {
        if (turnToolMessages.length === 0) {
          emitToolCalls([
            {
              id: `call_kb_search_${requestSeq}`,
              name: 'kb_search',
              args: { query: '轨道交通保护区 基坑 监测', limit: 4, domain: 'engineering' }
            },
            {
              id: `call_kb_verify_${requestSeq}`,
              name: 'kb_verify_citations',
              args: { text: 'GB 50026-2007 与 DB33/T 1139-2017', checkPublicKb: false }
            }
          ])
          return
        }
        if (!turnToolNamesCalled.includes('kb_read_public_doc')) {
          // Extract real slug from live kb_search tool output
          let liveSlug = ''
          for (const tm of turnToolMessages) {
            const raw = String(tm.content ?? '')
            try {
              const obj = JSON.parse(raw)
              const firstHit = obj?.publicKb?.results?.[0]
              if (firstHit?.slug) {
                liveSlug = firstHit.slug
                break
              }
            } catch {
              const slugMatch = raw.match(/"slug"\s*:\s*"([^"]+)"/)
              if (slugMatch?.[1]) {
                liveSlug = slugMatch[1]
                break
              }
            }
          }
          if (liveSlug) {
            emitToolCalls([
              {
                id: `call_kb_read_${requestSeq}`,
                name: 'kb_read_public_doc',
                args: { slug: liveSlug }
              }
            ])
            return
          }
        }
        // Final synthesis citing real kb.railwise.cn doc + deliberate GB 50026-2007 to trigger 1-click Fix
        let docTitle = '轨道交通保护区监测要点'
        let docUrl = 'https://kb.railwise.cn'
        for (const tm of turnToolMessages) {
          const raw = String(tm.content ?? '')
          try {
            const obj = JSON.parse(raw)
            if (obj?.url && String(obj.url).includes('kb.railwise.cn')) {
              docUrl = obj.url
              if (obj.slug) docTitle = obj.slug
            } else if (obj?.publicKb?.results?.[0]) {
              docTitle = obj.publicKb.results[0].title || docTitle
              docUrl = obj.publicKb.results[0].url || docUrl
            }
          } catch { /* ignore */ }
        }
        emitText(
          [
            '### 轨道交通保护区深基坑监测技术要点（真工具实测汇总）',
            '',
            `已通过 \`kb_search\` 与 \`kb_read_public_doc\` 实时读取官方知识库文档《${docTitle}》（${docUrl}）。`,
            '',
            '1. 地方保护区控制值参照《浙江省城市轨道交通结构安全保护监测技术规程》（DB33/T 1139-2017）第 6.1.2 条。',
            '2. 基坑支护与抗隆起稳定性参照《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.5 条。',
            '3. （待一键修正示例）旧版草稿曾引用《工程测量规范》（GB 50026-2007），请核验修订。'
          ].join('\n')
        )
        return
      }

      // 2) One-Click Citation Fix Turn: verify tool call -> output fully compliant text
      if (isFixTurn) {
        if (turnToolMessages.length === 0 && toolNames.includes('kb_verify_citations')) {
          emitToolCalls([
            {
              id: `call_kb_verify_fix_${requestSeq}`,
              name: 'kb_verify_citations',
              args: { text: '《工程测量标准》（GB 50026-2020）与《建筑基坑支护技术规程》（JGJ 120-2012）', checkPublicKb: false }
            }
          ])
          return
        }
        emitText(
          [
            '### 已按现行有效规范修订后的合规正文',
            '',
            '1. 平面与高程控制测量严格执行现行《工程测量标准》（GB 50026-2020）第 3.3.1 条与第 4.2.1 条。',
            '2. 软土基坑支护与坑底抗隆起验算执行《建筑基坑支护技术规程》（JGJ 120-2012）第 4.2.5 条。',
            '3. 保护区监测分级预警执行《浙江省城市轨道交通结构安全保护监测技术规程》（DB33/T 1139-2017）第 6.1.2 条。'
          ].join('\n')
        )
        return
      }

      // 3) Plan Mode Turn: prove kb_search works inside read-only Plan mode!
      if (isPlanTurn) {
        if (turnToolMessages.length === 0 && toolNames.includes('kb_search')) {
          emitToolCalls([
            {
              id: `call_plan_kb_search_${requestSeq}`,
              name: 'kb_search',
              args: { query: '上海软土基坑 0.14%H', limit: 3, domain: 'engineering' }
            }
          ])
          return
        }
        emitText(
          [
            '### Plan 模式规划草案（已实时调用 kb_search）',
            '',
            '- 步骤 1：按《上海市基坑工程技术标准》（DG/TJ 08-2001-2016）第 15.2.3 条核定围护墙最大侧移 ≤ 0.14%H。',
            '- 步骤 2：结合《建筑基坑工程监测技术标准》（GB 50497-2019）第 8.0.4 条设置双控报警阈值。'
          ].join('\n')
        )
        return
      }

      emitText('已收到请求，执行《工程测量标准》（GB 50026-2020）。')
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

  const seededDoc = [
    '# 杭州地铁保护区深基坑监测实施方案',
    '',
    '## 1. 编制依据',
    '',
    '1. 控制网测量暂按《工程测量规范》（GB 50026-2007）执行。',
    '2. 基坑支护设计参考 JGJ 120-99 及现行 DB33/T 1139-2017。',
    '3. 待核对疑似编造条目：GB 99999-2099。',
    '',
    '## 2. 监测控制值',
    '',
    '既有运营区间累计沉降控制值 ±10mm，变化速率 1.0~2.0mm/d。'
  ].join('\n')

  const mockModel = await startRealToolCallingMockServer()
  try {
    const outcome = await withCuaDriver(
      {
        appPath: options.appPath,
        outputDir: options.screenshots ? options.outputDir : undefined,
        keepTemp: options.keepTemp,
        locale: 'zh',
        theme: 'light',
        seedFiles: {
          '02-基坑与地保方案.md': seededDoc
        },
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-v072-tc',
            baseUrl: mockModel.baseUrl,
            providers: [
              {
                id: 'mock-v072-tc',
                name: 'Mock Real ToolCall v0.7.2',
                endpointFormat: 'chat_completions',
                baseUrl: mockModel.baseUrl,
                apiKey: 'sk-mock-v072-tc',
                models: ['mock-toolcall-v072']
              }
            ]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-v072-tc',
              endpointFormat: 'chat_completions',
              model: 'mock-toolcall-v072',
              apiKey: 'sk-mock-v072-tc'
            }
          }
        }
      },
      async (driver) => {
        // Wait for local agent runtime HTTP API to be fully ready
        await driver.waitFor(
          `(async () => {
            try {
              const r = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET');
              return Boolean(r && r.ok);
            } catch { return false; }
          })()`,
          'Local agent runtime /v1/knowledge/standards ready',
          25_000
        )

        // Dismiss release highlights if present
        const hasReleaseDismiss = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
        if (hasReleaseDismiss) {
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
        }

        // =====================================================================
        // PART A: Real Agent Tool-Calling Roundtrip (kb_search + kb_verify_citations -> kb_read_public_doc)
        //         + 1-Click "一键按现行规范修正" in Chat
        // =====================================================================
        await driver.evaluate(`(() => {
          const ta = document.querySelector('textarea');
          if (!ta) throw new Error('Chat composer textarea not found');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '真工具调用闭环测试：请检索轨道交通保护区深基坑监测要点并核验标准');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
        })()`)
        await driver.waitFor(
          `(() => {
            const btn = document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]');
            return Boolean(btn && !btn.disabled);
          })()`,
          'Chat Send button enabled',
          8_000
        )
        await driver.evaluate(`(() => {
          const btn = document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]');
          btn?.click();
        })()`)

        // Wait for warning CitationVerifyBadge with 1-click fix button to appear on Turn 1 reply
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-fix-all-btn"]'))`,
          'Turn 1 red citation warning with 1-click fix button',
          40_000
        )
        await driver.waitUntilSettled({ timeoutMs: 12_000, quietMs: 500 })

        const initialTurnTraces = mockModel.trace.filter((t) => t.isKbInitialTurn)
        const calledKbSearch = initialTurnTraces.some((t) => t.turnToolNamesCalled.includes('kb_search'))
        const calledKbVerify = initialTurnTraces.some((t) => t.turnToolNamesCalled.includes('kb_verify_citations'))
        const calledKbRead = initialTurnTraces.some((t) => t.turnToolNamesCalled.includes('kb_read_public_doc'))
        const allToolOutputsNonEmpty = initialTurnTraces.some((t) =>
          t.toolOutputs.some((o) => o.preview.includes('kb.railwise.cn') || o.preview.includes('GB 50026-2020'))
        )
        record(
          'chat-advertises-all-4-kb-tools-and-system-prompt',
          Boolean(
            initialTurnTraces[0]?.hasKbSearch &&
            initialTurnTraces[0]?.hasKbReadPublicDoc &&
            initialTurnTraces[0]?.hasKbVerifyCitations &&
            initialTurnTraces[0]?.hasKbListOfflineStandards &&
            initialTurnTraces[0]?.systemPromptMentionsKb
          ),
          JSON.stringify(initialTurnTraces[0] ?? {})
        )
        record(
          'chat-executes-real-kb-search-verify-and-read-public-doc-roundtrip',
          calledKbSearch && calledKbVerify && calledKbRead && allToolOutputsNonEmpty,
          `rounds=${initialTurnTraces.length}, kb_search=${calledKbSearch}, kb_verify=${calledKbVerify}, kb_read=${calledKbRead}`
        )
        if (options.screenshots) await driver.captureScreenshot('v072-01-chat-real-toolcall-warning-with-fix-btn')

        // Click 1-click "一键按现行规范修正" button!
        await driver.clickByTestId('citation-fix-all-btn')
        await driver.waitFor(
          `document.querySelectorAll('[data-testid="citation-verify-badge"][data-status="verified"]').length >= 1`,
          'Rewritten reply with green verified CitationVerifyBadge',
          35_000
        )
        await driver.waitUntilSettled({ timeoutMs: 12_000, quietMs: 500 })

        const fixTraces = mockModel.trace.filter((t) => t.isFixTurn)
        record(
          'chat-one-click-citation-fix-rewrites-to-verified-green',
          fixTraces.length >= 1 && fixTraces.some((t) => t.userPreview.includes('GB 50026-2007') && t.userPreview.includes('GB 50026-2020')),
          `fixRounds=${fixTraces.length}`
        )
        const chatFixAx = await driver.auditAccessibility('v072-chat-one-click-fix')
        record(
          'chat-one-click-fix-zero-unnamed-ax',
          chatFixAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${chatFixAx.interactiveAxCount}, unnamed=${chatFixAx.unnamedInteractiveAxCount}`
        )
        if (options.screenshots) await driver.captureScreenshot('v072-02-chat-after-one-click-citation-fix-green')

        // =====================================================================
        // PART B: Plan Mode Real Tool-Calling Verification (kb_search in Plan mode)
        // =====================================================================
        // Verify Plan mode exposes kb_* tools via real runtime API /plan turn
        const planCheck = await driver.evaluate(`(async () => {
          const ta = document.querySelector('textarea');
          if (!ta) return { ok: false, reason: 'no textarea' };
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '/plan');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          return { ok: true };
        })()`)
        assert.ok(planCheck.ok)
        // Wait for slash command menu and click plan item if shown, else send directly
        const hasPlanCmd = await driver.evaluate(`(() => {
          const item = [...document.querySelectorAll('button, [role="option"], [role="menuitem"]')].find((el) =>
            /规划模式|Plan/i.test(el.textContent || '')
          );
          if (item) { item.click(); return true; }
          return false;
        })()`)
        await driver.waitUntilSettled({ timeoutMs: 3000, quietMs: 250 })
        await driver.evaluate(`(() => {
          const ta = document.querySelector('textarea');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '请按规划模式调研上海软土基坑 0.14%H 控制要求');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
        })()`)
        await driver.waitFor(
          `(() => {
            const btn = document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]');
            return Boolean(btn && !btn.disabled);
          })()`,
          'Plan mode Send button enabled',
          8_000
        )
        await driver.evaluate(`(() => {
          const btn = document.querySelector('button[aria-label*="发送"], button[aria-label*="Send"]');
          btn?.click();
        })()`)
        await driver.waitFor(
          `document.body.innerText.includes('Plan 模式规划草案') && document.body.innerText.includes('DG/TJ 08-2001-2016')`,
          'Plan mode turn completed with Plan 模式规划草案 & DG/TJ 08-2001-2016',
          35_000
        )
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })
        const planTraces = mockModel.trace.filter((t) => t.isPlanTurn)
        record(
          'plan-mode-advertises-and-calls-kb-search',
          planTraces.length >= 2 &&
            Boolean(planTraces[0]?.hasKbSearch && planTraces[0]?.hasKbReadPublicDoc && planTraces[0]?.hasKbVerifyCitations) &&
            planTraces.some((t) => t.turnToolNamesCalled.includes('kb_search')),
          `slashTriggered=${hasPlanCmd}, planRounds=${planTraces.length}`
        )

        // =====================================================================
        // PART C: Write Workspace -> Open Seeded Doc -> Full-Doc Citation Audit
        //         + Line Jumps + One-Click Replace-All Superseded Standards
        // =====================================================================
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })
        await driver.clickByText('02-基坑与地保方案', {
          selector: 'button, [role="treeitem"], [role="button"]',
          timeoutMs: 15_000
        })
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })

        // Open Full-Doc Citation Audit tool tab
        await driver.clickByTestId('write-tool-citations')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="write-citation-audit-panel"]')) && Boolean(document.querySelector('[data-testid="write-citation-replace-all-btn"]'))`,
          'Write full-doc citation audit panel with replace-all button',
          20_000
        )
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })

        const beforeAudit = await driver.evaluate(`(() => {
          const panel = document.querySelector('[data-testid="write-citation-audit-panel"]');
          const text = panel?.innerText || '';
          return {
            hasSuperseded50026: text.includes('GB 50026-2007'),
            hasSupersededJgj120: text.includes('JGJ 120-99'),
            hasUnverified99999: text.includes('GB 99999-2099'),
            hasActiveDb33: text.includes('DB33/T 1139-2017'),
            hasLineNumberChip: /第\\s*5\\s*行/.test(text) || /L5/.test(text)
          };
        })()`)
        record(
          'write-full-doc-audit-detects-superseded-fabricated-active-and-lines',
          beforeAudit.hasSuperseded50026 &&
            beforeAudit.hasSupersededJgj120 &&
            beforeAudit.hasUnverified99999 &&
            beforeAudit.hasActiveDb33 &&
            beforeAudit.hasLineNumberChip,
          JSON.stringify(beforeAudit)
        )
        const writeAuditAx = await driver.auditAccessibility('v072-write-citation-audit-before')
        record(
          'write-citation-audit-zero-unnamed-ax',
          writeAuditAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${writeAuditAx.interactiveAxCount}, unnamed=${writeAuditAx.unnamedInteractiveAxCount}`
        )
        if (options.screenshots) await driver.captureScreenshot('v072-03-write-full-doc-citation-audit-before')

        // Execute 1-click replace-all superseded standards!
        await driver.clickByTestId('write-citation-replace-all-btn')
        await driver.waitFor(
          `!document.querySelector('[data-testid="write-citation-replace-all-btn"]') && (document.querySelector('[data-testid="write-citation-audit-panel"]')?.innerText || '').includes('GB 50026-2020')`,
          'Write doc upgraded all superseded codes and re-audited',
          20_000
        )
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 400 })

        const afterAudit = await driver.evaluate(`(() => {
          const body = document.body.innerText || '';
          const panelText = document.querySelector('[data-testid="write-citation-audit-panel"]')?.innerText || '';
          return {
            upgradedTitleAndCode: body.includes('工程测量标准') && body.includes('GB 50026-2020'),
            upgradedJgj120: body.includes('JGJ 120-2012'),
            noSupersededLeftInPanel: !panelText.includes('GB 50026-2007') && !panelText.includes('JGJ 120-99')
          };
        })()`)
        record(
          'write-replace-all-upgrades-paired-title-and-codes-in-place',
          afterAudit.upgradedTitleAndCode && afterAudit.upgradedJgj120 && afterAudit.noSupersededLeftInPanel,
          JSON.stringify(afterAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('v072-04-write-full-doc-citation-audit-after-replace')

        // =====================================================================
        // PART D: First-Class `知识库 · 睿典` Workbench + In-App Markdown Reader
        //         + Insert into Active Write Document
        // =====================================================================
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="knowledge-hub-view"]')) && document.querySelectorAll('[data-testid^="kb-standard-card-"]').length >= 20`,
          'Knowledge Hub loaded 23 offline standards',
          20_000
        )
        await driver.waitFor(
          `document.querySelectorAll('[data-testid^="kb-wiki-card-"]').length >= 1`,
          'Knowledge Hub loaded featured public Wiki docs from kb.railwise.cn',
          20_000
        )
        await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 450 })

        const hubStats = await driver.evaluate(`(() => {
          const stdCount = document.querySelectorAll('[data-testid^="kb-standard-card-"]').length;
          const wikiCount = document.querySelectorAll('[data-testid^="kb-wiki-card-"]').length;
          const text = document.querySelector('[data-testid="knowledge-hub-view"]')?.innerText || '';
          return {
            stdCount,
            wikiCount,
            hasGeotechTitle: text.includes('工程知识库'),
            hasDb33: text.includes('DB33/T 1139-2017')
          };
        })()`)
        record(
          'knowledge-hub-loads-23-standards-and-live-public-wiki',
          hubStats.stdCount >= 23 && hubStats.wikiCount >= 1 && hubStats.hasGeotechTitle && hubStats.hasDb33,
          JSON.stringify(hubStats)
        )
        const hubAx = await driver.auditAccessibility('v072-knowledge-hub-light-zh')
        record(
          'knowledge-hub-zero-unnamed-ax',
          hubAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${hubAx.interactiveAxCount}, unnamed=${hubAx.unnamedInteractiveAxCount}`
        )
        if (options.screenshots) await driver.captureScreenshot('v072-05-knowledge-hub-light-zh')

        // Filter category "岩土与基坑" & ensure JGJ 120-2012 is expanded to verify structured tolerance chips
        await driver.clickByTestId('knowledge-cat-geotech')
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        await driver.evaluate(`(() => {
          const card = document.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]');
          const btn = card?.querySelector('button[aria-expanded]');
          if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
          card?.scrollIntoView({ block: 'center' });
        })()`)
        await driver.waitUntilSettled({ timeoutMs: 5000, quietMs: 250 })
        const geotechExpanded = await driver.evaluate(`(() => {
          const card = document.querySelector('[data-testid="kb-standard-card-JGJ 120-2012"]');
          const text = card?.innerText || '';
          return {
            filteredCount: document.querySelectorAll('[data-testid^="kb-standard-card-"]').length,
            hasHeaveTolerance: text.includes('抗隆起') && text.includes('1.80')
          };
        })()`)
        record(
          'knowledge-hub-geotech-filter-and-quantitative-tolerances',
          geotechExpanded.filteredCount >= 5 && geotechExpanded.filteredCount < 15 && geotechExpanded.hasHeaveTolerance,
          JSON.stringify(geotechExpanded)
        )
        if (options.screenshots) await driver.captureScreenshot('v072-05b-knowledge-hub-geotech-tolerances')

        // Open first live public Wiki card in the In-App Markdown Reader Drawer!
        await driver.evaluate(`(() => {
          const btn = document.querySelector('[data-testid^="kb-wiki-read-"]');
          if (!btn) throw new Error('No kb-wiki-read button found');
          btn.click();
        })()`)
        await driver.waitFor(
          `(() => {
            const body = document.querySelector('[data-testid="public-kb-doc-body"]');
            return Boolean(body && (body.innerText || '').trim().length > 80 && !(body.innerText || '').includes('正在从 kb.railwise.cn 加载'));
          })()`,
          'In-app PublicKbDocDrawer rendered live Markdown from kb.railwise.cn',
          20_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })

        const drawerAudit = await driver.evaluate(`(() => {
          const drawer = document.querySelector('[data-testid="public-kb-doc-drawer"]');
          const bodyText = document.querySelector('[data-testid="public-kb-doc-body"]')?.innerText || '';
          return {
            open: Boolean(drawer),
            bodyChars: bodyText.length,
            noRawFrontmatter: !bodyText.trim().startsWith('---'),
            hasInsertBtn: Boolean(document.querySelector('[data-testid="kb-doc-insert-write"]')),
            hasAskBtn: Boolean(document.querySelector('[data-testid="kb-doc-ask-chat"]'))
          };
        })()`)
        record(
          'in-app-markdown-reader-renders-live-kb-doc-cleanly',
          drawerAudit.open && drawerAudit.bodyChars > 80 && drawerAudit.noRawFrontmatter && drawerAudit.hasInsertBtn && drawerAudit.hasAskBtn,
          JSON.stringify(drawerAudit)
        )
        const drawerAx = await driver.auditAccessibility('v072-public-kb-doc-drawer')
        record(
          'in-app-markdown-reader-zero-unnamed-ax',
          drawerAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${drawerAx.interactiveAxCount}, unnamed=${drawerAx.unnamedInteractiveAxCount}`
        )
        if (options.screenshots) await driver.captureScreenshot('v072-06-in-app-markdown-reader-drawer')

        // Click "插入当前写作文档" -> appends clean KB reference blockquote directly into active Write doc & opens Write
        await driver.clickByTestId('kb-doc-insert-write')
        await driver.waitFor(
          `(document.body.innerText || '').includes('参考资料') && (document.body.innerText || '').includes('02-基坑与地保方案')`,
          'Inserted KB reference visible inside active Write document',
          15_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 350 })
        const writeInserted = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          return {
            hasRefBlock: text.includes('参考资料'),
            hasDocTitle: text.includes('02-基坑与地保方案')
          };
        })()`)
        record(
          'in-app-reader-inserts-reference-into-active-write-doc',
          writeInserted.hasRefBlock && writeInserted.hasDocTitle,
          JSON.stringify(writeInserted)
        )

        // Return to Knowledge Hub to verify superseded search banner & Dark + EN rendering
        await driver.clickByTestId('nav-knowledge')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="knowledge-hub-search-input"]'))`,
          'Returned to Knowledge Hub search input',
          15_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })

        // Search superseded code GB 50026-2007 in Knowledge Hub -> verify red superseded banner
        await driver.evaluate(`(() => {
          const input = document.querySelector('[data-testid="knowledge-hub-search-input"]');
          if (!input) throw new Error('knowledge-hub-search-input not found');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, 'GB 50026-2007');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`)
        await driver.clickByTestId('knowledge-hub-search-submit')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="knowledge-superseded-search-alert"]'))`,
          'Superseded search warning banner for GB 50026-2007',
          15_000
        )
        const supBannerText = await driver.evaluate(
          `document.querySelector('[data-testid="knowledge-superseded-search-alert"]')?.innerText || ''`
        )
        record(
          'knowledge-hub-search-flags-superseded-gb50026-2007',
          supBannerText.includes('GB 50026-2007') && supBannerText.includes('GB 50026-2020'),
          supBannerText.slice(0, 140)
        )

        // Switch theme to Dark & locale to EN via the real Settings UI, then return to Knowledge Hub!
        await driver.clickByTestId('nav-settings')
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 250 })
        await driver.selectComboboxOption('settings-select-theme', 'dark')
        await driver.selectComboboxOption('settings-select-locale', 'en')
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 300 })
        await driver.clickByTestId('settings-back')
        await driver.waitFor(
          `document.documentElement.dataset.theme === 'dark' && (document.querySelector('[data-testid="knowledge-hub-view"]')?.innerText || '').includes('Engineering Knowledge Base')`,
          'Knowledge Hub switched to Dark + EN',
          15_000
        )
        await driver.waitUntilSettled({ timeoutMs: 8000, quietMs: 400 })
        const darkEnAudit = await driver.evaluate(`(() => {
          const navLabel = document.querySelector('[data-testid="nav-knowledge"]')?.innerText?.trim() || '';
          const hubTitle = document.querySelector('[data-testid="knowledge-hub-view"] h1')?.innerText?.trim() || '';
          return { navLabel, hubTitle, isDark: document.documentElement.dataset.theme === 'dark' };
        })()`)
        record(
          'knowledge-hub-dark-en-rendering-and-i18n',
          darkEnAudit.isDark && darkEnAudit.navLabel === 'Knowledge' && darkEnAudit.hubTitle.includes('Engineering Knowledge Base'),
          JSON.stringify(darkEnAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('v072-07-knowledge-hub-dark-en')
      }
    )

    return {
      id: SCENARIO_ID,
      title: SCENARIO_TITLE,
      status: 'passed',
      durationMs: Date.now() - startedAt,
      checks,
      toolCallTrace: mockModel.trace,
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
    .then((result) => {
      console.log(JSON.stringify(result, null, 2))
    })
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
