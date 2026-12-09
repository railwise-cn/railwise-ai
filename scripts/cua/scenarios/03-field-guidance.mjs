import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, REPO_ROOT, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '03-field-guidance'
export const SCENARIO_TITLE = '外业指导与质量红线回归 + Settings / Plugins / Sidebar AX 零未命名门禁'

const FIXTURES = {
  leicaLeveling: join(REPO_ROOT, 'kun/src/engineering/fixtures/survey-formats/professional/leica-gsi-cumulative-leveling.gsi'),
  trimbleAbffb: join(REPO_ROOT, 'kun/src/engineering/fixtures/survey-formats/professional/trimble-m5-abffb.dat'),
  planeControlIn2: join(REPO_ROOT, 'kun/src/engineering/fixtures/survey-formats/cosa-in2/golden-plane-control-e2e.in2')
}

export async function runScenario(options = {}) {
  const startedAt = Date.now()
  const checks = []
  const record = (name, passed, detail = '') => {
    checks.push({ name, passed: Boolean(passed), detail })
    assert.ok(passed, `[${SCENARIO_ID}] Check failed: ${name}${detail ? ` — ${detail}` : ''}`)
  }

  for (const [key, fixturePath] of Object.entries(FIXTURES)) {
    record(`fixture-exists-${key}`, existsSync(fixturePath), fixturePath)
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
      // ============================================================
      // Part 1: Sidebar collapsed ghost-button & tools-toggle check
      // ============================================================
      const sidebarCheck = await driver.evaluate(`(() => {
        const toggle = document.querySelector('[data-testid="nav-tools-toggle"]');
        if (!toggle) return { ok: false, reason: 'nav-tools-toggle missing' };
        const expanded = toggle.getAttribute('aria-expanded') === 'true';
        if (expanded) toggle.click();
        return {
          ok: true,
          toggleLabel: (toggle.getAttribute('aria-label') || toggle.textContent || '').trim()
        };
      })()`)
      await driver.waitUntilSettled()
      const collapsedGhostCheck = await driver.evaluate(`(() => {
        const toggle = document.querySelector('[data-testid="nav-tools-toggle"]');
        const collapsed = toggle?.getAttribute('aria-expanded') === 'false';
        const ghostChildren = ['nav-schedule', 'nav-flow', 'nav-design'].filter((id) =>
          Boolean(document.querySelector('[data-testid="' + id + '"]'))
        );
        const nav = document.querySelector('nav[aria-label]');
        const emptyNavButtons = nav
          ? [...nav.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim()).length
          : 0;
        return { collapsed, ghostChildren, emptyNavButtons };
      })()`)
      record(
        'sidebar-collapsed-zero-ghost-buttons',
        sidebarCheck.ok && collapsedGhostCheck.collapsed && collapsedGhostCheck.ghostChildren.length === 0 && collapsedGhostCheck.emptyNavButtons === 0,
        JSON.stringify({ sidebarCheck, collapsedGhostCheck })
      )

      // ============================================================
      // Part 2: Settings AX zero-unnamed, zero native <select>, localized refresh
      // ============================================================
      await driver.clickByTestId('nav-settings')
      await driver.waitUntilSettled()

      const settingsGeneralAx = await driver.auditAccessibility('03-settings-general', {
        enforceZeroUnnamed: true,
        allowNativeSelects: false
      })
      record(
        'settings-general-ax-and-zero-select',
        settingsGeneralAx.unnamedInteractiveAxCount === 0 &&
          settingsGeneralAx.nativeSelectCount === 0 &&
          settingsGeneralAx.rawRefreshButtons.length === 0,
        `unnamed=${settingsGeneralAx.unnamedInteractiveAxCount}, selects=${settingsGeneralAx.nativeSelectCount}, rawRefresh=${settingsGeneralAx.rawRefreshButtons.length}`
      )

      // Verify custom AccessibleSelect works cleanly via CDP click + DOM listbox
      await driver.selectComboboxOption('settings-select-theme', 'dark')
      const darkThemeApplied = await driver.evaluate(`document.documentElement.dataset.theme`)
      await driver.selectComboboxOption('settings-select-theme', 'light')
      const lightThemeRestored = await driver.evaluate(`document.documentElement.dataset.theme`)
      record(
        'settings-accessible-select-theme-roundtrip',
        darkThemeApplied === 'dark' && lightThemeRestored === 'light',
        `dark=${darkThemeApplied}, restored=${lightThemeRestored}`
      )

      // Audit Providers, Write, and Agents settings tabs
      for (const tab of ['providers', 'write', 'agents']) {
        await driver.clickByTestId(`settings-tab-${tab}`)
        await driver.waitUntilSettled()
        const tabAx = await driver.auditAccessibility(`03-settings-${tab}`, {
          enforceZeroUnnamed: true,
          allowNativeSelects: false
        })
        record(
          `settings-${tab}-ax-and-zero-select`,
          tabAx.unnamedInteractiveAxCount === 0 && tabAx.nativeSelectCount === 0,
          `unnamed=${tabAx.unnamedInteractiveAxCount}, selects=${tabAx.nativeSelectCount}`
        )
      }
      if (options.screenshots) await driver.captureScreenshot('03-settings-agents')

      await driver.clickByTestId('settings-back')
      await driver.waitUntilSettled()

      // ============================================================
      // Part 3: Plugins / Skills AX zero-unnamed & disambiguated buttons
      // ============================================================
      await driver.clickByTestId('nav-plugins')
      await driver.waitUntilSettled()

      const pluginsSearchAndButtons = await driver.evaluate(`(() => {
        const search = document.querySelector('[data-testid="plugins-search-input"]');
        const searchLabel = (search?.getAttribute('aria-label') || '').trim();
        const actions = [...document.querySelectorAll('[data-testid^="skill-action-"]')]
          .filter((el) => el.getClientRects().length > 0);
        const actionLabels = actions.map((el) => (el.getAttribute('aria-label') || '').trim());
        const uniqueLabels = new Set(actionLabels);
        return {
          searchFound: Boolean(search),
          searchLabel,
          actionCount: actions.length,
          allActionsNamed: actionLabels.every(Boolean),
          allActionsUnique: uniqueLabels.size === actionLabels.length
        };
      })()`)
      record(
        'plugins-search-and-disambiguated-actions',
        pluginsSearchAndButtons.searchFound &&
          Boolean(pluginsSearchAndButtons.searchLabel) &&
          pluginsSearchAndButtons.allActionsNamed &&
          pluginsSearchAndButtons.allActionsUnique,
        JSON.stringify(pluginsSearchAndButtons)
      )

      const pluginsSkillsAx = await driver.auditAccessibility('03-plugins-skills', {
        enforceZeroUnnamed: true,
        allowNativeSelects: false
      })
      record(
        'plugins-skills-ax-zero-unnamed',
        pluginsSkillsAx.unnamedInteractiveAxCount === 0,
        `unnamed=${pluginsSkillsAx.unnamedInteractiveAxCount}`
      )

      await driver.clickByTestId('plugins-tab-plugins')
      await driver.waitUntilSettled()
      const pluginsCatalogAx = await driver.auditAccessibility('03-plugins-catalog', {
        enforceZeroUnnamed: true,
        allowNativeSelects: false
      })
      record(
        'plugins-catalog-ax-zero-unnamed',
        pluginsCatalogAx.unnamedInteractiveAxCount === 0,
        `unnamed=${pluginsCatalogAx.unnamedInteractiveAxCount}`
      )

      // ============================================================
      // Part 4: Field guidance & surveying redline regression checks
      // ============================================================
      await driver.clickByTestId('nav-mode-engineering')
      await driver.waitUntilSettled()

      // Ensure an engineering project is created once local runtime is ready
      const hasProjectStage = await driver.evaluate(
        `Boolean(document.querySelector('[data-testid="eng-stage-field"]'))`
      )
      if (!hasProjectStage) {
        await driver.waitFor(`(() => {
          const btn = [...document.querySelectorAll('button')]
            .filter((el) => el.getClientRects().length > 0 && !el.disabled)
            .find((b) => /城市轨道交通（地铁）精密控制与联系测量|新建任务/.test((b.textContent || '').trim()));
          if (!btn) return null;
          btn.click();
          return (btn.textContent || '').trim();
        })()`, 'enabled Engineering project creation button', 25_000)
        await driver.waitFor(
          `Boolean(document.querySelector('[data-testid="eng-stage-field"]'))`,
          'Engineering project stages ready',
          20_000
        )
        await driver.waitUntilSettled()
      }

      const fileInputPresent = await driver.evaluate(
        `Boolean(document.querySelector('input[type="file"]'))`
      )

      if (fileInputPresent) {
        // Upload leveling fixtures (Leica GSI + Trimble M5 aBFFB) in height domain if tab present
        const hasHeightTab = await driver.evaluate(
          `Boolean(document.querySelector('[data-testid="dual-domain-height"]'))`
        )
        if (hasHeightTab) {
          await driver.clickByTestId('dual-domain-height')
          await driver.waitUntilSettled()
        }
        await driver.uploadFileToInput('input[type="file"]', [
          FIXTURES.leicaLeveling,
          FIXTURES.trimbleAbffb
        ])
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })

        // Verify leveling scenario preservation & no raw TeX / false-pass leaks
        const levelingAudit = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          const hasRawWiTex = /\\$\\|w_i\\|\\$|\\$[^$\\n]{1,40}\\$/.test(text);
          const hasZeroPairAllPass = /0\\s*对[^\\n]{0,20}全部合格/.test(text);
          const preservesLeveling = /水准|高程|aBFFB|闭合|GSI|M5/i.test(text);
          return { hasRawWiTex, hasZeroPairAllPass, preservesLeveling };
        })()`)
        record(
          'redline-leveling-scenario-preserved',
          levelingAudit.preservesLeveling,
          JSON.stringify(levelingAudit)
        )
        record(
          'redline-no-raw-wi-tex-leveling',
          !levelingAudit.hasRawWiTex,
          JSON.stringify(levelingAudit)
        )
        record(
          'redline-no-zero-pair-false-pass-leveling',
          !levelingAudit.hasZeroPairAllPass,
          JSON.stringify(levelingAudit)
        )

        // Switch to plane domain and upload golden-plane-control-e2e.in2
        const hasPlaneTab = await driver.evaluate(
          `Boolean(document.querySelector('[data-testid="dual-domain-plane"]'))`
        )
        if (hasPlaneTab) {
          await driver.clickByTestId('dual-domain-plane')
          await driver.waitUntilSettled()
        }
        await driver.uploadFileToInput('input[type="file"]', [FIXTURES.planeControlIn2])
        await driver.waitUntilSettled({ timeoutMs: 15_000, quietMs: 500 })

        // Trigger assumed trial or rigorous adjust if enabled
        const runBtnTestId = await driver.evaluate(`(() => {
          for (const id of ['dual-run-rigorous-adjust', 'cpiii-run-assumed-trial']) {
            const btn = document.querySelector('[data-testid="' + id + '"]');
            if (btn && btn.getClientRects().length > 0 && !btn.disabled) return id;
          }
          return null;
        })()`)
        if (runBtnTestId) {
          await driver.clickByTestId(runBtnTestId)
          await driver.waitUntilSettled({ timeoutMs: 20_000, quietMs: 600 })
        }

        const planeRedlines = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          const hasF4OrDatumStatus = /F4|基准|已知点|起算|约束/.test(text);
          const hasRawWiTex = /\\$\\|w_i\\|\\$/.test(text);
          const hasZeroPairAllPass = /0\\s*对[^\\n]{0,20}全部合格/.test(text);
          return { hasF4OrDatumStatus, hasRawWiTex, hasZeroPairAllPass };
        })()`)
        record('redline-f4-datum-status-visible', planeRedlines.hasF4OrDatumStatus, JSON.stringify(planeRedlines))
        record('redline-no-raw-wi-tex-plane', !planeRedlines.hasRawWiTex, JSON.stringify(planeRedlines))
        record('redline-no-zero-pair-false-pass-plane', !planeRedlines.hasZeroPairAllPass, JSON.stringify(planeRedlines))
      } else {
        // Still assert redline cleanliness on current engineering view
        const fallbackAudit = await driver.evaluate(`(() => {
          const text = document.body.innerText || '';
          return {
            hasRawWiTex: /\\$\\|w_i\\|\\$/.test(text),
            hasZeroPairAllPass: /0\\s*对[^\\n]{0,20}全部合格/.test(text)
          };
        })()`)
        record(
          'redline-no-raw-wi-tex-or-zero-pair-pass',
          !fallbackAudit.hasRawWiTex && !fallbackAudit.hasZeroPairAllPass,
          `fileInputPresent=false, ${JSON.stringify(fallbackAudit)}`
        )
      }

      // ============================================================
      // Part 5: New Field Guidance Workbench (i-angle / rapid QC / offline tunnel packet) + DingTalk Connect Phone
      // ============================================================
      await driver.waitFor(
        `Boolean(document.querySelector('[data-testid="eng-stage-field"]'))`,
        'eng-stage-field stage button',
        15_000
      )
      await driver.clickByTestId('eng-stage-field')
      await driver.waitUntilSettled()
      await driver.waitFor(
        `Boolean(document.querySelector('[data-testid="field-tab-offline-packet"]'))`,
        'SurveyFieldGuidancePanel loaded',
        15_000
      )
      await driver.clickByTestId('field-tab-offline-packet')
      await driver.waitUntilSettled()
      await driver.clickByTestId('field-export-offline-packet-btn')
      await driver.waitUntilSettled()
      const offlinePacketCheck = await driver.evaluate(`(() => {
        const sha = (document.querySelector('[data-testid="field-offline-packet-sha256"]')?.textContent || '').trim();
        return { shaLength: sha.length, hasValidSha: /[0-9a-f]{16,}/i.test(sha) };
      })()`)
      record('field-offline-tunnel-packet-sha256', offlinePacketCheck.hasValidSha, JSON.stringify(offlinePacketCheck))

      const fieldAx = await driver.auditAccessibility('03-field-guidance-panel', {
        enforceZeroUnnamed: true,
        allowNativeSelects: true
      })
      record(
        'ax-field-guidance-panel',
        fieldAx.unnamedInteractiveAxCount === 0,
        `interactiveAx=${fieldAx.interactiveAxCount}, unnamed=${fieldAx.unnamedInteractiveAxCount}`
      )

      // Verify DingTalk provider & field multimodal badge in Connect Phone
      await driver.clickByTestId('nav-connect-phone')
      await driver.waitUntilSettled()
      const connectPhoneCheck = await driver.evaluate(`(() => {
        const dingtalkBtn = document.querySelector('[data-testid="connect-phone-provider-dingtalk"]');
        const text = document.body.innerText || '';
        return {
          hasDingTalkProvider: Boolean(dingtalkBtn),
          hasFieldCapabilityCopy: /照片|手簿|快报|钉钉/.test(text)
        };
      })()`)
      record(
        'connect-phone-dingtalk-and-field-media',
        connectPhoneCheck.hasDingTalkProvider && connectPhoneCheck.hasFieldCapabilityCopy,
        JSON.stringify(connectPhoneCheck)
      )

      if (options.screenshots) await driver.captureScreenshot('03-field-guidance-final')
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
