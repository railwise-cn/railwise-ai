import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { parseCliArgs, withCuaDriver } from '../railwise-cua-driver.mjs'

export const SCENARIO_ID = '01-scheme-design'
export const SCENARIO_TITLE = '测绘方案设计工作流（地铁保护区 / 高铁精测网）'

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
      // 1. Enter Engineering / 内业 mode via stable sidebar nav testid
      await driver.clickByTestId('nav-mode-engineering')
      await driver.waitUntilSettled()
      await driver.waitFor(
        `Boolean(document.querySelector('[data-testid="engineering-workspace-header"]'))`,
        'Engineering workspace header',
        20_000
      )
      record('open-engineering-workspace', true, 'Entered Engineering workspace via nav-mode-engineering')

      // Audit initial Engineering AX (zero unnamed interactive AX gate)
      const initialAx = await driver.auditAccessibility('01-engineering-initial', {
        enforceZeroUnnamed: true,
        allowNativeSelects: true
      })
      record(
        'ax-engineering-initial',
        initialAx.unnamedInteractiveAxCount === 0,
        `interactiveAx=${initialAx.interactiveAxCount}, unnamed=${initialAx.unnamedInteractiveAxCount}`
      )
      if (options.screenshots) await driver.captureScreenshot('01-engineering-initial')

      // 2. Verify metro protection / HSR surveying presets are discoverable on Engineering landing
      const presetAudit = await driver.evaluate(`(() => {
        const bodyText = document.body.innerText || '';
        const hasMetro = /地铁|保护区|轨道交通|GB\\s*50308|GB\\s*50911/.test(bodyText);
        const hasHsr = /高铁|精测|CPIII|CPII|TB\\s*10601/.test(bodyText);
        const hasControlNet = /控制网|平面|高程|水准|导线/.test(bodyText);
        return { hasMetro, hasHsr, hasControlNet };
      })()`)
      record(
        'scenario-presets-visible',
        presetAudit.hasMetro && presetAudit.hasHsr && presetAudit.hasControlNet,
        JSON.stringify(presetAudit)
      )

      // 3. Wait for local runtime readiness (enabled scenario card or 新建任务 button), then create a metro protection project
      const createTriggered = await driver.waitFor(`(() => {
        const btns = [...document.querySelectorAll('button')].filter((el) => el.getClientRects().length > 0 && !el.disabled);
        const metroCard = btns.find((btn) => /轨道交通保护区|地保/.test((btn.textContent || '').trim()));
        if (metroCard) {
          metroCard.click();
          return 'scenario-card:metro-protection';
        }
        const createBtn =
          document.querySelector('[data-testid="eng-new-task-btn"]:not([disabled])') ||
          btns.find((btn) => /新建(?:任务|工程|项目|测量)/.test((btn.textContent || '').trim()));
        if (createBtn) {
          createBtn.click();
          return (createBtn.textContent || 'eng-new-task-btn').trim();
        }
        return null;
      })()`, 'enabled scenario card or 新建任务 button (runtimeReady)', 25_000)
      await driver.waitUntilSettled()
      await driver.waitFor(
        `Boolean(document.querySelector('[data-testid="eng-stage-design"]'))`,
        '00 方案与设计 stage button',
        20_000
      )
      record('trigger-new-project', Boolean(createTriggered), createTriggered ?? 'No new-project trigger found')

      // 4. Open 00 方案与设计 workbench and verify all 3 sub-tabs + zero native selects
      await driver.clickByTestId('eng-stage-design')
      await driver.waitUntilSettled()
      await driver.waitFor(
        `Boolean(document.querySelector('[data-testid="predesign-tab-scheme"]'))`,
        'SurveyPreDesignWorkbench loaded',
        15_000
      )

      const schemeTabResult = await driver.evaluate(`(() => {
        const text = document.body.innerText || '';
        return {
          hasProtectionGrade: /保护区|监测等级|测点布设|控制指标/.test(text),
          hasSendToWrite: Boolean(document.querySelector('[data-testid="predesign-send-to-write-btn"]'))
        };
      })()`)
      record(
        'predesign-scheme-wizard-visible',
        schemeTabResult.hasProtectionGrade && schemeTabResult.hasSendToWrite,
        JSON.stringify(schemeTabResult)
      )

      // Switch to precision pre-estimation & tunnel breakthrough sub-tab
      await driver.clickByTestId('predesign-tab-precision')
      await driver.waitUntilSettled()
      const precisionResult = await driver.evaluate(`(() => {
        const text = document.body.innerText || '';
        return {
          hasPreestimation: /最弱点|误差椭圆|贯通|陀螺/.test(text)
        };
      })()`)
      record('predesign-precision-and-breakthrough', precisionResult.hasPreestimation, JSON.stringify(precisionResult))

      // Switch to alignment curve & stakeout sub-tab
      await driver.clickByTestId('predesign-tab-curve')
      await driver.waitUntilSettled()
      const curveResult = await driver.evaluate(`(() => {
        const text = document.body.innerText || '';
        return {
          hasAlignmentStakeout: /缓和曲线|圆曲线|放样|里程/.test(text)
        };
      })()`)
      record('predesign-alignment-and-stakeout', curveResult.hasAlignmentStakeout, JSON.stringify(curveResult))

      // Final AX check for scheme design workspace (enforce zero unnamed AX & zero native <select> in predesign panel)
      const postAx = await driver.auditAccessibility('01-engineering-scheme-design', {
        enforceZeroUnnamed: true,
        allowNativeSelects: true
      })
      const predesignSelects = await driver.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="survey-predesign-workbench"]') || document.querySelector('main');
        return panel ? [...panel.querySelectorAll('select')].filter((el) => el.getClientRects().length > 0).length : 0;
      })()`)
      record(
        'ax-engineering-scheme-design',
        postAx.unnamedInteractiveAxCount === 0 && predesignSelects === 0,
        `interactiveAx=${postAx.interactiveAxCount}, unnamed=${postAx.unnamedInteractiveAxCount}, predesignSelects=${predesignSelects}`
      )
      if (options.screenshots) await driver.captureScreenshot('01-engineering-scheme-design')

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
