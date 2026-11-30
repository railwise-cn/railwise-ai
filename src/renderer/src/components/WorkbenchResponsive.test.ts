import { describe, expect, it } from 'vitest'

describe('Workbench responsive panel contract', () => {
  it('uses one measured shell and one persistent inspector for adaptive drawers', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const [workbench, surfaces, baseShell] = await Promise.all([
      readFile(new URL('./Workbench.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../styles/workbench-adaptive.css', import.meta.url), 'utf8'),
      readFile(new URL('../styles/base-shell.css', import.meta.url), 'utf8')
    ])

    expect(workbench).toContain('ds-workbench-left-panel')
    expect(workbench).toContain('ds-workbench-right-panel')
    expect(workbench).toContain('ds-workbench-left-divider')
    expect(workbench).toContain('ds-workbench-right-divider')
    expect(surfaces).toMatch(/data-inspector-overlay='true'[\s\S]*\.ds-workbench-right-panel[\s\S]*position: absolute/)
    expect(surfaces).toMatch(/data-navigation-overlay='true'[\s\S]*\.ds-workbench-left-panel[\s\S]*position: absolute/)
    expect(workbench.match(/\{renderRightPanel\(\)\}/g)).toHaveLength(1)
    expect(workbench.indexOf('{renderRightPanel()}')).toBeGreaterThan(workbench.indexOf('</main>'))
    expect(workbench).toContain('inert={activeOverlay ? true : undefined}')
    expect(workbench).toContain('{leftSidebarCollapsed ? <SidebarUpdateControl docked /> : null}')
    expect(baseShell).toMatch(/\.ds-workbench-divider\s*\{[\s\S]*width: 1px;[\s\S]*flex: 0 0 1px;[\s\S]*background: transparent;/)
    expect(baseShell).toMatch(/\.ds-workbench-divider::before\s*\{\s*content: none;/)
    expect(baseShell).toMatch(/\.ds-workbench-divider::after\s*\{\s*content: none;/)
    expect(baseShell).not.toMatch(/\.ds-workbench-divider:hover::(before|after)/)
  })

  it('keeps the composer dock transparent while preserving the composer surface', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const baseShell = await readFile(new URL('../styles/base-shell.css', import.meta.url), 'utf8')

    expect(baseShell).toMatch(
      /\.ds-chat-composer-dock\s*\{[\s\S]*background:\s*transparent;[\s\S]*\}/
    )
    expect(baseShell).toMatch(/\.ds-chat-composer\s*\{[\s\S]*background:\s*rgba\(255, 255, 255, 0\.97\);/)
  })

  it('places task activity and steps in the conversation scroll surface', async () => {
    const { readFile } = await import(/* @vite-ignore */ 'node:fs/promises')
    const workbench = await readFile(new URL('./Workbench.tsx', import.meta.url), 'utf8')
    const timeline = workbench.slice(workbench.lastIndexOf('<MessageTimeline'), workbench.lastIndexOf('<FloatingComposer'))
    const input = workbench.slice(workbench.lastIndexOf('<FloatingComposer'))
    expect(timeline).toContain('taskActivity=')
    expect(timeline).toContain('<TaskRunStatusBar')
    expect(timeline).toContain('<ConversationChecklist')
    expect(input).not.toMatch(/TaskRunStatusBar|ConversationChecklist|renderTaskControls/)
  })

  it('routes notification clicks to the requested chat thread', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const workbench = await readFile(new URL('./Workbench.tsx', import.meta.url), 'utf8')
    const notificationHandler = workbench.match(
      /onNotificationOpenThread\(\(threadId\) => \{([\s\S]*?)\n\s*\}\)/
    )?.[1] ?? ''
    const openThread = workbench.match(
      /const openThread = \(id: string\): void => \{([\s\S]*?)\n\s*\}/
    )?.[1] ?? ''

    expect(notificationHandler).toContain('notificationOpenThreadRef.current(threadId)')
    expect(workbench).toContain("if (runtimeConnection !== 'ready') return")
    expect(workbench).toContain('pendingNotificationThreadRef.current')
    expect(workbench).toContain("setRoute('chat')")
    expect(openThread).toContain('selectThread(id)')
  })

  it('keeps Design assistant history out of Code and routes it back to its Design document', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const workbench = await readFile(new URL('./Workbench.tsx', import.meta.url), 'utf8')

    expect(workbench).toMatch(/const codeThreads = useMemo\([\s\S]*?!isDesignAssistantThread\(thread\)/)
    const openThread = workbench.match(
      /const openThread = \(id: string\): void => \{([\s\S]*?)\n\s*\}/
    )?.[1] ?? ''
    expect(openThread).toContain('isDesignAssistantThread(selectedThread)')
    expect(openThread).toContain('requestDesignDocumentOpen(documentId)')
    expect(openThread).toContain("setRoute('design')")
  })

  it('uses an engineering-only project sidebar rather than the Programming thread list', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const [sidebar, engineeringSidebar] = await Promise.all([
      readFile(new URL('./chat/Sidebar.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./engineering/EngineeringSidebarContent.tsx', import.meta.url), 'utf8')
    ])

    expect(sidebar).toContain("activeView === 'engineering'")
    expect(sidebar).toContain('<EngineeringSidebarContent')
    expect(engineeringSidebar).toContain("/v1/engineering/projects")
    expect(engineeringSidebar).toContain('project.workspace === workspaceRoot')
    expect(engineeringSidebar).toContain('dispatchEngineeringProjectOpen(project.id)')
    expect(engineeringSidebar).not.toContain('SidebarProjectsSection')
  })

  it('keeps the shared workspace navigation on Writing and closes the phone panel before opening Survey', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const [workbench, writeSidebar, modeTabs, secondaryNavigation] = await Promise.all([
      readFile(new URL('./Workbench.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./write/WriteSidebar.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./chat/WorkspaceModeTabs.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./sidebar/WorkspaceSecondaryNavigation.tsx', import.meta.url), 'utf8')
    ])

    expect(modeTabs).not.toContain('onWriteOpen')
    expect(modeTabs).not.toContain('role="tab"')
    expect(modeTabs).toContain("activeRoute === 'engineering' ? 'page' : undefined")
    expect(modeTabs).toContain('onEngineeringOpen: () => void')
    expect(secondaryNavigation).toContain("activeRoute === 'write'")
    expect(secondaryNavigation).toContain("activeRoute === 'plugins'")
    expect(secondaryNavigation).toContain("activeRoute === 'schedule'")
    expect(secondaryNavigation).toContain("activeRoute === 'flow'")
    expect(secondaryNavigation).toContain("activeRoute === 'design'")
    expect(writeSidebar).toContain('<WorkspaceSecondaryNavigation')
    expect(writeSidebar).toContain('onEngineeringOpen={onEngineeringOpen}')
    expect(workbench).toMatch(/const openEngineeringMode = \(\): void => \{\s*setConnectPhoneSidebarOpen\(false\)\s*openEngineering\(\)\s*\}/)
    expect(workbench).not.toContain('onEngineeringOpen={openEngineering}')
    expect(workbench.match(/onEngineeringOpen=\{openEngineeringMode\}/g)).toHaveLength(2)
    expect(workbench.match(/navigationRoute=\{route\}/g)).toHaveLength(2)
  })

  it('opens Engineering with four primary views and progressive details', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const [engineering, aiCommandCenter] = await Promise.all([
      readFile(new URL('./engineering/EngineeringWorkspaceView.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./engineering/EngineeringAiCommandCenter.tsx', import.meta.url), 'utf8')
    ])

    expect(engineering).toContain("type TabId = 'ai-command'")
    expect(engineering).toContain("workwise.survey.stage.v1:")
    expect(engineering).toContain('<EngineeringAiCommandCenter')
    expect(aiCommandCenter).toContain("t('engineeringAiTitle')")
    expect(engineering).toContain("t('engineeringSimpleOverview')")
    expect(engineering).toContain("['overview', 'process', 'results', 'delivery']")
    expect(engineering).toContain('<EngineeringDrawer')
    expect(engineering).toContain("t('engineeringReviewPendingShort')")
    expect(engineering).toContain('engineering-persistent-chat')
    expect(engineering).toContain('engineering-classic-shell')
  })

  it('keeps the engineering work surface full width and opens AI as a companion drawer', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const css = await readFile(new URL('../styles/surfaces-write.css', import.meta.url), 'utf8')
    expect(css).toContain('.engineering-detail-drawer')
    expect(css).toContain('.engineering-detail-drawer::backdrop')
    expect(css).toContain('width: min(100vw, 480px)')
    expect(css).not.toContain('.engineering-agent-grid')
  })

  it('suppresses sharp native focus box inside rounded composers and protects pill buttons on short viewports', async () => {
    const nodeFs = 'node:fs/promises'
    const { readFile } = await import(/* @vite-ignore */ nodeFs)
    const [baseShell, surfacesWrite, composer, guided, workspace, aiCenter] = await Promise.all([
      readFile(new URL('../styles/base-shell.css', import.meta.url), 'utf8'),
      readFile(new URL('../styles/surfaces-write.css', import.meta.url), 'utf8'),
      readFile(new URL('./chat/FloatingComposer.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./engineering/ControlNetworkGuidedWorkbench.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./engineering/EngineeringWorkspaceView.tsx', import.meta.url), 'utf8'),
      readFile(new URL('./engineering/EngineeringAiCommandCenter.tsx', import.meta.url), 'utf8')
    ])

    // Inner textarea focus outline suppressed after global :focus-visible rule in base-shell.css
    const globalFocusIdx = baseShell.indexOf(":where(button, [role='button'], a, input, select, textarea):focus-visible")
    const composerSuppressIdx = baseShell.indexOf('.ds-chat-composer textarea:focus-visible')
    expect(globalFocusIdx).toBeGreaterThan(-1)
    expect(composerSuppressIdx).toBeGreaterThan(globalFocusIdx)
    expect(baseShell).toMatch(/\.ds-chat-composer textarea:focus-visible[\s\S]*outline:\s*none;/)

    // Later-loaded surfaces-write.css must NOT re-apply :focus-visible blue outline to .engineering-workspace composer textarea
    expect(surfacesWrite).not.toMatch(/\.engineering-workspace\s+:is\([^)]*textarea[^)]*\):focus-visible/)
    const engFocusIdx = surfacesWrite.indexOf('.engineering-workspace :is(button, select, summary):focus-visible')
    const engComposerSuppressIdx = surfacesWrite.indexOf('.engineering-workspace .ds-chat-composer textarea:focus-visible')
    expect(engFocusIdx).toBeGreaterThan(-1)
    expect(engComposerSuppressIdx).toBeGreaterThan(engFocusIdx)
    expect(surfacesWrite).toMatch(/\.engineering-workspace \.ds-chat-composer textarea:focus-visible[\s\S]*outline:\s*none;/)

    // Short-height toolbar rule must exclude pill buttons (/技能, 需审批) so they never collapse to 32px
    expect(baseShell).toMatch(/@media \(max-height: 820px\)[\s\S]*:not\(\.ds-composer-pill-btn\)/)
    expect(composer).toContain('ds-composer-pill-btn')
    expect(composer).not.toContain('dark:border-emerald-300')

    // Zero residual surveying terminology typos
    expect(guided).not.toContain('两化改化')
    expect(workspace).not.toContain('两化改化')
    expect(aiCenter).not.toContain('两化改化')
  })
})
