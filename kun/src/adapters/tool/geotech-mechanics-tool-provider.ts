import { z } from 'zod'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  evaluatePitBaseStability,
  solveFoundationPitMMethod,
  solveShieldTunnelSettlement,
  solveSlopeStabilitySlices
} from '../../engineering/geotech-monitoring-mechanics.js'

const shieldSchema = z.object({
  tunnelDiameterM: z.number().positive(),
  axisDepthM: z.number().positive(),
  evalDepthM: z.number().min(0).optional(),
  poissonRatio: z.number().min(0.1).lt(0.5).optional(),
  groundLossPct: z.number().positive().max(25).optional(),
  centerOffsetM: z.number().optional(),
  controlLimitMm: z.number().positive().optional(),
  observations: z.array(z.object({ offsetM: z.number(), settlementMm: z.number() })).max(200).optional()
}).strict()

const pitMMethodSchema = z.object({
  excavationDepthM: z.number().positive(),
  embedmentDepthM: z.number().positive(),
  wallEiKnM2PerM: z.number().positive(),
  soilUnitWeightKnM3: z.number().positive(),
  cohesionKpa: z.number().min(0),
  frictionAngleDeg: z.number().min(0).max(55),
  surchargeKpa: z.number().min(0).optional(),
  initialMKnPerM4: z.number().positive(),
  toeCondition: z.enum(['hinged', 'fixed']).optional(),
  elementCount: z.number().int().min(12).max(48).optional(),
  struts: z
    .array(
      z.object({
        depthM: z.number().min(0),
        stiffnessKnPerM2: z.number().positive(),
        prestressKnPerM: z.number().optional(),
        measuredForceKnPerM: z.number().optional()
      })
    )
    .max(12)
    .optional(),
  measuredInclinometer: z
    .array(z.object({ depthM: z.number().min(0), deflectionMm: z.number() }))
    .max(200)
    .optional()
}).strict()

const pitBaseSchema = z.object({
  safetyGrade: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  excavationDepthM: z.number().positive(),
  embedmentDepthM: z.number().positive(),
  unitWeightAboveKnM3: z.number().positive(),
  unitWeightBelowKnM3: z.number().positive(),
  cohesionKpa: z.number().min(0),
  frictionAngleDeg: z.number().min(0).max(55),
  surchargeKpa: z.number().min(0).optional(),
  artesianUplift: z
    .object({
      soilCoverThicknessM: z.number().positive(),
      coverUnitWeightKnM3: z.number().positive(),
      artesianHeadAboveAquiferTopM: z.number().positive(),
      waterUnitWeightKnM3: z.number().positive().optional()
    })
    .optional(),
  pipingSeepage: z
    .object({
      headDifferenceM: z.number().positive(),
      saturatedUnitWeightKnM3: z.number().positive(),
      cutoffEmbedmentM: z.number().positive().optional(),
      waterUnitWeightKnM3: z.number().positive().optional()
    })
    .optional()
}).strict()

const slopeSchema = z.object({
  safetyGrade: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  slopeHeightM: z.number().positive(),
  slopeAngleDeg: z.number().min(10).max(80),
  unitWeightKnM3: z.number().positive(),
  cohesionKpa: z.number().min(0),
  frictionAngleDeg: z.number().min(0).max(55),
  porePressureRatioRu: z.number().min(0).max(0.55).optional(),
  crestSurchargeKpa: z.number().min(0).optional(),
  sliceCount: z.number().int().min(10).max(60).optional(),
  slipCircle: z
    .object({
      centerX: z.number(),
      centerY: z.number(),
      radiusM: z.number().positive()
    })
    .optional()
}).strict()

export function buildGeotechMechanicsToolProviders(): CapabilityToolProvider[] {
  const shieldTool = LocalToolHost.defineTool({
    name: 'geotech_shield_settlement',
    description:
      'Deterministic shield tunnel ground/subsurface settlement calculation and inverse back-analysis using Loganathan-Poulos (1998) and equivalent Peck trough models. Outputs grounded reportFields and SVG profile.',
    inputSchema: z.toJSONSchema(shieldSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = shieldSchema.parse(rawArgs)
        const result = solveShieldTunnelSettlement(parsed)
        const { svgChart: _svg, ...compact } = result
        return { output: { ...compact, hasSvgChart: true } }
      } catch (error) {
        return { output: { error: error instanceof Error ? error.message : String(error) }, isError: true }
      }
    }
  })

  const pitMMethodTool = LocalToolHost.defineTool({
    name: 'geotech_pit_m_method',
    description:
      'Deterministic JGJ 120 foundation pit m-method elastic-beam FEM analysis and servo back-analysis calibrating subgrade coefficient m against measured inclinometer & strut force profiles.',
    inputSchema: z.toJSONSchema(pitMMethodSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = pitMMethodSchema.parse(rawArgs)
        const result = solveFoundationPitMMethod(parsed)
        const { svgChart: _svg, ...compact } = result
        return { output: { ...compact, hasSvgChart: true } }
      } catch (error) {
        return { output: { error: error instanceof Error ? error.message : String(error) }, isError: true }
      }
    }
  })

  const pitBaseTool = LocalToolHost.defineTool({
    name: 'geotech_pit_base_stability',
    description:
      'Deterministic JGJ 120 foundation pit basal heave (Kb), artesian water uplift / 突涌 (Kw), and piping / seepage stability (Kp) verification.',
    inputSchema: z.toJSONSchema(pitBaseSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = pitBaseSchema.parse(rawArgs)
        return { output: evaluatePitBaseStability(parsed) }
      } catch (error) {
        return { output: { error: error instanceof Error ? error.message : String(error) }, isError: true }
      }
    }
  })

  const slopeTool = LocalToolHost.defineTool({
    name: 'geotech_slope_stability',
    description:
      'Deterministic GB 50330 slope stability slice solver (Swedish Fellenius & Simplified Bishop methods) with automatic critical slip circle search.',
    inputSchema: z.toJSONSchema(slopeSchema),
    policy: 'auto',
    shouldAdvertiseInCatalog: () => true,
    execute: async (rawArgs) => {
      try {
        const parsed = slopeSchema.parse(rawArgs)
        const result = solveSlopeStabilitySlices(parsed)
        const { svgChart: _svg, ...compact } = result
        return { output: { ...compact, hasSvgChart: true } }
      } catch (error) {
        return { output: { error: error instanceof Error ? error.message : String(error) }, isError: true }
      }
    }
  })

  return [
    {
      id: 'geotech-mechanics',
      kind: 'built-in',
      enabled: true,
      available: true,
      tools: [shieldTool, pitMMethodTool, pitBaseTool, slopeTool]
    }
  ]
}
