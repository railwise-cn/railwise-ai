import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  RwlicLicenseEngine,
  RwlicLicenseError,
  signRwlicLicense
} from './rwlic-license-engine.js'

function makeEd25519Keypair() {
  return generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
}

describe('Wave B3: Open Core offline Ed25519 .rwlic license engine', () => {
  it('keeps Community MIT core 100% unlocked offline by default with zero telemetry', () => {
    const engine = new RwlicLicenseEngine({ inMemory: true })
    const status = engine.getStatus()
    expect(status.edition).toBe('community')
    expect(status.openCoreCommunityUnlocked).toBe(true)
    expect(status.offlineOnly).toBe(true)
    expect(status.telemetryDisabled).toBe(true)
    expect(status.communityCapabilities.length).toBeGreaterThanOrEqual(7)
    expect(status.activeEntitlements).toEqual([])
  })

  it('verifies valid Ed25519 .rwlic, persists across restarts, and rejects tampering/untrusted keys/expiry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rwlic-test-'))
    try {
      const trusted = makeEd25519Keypair()
      const attacker = makeEd25519Keypair()
      let now = Date.parse('2027-01-02T00:00:00Z')

      const engine = new RwlicLicenseEngine({
        dataDir: dir,
        trustedPublicKeys: { 'rw-prod-2027': trusted.publicKey },
        nowMs: () => now
      })

      const validEnvelope = signRwlicLicense(
        {
          schemaVersion: 1,
          licenseId: 'RWLIC-2027-NB001',
          edition: 'enterprise',
          licenseeName: '宁波轨道监测研究院',
          organization: '宁波轨交工程监测中心',
          entitlements: ['ruiyan-geotech', 'ruijian-vision', 'cad-pro', 'enterprise-connectors'],
          maxSeats: 25,
          issuedAt: '2027-01-01T00:00:00Z',
          expiresAt: '2028-01-01T00:00:00Z',
          keyId: 'rw-prod-2027'
        },
        trusted.privateKey
      )

      // 1. Reject untrusted key
      const untrustedEnvelope = signRwlicLicense(
        { ...validEnvelope.payload, keyId: 'unknown-key' },
        attacker.privateKey,
        attacker.publicKey
      )
      expect(() => engine.importLicense(untrustedEnvelope)).toThrowError(RwlicLicenseError)

      // 2. Reject tampered payload
      const tampered = {
        ...validEnvelope,
        payload: { ...validEnvelope.payload, maxSeats: 9999 }
      }
      expect(() => engine.importLicense(tampered)).toThrowError(/signature verification failed/i)

      // 3. Accept valid Ed25519 license
      const imported = engine.importLicense(validEnvelope)
      expect(imported.edition).toBe('enterprise')
      expect(imported.licenseState).toBe('verified')
      expect(engine.hasEntitlement('ruijian-vision')).toBe(true)
      expect(engine.hasEntitlement('enterprise-connectors')).toBe(true)

      // 4. Reload persisted license from disk
      const reloaded = new RwlicLicenseEngine({
        dataDir: dir,
        trustedPublicKeys: { 'rw-prod-2027': trusted.publicKey },
        nowMs: () => now
      })
      expect(reloaded.getStatus().licenseId).toBe('RWLIC-2027-NB001')
      expect(reloaded.hasEntitlement('cad-pro')).toBe(true)

      // 5. After expiry, safely falls back to Community Edition without locking core features
      now = Date.parse('2028-06-01T00:00:00Z')
      const expiredStatus = reloaded.getStatus()
      expect(expiredStatus.edition).toBe('community')
      expect(expiredStatus.licenseState).toBe('expired')
      expect(expiredStatus.openCoreCommunityUnlocked).toBe(true)
      expect(expiredStatus.activeEntitlements).toEqual([])

      // 6. Clear returns clean community default
      const cleared = reloaded.clearLicense()
      expect(cleared.licenseState).toBe('community_default')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
