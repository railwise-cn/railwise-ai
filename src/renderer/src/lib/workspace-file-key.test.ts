import { describe, expect, it } from 'vitest'
import {
  canonicalComparablePath,
  canonicalFileTargetKey,
  canonicalWorkspaceRelativePath,
  normalizeWorkspaceSlash,
  sameWorkspaceFileTarget,
  stripWorkspacePathPrefix,
  workspacePathsEqual,
  workspacePathStartsWith
} from './workspace-file-key'

describe('workspace-file-key cross-platform normalization', () => {
  it('normalizes Windows backslashes, duplicate slashes, dot prefixes, and UNC roots', () => {
    expect(normalizeWorkspaceSlash('C:\\Users\\Alice\\proj\\')).toBe('C:/Users/Alice/proj')
    expect(normalizeWorkspaceSlash('.\\out\\\\report.docx')).toBe('out/report.docx')
    expect(normalizeWorkspaceSlash('\\\\server\\share\\dir\\')).toBe('//server/share/dir')
    expect(normalizeWorkspaceSlash('C:\\')).toBe('C:/')
    expect(normalizeWorkspaceSlash('/')).toBe('/')
  })

  it('matches Windows paths case-insensitively and strips workspace prefixes regardless of drive letter case', () => {
    expect(workspacePathsEqual('C:\\Users\\Alice\\Doc.md', 'c:/users/alice/doc.md')).toBe(true)
    expect(workspacePathStartsWith('c:\\Users\\Alice\\Proj\\out\\a.docx', 'C:/Users/Alice/Proj')).toBe(true)
    expect(stripWorkspacePathPrefix('c:\\Users\\Alice\\Proj\\out\\a.docx', 'C:\\Users\\Alice\\Proj\\')).toBe('out/a.docx')
    expect(canonicalWorkspaceRelativePath('C:\\Proj\\out\\Report.docx', 'c:/proj')).toBe('out/Report.docx')
    expect(canonicalComparablePath('C:\\Proj\\Draft.md')).toBe('c:/proj/draft.md')
  })

  it('produces identical file target keys for Windows absolute, relative, dot-relative, and drive-case variants', () => {
    const absoluteTarget = {
      path: 'C:\\Users\\Alice\\Proj\\output\\Report.docx',
      workspaceRoot: 'C:\\Users\\Alice\\Proj\\'
    }
    const relativeTarget = {
      path: '.\\output\\report.docx',
      workspaceRoot: 'c:/users/alice/proj'
    }
    const fallbackRootTarget = {
      path: 'output/REPORT.DOCX'
    }
    expect(canonicalFileTargetKey(absoluteTarget)).toBe('c:/users/alice/proj::output/report.docx')
    expect(canonicalFileTargetKey(relativeTarget)).toBe('c:/users/alice/proj::output/report.docx')
    expect(sameWorkspaceFileTarget(absoluteTarget, relativeTarget)).toBe(true)
    expect(sameWorkspaceFileTarget(absoluteTarget, fallbackRootTarget, 'C:\\Users\\Alice\\Proj')).toBe(true)
  })

  it('preserves case sensitivity for POSIX paths when not running on win32', () => {
    expect(workspacePathsEqual('/workspace/Report.md', '/workspace/report.md')).toBe(false)
    expect(
      sameWorkspaceFileTarget(
        { path: 'Report.md', workspaceRoot: '/workspace' },
        { path: 'report.md', workspaceRoot: '/workspace' }
      )
    ).toBe(false)
    expect(
      sameWorkspaceFileTarget(
        { path: '/workspace/output/Report.md', workspaceRoot: '/workspace' },
        { path: './output/Report.md', workspaceRoot: '/workspace/' }
      )
    ).toBe(true)
  })
})
