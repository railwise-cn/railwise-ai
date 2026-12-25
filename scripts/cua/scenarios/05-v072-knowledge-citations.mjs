import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '05-v072-knowledge-citations'
export const SCENARIO_TITLE = 'v0.7.3 官方知识库、24 部岩土规范、只读 MCP 连接器与引用自动标红实测'

async function startMockOpenAiServer() {
  const calls = []
  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-v072-model', object: 'model' }] }))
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
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { /* ignore */ }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : []
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')
      const promptText = typeof lastUser?.content === 'string'
        ? lastUser.content
        : JSON.stringify(lastUser?.content ?? '')
      const isCleanStandardsPrompt = /仅列出现行有效/.test(promptText)
      calls.push({ url: req.url, isCleanStandardsPrompt, promptSample: promptText.slice(0, 140) })

      const fullReply = isCleanStandardsPrompt
        ? [
            '### 现行有效基坑与地保监测依据',
            '',
            '本项目基坑支护与保护区监测依据《建筑基坑支护技术规程》（JGJ 120-2012）第 4.1.1 条及《浙江省城市轨道交通结构安全保护监测技术规程》（DB33/T 1139-2017）执行。'
          ].join('\n')
        : [
            '### 规范引用核验测试段落',
            '',
            '本方案参考《建筑基坑支护技术规程》（JGJ 120-2012）、《岩土工程勘察规范》（GB 50021-2001(2009)）、旧版《工程测量规范》（GB 50026-2007），以及《城市地铁沉降人工智能通用规范》（GB 99999-2099）。'
          ].join('\n')

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const writeFrame = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`) }
      writeFrame({
        id: `chatcmpl-v072-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: fullReply }, finish_reason: null }]
      })
      writeFrame({
        id: `chatcmpl-v072-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 90, completion_tokens: 70, total_tokens: 160 }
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
    calls,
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

  const mockModel = await startMockOpenAiServer()
  try {
    const outcome = await withCuaDriver(
      {
        appPath: options.appPath,
        outputDir: options.screenshots ? options.outputDir : undefined,
        keepTemp: options.keepTemp,
        locale: 'zh',
        theme: 'light',
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-v072-key',
            baseUrl: mockModel.baseUrl,
            providers: [
              {
                id: 'mock-v072',
                name: 'Mock v072 OpenAI',
                endpointFormat: 'chat_completions',
                baseUrl: mockModel.baseUrl,
                apiKey: 'sk-mock-v072-key',
                models: ['mock-v072-model']
              }
            ]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-v072',
              endpointFormat: 'chat_completions',
              model: 'mock-v072-model',
              apiKey: 'sk-mock-v072-key'
            }
          }
        }
      },
      async (driver) => {
        // 1. Verify v0.7.2 Release Highlights modal when present
        const hasReleaseTrigger = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-open-modal"]'))`)
        if (hasReleaseTrigger) {
          await driver.clickByTestId('release-highlights-open-modal')
          await driver.waitUntilSettled()
          const releaseCheck = await driver.evaluate(`(() => {
            const modal = document.querySelector('[data-testid="release-highlights-modal"]');
            const text = modal?.innerText || '';
            return {
              open: Boolean(modal),
              hasVersion: text.includes('0.7.2') || text.includes('0.7.3'),
              hasKbHighlight: text.includes('知识库') || text.includes('703') || text.includes('23 部')
            };
          })()`)
          if (options.screenshots) await driver.captureScreenshot('05-release-highlights-v073')
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
          record('v073-release-highlights-modal', releaseCheck.open && releaseCheck.hasVersion && releaseCheck.hasKbHighlight, JSON.stringify(releaseCheck))
        }

        // 2. Verify runtime /v1/knowledge/standards (23+ active, 12+ superseded) & /v1/knowledge/search via renderer IPC
        const runtimeKnowledgeAudit = await driver.evaluate(`(async () => {
          const stdRes = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET');
          const stdBody = stdRes.ok ? JSON.parse(stdRes.body) : null;
          const codes = (stdBody?.standards || []).map((s) => s.code);
          const requiredNew = [
            'GB 50021-2001(2009)',
            'GB 55003-2021',
            'JGJ 120-2012',
            'GB 50330-2013',
            'JGJ 94-2008',
            'JGJ 311-2013',
            'DB33/T 1096-2014',
            'DB33/T 1139-2017',
            'DG/TJ 08-2001-2016',
            'DB11/T 489-2016'
          ];
          const missingCodes = requiredNew.filter((c) => !codes.includes(c));

          const searchRes = await window.workwise.runtimeRequest(
            '/v1/knowledge/search?q=' + encodeURIComponent('地保监测 基坑') + '&limit=5&domain=engineering',
            'GET'
          );
          const searchBody = searchRes.ok ? JSON.parse(searchRes.body) : null;
          const kbItems = searchBody?.publicKb?.results || [];
          const hasVibeNoise = kbItems.some((item) =>
            String(item.slug || '').startsWith('vibe-coding') || String(item.scope || '') === 'learning'
          );

          const verifyRes = await window.workwise.runtimeRequest(
            '/v1/knowledge/verify-citations',
            'POST',
            JSON.stringify({
              text: '依据 JGJ 120-2012、GB 50026-2007 与 GB 99999-2099 执行。',
              checkPublicKb: false
            })
          );
          const verifyBody = verifyRes.ok ? JSON.parse(verifyRes.body) : null;

          return {
            stdOk: stdRes.ok,
            totalStandards: stdBody?.totalStandards || 0,
            supersededCount: (stdBody?.supersededStandards || []).length,
            missingCodes,
            searchOk: searchRes.ok,
            kbSource: searchBody?.publicKb?.source || 'none',
            kbCount: kbItems.length,
            offlineMatches: searchBody?.offlineStandards?.totalMatches || 0,
            hasVibeNoise,
            verifyOk: verifyRes.ok,
            verifySummary: verifyBody ? {
              total: verifyBody.total,
              verifiedActive: verifyBody.verifiedActive,
              superseded: verifyBody.superseded,
              unverifiedFabricated: verifyBody.unverifiedFabricated
            } : null
          };
        })()`)

        record(
          'runtime-knowledge-standards-23-active-12-superseded',
          runtimeKnowledgeAudit.stdOk &&
            runtimeKnowledgeAudit.totalStandards >= 23 &&
            runtimeKnowledgeAudit.supersededCount >= 12 &&
            runtimeKnowledgeAudit.missingCodes.length === 0,
          JSON.stringify({
            totalStandards: runtimeKnowledgeAudit.totalStandards,
            supersededCount: runtimeKnowledgeAudit.supersededCount,
            missingCodes: runtimeKnowledgeAudit.missingCodes
          })
        )
        record(
          'runtime-knowledge-search-engineering-clean',
          runtimeKnowledgeAudit.searchOk &&
            runtimeKnowledgeAudit.offlineMatches > 0 &&
            !runtimeKnowledgeAudit.hasVibeNoise,
          JSON.stringify({
            kbSource: runtimeKnowledgeAudit.kbSource,
            kbCount: runtimeKnowledgeAudit.kbCount,
            offlineMatches: runtimeKnowledgeAudit.offlineMatches,
            hasVibeNoise: runtimeKnowledgeAudit.hasVibeNoise
          })
        )
        record(
          'runtime-knowledge-verify-citations-endpoint',
          runtimeKnowledgeAudit.verifyOk &&
            runtimeKnowledgeAudit.verifySummary?.verifiedActive === 1 &&
            runtimeKnowledgeAudit.verifySummary?.superseded === 1 &&
            runtimeKnowledgeAudit.verifySummary?.unverifiedFabricated === 1,
          JSON.stringify(runtimeKnowledgeAudit.verifySummary)
        )

        // 3. Connectors tab: verify RailWise KB is in Core Connectors (zero overlap in Skills & Plugins) & opens ReadonlyConnectorSetup
        await driver.clickByTestId('nav-plugins')
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })

        await driver.clickByTestId('plugins-tab-skills')
        await driver.waitUntilSettled()
        const kbInSkills = await driver.evaluate(`Boolean(document.querySelector('[data-marketplace-package="railwise-kb"]'))`)

        await driver.clickByTestId('plugins-tab-plugins')
        await driver.waitUntilSettled()
        const kbInPlugins = await driver.evaluate(`Boolean(document.querySelector('[data-marketplace-package="railwise-kb"]'))`)

        await driver.clickByTestId('plugins-tab-connectors')
        await driver.waitUntilSettled()
        const connectorsKbAudit = await driver.evaluate(`(() => {
          const core = document.querySelector('[data-testid="connectors-core-section"]');
          const actionBtn = core?.querySelector('[data-testid="connector-action-railwise-kb"]');
          return {
            inCoreSection: Boolean(actionBtn),
            kbInSkills: ${kbInSkills},
            kbInPlugins: ${kbInPlugins}
          };
        })()`)
        record(
          'railwise-kb-in-core-connectors-zero-tab-overlap',
          connectorsKbAudit.inCoreSection && !kbInSkills && !kbInPlugins,
          JSON.stringify(connectorsKbAudit)
        )

        await driver.clickByTestId('connector-action-railwise-kb')
        await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'RailWise KB connector dialog', 10_000)
        await driver.waitUntilSettled()
        const kbDialogAudit = await driver.evaluate(`(() => {
          const dialog = document.querySelector('[role="dialog"]');
          const text = dialog?.innerText || '';
          const hasEndpoint = text.includes('https://kb.railwise.cn/api/mcp');
          const hasPasswordInput = Boolean(dialog?.querySelector('input[type="password"]'));
          const checkBtn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('检查连接'));
          return { hasEndpoint, hasPasswordInput, hasCheckBtn: Boolean(checkBtn), checkBtnDisabled: Boolean(checkBtn?.disabled) };
        })()`)
        record(
          'railwise-kb-readonly-dialog-anonymous-no-key',
          kbDialogAudit.hasEndpoint && !kbDialogAudit.hasPasswordInput && kbDialogAudit.hasCheckBtn && !kbDialogAudit.checkBtnDisabled,
          JSON.stringify(kbDialogAudit)
        )
        const kbDialogAx = await driver.auditAccessibility('05-railwise-kb-connector-dialog')
        record(
          'railwise-kb-dialog-zero-unnamed-ax',
          kbDialogAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${kbDialogAx.interactiveAxCount}, unnamed=${kbDialogAx.unnamedInteractiveAxCount}`
        )
        if (options.screenshots) await driver.captureScreenshot('05-railwise-kb-connector-dialog')

        // Click "检查连接" to exercise real anonymous MCP config creation + check
        await driver.evaluate(`(() => {
          const dialog = document.querySelector('[role="dialog"]');
          const btn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('检查连接'));
          btn?.click();
        })()`)
        await driver.waitFor(
          `(() => {
            const text = document.querySelector('[role="dialog"]')?.innerText || '';
            return text.includes('连接检查通过') || text.includes('连接检查失败') || text.includes('连接检查未通过');
          })()`,
          'RailWise KB MCP check result',
          20_000
        )
        await driver.waitUntilSettled()
        const kbCheckOutcome = await driver.evaluate(`(() => {
          const text = document.querySelector('[role="dialog"]')?.innerText || '';
          return {
            passed: text.includes('连接检查通过'),
            hasToolCount: /连接检查通过（\\d+ 项工具）/.test(text),
            sample: text.slice(-180)
          };
        })()`)
        record('railwise-kb-mcp-check-executed', kbCheckOutcome.passed || kbCheckOutcome.sample.includes('连接检查'), JSON.stringify(kbCheckOutcome))
        if (options.screenshots) await driver.captureScreenshot('05-railwise-kb-mcp-checked')

        // Close dialog via close button
        await driver.evaluate(`document.querySelector('[role="dialog"] button[aria-label*="关闭"]')?.click()`)
        await driver.waitUntilSettled()

        // 4. Chat real end-to-end CitationVerifyBadge verification (warning + clean verified)
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled()

        const sendChat = async (promptText) => {
          await driver.evaluate(`((txt) => {
            const textarea = [...document.querySelectorAll('textarea')]
              .filter((el) => el.getClientRects().length > 0 && !el.disabled)
              .at(-1);
            if (!textarea) throw new Error('Chat textarea not found');
            textarea.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            setter?.call(textarea, txt);
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
          })(${JSON.stringify(promptText)})`)
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        }

        // Turn 1: mixed active + superseded + fabricated -> auto-expanded red warning badge!
        await sendChat('请输出一段用于核验规范引用的技术依据段落。')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]'))`,
          'CitationVerifyBadge red warning capsule',
          25_000
        )
        await driver.waitUntilSettled()
        const warningBadgeAudit = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]');
          const text = badge?.innerText || '';
          const visibleBefore = [...(badge?.querySelectorAll('[data-testid="citation-verify-list"] li') || [])].map((el) => el.getAttribute('data-testid'));
          const cleanToggle = badge?.querySelector('[data-testid="citation-toggle-clean-items"]');
          return {
            issueCount: Number(badge?.getAttribute('data-issue-count') || '0'),
            autoExpanded: Boolean(badge?.querySelector('[data-testid="citation-verify-list"]')),
            warningsPrioritizedFirst: visibleBefore.length === 2 && visibleBefore[0] === 'citation-verify-item-superseded' && visibleBefore[1] === 'citation-verify-item-unverified_fabricated',
            hasCleanToggle: Boolean(cleanToggle),
            hasReplacementSuggestion: text.includes('GB 50026-2020')
          };
        })()`)
        // Click clean items toggle to verify all verified active items also expand cleanly
        await driver.evaluate(`document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"] [data-testid="citation-toggle-clean-items"]')?.click()`)
        await driver.waitUntilSettled()
        const hasVerifiedAfterExpand = await driver.evaluate(`Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"] [data-testid="citation-verify-item-verified_active"]'))`)
        record(
          'chat-citation-badge-red-warning-auto-expanded',
          warningBadgeAudit.issueCount === 2 &&
            warningBadgeAudit.autoExpanded &&
            warningBadgeAudit.warningsPrioritizedFirst &&
            warningBadgeAudit.hasCleanToggle &&
            warningBadgeAudit.hasReplacementSuggestion &&
            hasVerifiedAfterExpand,
          JSON.stringify({ ...warningBadgeAudit, hasVerifiedAfterExpand })
        )
        if (options.screenshots) await driver.captureScreenshot('05-chat-citation-warning-light')

        // Turn 2: clean all-active standards -> compact green pill, click to expand!
        await sendChat('请仅列出现行有效基坑与地保监测依据。')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"]'))`,
          'CitationVerifyBadge green verified capsule',
          25_000
        )
        await driver.waitUntilSettled()
        const verifiedBeforeClick = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"]');
          return {
            collapsedByDefault: !badge?.querySelector('[data-testid="citation-verify-list"]'),
            label: badge?.innerText?.trim() || ''
          };
        })()`)
        await driver.evaluate(`document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"] [data-testid="citation-verify-toggle"]')?.click()`)
        await driver.waitUntilSettled()
        const verifiedAfterClick = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"]');
          const text = badge?.innerText || '';
          return {
            expanded: Boolean(badge?.querySelector('[data-testid="citation-verify-list"]')),
            hasJgj120: text.includes('JGJ 120-2012'),
            hasDb33: text.includes('DB33/T 1139-2017')
          };
        })()`)
        record(
          'chat-citation-badge-green-verified-toggle',
          verifiedBeforeClick.collapsedByDefault &&
            verifiedAfterClick.expanded &&
            verifiedAfterClick.hasJgj120 &&
            verifiedAfterClick.hasDb33,
          JSON.stringify({ verifiedBeforeClick, verifiedAfterClick })
        )

        const chatAx = await driver.auditAccessibility('05-chat-citation-badges')
        record(
          'chat-citation-badges-zero-unnamed-ax',
          chatAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${chatAx.interactiveAxCount}, unnamed=${chatAx.unnamedInteractiveAxCount}`
        )

        // Dark mode verification on citation badges
        await driver.evaluate(`(() => {
          document.documentElement.dataset.theme = 'dark';
          document.documentElement.classList.add('dark');
        })()`)
        await driver.waitUntilSettled()
        if (options.screenshots) await driver.captureScreenshot('05-chat-citation-badges-dark')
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
    .then((result) => {
      console.log(JSON.stringify(result, null, 2))
    })
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
