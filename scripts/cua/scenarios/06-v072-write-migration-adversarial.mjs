import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '06-v072-write-migration-adversarial'
export const SCENARIO_TITLE = 'Round 2 对抗实测：0.7.1 老配置迁移、设置页 API 状态、写作工作台与四态引用核验'

async function startMockOpenAiServer() {
  const calls = []
  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-r2-model', object: 'model' }] }))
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

      const isWritePrompt = /Write Workspace Context|Active Document|写作工作区|地保监测方案\.md|请依据 GB 50026-2020 第 5\.3\.1 条/.test(promptText)
      const isCalmFourState = /四态核验测试/.test(promptText)
      const isPublicKbCrossCheck = /公开库交叉核验测试/.test(promptText)

      calls.push({
        url: req.url,
        isWritePrompt,
        isCalmFourState,
        isPublicKbCrossCheck,
        hasLiveKbContext: /kb\.railwise\.cn/.test(promptText),
        hasVibeCodingLeak: /vibe-coding|Vibe Coding/i.test(promptText),
        promptSample: promptText.slice(0, 260)
      })

      let fullReply = ''
      if (isPublicKbCrossCheck) {
        fullReply = [
          '### 强制性工程建设规范交叉引用核验',
          '',
          '除离线核心库已收录的《工程测量标准》（GB 50026-2020）外，原强条调整还应参照《工程测量通用规范》（GB 55018-2021）执行。'
        ].join('\n')
      } else if (isCalmFourState) {
        fullReply = [
          '### 现行规范与未收录条款核验说明',
          '',
          '本工程观测（日期 2026-12-24，钻孔 ZK12-03，内存 16GB，环号 R320-R335）严格执行《工程测量标准》（GB 50026-2020）第 5.3.1 条与《建筑基坑支护技术规程》（JGJ 120-2012）第 4.1.1 条。'
        ].join('\n')
      } else if (isWritePrompt) {
        fullReply = [
          '### 写作助手技术依据核对结果',
          '',
          '经核对，基坑与沉降监测应优先执行《工程测量标准》（GB 50026-2020）第 5.3.1 条与《建筑基坑支护技术规程》（JGJ 120-2012）第 4.1.1 条，注意勿继续沿用已废止的旧版《工程测量规范》（GB 50026-2007）。'
        ].join('\n')
      } else {
        fullReply = '已收到，请继续明确监测工况与控制指标。'
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      const writeFrame = (payload) => { res.write(`data: ${JSON.stringify(payload)}\n\n`) }
      writeFrame({
        id: `chatcmpl-r2-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', content: fullReply }, finish_reason: null }]
      })
      writeFrame({
        id: `chatcmpl-r2-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 110, completion_tokens: 80, total_tokens: 190 }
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
        seedFiles: {
          '01-监测技术报告.md': '# 城市轨道交通保护区监测技术报告\n\n## 第一章 编制依据\n\n本工程临近运营地铁 3 号线区间，需对深基坑及周边建构筑物实施第三方监测。\n'
        },
        // Simulate real v0.7.1 upgrade profile with legacy broken api.railwise.cn
        settingsPatch: {
          write: {
            knowledgeBase: {
              enabled: true,
              mode: 'hybrid',
              apiBaseUrl: 'https://api.railwise.cn',
              publicBaseUrl: 'https://kb.railwise.cn'
            }
          },
          provider: {
            apiKey: 'sk-mock-r2-key',
            baseUrl: mockModel.baseUrl,
            providers: [
              {
                id: 'mock-r2',
                name: 'Mock R2 OpenAI',
                endpointFormat: 'chat_completions',
                baseUrl: mockModel.baseUrl,
                apiKey: 'sk-mock-r2-key',
                models: ['mock-r2-model']
              }
            ]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-r2',
              endpointFormat: 'chat_completions',
              model: 'mock-r2-model',
              apiKey: 'sk-mock-r2-key'
            }
          }
        }
      },
      async (driver) => {
        // Dismiss release highlights modal/banner if shown
        const hasReleaseDismiss = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
        if (hasReleaseDismiss) {
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
        }

        // 1. Verify legacy api.railwise.cn was auto-migrated in persisted settings AND Settings -> Write shows API 已连接
        const migratedSettings = await driver.evaluate(`(async () => {
          const settings = await window.workwise.getSettings();
          return settings?.write?.knowledgeBase || null;
        })()`)
        record(
          'legacy-071-api-url-migrated-to-kb-railwise',
          migratedSettings?.apiBaseUrl === 'https://kb.railwise.cn' && migratedSettings?.publicBaseUrl === 'https://kb.railwise.cn',
          JSON.stringify(migratedSettings)
        )

        await driver.clickByTestId('nav-settings')
        await driver.waitUntilSettled()
        await driver.clickByTestId('settings-tab-write')
        await driver.waitFor(
          `(() => {
            const text = document.body.innerText || '';
            return text.includes('API 已连接') || text.includes('公开索引已就绪') || text.includes('离线');
          })()`,
          'Write KB status resolved in Settings',
          15_000
        )
        await driver.waitUntilSettled()

        const settingsKbBeforeRefresh = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          return {
            hasApiConnected: text.includes('API 已连接'),
            hasStaticReady: text.includes('公开索引已就绪'),
            hasKbLink: text.includes('kb.railwise.cn')
          };
        })()`)
        record(
          'settings-write-kb-reports-api-connected',
          settingsKbBeforeRefresh.hasApiConnected && settingsKbBeforeRefresh.hasKbLink,
          JSON.stringify(settingsKbBeforeRefresh)
        )

        // Click "刷新索引" button and verify it stays "API 已连接" (does not regress to static)
        await driver.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes('刷新索引'));
          btn?.click();
        })()`)
        await driver.waitUntilSettled({ timeoutMs: 12_000, quietMs: 600 })
        const settingsKbAfterRefresh = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          return { hasApiConnected: text.includes('API 已连接') };
        })()`)
        record(
          'settings-write-kb-manual-refresh-preserves-api-state',
          settingsKbAfterRefresh.hasApiConnected,
          JSON.stringify(settingsKbAfterRefresh)
        )
        const settingsWriteAx = await driver.auditAccessibility('r2-settings-write-kb')
        record(
          'settings-write-kb-zero-unnamed-ax',
          settingsWriteAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${settingsWriteAx.interactiveAxCount}, unnamed=${settingsWriteAx.unnamedInteractiveAxCount}`
        )
        if (options.screenshots) await driver.captureScreenshot('r2-01-settings-write-kb-api-connected')

        // 2. Navigate back from Settings to Write workspace, verify clean concise `···` menu label, click to fill prompt, and run real Write Assistant turn
        await driver.clickByTestId('settings-back')
        await driver.waitUntilSettled()
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })

        // Open seeded workspace doc so Write toolbar `···` is visible
        await driver.clickByText('01-监测技术报告', {
          selector: 'button, [role="treeitem"], [role="button"]',
          timeoutMs: 15_000
        })
        await driver.waitUntilSettled()

        // Open toolbar `···` more menu
        await driver.clickByTestId('write-more-menu-btn')
        await driver.waitFor(`Boolean(document.querySelector('[data-testid="write-browse-kb-btn"]'))`, 'Write more menu KB button', 8_000)
        await driver.waitUntilSettled()

        const moreMenuAudit = await driver.evaluate(`(() => {
          const btn = document.querySelector('[data-testid="write-browse-kb-btn"]');
          const text = (btn?.textContent || '').trim();
          const rect = btn?.getBoundingClientRect();
          return { text, length: text.length, height: Math.round(rect?.height || 0) };
        })()`)
        record(
          'write-more-menu-kb-label-concise-single-line',
          moreMenuAudit.text === '查看官方知识库目录' && moreMenuAudit.height > 0 && moreMenuAudit.height <= 46,
          JSON.stringify(moreMenuAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('r2-02-write-more-menu-kb-clean')

        // Click "查看官方知识库目录" -> should open assistant & fill prompt
        await driver.clickByTestId('write-browse-kb-btn')
        await driver.waitUntilSettled()
        const filledPromptCheck = await driver.evaluate(`(() => {
          const textarea = [...document.querySelectorAll('textarea')]
            .filter((el) => el.getClientRects().length > 0 && !el.disabled)
            .at(-1);
          return { found: Boolean(textarea), value: textarea?.value || '' };
        })()`)
        record(
          'write-browse-kb-populates-assistant-prompt',
          filledPromptCheck.found && filledPromptCheck.value.includes('RailWise 官方知识库'),
          JSON.stringify(filledPromptCheck)
        )

        // Send a real engineering question in Write Assistant to trigger live searchWriteKnowledge + CitationVerifyBadge
        const sendInActiveTextarea = async (promptText) => {
          await driver.evaluate(`((txt) => {
            const textarea = [...document.querySelectorAll('textarea')]
              .filter((el) => el.getClientRects().length > 0 && !el.disabled)
              .at(-1);
            if (!textarea) throw new Error('Active assistant textarea not found');
            textarea.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            setter?.call(textarea, txt);
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
          })(${JSON.stringify(promptText)})`)
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        }

        await sendInActiveTextarea('请依据 GB 50026-2020 第 5.3.1 条、JGJ 120-2012 第 4.1.1 条，并对比旧版 GB 50026-2007 说明基坑沉降监测要求。')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]'))`,
          'Write Assistant CitationVerifyBadge',
          25_000
        )
        await driver.waitUntilSettled()

        const writeBadgeAuditBeforeToggle = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]');
          const initialItems = [...(badge?.querySelectorAll('[data-testid="citation-verify-list"] li') || [])].map((el) => el.getAttribute('data-testid'));
          return {
            issueCount: Number(badge?.getAttribute('data-issue-count') || '0'),
            clauseUnindexedCount: Number(badge?.getAttribute('data-clause-unindexed-count') || '0'),
            warningTopOnly: initialItems.length === 1 && initialItems[0] === 'citation-verify-item-superseded',
            hasCleanToggle: Boolean(badge?.querySelector('[data-testid="citation-toggle-clean-items"]')),
            hasFabricated: Boolean(badge?.querySelector('[data-testid="citation-verify-item-unverified_fabricated"]'))
          };
        })()`)
        if (options.screenshots) await driver.captureScreenshot('r2-03-write-assistant-citation-audit')
        // Also click "展开其余 2 项现行有效规范" to verify active + unindexed clause both expand cleanly
        await driver.evaluate(`document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"] [data-testid="citation-toggle-clean-items"]')?.click()`)
        await driver.waitUntilSettled()
        const writeBadgeAfterToggle = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="warning"]');
          return {
            hasActive: Boolean(badge?.querySelector('[data-testid="citation-verify-item-verified_active"]')),
            hasClauseUnindexed: Boolean(badge?.querySelector('[data-testid="citation-verify-item-verified_standard_clause_unindexed"]'))
          };
        })()`)
        const writeCall = mockModel.calls.find((c) => c.isWritePrompt)
        record(
          'write-assistant-live-kb-injection-clean',
          Boolean(writeCall) && !writeCall.hasVibeCodingLeak,
          JSON.stringify(writeCall || null)
        )
        record(
          'write-assistant-citation-badge-no-false-positive-on-unindexed-clause',
          writeBadgeAuditBeforeToggle.issueCount === 1 &&
            writeBadgeAuditBeforeToggle.clauseUnindexedCount === 1 &&
            writeBadgeAuditBeforeToggle.warningTopOnly &&
            writeBadgeAuditBeforeToggle.hasCleanToggle &&
            !writeBadgeAuditBeforeToggle.hasFabricated &&
            writeBadgeAfterToggle.hasActive &&
            writeBadgeAfterToggle.hasClauseUnindexed,
          JSON.stringify({ ...writeBadgeAuditBeforeToggle, ...writeBadgeAfterToggle })
        )

        // 3. Switch to Chat -> verify calm green collapsed badge for active + unindexed clause + engineering IDs (NO false positive!)
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled()

        await sendInActiveTextarea('四态核验测试：请给出 GB 50026-2020 第 5.3.1 条与 JGJ 120-2012 第 4.1.1 条说明。')
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"][data-clause-unindexed-count="1"]'))`,
          'Chat calm verified badge with unindexed clause',
          25_000
        )
        await driver.waitUntilSettled()

        const calmBeforeExpand = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"][data-clause-unindexed-count="1"]');
          return {
            collapsedByDefault: !badge?.querySelector('[data-testid="citation-verify-list"]'),
            summary: badge?.innerText?.trim() || ''
          };
        })()`)
        await driver.evaluate(`document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"][data-clause-unindexed-count="1"] [data-testid="citation-verify-toggle"]')?.click()`)
        await driver.waitUntilSettled()

        // Test 1-click Copy button inside the expanded badge
        await driver.evaluate(`document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"] [data-testid="citation-copy-0"]')?.click()`)
        await driver.waitUntilSettled()

        const calmAfterExpand = await driver.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="citation-verify-badge"][data-status="verified"][data-clause-unindexed-count="1"]');
          const items = badge?.querySelectorAll('li') || [];
          return {
            expanded: Boolean(badge?.querySelector('[data-testid="citation-verify-list"]')),
            itemCount: items.length,
            hasClauseUnindexed: Boolean(badge?.querySelector('[data-testid="citation-verify-item-verified_standard_clause_unindexed"]')),
            hasActive: Boolean(badge?.querySelector('[data-testid="citation-verify-item-verified_active"]')),
            hasCopyButton: Boolean(badge?.querySelector('[data-testid="citation-copy-0"]'))
          };
        })()`)
        record(
          'chat-four-state-calm-no-false-positive-and-copy',
          calmBeforeExpand.collapsedByDefault &&
            calmBeforeExpand.summary.includes('条款待核对原文') &&
            calmAfterExpand.expanded &&
            calmAfterExpand.itemCount === 2 &&
            calmAfterExpand.hasClauseUnindexed &&
            calmAfterExpand.hasActive &&
            calmAfterExpand.hasCopyButton,
          JSON.stringify({ calmBeforeExpand, calmAfterExpand })
        )
        if (options.screenshots) await driver.captureScreenshot('r2-04-chat-four-state-calm-expanded')

        // 4. Test live public-KB cross-verification on GB 55018-2021 (not in offline 23 catalog, reviewed on kb.railwise.cn!)
        await sendInActiveTextarea('公开库交叉核验测试：请说明 GB 55018-2021 与 GB 50026-2020。')
        await driver.waitFor(
          `(() => {
            const badges = [...document.querySelectorAll('[data-testid="citation-verify-badge"]')];
            return badges.length >= 2;
          })()`,
          'Second chat citation badge',
          25_000
        )
        await driver.waitUntilSettled()

        // Expand the latest badge to inspect the sky-blue "公开库匹配" pill + "查看知识库" button
        await driver.evaluate(`(() => {
          const badges = [...document.querySelectorAll('[data-testid="citation-verify-badge"]')];
          const last = badges.at(-1);
          if (last && !last.querySelector('[data-testid="citation-verify-list"]')) {
            last.querySelector('[data-testid="citation-verify-toggle"]')?.click();
          }
        })()`)
        await driver.waitUntilSettled()
        const publicKbBadgeAudit = await driver.evaluate(`(() => {
          const all = [...document.querySelectorAll('[data-testid="citation-verify-badge"]')];
          const first = all[0];
          const last = all.at(-1);
          const text = last?.innerText || '';
          return {
            firstStillExpandedAfterTurn2: Boolean(first?.querySelector('[data-testid="citation-verify-list"]')),
            status: last?.getAttribute('data-status') || '',
            hasPublicKbItem: Boolean(last?.querySelector('[data-testid="citation-verify-item-verified_public_kb"]')),
            hasViewKbBtn: text.includes('查看知识库'),
            hasGb55018: text.includes('GB 55018-2021')
          };
        })()`)
        record(
          'chat-live-public-kb-cross-verify-gb55018-and-expand-preserved',
          publicKbBadgeAudit.firstStillExpandedAfterTurn2 &&
            publicKbBadgeAudit.status === 'verified' &&
            publicKbBadgeAudit.hasPublicKbItem &&
            publicKbBadgeAudit.hasViewKbBtn &&
            publicKbBadgeAudit.hasGb55018,
          JSON.stringify(publicKbBadgeAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('r2-05-chat-public-kb-cross-verify')

        const finalAx = await driver.auditAccessibility('r2-chat-final')
        record(
          'r2-chat-zero-unnamed-ax',
          finalAx.unnamedInteractiveAxCount === 0,
          `interactiveAx=${finalAx.interactiveAxCount}, unnamed=${finalAx.unnamedInteractiveAxCount}`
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
    .then((result) => {
      console.log(JSON.stringify(result, null, 2))
    })
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
