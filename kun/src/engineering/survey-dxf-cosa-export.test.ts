import { describe, expect, it } from 'vitest'
import { buildCosaIn3Text, buildSouthCassDatText } from './survey-dxf-cosa-export.js'
import { parseUniversalKnownPointsText } from './survey-universal-import.js'

describe('survey-dxf-cosa-export — South CASS .dat & COSA .in3 3D exports', () => {
  it('exports South CASS .dat in exact PointId,Code,East(Y),North(X),Elevation order and round-trips cleanly', () => {
    const points = [
      { id: 'CP01', code: 'KZD', x: 3320123.4567, y: 501234.5678, height: 45.6789 },
      { id: 'CP02', code: 'CP3', x: 3320245.8901, y: 501390.1234, height: 46.1234 },
      { id: 'TP03', x: 3320300.0, y: 501450.5, height: 44.9 }
    ]

    const dat = buildSouthCassDatText(points)
    const lines = dat.trim().split(/\r?\n/)
    expect(lines).toHaveLength(3)
    // Verify exact CASS standard column order: 点名,编码,Y(东),X(北),H(高程)
    expect(lines[0]).toBe('CP01,KZD,501234.5678,3320123.4567,45.6789')
    expect(lines[1]).toBe('CP02,CP3,501390.1234,3320245.8901,46.1234')
    expect(lines[2]).toBe('TP03,,501450.5000,3320300.0000,44.9000')

    // Round-trip through universal importer (South CASS 5-column parser)
    const parsed = parseUniversalKnownPointsText(dat)
    expect(parsed.planeKnownPoints).toHaveLength(3)
    expect(parsed.planeKnownPoints[0]).toEqual({
      id: 'CP01',
      x: 3320123.4567,
      y: 501234.5678,
      height: 45.6789
    })
    expect(parsed.heightBenchmarks[1]).toEqual({ id: 'CP02', height: 46.1234 })
  })

  it('exports COSA .in3 3D control network file with 3D terrestrial observations and GNSS baselines', () => {
    const in3 = buildCosaIn3Text({
      projectName: 'HSR-CPIII-3D',
      priors: {
        directionSigmaArcSec: 1.0,
        zenithSigmaArcSec: 2.0,
        distanceFixedMm: 1.0,
        distancePpm: 1.0,
        instrumentCenteringMm: 0.5,
        targetCenteringMm: 0.5,
        refractionK: 0.14
      },
      knownPoints: [
        { id: 'CPI01', x: 3320000, y: 500000, height: 32.5, fixedPlane: true, fixedHeight: true },
        { id: 'CPI02', x: 3320400, y: 500120, height: 34.12, fixedPlane: true, fixedHeight: true }
      ],
      stations: [
        {
          stationId: 'FS01',
          instrumentHeightM: 1.525,
          observations: [
            {
              targetId: 'CPI01',
              directionRad: 0,
              zenithRad: (89.5 * Math.PI) / 180,
              slopeDistanceM: 120.45678,
              targetHeightM: 1.3
            },
            {
              targetId: 'CP3_01',
              directionRad: (45.25 * Math.PI) / 180,
              zenithRad: (90.25 * Math.PI) / 180,
              slopeDistanceM: 85.12345,
              targetHeightM: 1.3
            }
          ]
        }
      ],
      gnssBaselines: [
        { from: 'CPI01', to: 'CPI02', dx: 400.0012, dy: 119.9985, dz: 1.6203, sigmaXMm: 2.5, sigmaYMm: 2.5, sigmaZMm: 4.0 }
      ]
    })

    expect(in3).toContain('; HSR-CPIII-3D - COSA 3D Control Network (.in3)')
    expect(in3).toContain('1.00,2.00,1.00,1.00,0.50,0.50,0.140')
    expect(in3).toContain('CPI01,3320000.0000,500000.0000,32.5000,1,1')
    expect(in3).toContain('FS01,1.5250')
    expect(in3).toContain('CP3_01,L,45.150000')
    expect(in3).toContain('CP3_01,Z,90.150000,1.3000')
    expect(in3).toContain('CP3_01,S,85.12345,1.3000')
    expect(in3).toContain('[GNSS_BASELINES]')
    expect(in3).toContain('CPI01,CPI02,400.00120,119.99850,1.62030,2.50,2.50,4.00')
  })
})
