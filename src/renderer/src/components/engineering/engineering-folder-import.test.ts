import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  inferEngineeringProjectNameFromFiles,
  shouldImportAsControlNetworkPackage
} from './engineering-folder-import'

describe('engineering-folder-import', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('extracts project folder name from webkitRelativePath instead of station file stem', () => {
    const file1 = new File(['suc1'], 'y7.suc')
    Object.defineProperty(file1, 'webkitRelativePath', { value: '宁波一号线盾构区间CPIII控制网/y7.suc' })
    const file2 = new File(['suc2'], '0325.suc')
    Object.defineProperty(file2, 'webkitRelativePath', { value: '宁波一号线盾构区间CPIII控制网/0325.suc' })

    expect(inferEngineeringProjectNameFromFiles([file1, file2])).toBe('宁波一号线盾构区间CPIII控制网')
  })

  it('extracts parent project folder name via window.workwise.getPathForFile even when inside 原始数据 subfolder', () => {
    vi.stubGlobal('window', {
      workwise: {
        getPathForFile: () => '/Users/surveyor/Documents/二号线东延段CPIII复测/原始数据/y7.suc'
      }
    })
    const file1 = new File(['suc1'], 'y7.suc')
    const file2 = new File(['suc2'], 'y8.suc')
    expect(inferEngineeringProjectNameFromFiles([file1, file2])).toBe('二号线东延段CPIII复测')
  })

  it('never names a multi-station .suc batch after a single station file when dropped from Desktop', () => {
    vi.stubGlobal('window', {
      workwise: {
        getPathForFile: () => '/Users/surveyor/Desktop/y7.suc'
      }
    })
    const files = Array.from({ length: 17 }, (_, i) => new File(['x'], `y${i + 1}.suc`))
    expect(inferEngineeringProjectNameFromFiles(files)).toBe('CPIII轨道控制网工程（17站）')
  })

  it('routes all native plane & leveling control-network files and folders to the dual-network package pipeline while keeping monitoring CSV separate', () => {
    expect(shouldImportAsControlNetworkPackage([new File(['a'], 'y7.suc')])).toBe(true)
    expect(shouldImportAsControlNetworkPackage([new File(['a'], 'net.in2')], false)).toBe(true)
    expect(shouldImportAsControlNetworkPackage([new File(['a'], 'level.in1')], false)).toBe(true)
    expect(shouldImportAsControlNetworkPackage([new File(['a'], 'dini.dat')], false)).toBe(true)
    expect(shouldImportAsControlNetworkPackage([new File(['a'], 'monitor.csv')], false)).toBe(false)
    expect(
      shouldImportAsControlNetworkPackage(
        [new File(['a'], 'net.in2'), new File(['b'], 'known.txt')],
        true
      )
    ).toBe(true)
  })
})
