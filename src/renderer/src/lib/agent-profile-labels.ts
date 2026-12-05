export type LocalizableAgentProfile = {
  id: string
  name: string
  role?: string
  builtIn?: boolean
}

type LocalizedBuiltInLabel = {
  zh: { name: string; role: string }
  en: { name: string; role: string }
}

const BUILT_IN_AGENT_LABELS: Record<string, LocalizedBuiltInLabel> = {
  general: {
    zh: { name: '通用助手', role: '综合规划、写作、分析与执行' },
    en: { name: 'General', role: 'Plan, write, analyze, and execute reliably' }
  },
  explore: {
    zh: { name: '探索分析', role: '只读查阅工作区与建立事实证据' },
    en: { name: 'Explore', role: 'Read-only workspace investigation and evidence' }
  },
  review: {
    zh: { name: '审阅校对', role: '审查文档与代码，发现缺陷与风险' },
    en: { name: 'Review', role: 'Review work for defects, regressions, and gaps' }
  },
  research: {
    zh: { name: '深度调研', role: '网页与知识库调研，保留来源引用' },
    en: { name: 'Research', role: 'Web and knowledge research with citations' }
  },
  'tender-master': {
    zh: { name: '招投标编制专家', role: '招标解析、投标文件编制与合规质检' },
    en: { name: 'Tender Specialist', role: 'RFP parsing, bid drafting, and compliance QA' }
  }
}

export function localizeAgentProfile<T extends LocalizableAgentProfile>(
  profile: T,
  language: string | undefined
): { name: string; role?: string } {
  const entry = BUILT_IN_AGENT_LABELS[profile.id]
  if (!entry) {
    return { name: profile.name, ...(profile.role !== undefined ? { role: profile.role } : {}) }
  }
  const locale = (language ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
  const localized = entry[locale]
  return {
    name: localized.name,
    role: profile.role !== undefined ? localized.role : undefined
  }
}

export function localizeAgentName(
  profile: Pick<LocalizableAgentProfile, 'id' | 'name'>,
  language: string | undefined
): string {
  return localizeAgentProfile(profile, language).name
}
