import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '07-v072-connector-lifecycle-and-workspaces'
export const SCENARIO_TITLE = 'Round 3 对抗实测：RailWise 知识库 MCP 连接器全生命周期与跨板块一致性'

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
      theme: 'light'
    },
    async (driver) => {
      const hasReleaseDismiss = await driver.evaluate(`Boolean(document.querySelector('[data-testid="release-highlights-modal-dismiss"]'))`)
      if (hasReleaseDismiss) {
        await driver.clickByTestId('release-highlights-modal-dismiss')
        await driver.waitUntilSettled()
      }

      // 1. Navigate to Connectors and inspect initial state of RailWise KB card
      await driver.clickByTestId('nav-plugins')
      await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })
      await driver.clickByTestId('plugins-tab-connectors')
      await driver.waitUntilSettled()

      const initialCard = await driver.evaluate(`(() => {
        const card = document.querySelector('[data-connector-card="railwise-kb"]');
        card?.scrollIntoView({ block: 'center' });
        const status = document.querySelector('[data-testid="connector-status-railwise-kb"]')?.textContent?.trim() || '';
        const action = document.querySelector('[data-testid="connector-action-railwise-kb"]')?.textContent?.trim() || '';
        return {
          exists: Boolean(card),
          ready: card?.getAttribute('data-connector-ready') || '',
          status,
          action
        };
      })()`)
      await driver.waitUntilSettled()
      record(
        'connector-railwise-kb-initial-state-truthful',
        initialCard.exists &&
          initialCard.ready === 'false' &&
          initialCard.status.includes('内置检索可用') &&
          initialCard.action.includes('连接'),
        JSON.stringify(initialCard)
      )
      if (options.screenshots) await driver.captureScreenshot('r3-01-connectors-initial-state')

      // 2. Open drawer -> click "检查连接" -> close drawer BEFORE enabling -> verify intermediate status is NOT "需配置"!
      await driver.clickByTestId('connector-action-railwise-kb')
      await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'RailWise KB drawer open', 10_000)
      await driver.evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const btn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('检查连接'));
        btn?.click();
      })()`)
      await driver.waitFor(
        `(() => (document.querySelector('[role="dialog"]')?.innerText || '').includes('连接检查通过'))()`,
        'RailWise KB check passed',
        25_000
      )
      await driver.waitUntilSettled()
      await driver.evaluate(`document.querySelector('[role="dialog"] button[aria-label*="关闭"]')?.click()`)
      await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 500 })

      const checkedNotEnabledCard = await driver.evaluate(`(() => {
        const card = document.querySelector('[data-connector-card="railwise-kb"]');
        card?.scrollIntoView({ block: 'center' });
        const status = document.querySelector('[data-testid="connector-status-railwise-kb"]')?.textContent?.trim() || '';
        const action = document.querySelector('[data-testid="connector-action-railwise-kb"]')?.textContent?.trim() || '';
        return { ready: card?.getAttribute('data-connector-ready') || '', status, action };
      })()`)
      record(
        'connector-railwise-kb-checked-before-enable-shows-pending-enable',
        checkedNotEnabledCard.ready === 'false' &&
          checkedNotEnabledCard.status.includes('待启用') &&
          !checkedNotEnabledCard.status.includes('需配置'),
        JSON.stringify(checkedNotEnabledCard)
      )
      if (options.screenshots) await driver.captureScreenshot('r3-02-connector-checked-not-enabled')

      // 3. Reopen drawer -> click "启用只读工具" -> close drawer -> verify green ready state + "管理连接"
      await driver.clickByTestId('connector-action-railwise-kb')
      await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'RailWise KB drawer reopen', 10_000)
      await driver.waitUntilSettled()
      await driver.evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const btn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('启用只读工具'));
        btn?.click();
      })()`)
      await driver.waitFor(
        `(() => {
          const text = document.querySelector('[role="dialog"]')?.innerText || '';
          return text.includes('已启用只读工具') || text.includes('停用');
        })()`,
        'RailWise KB enabled notice',
        12_000
      )
      await driver.waitUntilSettled()
      await driver.evaluate(`document.querySelector('[role="dialog"] button[aria-label*="关闭"]')?.click()`)
      await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 500 })

      const enabledCard = await driver.evaluate(`(() => {
        const card = document.querySelector('[data-connector-card="railwise-kb"]');
        card?.scrollIntoView({ block: 'center' });
        const status = document.querySelector('[data-testid="connector-status-railwise-kb"]')?.textContent?.trim() || '';
        const action = document.querySelector('[data-testid="connector-action-railwise-kb"]')?.textContent?.trim() || '';
        const hasCheckIcon = Boolean(document.querySelector('[data-testid="connector-status-railwise-kb"] svg'));
        return { ready: card?.getAttribute('data-connector-ready') || '', status, action, hasCheckIcon };
      })()`)
      record(
        'connector-railwise-kb-enabled-card-turns-green-ready-and-manage',
        enabledCard.ready === 'true' &&
          enabledCard.hasCheckIcon &&
          /已启用.*6.*只读工具/.test(enabledCard.status) &&
          enabledCard.action.includes('管理连接'),
        JSON.stringify(enabledCard)
      )
      if (options.screenshots) await driver.captureScreenshot('r3-03-connector-enabled-green-ready')

      // 4. Cross-tab navigation persistence (Skills -> Plugins -> Chat -> Connectors)
      await driver.clickByTestId('plugins-tab-skills')
      await driver.waitUntilSettled()
      const inSkills = await driver.evaluate(`Boolean(document.querySelector('[data-marketplace-package="railwise-kb"]'))`)
      await driver.clickByTestId('plugins-tab-plugins')
      await driver.waitUntilSettled()
      const inPlugins = await driver.evaluate(`Boolean(document.querySelector('[data-marketplace-package="railwise-kb"]'))`)
      await driver.clickByTestId('nav-mode-chat')
      await driver.waitUntilSettled()
      await driver.clickByTestId('nav-plugins')
      await driver.waitUntilSettled()
      await driver.clickByTestId('plugins-tab-connectors')
      await driver.waitUntilSettled()

      const persistedCard = await driver.evaluate(`(() => {
        const card = document.querySelector('[data-connector-card="railwise-kb"]');
        return {
          ready: card?.getAttribute('data-connector-ready') || '',
          status: document.querySelector('[data-testid="connector-status-railwise-kb"]')?.textContent?.trim() || ''
        };
      })()`)
      record(
        'connector-railwise-kb-state-persists-across-tabs-zero-overlap',
        !inSkills && !inPlugins && persistedCard.ready === 'true' && persistedCard.status.includes('已启用'),
        JSON.stringify({ inSkills, inPlugins, persistedCard })
      )

      // 5. Disable flow -> verify card returns cleanly to non-ready -> Re-enable roundtrip without revision conflict
      await driver.clickByTestId('connector-action-railwise-kb')
      await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'RailWise KB drawer for disable', 10_000)
      await driver.waitUntilSettled()
      await driver.evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const btn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').trim() === '停用');
        btn?.click();
      })()`)
      await driver.waitFor(
        `(() => (document.querySelector('[role="dialog"]')?.innerText || '').includes('已停用'))()`,
        'RailWise KB disabled notice',
        12_000
      )
      await driver.waitUntilSettled()
      await driver.evaluate(`document.querySelector('[role="dialog"] button[aria-label*="关闭"]')?.click()`)
      await driver.waitUntilSettled({ timeoutMs: 10_000, quietMs: 500 })

      const disabledCard = await driver.evaluate(`(() => {
        const card = document.querySelector('[data-connector-card="railwise-kb"]');
        card?.scrollIntoView({ block: 'center' });
        return {
          ready: card?.getAttribute('data-connector-ready') || '',
          status: document.querySelector('[data-testid="connector-status-railwise-kb"]')?.textContent?.trim() || '',
          action: document.querySelector('[data-testid="connector-action-railwise-kb"]')?.textContent?.trim() || ''
        };
      })()`)
      record(
        'connector-railwise-kb-disabled-reverts-card-cleanly',
        disabledCard.ready === 'false' && disabledCard.action.includes('连接'),
        JSON.stringify(disabledCard)
      )
      if (options.screenshots) await driver.captureScreenshot('r3-04-connector-disabled-state')

      // Re-enable roundtrip (check + enable again -> zero stale_request conflict)
      await driver.clickByTestId('connector-action-railwise-kb')
      await driver.waitFor(`Boolean(document.querySelector('[role="dialog"]'))`, 'RailWise KB drawer for re-enable', 10_000)
      await driver.evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const btn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('检查连接'));
        btn?.click();
      })()`)
      await driver.waitFor(
        `(() => (document.querySelector('[role="dialog"]')?.innerText || '').includes('连接检查通过'))()`,
        'RailWise KB re-check passed',
        25_000
      )
      await driver.evaluate(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const btn = [...(dialog?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').includes('启用只读工具'));
        btn?.click();
      })()`)
      await driver.waitFor(
        `(() => (document.querySelector('[role="dialog"]')?.innerText || '').includes('已启用只读工具'))()`,
        'RailWise KB re-enabled notice',
        12_000
      )
      await driver.evaluate(`document.querySelector('[role="dialog"] button[aria-label*="关闭"]')?.click()`)
      await driver.waitUntilSettled()
      const reenabledReady = await driver.evaluate(`document.querySelector('[data-connector-card="railwise-kb"]')?.getAttribute('data-connector-ready') === 'true'`)
      record('connector-railwise-kb-reenable-roundtrip-no-conflict', reenabledReady, `reenabledReady=${reenabledReady}`)

      const connectorsAx = await driver.auditAccessibility('r3-connectors-final')
      record(
        'r3-connectors-zero-unnamed-ax',
        connectorsAx.unnamedInteractiveAxCount === 0,
        `interactiveAx=${connectorsAx.interactiveAxCount}, unnamed=${connectorsAx.unnamedInteractiveAxCount}`
      )

      // 6. Cross-workspace sweep: Survey / Engineering ("内业") workspace accessibility & zero regression
      await driver.clickByTestId('nav-mode-engineering')
      await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 600 })
      const engAx = await driver.auditAccessibility('r3-engineering-workspace', {
        enforceZeroUnnamed: true,
        allowNativeSelects: true
      })
      record(
        'r3-engineering-workspace-zero-unnamed-ax',
        engAx.unnamedInteractiveAxCount === 0,
        `interactiveAx=${engAx.interactiveAxCount}, unnamed=${engAx.unnamedInteractiveAxCount}`
      )
      if (options.screenshots) await driver.captureScreenshot('r3-05-engineering-workspace-check')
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
