import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '08-v072-stress-en-dark-narrow-offline'
export const SCENARIO_TITLE = 'Round 4 极端压测：16+ 复杂表格规范、窄屏 1100×760、英文暗色模式与离线降级'

async function startMockOpenAiServer() {
  const calls = []
  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-r4-model', object: 'model' }] }))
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
      const isEnglish = /english-citation-audit/i.test(promptText)
      calls.push({ isEnglish })

      const fullReply = isEnglish
        ? [
            '### Engineering Standard Basis',
            '',
            'Follow `JGJ 120-2012` clause 4.1.1 and `GB 50026-2020` 第 5.3.1 条. Avoid superseded **GB 50026-2007** and fabricated **GB 99999-2099**.'
          ].join('\n')
        : [
            '### 复杂工程监测与岩土规范全量引用压力测试表',
            '',
            '| 序号 | 专业领域 | 引用规范 | 备注 |',
            '| --- | --- | --- | --- |',
            '| 1 | 地保监测 | **《城市轨道交通工程监测技术规范》**（GB 50911-2013） | 与下文 GB 50911-2013 不应重复计数 |',
            '| 2 | 安全保护 | `CJJ/T 202-2013` | 现行 |',
            '| 3 | 工程测量 | `GB 50026-2020` 第 5.3.1 条 | 未收录条款不误报 |',
            '| 4 | 岩土勘察 | **《岩土工程勘察规范》**（GB 50021-2001（2009年版）） | 2009 年修订版 |',
            '| 5 | 基坑支护 | 《建筑基坑支护技术规程》（JGJ 120-2012）第 4.1.1 条 | 含核心条款 |',
            '| 6 | 地基通用 | GB 55003-2021、GB 55017-2021、GB 50007-2011 | 通用+设计 |',
            '| 7 | 边坡桩基 | GB 50330-2013、JGJ 94-2008、JGJ 311-2013 | 岩土扩展 |',
            '| 8 | 地方规程 | DB33/T 1096-2014、DB33/T 1139-2017、DG/TJ 08-2001-2016、DB11/T 489-2016 | 浙沪京 |',
            '| 9 | 废止对比 | **`GB 50026-2007`**、`JGJ 120-99` | 应置顶标红 |',
            '| 10 | 疑似编造 | `T/CECS 99999-2099` | 团体标准未收录 |',
            '',
            '干扰项核验：观测日期 2026-12-24，钻孔 ZK01-05，管片环号 R320-R335，测点 DB1-1，里程 K12+345，设备内存 16GB / GB 64。',
            '补充提及：《城市轨道交通工程监测技术规范》及 GB 50911-2013。'
          ].join('\n')

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const writeFrame = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`) }
      writeFrame({
        id: `chatcmpl-r4-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: fullReply }, finish_reason: null }]
      })
      writeFrame({
        id: `chatcmpl-r4-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 150, completion_tokens: 220, total_tokens: 370 }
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
  const allAudits = []
  const allScreenshots = []

  try {
    // =========================================================================
    // Part A: ZH Light — 18-citation stress table + Narrow 1100x760 responsive check
    // =========================================================================
    const partA = await withCuaDriver(
      {
        appPath: options.appPath,
        outputDir: options.screenshots ? options.outputDir : undefined,
        keepTemp: options.keepTemp,
        locale: 'zh',
        theme: 'light',
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-r4-key',
            baseUrl: mockModel.baseUrl,
            providers: [{
              id: 'mock-r4',
              name: 'Mock R4 OpenAI',
              endpointFormat: 'chat_completions',
              baseUrl: mockModel.baseUrl,
              apiKey: 'sk-mock-r4-key',
              models: ['mock-r4-model']
            }]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-r4',
              endpointFormat: 'chat_completions',
              model: 'mock-r4-model',
              apiKey: 'sk-mock-r4-key'
            }
          }
        }
      },
      async (driver) => {
        const hasReleaseDismiss = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
        if (hasReleaseDismiss) {
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
        }

        // Wait for local agent runtime to finish starting before sending chat message
        await driver.waitFor(
          `(async () => { try { const r = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET'); return Boolean(r?.ok); } catch { return false; } })()`,
          'Local agent runtime ready (Part A)',
          20_000
        )
        await driver.waitUntilSettled()

        // Send 18-citation messy markdown table turn (click textarea + click enabled Send button)
        await driver.waitFor(
          `Boolean([...document.querySelectorAll('textarea')].filter((el) => el.getClientRects().length > 0 && !el.disabled).at(-1))`,
          'Chat composer textarea ready',
          15_000
        )
        await driver.evaluate(`((txt) => {
          const textarea = [...document.querySelectorAll('textarea')].filter((el) => el.getClientRects().length > 0 && !el.disabled).at(-1);
          textarea.click();
          textarea.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(textarea, txt);
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        })('请输出复杂工程监测与岩土规范压力测试表。')`)
        await driver.waitFor(
          `(() => {
            const btn = document.querySelector('button[aria-label="发送"], button[aria-label="Send"], button[title="发送"], button[title="Send"]');
            return Boolean(btn && !btn.disabled);
          })()`,
          'Enabled Send button (Part A)',
          15_000
        )
        await driver.evaluate(`document.querySelector('button[aria-label="发送"], button[aria-label="Send"], button[title="发送"], button[title="Send"]')?.click()`)

        try {
          await driver.waitFor(
            `Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]'))`,
            'Stress 18-citation badge',
            15_000
          )
        } catch (err) {
          const diag = await driver.evaluate(`({
            badgeCount: document.querySelectorAll('[data-testid="citation-verify-badge"]').length,
            badges: [...document.querySelectorAll('[data-testid="citation-verify-badge"]')].map(b => ({ status: b.getAttribute('data-status'), issues: b.getAttribute('data-issue-count'), text: b.innerText.slice(0, 200) })),
            textareaVal: [...document.querySelectorAll('textarea')].filter(e => e.getClientRects().length > 0).map(e => e.value),
            bodySample: document.body.innerText.slice(0, 600)
          })`)
          throw new Error(`${err.message} | calls=${mockModel.calls.length} | diag=${JSON.stringify(diag)}`)
        }
        await driver.waitUntilSettled()

        const beforeExpand = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]');
          const items = [...(badge?.querySelectorAll('[data-testid="citation-verify-list"] li') || [])];
          const statuses = items.map((el) => el.getAttribute('data-testid'));
          const unverifiedItem = badge?.querySelector('[data-testid="citation-verify-item-unverified_fabricated"]');
          const text = badge?.innerText || '';
          return {
            issueCount: Number(badge?.getAttribute('data-issue-count') || '0'),
            initialVisibleCount: items.length,
            statuses,
            unverifiedHasNoCopyBtn: !unverifiedItem?.querySelector('[data-testid^="citation-copy-"]'),
            hasCleanToggle: Boolean(badge?.querySelector('[data-testid="citation-toggle-clean-items"]')),
            cleanToggleText: badge?.querySelector('[data-testid="citation-toggle-clean-items"]')?.textContent?.trim() || '',
            hasFalsePositive: /GB 64|ZK01|R320|DB1-1|2026-12-24/.test(text)
          };
        })()`)

        // Expand all remaining clean items and verify bounded scroll container + deduplication
        await driver.evaluate(`document.querySelector('[data-testid="citation-toggle-clean-items"]')?.click()`)
        await driver.waitUntilSettled()

        const afterExpand = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]');
          const list = badge?.querySelector('[data-testid="citation-verify-list"]');
          const items = [...(list?.querySelectorAll('li') || [])];
          const text = list?.innerText || '';
          const gb50911Matches = (text.match(/GB 50911-2013/g) || []).length;
          return {
            totalItems: items.length,
            badgeHeight: Math.round(badge?.getBoundingClientRect().height || 0),
            listClientHeight: list?.clientHeight || 0,
            listScrollHeight: list?.scrollHeight || 0,
            boundedScrollActive: (list?.scrollHeight || 0) > (list?.clientHeight || 0),
            gb50911TitleOccurrences: items.filter((li) => (li.textContent || '').includes('GB 50911-2013')).length,
            hasFalsePositive: /GB 64|ZK01|R320|DB1-1|2026-12-24/.test(text),
            gb50911Matches
          };
        })()`)

        record(
          'stress-18-citations-warnings-first-deduped-bounded-scroll-no-fp',
          beforeExpand.issueCount === 3 &&
            beforeExpand.initialVisibleCount === 3 &&
            beforeExpand.unverifiedHasNoCopyBtn &&
            beforeExpand.hasCleanToggle &&
            !beforeExpand.hasFalsePositive &&
            afterExpand.totalItems >= 16 &&
            afterExpand.badgeHeight <= 420 &&
            afterExpand.boundedScrollActive &&
            afterExpand.gb50911TitleOccurrences === 1 &&
            !afterExpand.hasFalsePositive,
          JSON.stringify({ beforeExpand, afterExpand })
        )
        if (options.screenshots) await driver.captureScreenshot('r4-01-stress-18-citations-bounded-scroll')

        // Narrow window responsive test (1100 x 760 via CDP Emulation)
        await driver.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1100,
          height: 760,
          deviceScaleFactor: 2,
          mobile: false
        })
        await driver.waitUntilSettled({ timeoutMs: 5_000, quietMs: 400 })
        const narrowChatOverflow = await driver.evaluate(`({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 2
        })`)
        record('narrow-1100-chat-zero-horizontal-overflow', !narrowChatOverflow.overflow, JSON.stringify(narrowChatOverflow))
        if (options.screenshots) await driver.captureScreenshot('r4-02-narrow-1100-chat-citations')

        await driver.clickByTestId('nav-plugins')
        await driver.waitUntilSettled()
        await driver.clickByTestId('plugins-tab-connectors')
        await driver.waitUntilSettled()
        const narrowConnectorsOverflow = await driver.evaluate(`({
          innerWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
          kbVisible: Boolean(document.querySelector('[data-connector-card="railwise-kb"]'))
        })`)
        record(
          'narrow-1100-connectors-zero-horizontal-overflow',
          !narrowConnectorsOverflow.overflow && narrowConnectorsOverflow.kbVisible,
          JSON.stringify(narrowConnectorsOverflow)
        )
        if (options.screenshots) await driver.captureScreenshot('r4-03-narrow-1100-connectors')

        // Verify offline/unreachable public KB fallback via runtime endpoint with checkPublicKb=false/true
        const offlineVerify = await driver.evaluate(`(async () => {
          const res = await window.workwise.runtimeRequest(
            '/v1/knowledge/verify-citations',
            'POST',
            JSON.stringify({ text: 'GB 50911-2013 与 GB 50026-2007', checkPublicKb: false })
          );
          const body = res.ok ? JSON.parse(res.body) : null;
          return { ok: res.ok, verifiedActive: body?.verifiedActive || 0, superseded: body?.superseded || 0 };
        })()`)
        record(
          'offline-citation-verify-deterministic-fallback',
          offlineVerify.ok && offlineVerify.verifiedActive === 1 && offlineVerify.superseded === 1,
          JSON.stringify(offlineVerify)
        )
      }
    )
    allAudits.push(...partA.audits)
    allScreenshots.push(...partA.screenshots)

    // =========================================================================
    // Part B: English Locale + Dark Theme End-to-End Verification
    // =========================================================================
    const partB = await withCuaDriver(
      {
        appPath: options.appPath,
        outputDir: options.screenshots ? options.outputDir : undefined,
        keepTemp: options.keepTemp,
        locale: 'en',
        theme: 'dark',
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-r4-en-key',
            baseUrl: mockModel.baseUrl,
            providers: [{
              id: 'mock-r4-en',
              name: 'Mock R4 EN OpenAI',
              endpointFormat: 'chat_completions',
              baseUrl: mockModel.baseUrl,
              apiKey: 'sk-mock-r4-en-key',
              models: ['mock-r4-model']
            }]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-r4-en',
              endpointFormat: 'chat_completions',
              model: 'mock-r4-model',
              apiKey: 'sk-mock-r4-en-key'
            }
          }
        }
      },
      async (driver) => {
        // Check English Release Highlights modal
        const hasReleaseTrigger = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-open-modal"]'))`)
        if (hasReleaseTrigger) {
          await driver.clickByTestId('release-highlights-open-modal')
          await driver.waitUntilSettled()
          const enReleaseCheck = await driver.evaluate(`(() => {
            const text = document.querySelector('[data-testid="release-highlights-modal"]')?.innerText || '';
            return { hasVersion: text.includes('0.7.2') || text.includes('0.7.3'), hasEnCopy: text.includes('Knowledge Base') || text.includes('Citation Audit') || text.includes('Knowledge Q&A'), hasHanLeak: /[\\u4e00-\\u9fff]/.test(text) };
          })()`)
          record('en-dark-release-highlights-zero-han-leak', enReleaseCheck.hasVersion && enReleaseCheck.hasEnCopy && !enReleaseCheck.hasHanLeak, JSON.stringify(enReleaseCheck))
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
        }

        // Check English Dark Connectors -> RailWise Knowledge Base card + drawer
        await driver.clickByTestId('nav-plugins')
        await driver.waitUntilSettled()
        await driver.clickByTestId('plugins-tab-connectors')
        await driver.waitUntilSettled()
        const enConnectorCard = await driver.evaluate(`(() => {
          const card = document.querySelector('[data-connector-card="railwise-kb"]');
          card?.scrollIntoView({ block: 'center' });
          const text = card?.innerText || '';
          return {
            isDark: document.documentElement.dataset.theme === 'dark',
            hasEnName: text.includes('RailWise Knowledge Base'),
            hasEnStatus: text.includes('Built-in search ready'),
            hasHanLeak: /[\\u4e00-\\u9fff]/.test(text)
          };
        })()`)
        record(
          'en-dark-railwise-kb-card-clean-localized',
          enConnectorCard.isDark && enConnectorCard.hasEnName && enConnectorCard.hasEnStatus && !enConnectorCard.hasHanLeak,
          JSON.stringify(enConnectorCard)
        )

        await driver.clickByTestId('connector-action-railwise-kb')
        await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'EN RailWise KB drawer', 10_000)
        await driver.waitUntilSettled()
        const enDrawerCheck = await driver.evaluate(`(() => {
          const text = document.querySelector('[role="dialog"]')?.innerText || '';
          return {
            hasEndpoint: text.includes('https://kb.railwise.cn/api/mcp'),
            hasCheckBtn: text.includes('Check connection'),
            hasHanLeak: /[\\u4e00-\\u9fff]/.test(text)
          };
        })()`)
        record(
          'en-dark-railwise-kb-drawer-zero-han-leak',
          enDrawerCheck.hasEndpoint && enDrawerCheck.hasCheckBtn && !enDrawerCheck.hasHanLeak,
          JSON.stringify(enDrawerCheck)
        )
        if (options.screenshots) await driver.captureScreenshot('r4-04-en-dark-connectors-kb')
        await driver.evaluate(`document.querySelector('[role="dialog"] button[aria-label*="Close"]')?.click()`)
        await driver.waitUntilSettled()

        // Check English Dark Chat CitationVerifyBadge
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled()
        await driver.waitFor(
          `(async () => { try { const r = await window.workwise.runtimeRequest('/v1/knowledge/standards', 'GET'); return Boolean(r?.ok); } catch { return false; } })()`,
          'Local agent runtime ready (Part B)',
          20_000
        )
        await driver.waitUntilSettled()
        await driver.evaluate(`((txt) => {
          const textarea = [...document.querySelectorAll('textarea')].filter((el) => el.getClientRects().length > 0 && !el.disabled).at(-1);
          textarea.click();
          textarea.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(textarea, txt);
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        })('english-citation-audit: verify JGJ 120-2012, GB 50026-2020, GB 50026-2007 and GB 99999-2099')`)
        await driver.waitFor(
          `(() => {
            const btn = document.querySelector('button[aria-label="Send"], button[aria-label="发送"], button[title="Send"], button[title="发送"]');
            return Boolean(btn && !btn.disabled);
          })()`,
          'Enabled Send button (Part B)',
          15_000
        )
        await driver.evaluate(`document.querySelector('button[aria-label="Send"], button[aria-label="发送"], button[title="Send"], button[title="发送"]')?.click()`)

        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]'))`,
          'EN Dark CitationVerifyBadge',
          25_000
        )
        await driver.waitUntilSettled()
        await driver.evaluate(`document.querySelector('[data-testid="citation-toggle-clean-items"]')?.click()`)
        await driver.waitUntilSettled()

        const enBadgeAudit = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]');
          const text = badge?.innerText || '';
          return {
            hasEnHeader: text.includes('Citation audit warning'),
            hasSuperseded: text.includes('Superseded'),
            hasUnverified: text.includes('Unverified'),
            hasVerifyClause: text.includes('Active · verify clause'),
            hasCopyReplacement: text.includes('Copy replacement')
          };
        })()`)
        record(
          'en-dark-chat-citation-badge-localized-and-complete',
          enBadgeAudit.hasEnHeader &&
            enBadgeAudit.hasSuperseded &&
            enBadgeAudit.hasUnverified &&
            enBadgeAudit.hasVerifyClause &&
            enBadgeAudit.hasCopyReplacement,
          JSON.stringify(enBadgeAudit)
        )
        const enAx = await driver.auditAccessibility('r4-en-dark-chat')
        record('r4-en-dark-zero-unnamed-ax', enAx.unnamedInteractiveAxCount === 0, `unnamed=${enAx.unnamedInteractiveAxCount}`)
        if (options.screenshots) await driver.captureScreenshot('r4-05-en-dark-chat-citations')
      }
    )
    allAudits.push(...partB.audits)
    allScreenshots.push(...partB.screenshots)

    return {
      id: SCENARIO_ID,
      title: SCENARIO_TITLE,
      status: 'passed',
      durationMs: Date.now() - startedAt,
      checks,
      audits: allAudits,
      screenshots: allScreenshots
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
