import type { ComponentType, ReactElement } from 'react'
import {
  Activity,
  BarChart3,
  BookMarked,
  BookOpen,
  Boxes,
  Brain,
  CheckSquare,
  Clock,
  Compass,
  Cpu,
  Database,
  FileCheck2,
  FileDiff,
  FileSpreadsheet,
  FileText,
  Film,
  FolderKey,
  FolderSearch,
  GitBranch,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Landmark,
  Layers,
  MapPin,
  MessageSquare,
  Monitor,
  Mountain,
  Network,
  PenTool,
  Presentation,
  Radio,
  Ruler,
  ScanLine,
  Sparkles,
  Terminal,
  TrainFront,
  Wand2,
  Workflow,
  Zap
} from 'lucide-react'

export type GlyphTone = 'engineering' | 'documents' | 'productivity' | 'creative' | 'neutral'

type IconComp = ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' | 'false' }>

/** Minimalist 1.65px-stroke tunnel lining arch + horizontal convergence chord */
function TunnelArchGlyph({ className = 'h-4 w-4' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 19V11a8 8 0 0 1 16 0v8" />
      <path d="M7.5 19v-7.5a4.5 4.5 0 0 1 9 0V19" />
      <line x1="2.5" y1="19" x2="21.5" y2="19" />
      <line x1="9.2" y1="12.5" x2="14.8" y2="12.5" />
    </svg>
  )
}

/** Minimalist railway alignment & sleepers glyph */
function TrackRailGlyph({ className = 'h-4 w-4' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M7 3L4.5 21" />
      <path d="M17 3l2.5 18" />
      <line x1="6.4" y1="7" x2="17.6" y2="7" />
      <line x1="5.8" y1="12" x2="18.2" y2="12" />
      <line x1="5.1" y1="17" x2="18.9" y2="17" />
    </svg>
  )
}

/** Minimalist geodetic station triangle + survey reticle */
function SurveyCrosshairGlyph({ className = 'h-4 w-4' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <polygon points="12 4.5 20 18.5 4 18.5" />
      <circle cx="12" cy="14" r="1.4" />
      <line x1="12" y1="2" x2="12" y2="4.5" />
    </svg>
  )
}

/** Minimalist paper-wing fold glyph for Feishu / Lark */
function FeishuWingGlyph({ className = 'h-4 w-4' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 5.5L13.5 11L9 19.5L4 5.5Z" />
      <path d="M13.5 11L20 7.5L12.5 17.5" />
    </svg>
  )
}

/** Minimalist bridge span + arch glyph */
function BridgeSpanGlyph({ className = 'h-4 w-4' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <line x1="2.5" y1="9" x2="21.5" y2="9" />
      <path d="M4 18V9" />
      <path d="M20 18V9" />
      <path d="M4 17a8 8 0 0 1 16 0" />
      <line x1="9" y1="9" x2="9" y2="12.5" />
      <line x1="15" y1="9" x2="15" y2="12.5" />
    </svg>
  )
}

const TONE_CLASSES: Record<GlyphTone, string> = {
  engineering:
    'bg-sky-500/[0.08] text-sky-700 ring-sky-600/15 dark:bg-sky-400/[0.12] dark:text-sky-300 dark:ring-sky-400/20',
  documents:
    'bg-teal-500/[0.08] text-teal-700 ring-teal-600/15 dark:bg-teal-400/[0.12] dark:text-teal-300 dark:ring-teal-400/20',
  productivity:
    'bg-indigo-500/[0.08] text-indigo-700 ring-indigo-600/15 dark:bg-indigo-400/[0.12] dark:text-indigo-300 dark:ring-indigo-400/20',
  creative:
    'bg-amber-500/[0.09] text-amber-700 ring-amber-600/18 dark:bg-amber-400/[0.12] dark:text-amber-300 dark:ring-amber-400/20',
  neutral:
    'bg-slate-500/[0.07] text-slate-700 ring-slate-600/15 dark:bg-slate-400/[0.12] dark:text-slate-300 dark:ring-slate-400/20'
}

