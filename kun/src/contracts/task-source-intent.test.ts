import { expect, it } from 'vitest'
import { browserTaskOrigins, isBrowserTask } from './browser-skill.js'
import { explicitWebSourceOrigin, explicitWebSourceUrl, taskReadOnlySourceOrigins, taskReadOnlySourceUrls, taskUserProvidedSourceUrls, isLocalHtmlCreativeRequest, requiresWebSourceEvidence, legacyLocalArtifactSourceMismatch, requiredLocalHtmlFileNames } from './task-source-intent.js'
import type { TaskInput } from './tasks.js'

const credentialedSource = new URL('https://example.test/path')
credentialedSource.username = 'fixture-user'
credentialedSource.password = 'fixture-password'

it.each([
  '创建独立 HTML 文件，用 SVG 绘制鹈鹕骑车动画，所有素材内联，打开浏览器即可查看。',
  'Build a standalone HTML SVG animation and open it in Chrome to view the result.',
  '创建 HTML 监测图表，读取本地 CSV，浏览器打开查看。',
  '设计一个 HTML 天气页面原型，使用合成数据和本地 SVG 图标。',
  '创建HTML天气图表，读取本地CSV，不需要抓取网站，打开浏览器查看。'
])('treats local creation and its viewer separately from source collection: %s', prompt => {
  expect(isLocalHtmlCreativeRequest(prompt)).toBe(true)
  expect(requiresWebSourceEvidence(prompt)).toBe(false)
  expect(isBrowserTask(prompt)).toBe(false)
})

it.each([
  '先抓取 https://example.com/data 的网页正文，再创建一个 HTML/SVG 图表。',
  'Fetch https://example.com/news then create a standalone HTML SVG infographic.',
  '使用 BrowserSkill 搜索政采云和阳光采购平台公告，生成 HTML 报告。',
  '读取网站上的最新天气，再生成 HTML 动画。'
])('retains source evidence for mixed creation and external reading: %s', prompt => {
  expect(isLocalHtmlCreativeRequest(prompt)).toBe(false)
  expect(requiresWebSourceEvidence(prompt)).toBe(true)
})

it('uses the public site as a source for the reported ordinary Video Shotcraft request', () => {
  const prompt = '使用Video ShotCraft技能，帮我做一个视频，介绍一下宁波睿威工程技术有限公司，相关信息你可去官网上查找。 www.railwise.cn'
  expect(requiresWebSourceEvidence(prompt)).toBe(true)
  expect(isBrowserTask(prompt)).toBe(false)
  expect(browserTaskOrigins(prompt)).toEqual([])
  expect(browserTaskOrigins(prompt, { includeBareWww: true })).toEqual(['https://www.railwise.cn'])
})

it('keeps explicit URL behavior and excludes host lookalikes from bare source targets', () => {
  const privateSource = new URL('https://www.private.test/')
  privateSource.username = 'fixture-user'
  privateSource.password = 'fixture-password'
  const prompt = `查阅 https://example.test/docs、 user@www.mail.test ${privateSource} ftp://www.ftp.test https://www.full.test/?redirect="www.other.test" （WWW.RAILWISE.CN）。`
  expect(browserTaskOrigins(prompt)).toEqual(['https://example.test', 'https://www.full.test'])
  expect(browserTaskOrigins(prompt, { includeBareWww: true })).toEqual(['https://example.test', 'https://www.full.test', 'https://www.railwise.cn'])
  expect(requiresWebSourceEvidence('查找 www.railwise.cn 的公开信息。')).toBe(true)
  expect(requiresWebSourceEvidence('制作本地 HTML 动画，不要去官网上查找资料。 www.railwise.cn')).toBe(false)
})

it.each([
  ['www.railwise.cn', 'https://www.railwise.cn'],
  [' https://example.test/reports?month=1 ', 'https://example.test'],
  ['http://example.test/path', 'http://example.test'],
  [credentialedSource.href, undefined],
  ['example.test and then https://other.test', undefined],
  ['hello@example.test', undefined],
  ['file:///tmp/report.pdf', undefined],
  ['http://127.0.0.1:3000', 'http://127.0.0.1:3000']
])('limits direct source answers to one URL origin: %s', (answer, expected) => {
  expect(explicitWebSourceOrigin(answer)).toBe(expected)
})

