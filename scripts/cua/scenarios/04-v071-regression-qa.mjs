import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '04-v071-regression-qa'
export const SCENARIO_TITLE = 'v0.7.1 全量问题回归与人工模拟点击验收（写作流式 / PPT 单轮 / 技能插件连接器 / 工程监测高级功能 / 设计）'

const SAMPLE_WRITE_FILE = '01-监测技术报告.md'
const SAMPLE_WRITE_CONTENT = `# 城市轨道交通保护区监测技术报告

## 第一章 工程概况

本工程位于地铁 3 号线上行线 K12+280~K12+420 区间。

## 第二章 监测成果分析

当前累计沉降最大值 -8.65 mm，变化速率 -0.42 mm/d。
`

/**
 * Local loopback OpenAI-compatible mock SSE server that reproduces BOTH:
 * 1) 1-char-start cumulative snapshot streaming (the exact gateway wire format
 *    that triggered Bug 1 "a a a BBBCCC" duplication), and
 * 2) Exact call counting per user prompt (proving Bug 2's 3-4x repeated
 *    reasoning / duplicate answer loop is eliminated).
 */
async function startMockOpenAiServer() {
  const calls = []
  const server = createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-qa-model', object: 'model' }] }))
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
      const isWriteContext = promptText.includes('[写作上下文]')
      const isWriteFollowup = /监测频率对照段落|展开写成/.test(promptText)
      const isWrite = isWriteContext || /帮我整理第二章监测报告的结构/.test(promptText)
      const isPpt = !isWrite && /PPT|演示文稿|幻灯片/i.test(promptText)
      const isChatNormal = !isWrite && /基坑监测|沉降预警|说明一下/.test(promptText)
      calls.push({ url: req.url, isPpt, isWrite, isWriteFollowup, isChatNormal, promptSample: promptText.slice(0, 180) })

      const fullReply = isPpt
        ? [
            '### PPT 大纲与风格规划（12 页）',
            '- 第 1 页：项目封面（城市轨道交通结构监测汇报）',
            '- 第 2-4 页：工程概况与控制标准',
            '- 第 5-10 页：监测成果趋势与风险研判',
            '- 第 11-12 页：结论与下阶段建议',
            '',
            '请确认以上大纲与页数设置，确认后我再开始生成最终 PPTX 演示文稿。'
          ].join('\n')
        : isWriteFollowup
          ? [
              '### 监测频率对照段落（可直接插入报告）',
              '',
              '依据 GB 50911-2013，盾构穿越阶段实行 1 次/4 小时加密观测，稳定期调整为 1 次/3 天。',
              '',
              '如需补充表格格式，请直接告诉我。'
            ].join('\n')
          : isChatNormal
            ? [
                '### 基坑与地铁保护区沉降预警说明',
                '',
                '按 GB 50911 双控原则，累计沉降与日变化速率任一项达到 70%/85%/100% 控制值即分别触发黄/橙/红三级响应。'
              ].join('\n')
            : [
                '## 第二章修改建议',
                '',
                '1. 补充累计变化量与速率双控指标说明（a BBBCCC 测试段）。',
                '2. 明确监测周期与 GB 50911 预警阈值对照表。',
                '',
                '接下来如果你需要调整措辞，我可以继续帮你修改和补充。'
              ].join('\n')

      // Stream using 1-char-start cumulative snapshots to actively stress Bug 1!
      const cumulativeFrames = []
      const cuts = [1, 2, 4, 8, 16, 32, 64, 96, fullReply.length]
      let lastCut = 0
      for (const cut of cuts) {
        const clamped = Math.min(fullReply.length, cut)
        if (clamped > lastCut) {
          cumulativeFrames.push(fullReply.slice(0, clamped))
          lastCut = clamped
        }
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })

      const writeFrame = (payload) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`)
      }

      // First emit a short reasoning delta, then cumulative content snapshots
      writeFrame({
        id: `chatcmpl-qa-${calls.length}`,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '正在分析请求并组织回答。' }, finish_reason: null }]
      })
      let idx = 0
      const timer = setInterval(() => {
        if (idx < cumulativeFrames.length) {
          writeFrame({
            id: `chatcmpl-qa-${calls.length}`,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { content: cumulativeFrames[idx] }, finish_reason: null }]
          })
          idx += 1
          return
        }
        clearInterval(timer)
        writeFrame({
          id: `chatcmpl-qa-${calls.length}`,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 }
        })
        res.write('data: [DONE]\n\n')
        res.end()
      }, 25)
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
          [SAMPLE_WRITE_FILE]: SAMPLE_WRITE_CONTENT
        },
        settingsPatch: {
          provider: {
            apiKey: 'sk-mock-qa-key',
            baseUrl: mockModel.baseUrl,
            providers: [
              {
                id: 'mock-qa',
                name: 'Mock QA OpenAI',
                endpointFormat: 'chat_completions',
                baseUrl: mockModel.baseUrl,
                apiKey: 'sk-mock-qa-key',
                models: ['mock-qa-model']
              }
            ]
          },
          agents: {
            kun: {
              autoStart: true,
              baseUrl: mockModel.baseUrl,
              providerId: 'mock-qa',
              endpointFormat: 'chat_completions',
              model: 'mock-qa-model',
              apiKey: 'sk-mock-qa-key'
            }
          }
        }
      },
      async (driver) => {
        // ============================================================
        // 0. Top-left Mode Tabs ("对话 | 内业") & Release Highlights Modal (#5, #11a)
        // ============================================================
        const navAndHeaderAudit = await driver.evaluate(`(() => {
          const chatTab = document.querySelector('[data-testid="nav-mode-chat"]')?.textContent?.trim() || '';
          const engTab = document.querySelector('[data-testid="nav-mode-engineering"]')?.textContent?.trim() || '';
          const hasNoGitBadge = (document.body.innerText || '').includes('未检测到 Git');
          const hasEditorPickerOnNonGit = Boolean(document.querySelector('button[aria-label="选择默认编辑器"]'));
          return { chatTab, engTab, hasNoGitBadge, hasEditorPickerOnNonGit };
        })()`)
        record(
          'mode-tabs-chat-survey-and-no-git-clutter',
          navAndHeaderAudit.chatTab === '对话' &&
            navAndHeaderAudit.engTab === '内业' &&
            !navAndHeaderAudit.hasNoGitBadge &&
            !navAndHeaderAudit.hasEditorPickerOnNonGit,
          JSON.stringify(navAndHeaderAudit)
        )

        // Release Highlights in-app modal check (#11a)
        const hasReleaseModalTrigger = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-open-modal"]'))`)
        if (hasReleaseModalTrigger) {
          await driver.clickByTestId('release-highlights-open-modal')
          await driver.waitUntilSettled()
          const releaseModalOk = await driver.evaluate(`(() => {
            const modal = document.querySelector('[data-testid="release-highlights-modal"]');
            return {
              open: Boolean(modal),
              hasSections: (modal?.querySelectorAll('h3').length || 0) >= 2,
              hasOnlineLink: Boolean(modal?.querySelector('[data-testid="release-highlights-external-link"]'))
            };
          })()`)
          if (options.screenshots) await driver.captureScreenshot('04-release-notes-modal')
          await driver.clickByTestId('release-highlights-modal-dismiss')
          await driver.waitUntilSettled()
          record(
            'release-highlights-in-app-modal',
            releaseModalOk.open && releaseModalOk.hasSections && releaseModalOk.hasOnlineLink,
            JSON.stringify(releaseModalOk)
          )
        }

        // Capture brand-new Chat zero-state Launchpad (#5) right after dismissing release modal!
        const launchpadAudit = await driver.evaluate(`(() => ({
          hasLaunchpad: Boolean(document.querySelector('[data-testid="chat-launchpad"]')),
          starterCount: document.querySelectorAll('[data-testid^="chat-starter-"]').length,
          hasUsageToggle: Boolean(document.querySelector('[data-testid="chat-usage-toggle"]')),
          usageCollapsedByDefault: document.querySelector('[data-testid="chat-usage-toggle"]')?.getAttribute('aria-expanded') === 'false'
        }))()`)
        record(
          'chat-zero-state-launchpad-and-collapsed-usage',
          launchpadAudit.hasLaunchpad &&
            launchpadAudit.starterCount === 4 &&
            launchpadAudit.hasUsageToggle &&
            launchpadAudit.usageCollapsedByDefault,
          JSON.stringify(launchpadAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('04-chat-launchpad')

        // ============================================================
        // 1. Skills / Plugins / Connectors IA, Checkmark & No-Team QA
        // ============================================================
        await driver.clickByTestId('nav-plugins')
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })

        // Skills tab checks (Bugs 5 & 6 + #7 unified 2-view toggle & zh localization)
        await driver.clickByTestId('plugins-tab-skills')
        await driver.waitUntilSettled()
        const skillsAudit = await driver.evaluate(`(() => {
          const cards = [...document.querySelectorAll('[data-marketplace-package]')];
          const ids = cards.map((el) => el.getAttribute('data-marketplace-package'));
          const hasVideoShotcraft = ids.includes('video-shotcraft');
          const hasBrowserSkillInDiscover = ids.includes('browser-skill');
          const hasDiscoverSubtab = Boolean(document.querySelector('[data-testid="skills-subtab-discover"]'));
          const hasInstalledSubtab = Boolean(document.querySelector('[data-testid="skills-subtab-installed"]'));
          const hasFeaturedShelf = Boolean(document.querySelector('[data-testid="skills-featured-section"]'));
          const hasCategoryPills = document.querySelectorAll('[data-testid^="skills-cat-"]').length >= 5;
          const hasCommunityUpstreamShelf = Boolean(document.querySelector('[data-testid="skills-community-upstream-section"]'));
          const hasPptTryBtn = Boolean(document.querySelector('[data-testid="skill-try-ppt-master"]'));
          const glyphCount = document.querySelectorAll('[data-glyph-id]').length;
          const bodyText = document.body.innerText || '';
          const hasUntranslatedEnSummary = /Run the pinned Playwright CLI|Guide agents in selecting and producing AntV/.test(bodyText);
          const hasRawUpstreamButton = [...document.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '从上游安装');
          const shieldChecksOnRows = cards.reduce((sum, el) => sum + el.querySelectorAll('.lucide-shield-check').length, 0);
          const installOnCheckedRow = cards.filter((el) =>
            el.querySelector('.lucide-check-circle-2, .lucide-shield-check') &&
            el.querySelector('[data-testid^="skill-action-"]')?.textContent?.includes('安装')
          ).map((el) => el.getAttribute('data-marketplace-package'));
          return {
            ids,
            hasVideoShotcraft,
            hasBrowserSkillInDiscover,
            hasDiscoverSubtab,
            hasInstalledSubtab,
            hasFeaturedShelf,
            hasCategoryPills,
            hasCommunityUpstreamShelf,
            hasPptTryBtn,
            glyphCount,
            hasUntranslatedEnSummary,
            hasRawUpstreamButton,
            shieldChecksOnRows,
            installOnCheckedRow
          };
        })()`)
        record(
          'skills-tab-no-checkmark-contradiction-and-no-browser-skill-dup',
          skillsAudit.hasVideoShotcraft &&
            !skillsAudit.hasBrowserSkillInDiscover &&
            skillsAudit.hasDiscoverSubtab &&
            skillsAudit.hasInstalledSubtab &&
            skillsAudit.hasFeaturedShelf &&
            skillsAudit.hasCategoryPills &&
            skillsAudit.hasCommunityUpstreamShelf &&
            skillsAudit.hasPptTryBtn &&
            skillsAudit.glyphCount >= 12 &&
            !skillsAudit.hasUntranslatedEnSummary &&
            !skillsAudit.hasRawUpstreamButton &&
            skillsAudit.shieldChecksOnRows === 0 &&
            skillsAudit.installOnCheckedRow.length === 0,
          JSON.stringify(skillsAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('04-marketplace-skills')

        // Toggle Skills "已安装" subtab and back to "发现技能"
        await driver.clickByTestId('skills-subtab-installed')
        await driver.waitUntilSettled()
        const installedSubtabActive = await driver.evaluate(`document.querySelector('[data-testid="skills-subtab-installed"]')?.getAttribute('aria-selected') === 'true'`)
        await driver.clickByTestId('skills-subtab-discover')
        await driver.waitUntilSettled()
        record('skills-hub-two-view-toggle', installedSubtabActive, `installedSubtabActive=${installedSubtabActive}`)

        // Click Install on video-shotcraft (offline bundled!) -> verify ReviewModal has NO "团队" / "安装范围" 3-way picker -> install!
        await driver.clickByTestId('skill-action-video-shotcraft')
        await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'ReviewModal dialog', 15_000)
        await driver.waitUntilSettled()
        const modalAudit = await driver.evaluate(`(() => {
          const dialog = document.querySelector('[role="dialog"]');
          const text = dialog?.innerText || '';
          const hasTeamScope = /团队|Team/.test(text);
          const hasLegacyScopeBar = /安装范围|Install scope/.test(text);
          const hasAdvancedOptions = /高级选项|Advanced options/.test(text);
          return { hasTeamScope, hasLegacyScopeBar, hasAdvancedOptions, sample: text.slice(0, 220) };
        })()`)
        record(
          'install-modal-no-team-scope',
          !modalAudit.hasTeamScope && !modalAudit.hasLegacyScopeBar,
          JSON.stringify(modalAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('04-marketplace-install-modal')

        // Complete the real installation by clicking Install in modal
        await driver.evaluate(`(() => {
          const dialog = document.querySelector('[role="dialog"]');
          const btns = [...(dialog?.querySelectorAll('button') ?? [])];
          const confirmBtn = btns.filter((b) => !b.disabled && /安装|Install/.test((b.textContent || '').trim())).at(-1);
          if (confirmBtn) confirmBtn.click();
        })()`)
        await driver.waitFor(`!document.querySelector('[role="dialog"]')`, 'ReviewModal to close after install', 25_000)
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })
        const postInstallSkillAudit = await driver.evaluate(`(() => {
          const row = document.querySelector('[data-marketplace-package="video-shotcraft"]');
          const text = row?.innerText || '';
          const btnText = row?.querySelector('[data-testid="skill-action-video-shotcraft"]')?.textContent?.trim() || '';
          return { text, btnText, installed: !btnText.includes('安装') };
        })()`)
        record(
          'skill-offline-install-succeeds-cleanly',
          postInstallSkillAudit.installed,
          JSON.stringify(postInstallSkillAudit)
        )

        // Real Engineering Skill one-click install test (first engineering skill card)
        await driver.evaluate(`(() => {
          const engBtn = [...document.querySelectorAll('section[aria-label*="工程技能"] [data-testid^="skill-action-"], section[aria-label*="Engineering skills"] [data-testid^="skill-action-"]')]
            .find((btn) => !btn.disabled && /安装|Install/.test((btn.textContent || '').trim()));
          if (engBtn) engBtn.click();
        })()`)
        await driver.waitFor(
          `[...document.querySelectorAll('section[aria-label*="工程技能"] [data-testid^="skill-action-"], section[aria-label*="Engineering skills"] [data-testid^="skill-action-"]')].some((btn) => /已安装|Installed/.test((btn.textContent || '').trim()))`,
          'Engineering skill install completion',
          20_000
        )
        await driver.waitUntilSettled()
        record('engineering-skill-one-click-install-succeeds', true, 'First bundled engineering skill installed cleanly')

        // Plugins tab checks (strict 3-tab zero overlap: zero skills, zero Lark CLI, readable installed pills, zero Team filter)
        await driver.clickByTestId('plugins-tab-plugins')
        await driver.waitUntilSettled()
        // Switch to "All plugins" tab so we inspect every single package in Plugins
        await driver.evaluate(`(() => {
          const tab = [...document.querySelectorAll('[role="tab"]')].find((el) => /全部插件|All plugins/.test((el.textContent || '').trim()));
          if (tab) tab.click();
        })()`)
        await driver.waitUntilSettled()
        const pluginsAudit = await driver.evaluate(`(() => {
          const ids = [...document.querySelectorAll('[data-marketplace-package]')].map((el) => el.getAttribute('data-marketplace-package'));
          const leakedItems = ['browser-skill', 'lark-cli', 'lark-openapi-mcp', 'playwright-cli-skills', 'video-shotcraft', 'blender-skills', 'diagram-design', 'arch-diagram-skill']
            .filter((id) => ids.includes(id));
          const installedPills = [...document.querySelectorAll('section[aria-label*="已安装"] button, section[aria-label*="Installed"] button')]
            .map((btn) => (btn.textContent || '').trim());
          const allPillsReadable = installedPills.every((label) => label.length > 3);
          return { totalCards: ids.length, ids, leakedItems, installedPills, allPillsReadable };
        })()`)
        const skillVsPluginOverlap = skillsAudit.ids.filter((id) => pluginsAudit.ids.includes(id))
        record(
          'plugins-tab-strict-zero-overlap-and-readable-installed-pills',
          pluginsAudit.totalCards > 0 &&
            pluginsAudit.leakedItems.length === 0 &&
            skillVsPluginOverlap.length === 0 &&
            pluginsAudit.allPillsReadable,
          JSON.stringify({ ...pluginsAudit, skillVsPluginOverlap })
        )
        if (options.screenshots) await driver.captureScreenshot('04-marketplace-plugins')
        // Open filters and verify zero "团队" audience tab
        await driver.evaluate(`(() => {
          const btn = document.querySelector('button[aria-label*="筛选"], button[aria-label*="Filter"]');
          if (btn) btn.click();
        })()`)
        await driver.waitUntilSettled()
        const filterTeamCheck = await driver.evaluate(`(() => {
          const tabs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((el) => (el.textContent || '').trim());
          return { tabs, hasTeam: tabs.some((label) => label === '团队' || label === 'Team') };
        })()`)
        record('plugins-filters-no-team-audience', !filterTeamCheck.hasTeam, JSON.stringify(filterTeamCheck))

        // Connectors tab checks (BrowserSkill + Lark live here uniquely; open BrowserSkill drawer and close cleanly)
        await driver.clickByTestId('plugins-tab-connectors')
        await driver.waitUntilSettled()
        const connectorsAudit = await driver.evaluate(`(() => {
          return {
            hasBrowserSkill: Boolean(document.querySelector('[data-testid="connector-action-browser-skill"]')),
            hasLark: Boolean(document.querySelector('[data-testid="connector-action-lark"]')),
            hasDingTalk: Boolean(document.querySelector('[data-testid="connector-action-dingtalk"]')),
            hasCua: Boolean(document.querySelector('[data-testid="connector-action-cua-driver"]')),
            hasCoreShelf: Boolean(document.querySelector('[data-testid="connectors-core-section"]')),
            hasMcpShelf: Boolean(document.querySelector('[data-testid="connectors-mcp-section"]')),
            distinctGlyphs: new Set([...document.querySelectorAll('[data-glyph-id]')].map((el) => el.getAttribute('data-glyph-id'))).size
          };
        })()`)
        record(
          'connectors-tab-owns-browser-skill',
          connectorsAudit.hasBrowserSkill &&
            connectorsAudit.hasLark &&
            connectorsAudit.hasDingTalk &&
            connectorsAudit.hasCua &&
            connectorsAudit.hasCoreShelf &&
            connectorsAudit.hasMcpShelf &&
            connectorsAudit.distinctGlyphs >= 8,
          JSON.stringify(connectorsAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('04-marketplace-connectors')

        // ============================================================
        // 2. Write Workspace UX Redesign + Multi-Turn Streaming QA
        // ============================================================
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled()
        await driver.clickByText('01-监测技术报告', {
          selector: 'button, [role="treeitem"], [role="button"]',
          timeoutMs: 15_000
        })
        await driver.waitUntilSettled()

        // Verify simplified Write toolbar: NO 4-mode bar, Close button visible, Source toggle in More menu roundtrips cleanly
        const writeUxAudit = await driver.evaluate(`(() => {
          const legacyModes = ['write-mode-live', 'write-mode-split', 'write-mode-source', 'write-mode-preview']
            .filter((id) => Boolean(document.querySelector('[data-testid="' + id + '"]')));
          const hasCloseBtn = Boolean(document.querySelector('[data-testid="write-close-file-btn"]'));
          const hasMoreBtn = Boolean(document.querySelector('[data-testid="write-more-menu-btn"]'));
          return { legacyModes, hasCloseBtn, hasMoreBtn };
        })()`)
        record(
          'write-toolbar-simplified-no-4-modes-and-has-close-btn',
          writeUxAudit.legacyModes.length === 0 && writeUxAudit.hasCloseBtn && writeUxAudit.hasMoreBtn,
          JSON.stringify(writeUxAudit)
        )

        // Toggle "查看 Markdown 源码" via More menu -> verify exit pill appears -> return cleanly to document view
        await driver.clickByTestId('write-more-menu-btn')
        await driver.waitUntilSettled()
        await driver.clickByTestId('write-toggle-source-btn')
        await driver.waitUntilSettled()
        const sourceToggleOk = await driver.evaluate(`Boolean(document.querySelector('[data-testid="write-exit-source-btn"]'))`)
        await driver.clickByTestId('write-exit-source-btn')
        await driver.waitUntilSettled()
        const exitedSourceOk = await driver.evaluate(`!document.querySelector('[data-testid="write-exit-source-btn"]')`)
        record(
          'write-source-view-toggle-roundtrip',
          sourceToggleOk && exitedSourceOk,
          JSON.stringify({ sourceToggleOk, exitedSourceOk })
        )

        // Ensure Write Assistant pane is visible, then stress-test Turn 1 + Turn 2 multi-turn streaming!
        const writeCallsBefore = mockModel.calls.length
        await driver.evaluate(`(() => {
          const hasVisibleTextarea = [...document.querySelectorAll('textarea')]
            .some((el) => el.getClientRects().length > 0 && !el.disabled);
          if (hasVisibleTextarea) return true;
          const openBtn = [...document.querySelectorAll('button')]
            .filter((el) => el.getClientRects().length > 0 && !el.disabled)
            .find((b) => /切换 AI 面板|Toggle AI panel|写作助手|AI 助手/.test((b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').trim()));
          if (openBtn) openBtn.click();
          return Boolean(openBtn);
        })()`)
        await driver.waitFor(
          `[...document.querySelectorAll('textarea')].some((el) => el.getClientRects().length > 0 && !el.disabled)`,
          'Write Assistant textarea',
          15_000
        )
        await driver.waitUntilSettled()
        const writeSent = await driver.evaluate(`(() => {
          const textarea = [...document.querySelectorAll('textarea')]
            .filter((el) => el.getClientRects().length > 0 && !el.disabled)
            .at(-1);
          if (!textarea) return { ok: false, reason: 'No visible Write Assistant textarea' };
          textarea.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(textarea, '帮我整理第二章监测报告的结构并提出修改建议。');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          return { ok: true };
        })()`)
        if (writeSent.ok) {
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
          await driver.waitFor(
            `document.body.innerText.includes('第二章修改建议') && document.body.innerText.includes('a BBBCCC 测试段')`,
            'Write Assistant Turn 1 streamed response',
            25_000
          )
          await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 1000 })
          const writeCallsAfter = mockModel.calls.length - writeCallsBefore
          const writeDomAudit = await driver.evaluate(`(() => {
            const text = document.body.innerText || '';
            const occurrences = (text.match(/第二章修改建议/g) || []).length;
            const stuttered = /a\\s*a\\s*a|BBBB|CCCC|第二章第二章|修改建议修改建议/.test(text);
            const charAnimSpans = document.querySelectorAll('[data-sd-animate]').length;
            return { occurrences, stuttered, charAnimSpans };
          })()`)
          record(
            'write-assistant-single-pass-no-overlap-no-repeat',
            writeCallsAfter === 1 && writeDomAudit.occurrences === 1 && !writeDomAudit.stuttered && writeDomAudit.charAnimSpans === 0,
            JSON.stringify({ writeCallsAfter, ...writeDomAudit })
          )
          if (options.screenshots) await driver.captureScreenshot('04-write-assistant-streaming-ok')

          // Turn 2 follow-up in the exact same Write thread -> must also be 1 LLM call, 1 occurrence!
          const writeTurn2Before = mockModel.calls.length
          await driver.evaluate(`(() => {
            const textarea = [...document.querySelectorAll('textarea')]
              .filter((el) => el.getClientRects().length > 0 && !el.disabled)
              .at(-1);
            if (!textarea) return;
            textarea.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            setter?.call(textarea, '请把第2条展开写成可直接放入报告的监测频率对照段落。');
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
          })()`)
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
          await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
          await driver.waitFor(
            `document.body.innerText.includes('监测频率对照段落（可直接插入报告）')`,
            'Write Assistant Turn 2 follow-up response',
            25_000
          )
          await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 1000 })
          const writeTurn2Calls = mockModel.calls.length - writeTurn2Before
          const turn2Occurrences = await driver.evaluate(`(document.body.innerText.match(/监测频率对照段落（可直接插入报告）/g) || []).length`)
          record(
            'write-assistant-multiturn-followup-single-pass',
            writeTurn2Calls === 1 && turn2Occurrences === 1,
            JSON.stringify({ writeTurn2Calls, turn2Occurrences })
          )
        } else {
          record('write-assistant-composer-found', false, writeSent.reason)
        }

        // Click Close Document (×) -> verify clean landing screen -> switch to Chat & back -> stays CLOSED!
        await driver.clickByTestId('write-close-file-btn')
        await driver.waitUntilSettled()
        const closedImmediately = await driver.evaluate(`(() => ({
          closeBtnGone: !document.querySelector('[data-testid="write-close-file-btn"]'),
          hasStartTemplate: Boolean(document.querySelector('[data-testid="write-scheme-starter-di-bao-scheme"]'))
        }))()`)
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled()
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled()
        const stayedClosedAfterSwitch = await driver.evaluate(`(() => {
          const schemeCards = [...document.querySelectorAll('[data-testid^="write-scheme-starter-"]')];
          const minCardWidth = schemeCards.length
            ? Math.min(...schemeCards.map((el) => Math.round(el.getBoundingClientRect().width)))
            : 0;
          const landingText = document.body.innerText || '';
          const leaksRawTmpPath = /\\/private\\/tmp\\/|\\/var\\/folders\\//.test(landingText);
          return {
            closeBtnGone: !document.querySelector('[data-testid="write-close-file-btn"]'),
            hasStartTemplate: Boolean(document.querySelector('[data-testid="write-scheme-starter-di-bao-scheme"]')),
            minCardWidth,
            leaksRawTmpPath
          };
        })()`)
        record(
          'write-close-document-persists-across-route-switch',
          closedImmediately.closeBtnGone &&
            closedImmediately.hasStartTemplate &&
            stayedClosedAfterSwitch.closeBtnGone &&
            stayedClosedAfterSwitch.hasStartTemplate &&
            stayedClosedAfterSwitch.minCardWidth >= 150 &&
            !stayedClosedAfterSwitch.leaksRawTmpPath,
          JSON.stringify({ closedImmediately, stayedClosedAfterSwitch })
        )
        if (options.screenshots) await driver.captureScreenshot('04-write-closed-landing')

        // ============================================================
        // 3. Chat PPT Outline Confirmation Single-Pass Check (Bug 2)
        // ============================================================
        await driver.clickByTestId('nav-mode-chat')
        await driver.waitUntilSettled()
        const pptCallsBefore = mockModel.calls.length
        const chatComposerReady = await driver.evaluate(`(() => {
          const textarea = [...document.querySelectorAll('textarea')]
            .filter((el) => el.getClientRects().length > 0 && !el.disabled)
            .at(-1);
          if (!textarea) return false;
          textarea.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
          setter?.call(textarea, '帮我制作一份 12 页的地铁监测技术方案 PPT 演示文稿。');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`)
        record('chat-composer-ready', chatComposerReady, 'Filled PPT request in Chat composer')
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        await driver.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        await driver.waitFor(
          `document.body.innerText.includes('PPT 大纲与风格规划（12 页）')`,
          'PPT outline confirmation response',
          25_000
        )
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 1200 })
        const pptCallsAfter = mockModel.calls.length - pptCallsBefore
        const pptDomAudit = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          const occurrences = (text.match(/PPT 大纲与风格规划（12 页）/g) || []).length;
          return { occurrences };
        })()`)
        record(
          'ppt-confirmation-single-pass-no-duplicate-runs',
          pptCallsAfter === 1 && pptDomAudit.occurrences === 1,
          JSON.stringify({ pptCallsAfter, ...pptDomAudit })
        )
        if (options.screenshots) await driver.captureScreenshot('04-ppt-confirm-single-pass')

        // ============================================================
        // 4. Engineering v0.7.0 Monitoring Advanced / Crossing / Alarm Center
        // ============================================================
        await driver.clickByTestId('nav-mode-engineering')
        await driver.waitUntilSettled()
        const monitoringProjectReady = await driver.waitFor(`(() => {
          if (document.querySelector('[data-testid="eng-stage-results"]')) return 'existing';
          const btns = [...document.querySelectorAll('button')].filter((el) => el.getClientRects().length > 0 && !el.disabled);
          const monCard = btns.find((b) => /轨道交通保护区|地保/.test((b.textContent || '').trim()));
          if (monCard) { monCard.click(); return 'card'; }
          return null;
        })()`, 'Monitoring project or preset card', 25_000)
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="eng-stage-results"]'))`,
          'Engineering results/analysis stage',
          20_000
        )
        await driver.clickByTestId('eng-stage-results')
        await driver.waitUntilSettled()
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="eng-analysis-subtabs"]'))`,
          'Monitoring analysis subtabs',
          15_000
        )

        // 4a. Advanced Monitoring Workbench (5 tabs + explicit demo banner + CSV import button)
        await driver.clickByTestId('eng-analysis-subtab-advanced')
        await driver.waitUntilSettled()
        const advAudit = await driver.evaluate(`(() => ({
          hasDemoBanner: Boolean(document.querySelector('[data-testid="monitoring-adv-demo-banner"]')),
          hasImportCsv: Boolean(document.querySelector('[data-testid="monitoring-adv-import-csv"]')),
          hasOutlierCount: Boolean(document.querySelector('[data-testid="signal-outlier-count"]')),
          nativeSelects: [...document.querySelectorAll('[data-testid="monitoring-advanced-workbench"] select')].length
        }))()`)
        for (const tabId of ['forecast', 'datum', 'profile-clearance', 'special-reports']) {
          await driver.clickByTestId(`monitoring-adv-tab-${tabId}`)
          await driver.waitUntilSettled()
        }
        const reportPreviewAudit = await driver.evaluate(`(() => {
          const preview = document.querySelector('[data-testid="special-report-markdown-preview"]');
          return {
            tagName: preview?.tagName || '',
            renderMode: preview?.getAttribute('data-render-mode') || '',
            hasHeadingsOrTables: Boolean(preview?.querySelector('h1, h2, h3, table')),
            hasSourceToggle: Boolean(document.querySelector('[data-testid="special-report-source-toggle"]'))
          };
        })()`)
        record(
          'monitoring-advanced-workbench-all-5-tabs-and-demo-banner',
          advAudit.hasDemoBanner &&
            advAudit.hasImportCsv &&
            advAudit.hasOutlierCount &&
            advAudit.nativeSelects === 0 &&
            reportPreviewAudit.tagName !== 'PRE' &&
            reportPreviewAudit.renderMode === 'formatted' &&
            reportPreviewAudit.hasHeadingsOrTables &&
            reportPreviewAudit.hasSourceToggle,
          JSON.stringify({ monitoringProjectReady, ...advAudit, reportPreviewAudit })
        )
        if (options.screenshots) await driver.captureScreenshot('04-monitoring-advanced')

        // 4b. Crossing Express Panel (load joint sample -> generate -> verify SVG + overall state)
        await driver.clickByTestId('eng-analysis-subtab-crossing')
        await driver.waitUntilSettled()
        await driver.clickByTestId('crossing-load-sample')
        await driver.clickByTestId('crossing-generate-btn')
        await driver.waitUntilSettled()
        const crossingAudit = await driver.evaluate(`(() => ({
          hasResult: Boolean(document.querySelector('[data-testid="crossing-result-section"]')),
          hasSvg: Boolean(document.querySelector('[data-testid="crossing-svg-container"] svg')),
          stateText: document.querySelector('[data-testid="crossing-overall-state"]')?.textContent?.trim() || ''
        }))()`)
        record(
          'monitoring-crossing-express-workflow',
          crossingAudit.hasResult &&
            crossingAudit.hasSvg &&
            crossingAudit.stateText.length > 0 &&
            !/·\s*RED/i.test(crossingAudit.stateText),
          JSON.stringify(crossingAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('04-monitoring-crossing')

        // 4c. Alarm Center (clean empty state -> explicit demo banner -> ack -> request -> confirm -> clear sample)
        await driver.clickByTestId('eng-analysis-subtab-alarms')
        await driver.waitUntilSettled()
        const alarmBeforeSample = await driver.evaluate(`(() => ({
          hasDemoBanner: Boolean(document.querySelector('[data-testid="alarm-demo-banner"]')),
          hasFakeRedAlarm: Boolean(document.querySelector('[data-testid="alarm-row-ALM-K12-001"]'))
        }))()`)
        await driver.clickByTestId('alarm-load-sample')
        await driver.waitUntilSettled()
        await driver.clickByTestId('alarm-ack-ALM-K12-001')
        await driver.clickByTestId('alarm-req-clear-ALM-K12-001')
        await driver.clickByTestId('alarm-confirm-clear-ALM-K12-001')
        await driver.waitUntilSettled()
        const alarmAfterWorkflow = await driver.evaluate(`(() => ({
          hasDemoBanner: Boolean(document.querySelector('[data-testid="alarm-demo-banner"]')),
          hasClearanceDoc: Boolean(document.querySelector('[data-testid="alarm-clearance-doc-preview"]')),
          docHasTitle: (document.querySelector('[data-testid="alarm-clearance-doc-preview"]')?.textContent || '').includes('监测预警消警申请/确认单')
        }))()`)
        if (options.screenshots) await driver.captureScreenshot('04-monitoring-alarms')
        await driver.clickByTestId('alarm-clear-sample')
        await driver.waitUntilSettled()
        const alarmAfterClear = await driver.evaluate(`(() => ({
          hasDemoBanner: Boolean(document.querySelector('[data-testid="alarm-demo-banner"]')),
          hasDemoRow: Boolean(document.querySelector('[data-testid="alarm-row-ALM-K12-001"]'))
        }))()`)
        record(
          'monitoring-alarm-center-empty-demo-lifecycle-clear',
          !alarmBeforeSample.hasDemoBanner &&
            !alarmBeforeSample.hasFakeRedAlarm &&
            alarmAfterWorkflow.hasDemoBanner &&
            alarmAfterWorkflow.hasClearanceDoc &&
            alarmAfterWorkflow.docHasTitle &&
            !alarmAfterClear.hasDemoBanner &&
            !alarmAfterClear.hasDemoRow,
          JSON.stringify({ alarmBeforeSample, alarmAfterWorkflow, alarmAfterClear })
        )

        // ============================================================
        // 5. Design Workspace Starter Templates + Live Canvas Mount (#10)
        // ============================================================
        await driver.evaluate(`(() => {
          const toggle = document.querySelector('[data-testid="nav-tools-toggle"]');
          if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click();
        })()`)
        await driver.waitUntilSettled()
        await driver.clickByTestId('nav-design')
        await driver.waitUntilSettled()
        const designStartersAudit = await driver.evaluate(`(() => ({
          hasLayout: Boolean(document.querySelector('[data-testid="design-starter-monitoring-layout"]')),
          hasWorkflow: Boolean(document.querySelector('[data-testid="design-starter-monitoring-workflow"]')),
          hasCover: Boolean(document.querySelector('[data-testid="design-starter-tech-report-cover"]'))
        }))()`)
        const designAx = await driver.auditAccessibility('04-design-workspace', {
          enforceZeroUnnamed: true,
          allowNativeSelects: true
        })
        if (options.screenshots) await driver.captureScreenshot('04-design-workspace')
        await driver.clickByTestId('design-starter-monitoring-layout')
        await driver.waitUntilSettled()
        const designCanvasMounted = await driver.evaluate(`(() => ({
          hasCanvasSvg: Boolean(document.querySelector('svg')),
          hasPointLabel: (document.body.innerText || '').includes('ZDC-01') || Boolean([...document.querySelectorAll('svg text')].some((el) => (el.textContent || '').includes('ZDC-01')))
        }))()`)
        if (options.screenshots) await driver.captureScreenshot('04-design-starter-canvas')
        record(
          'design-workspace-mounts-with-zero-unnamed-ax',
          designAx.unnamedInteractiveAxCount === 0 &&
            designStartersAudit.hasLayout &&
            designStartersAudit.hasWorkflow &&
            designStartersAudit.hasCover &&
            designCanvasMounted.hasCanvasSvg &&
            designCanvasMounted.hasPointLabel,
          JSON.stringify({ interactiveAx: designAx.interactiveAxCount, unnamed: designAx.unnamedInteractiveAxCount, designStartersAudit, designCanvasMounted })
        )

        // ============================================================
        // 6. Settings Agents Polish (#11b) + Dark Mode Visual QA Pass
        // ============================================================
        await driver.clickByTestId('nav-settings')
        await driver.waitUntilSettled()
        // Inspect Settings -> AI 助手 (Agents) collapsible advanced config & primary create-custom CTA
        await driver.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /AI 助手|AI assistant/.test((b.textContent || '').trim()));
          if (btn) btn.click();
        })()`)
        await driver.waitUntilSettled()
        const agentsPolishAudit = await driver.evaluate(`(() => {
          const createBtn = document.querySelector('[data-testid="agent-center-create-custom-btn"]');
          const advToggle = document.querySelector('[data-testid="agent-center-advanced-toggle"]');
          return {
            hasCreateCustomBtn: Boolean(createBtn),
            hasAdvToggle: Boolean(advToggle),
            advCollapsedByDefault: advToggle?.getAttribute('aria-expanded') === 'false'
          };
        })()`)
        record(
          'settings-agents-collapsed-advanced-and-primary-cta',
          agentsPolishAudit.hasCreateCustomBtn && agentsPolishAudit.hasAdvToggle && agentsPolishAudit.advCollapsedByDefault,
          JSON.stringify(agentsPolishAudit)
        )
        if (options.screenshots) await driver.captureScreenshot('04-settings-agents-polish')
        // Switch back to General section for theme toggle
        await driver.evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /^通用$|^General$/.test((b.textContent || '').trim()));
          if (btn) btn.click();
        })()`)
        await driver.waitUntilSettled()
        await driver.selectComboboxOption('settings-select-theme', 'dark')
        await driver.waitUntilSettled()
        const darkThemeActive = await driver.evaluate(`document.documentElement.dataset.theme === 'dark'`)
        await driver.clickByTestId('settings-back')
        await driver.waitUntilSettled()
        await driver.clickByTestId('nav-write')
        await driver.waitUntilSettled()
        await driver.clickByText('01-监测技术报告', {
          selector: 'button, [role="treeitem"], [role="button"]',
          timeoutMs: 15_000
        })
        await driver.waitUntilSettled()
        if (options.screenshots) await driver.captureScreenshot('04-dark-write')
        await driver.clickByTestId('nav-plugins')
        await driver.waitUntilSettled()
        await driver.clickByTestId('plugins-tab-plugins')
        await driver.waitUntilSettled()
        if (options.screenshots) await driver.captureScreenshot('04-dark-plugins')
        record('dark-mode-theme-switch-and-surfaces', darkThemeActive, `theme=${darkThemeActive ? 'dark' : 'unchanged'}`)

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
  } finally {
    await mockModel.close()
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