type GlyphSpec = {
  icon: IconComp
  tone: GlyphTone
}

const CAPABILITY_GLYPH_MAP: Record<string, GlyphSpec> = {
  // === Core & Native Connectors ===
  lark: { icon: FeishuWingGlyph, tone: 'engineering' },
  'lark-cli': { icon: FeishuWingGlyph, tone: 'engineering' },
  'lark-openapi-mcp': { icon: FeishuWingGlyph, tone: 'engineering' },
  dingtalk: { icon: Zap, tone: 'engineering' },
  'browser-skill': { icon: Globe, tone: 'productivity' },
  'cua-driver': { icon: Monitor, tone: 'productivity' },
  'amap-maps': { icon: MapPin, tone: 'engineering' },
  'github-mcp': { icon: GitBranch, tone: 'neutral' },
  'zotero-mcp': { icon: BookMarked, tone: 'documents' },
  'railwise-kb': { icon: BookOpen, tone: 'engineering' },
  'playwright-mcp': { icon: Globe, tone: 'productivity' },
  'context7-mcp': { icon: BookOpen, tone: 'productivity' },
  dbhub: { icon: Database, tone: 'neutral' },
  'antv-chart-mcp': { icon: BarChart3, tone: 'documents' },
  'filesystem-mcp': { icon: FolderKey, tone: 'neutral' },
  'memory-mcp': { icon: Brain, tone: 'productivity' },
  'sequential-thinking-mcp': { icon: Workflow, tone: 'productivity' },
  'git-mcp': { icon: GitBranch, tone: 'neutral' },
  'fetch-mcp': { icon: Globe, tone: 'neutral' },
  'time-mcp': { icon: Clock, tone: 'neutral' },
  'docling-mcp': { icon: FileText, tone: 'documents' },
  'redis-mcp': { icon: HardDrive, tone: 'neutral' },
  'mongodb-mcp': { icon: Database, tone: 'neutral' },

  // === Flagship & Curated Skills ===
  'ppt-master': { icon: Presentation, tone: 'creative' },
  'di-bao-monitoring': { icon: TunnelArchGlyph, tone: 'engineering' },
  'operational-monitoring': { icon: TrackRailGlyph, tone: 'engineering' },
  'rail-any-station-control-network': { icon: SurveyCrosshairGlyph, tone: 'engineering' },
  'tender-master': { icon: FileCheck2, tone: 'documents' },
  'writing-agent': { icon: PenTool, tone: 'documents' },
  'humanizer-zh': { icon: Wand2, tone: 'documents' },
  'document-illustrator': { icon: ImageIcon, tone: 'creative' },
  'nuwa-skill': { icon: Brain, tone: 'productivity' },
  'video-shotcraft': { icon: Film, tone: 'creative' },
  'blender-skills': { icon: Boxes, tone: 'creative' },
  'diagram-design': { icon: Network, tone: 'creative' },
  'arch-diagram-skill': { icon: Layers, tone: 'productivity' },
  'playwright-cli-skills': { icon: Terminal, tone: 'productivity' },
  'antv-chart-skill': { icon: BarChart3, tone: 'documents' },
  superpowers: { icon: Cpu, tone: 'productivity' },
  'autocad-dwg-redraw': { icon: Ruler, tone: 'engineering' },
  'autocad-image-redraw': { icon: ScanLine, tone: 'engineering' },

  // === Bundled Engineering Workflow Skills ===
  'project-source-index': { icon: FolderSearch, tone: 'engineering' },
  'monitoring-data-check': { icon: Activity, tone: 'engineering' },
  'document-change-review': { icon: FileDiff, tone: 'documents' },
  'meeting-action-items': { icon: CheckSquare, tone: 'productivity' },
  'geotech-deformation-diagnosis': { icon: Mountain, tone: 'engineering' },

  // === Core Plugins ===
  markitdown: { icon: FileText, tone: 'documents' },
  officecli: { icon: FileSpreadsheet, tone: 'documents' },
  schedule: { icon: Clock, tone: 'productivity' },
  'ego-browser': { icon: Globe, tone: 'productivity' },

  // === RailWise Survey 12 Engineering Scenarios ===
  'general-plane-control': { icon: SurveyCrosshairGlyph, tone: 'engineering' },
  'general-leveling-trig': { icon: Ruler, tone: 'engineering' },
  'gnss-datum-transform': { icon: Radio, tone: 'engineering' },
  'metro-urban-rail-control': { icon: TrainFront, tone: 'engineering' },
  'hsr-railway-cp': { icon: TrackRailGlyph, tone: 'engineering' },
  'highway-bridge-tunnel-control': { icon: BridgeSpanGlyph, tone: 'engineering' },
  'tunnel-section-convergence': { icon: TunnelArchGlyph, tone: 'documents' },
  'track-alignment-geometry': { icon: TrackRailGlyph, tone: 'documents' },
  'municipal-building-layout': { icon: Landmark, tone: 'documents' },
  'foundation-pit-slope': { icon: Mountain, tone: 'creative' },
  'metro-protection-operational': { icon: Activity, tone: 'creative' },
  'subgrade-bridge-building-settlement': { icon: BarChart3, tone: 'creative' },

  // === Chat Launchpad Starters ===
  'starter-ppt': { icon: Presentation, tone: 'creative' },
  'starter-write': { icon: PenTool, tone: 'documents' },
  'starter-survey': { icon: SurveyCrosshairGlyph, tone: 'engineering' },
  'starter-cua': { icon: Monitor, tone: 'productivity' },
  'starter-chat': { icon: MessageSquare, tone: 'productivity' }
}