it('grants read-only network scope only to the task sources the user supplied', () => {
  const inputs: Array<Pick<TaskInput, 'kind' | 'sourceId' | 'text'>> = [
    { kind: 'supplement', text: 'www.railwise.cn' },
    { kind: 'supplement', text: 'https://answer.example/path?query=hidden' },
    { kind: 'supplement', text: 'see also https://other.example' },
    { kind: 'supplement', sourceId: 'source-event-1', text: 'https://ignored.example' },
    { kind: 'user_answer', sourceId: 'request-1', text: JSON.stringify({
      request: 'What source should I use?',
      resolution: { status: 'submitted', answers: [{ id: 'source', label: 'Source', value: 'https://answered.example/path' }] }
    }) }
  ]
  expect(taskReadOnlySourceOrigins({ requiresWebEvidence: false, requiredSourceOrigins: ['https://contract.example'] },
    inputs)).toEqual([])
  expect(taskReadOnlySourceOrigins({ requiresWebEvidence: true, requiredSourceOrigins: ['https://contract.example'] },
    inputs)).toEqual([
      'https://contract.example', 'https://www.railwise.cn', 'https://answer.example', 'https://answered.example'
  ])
  expect(taskReadOnlySourceUrls({ requiresWebEvidence: true }, inputs)).toEqual([
    'https://www.railwise.cn/', 'https://answer.example/path?query=hidden', 'https://answered.example/path'
  ])
  expect(taskReadOnlySourceUrls({ requiresWebEvidence: false }, inputs)).toEqual([])
  expect(taskUserProvidedSourceUrls('Create a report', inputs)).toEqual([
    'https://www.railwise.cn/', 'https://answer.example/path?query=hidden', 'https://other.example/', 'https://answered.example/path'
  ])
})

it('normalizes a direct website answer to an exact URL while rejecting surrounding instructions', () => {
  expect(explicitWebSourceUrl('www.railwise.cn')).toBe('https://www.railwise.cn/')
  expect(explicitWebSourceUrl('https://railwise.cn/about?from=chat')).toBe('https://railwise.cn/about?from=chat')
  expect(explicitWebSourceUrl('Use this website https://railwise.cn')).toBeUndefined()
  const credentialUrl = new URL('https://railwise.cn/')
  credentialUrl.username = 'qa-user'
  credentialUrl.password = 'test-only'
  expect(explicitWebSourceUrl(credentialUrl.toString())).toBeUndefined()
})

it('keeps an explicit BrowserSkill connection request while not turning local rendering into source research', () => {
  const goal = '创建一个本地 HTML SVG 动画，使用 BrowserSkill 打开浏览器查看效果。'
  expect(isBrowserTask(goal)).toBe(true)
  expect(requiresWebSourceEvidence(goal)).toBe(false)
  expect(legacyLocalArtifactSourceMismatch({ goal, acceptance: { kind: 'files', requiresWebEvidence: true, requiredSourceOrigins: [], requiredFormats: ['html'] } })).toBe(true)
  expect(legacyLocalArtifactSourceMismatch({ goal, acceptance: { kind: 'files', requiresWebEvidence: true, sourceInferenceVersion: 1, requiredFormats: ['html'] } })).toBe(false)
  expect(legacyLocalArtifactSourceMismatch({ goal, acceptance: { kind: 'files', requiresWebEvidence: true, requiredFormats: ['html', 'htm', 'pdf'] } })).toBe(false)
  expect(legacyLocalArtifactSourceMismatch({ goal: '创建 HTML，并输出独立 SVG 文件。', acceptance: { kind: 'files', requiresWebEvidence: true, requiredFormats: ['html', 'htm'] } })).toBe(false)
  expect(requiredLocalHtmlFileNames('创建HTML，文件命名为 other.html。')).toEqual(['other.html'])
  expect(requiredLocalHtmlFileNames('Create HTML and save as "reports/view.html".')).toEqual(['reports/view.html'])
})

it('does not require BrowserSkill for an optional fallback in a public website task', () => {
  const prompt = '请用所选技能制作单页可编辑演示文稿 deck/website.pptx。请先用自由文本提问工具问我官网网址，再用官网的工程测量和安全监测资料制作，并在演示文稿内列出来源。网页读取失败时不要重复相同请求；如有已连接的浏览器技能则用它读取，否则说明具体原因并停止。'
  expect(isBrowserTask(prompt)).toBe(false)
  expect(isBrowserTask('网页读取失败时，如有已连接的浏览器技能则用它，否则说明原因并停止，然后请使用 BrowserSkill 读取用户提供的网址。')).toBe(true)
  expect(isBrowserTask('请使用 BrowserSkill 读取 https://www.railwise.cn 的官网资料。')).toBe(true)
  expect(isBrowserTask('请用已连接的浏览器读取 https://www.railwise.cn 的官网资料。')).toBe(true)
})