function inferGlyphFallback(id: string, category?: string): GlyphSpec {
  const key = `${id} ${category ?? ''}`.toLowerCase()
  if (/monitor|survey|tunnel|rail|cad|dwg|gnss|map|geo/.test(key)) {
    return { icon: Compass, tone: 'engineering' }
  }
  if (/doc|write|pdf|office|tender|report|markdown|zotero|chart/.test(key)) {
    return { icon: FileText, tone: 'documents' }
  }
  if (/ppt|slide|video|image|design|diagram|blender|illustrat/.test(key)) {
    return { icon: Presentation, tone: 'creative' }
  }
  if (/browser|cua|schedule|git|code|mcp|think|memory|workflow/.test(key)) {
    return { icon: Cpu, tone: 'productivity' }
  }
  return { icon: Sparkles, tone: 'neutral' }
}

export function CapabilityGlyph({
  id,
  category,
  size = 'md',
  label,
  className = ''
}: {
  id: string
  category?: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  label?: string
  className?: string
}): ReactElement {
  const spec = CAPABILITY_GLYPH_MAP[id] ?? inferGlyphFallback(id, category)
  const Icon = spec.icon
  const boxClass =
    size === 'xs'
      ? 'h-6 w-6 rounded-[7px]'
      : size === 'sm'
        ? 'h-7 w-7 rounded-[8px]'
        : size === 'lg'
          ? 'h-10 w-10 rounded-[11px]'
          : 'h-9 w-9 rounded-[10px]'
  const iconClass =
    size === 'xs'
      ? 'h-3.5 w-3.5'
      : size === 'sm'
        ? 'h-3.5 w-3.5'
        : size === 'lg'
          ? 'h-[18px] w-[18px]'
          : 'h-4 w-4'

  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
      data-glyph-id={id}
      className={`inline-flex shrink-0 items-center justify-center ring-1 ring-inset transition-colors ${boxClass} ${TONE_CLASSES[spec.tone]} ${className}`}
    >
      <Icon className={iconClass} strokeWidth={1.65} aria-hidden="true" />
    </span>
  )
}