it.each([
  '读取我已订阅的大单网每天更新的招标列表 https://feed.example.test/#/subscribe/bidding，筛选工程测量、测绘、监测，汇总HTML。',
  '读取订阅列表 https://feed.example.test/，只整理列表摘要，不需要打开公告正文。',
  'Summarize the subscribed feed https://feed.example.test/ into an HTML digest.'
])('chooses a feed basis only for an explicit user subscription summary: %s', async prompt => {
  const { asksForObservedFeedSummary } = await import('./task-source-intent.js')
  expect(asksForObservedFeedSummary(prompt)).toBe(true)
  expect(requiresWebSourceEvidence(prompt)).toBe(true)
})

it.each([
  '读取招标列表 https://feed.example.test/ 并逐条打开公告正文，汇总HTML。',
  '读取已订阅招标列表 https://feed.example.test/ 并核验官方原文，汇总HTML。',
  '创建本地HTML模拟订阅列表，不需要联网读取网页。',
  '读取 https://gov.example.test/ 的招标公告正文，汇总HTML。'
])('does not lower primary or local contracts merely for list/summary words: %s', async prompt => {
  const { asksForObservedFeedSummary } = await import('./task-source-intent.js')
  expect(asksForObservedFeedSummary(prompt)).toBe(false)
})

it('does not hijack explicit CUA desktop/web-interaction prompts into BrowserSkill or web-scraping citation gates', () => {
  const prompt = '你会玩 2048 游戏吗？用 cua 给我打开一个网页版的 2048 游戏页面，然后帮我玩一把，一步一步带着我来操作。你来操作，我来看'
  expect(isBrowserTask(prompt)).toBe(false)
  expect(requiresWebSourceEvidence(prompt)).toBe(false)

  // Explicit BrowserSkill requests still trigger BrowserSkill even if cua is mentioned
  expect(isBrowserTask('用 BrowserSkill 打开网页版 2048')).toBe(true)
  // CUA requests with an explicit external reading/scraping source still retain web evidence
  expect(requiresWebSourceEvidence('用 cua 读取 https://example.com/news 的网页正文并整理摘要')).toBe(true)
})

it('ignores Write Assistant context, knowledge-base URLs, and quoted excerpts when inferring web evidence', () => {
  const writePromptWithKbAndQuote = [
    '[写作上下文]',
    '交互限制: 当前 GUI 无法提交 request_user_input 的 HTTP 响应；需要更多信息时，直接用普通文本向用户提问，不要调用 request_user_input。',
    '输出约束: 不要复述 RailWise AI 内部绝对路径、线程元数据或重复拼接的文字；当前文件和工作区已由线程设置提供，需要读取时使用工作区工具，不要猜测或拼接路径。',
    '工作空间: /tmp/write-qa',
    '当前文件: 01-监测技术报告.md',
    '',
    '[RailWise 知识库检索结果]',
    '检索状态: live',
    '检索关键词: 监测报告、结构',
    '来源: [GB 50911 监测规范](https://railwise.ai/kb/gb50911)',
    '',
    '[引用片段] 01-监测技术报告.md（第1-10行，共42字）路径: /tmp/write-qa/01-监测技术报告.md',
    '[引用原文]',
    '当前累计沉降最大值 -8.65 mm，变化速率 -0.42 mm/d。',
    '[/引用原文]',
    '',
    '[用户请求]',
    '帮我整理第二章监测报告的结构并提出修改建议。'
  ].join('\n')
  expect(requiresWebSourceEvidence(writePromptWithKbAndQuote)).toBe(false)

  // Genuine user request to fetch an external URL inside Write Assistant still requires web evidence
  const writePromptWithRealWebFetch = [
    '[写作上下文]',
    '当前文件: 01-监测技术报告.md',
    '',
    '[用户请求]',
    '请读取 https://example.com/spec 的网页正文并补充到第二章。'
  ].join('\n')
  expect(requiresWebSourceEvidence(writePromptWithRealWebFetch)).toBe(true)
})
