import { describe, expect, it } from 'vitest'
import {
  getFirstAccessibleStep,
  MODULAR_STEPS,
  nextStep,
  resolveSteps,
} from '@shared/pipelines'
import { adaptModularFusionAudit } from '@/components/AuditBanner'
import { getRetinaPhysicalCssSize } from '@/lib/iconExport'
import { createDefaultPaperDollRig } from '@/lib/paperDollRig'
import { resolveActiveModule } from '@/shell/AppShell'

describe('Modular Workshop UI helpers & pipeline gating', () => {
  it('locks compose step until at least one base body exists and unlocks automatically once created', () => {
    const emptyResolved = resolveSteps(MODULAR_STEPS, {
      hasBodies: false,
      hasParts: false,
      hasComposites: false,
    })
    expect(emptyResolved.find((s) => s.id === 'bodies')?.state).toBe('ready')
    expect(emptyResolved.find((s) => s.id === 'parts')?.state).toBe('ready')
    expect(emptyResolved.find((s) => s.id === 'compose')?.state).toBe('locked')
    expect(getFirstAccessibleStep(emptyResolved)?.id).toBe('bodies')

    const withBody = resolveSteps(MODULAR_STEPS, {
      hasBodies: true,
      hasParts: false,
      hasComposites: false,
    })
    expect(withBody.find((s) => s.id === 'bodies')?.state).toBe('done')
    expect(withBody.find((s) => s.id === 'compose')?.state).toBe('ready')
    expect(nextStep(withBody, 'bodies')?.id).toBe('parts')
    expect(nextStep(withBody, 'parts')?.id).toBe('compose')
  })

  it('obeys L-013 Retina physical CSS pixel conversion for 128/64/32px inventory icons', () => {
    expect(getRetinaPhysicalCssSize(128, 2)).toBe(64)
    expect(getRetinaPhysicalCssSize(64, 2)).toBe(32)
    expect(getRetinaPhysicalCssSize(32, 2)).toBe(16)
    expect(getRetinaPhysicalCssSize(128, 1)).toBe(128)
    expect(getRetinaPhysicalCssSize(64, 3)).toBe(21.33)
  })

  it('adapts ModularFusionAudit into unified AuditBanner report with missing parts', () => {
    const report = adaptModularFusionAudit({
      proportionLockScore: 92,
      fusionNaturalnessScore: 88,
      partFidelityScore: 76,
      passed: false,
      missingParts: ['头盔'],
      summary: '披风与护甲贴合良好，但漏画头盔',
      suggestions: ['补充头盔描边细节'],
    })
    expect(report.kind).toBe('modular_fusion')
    expect(report.verdict).toBe('fail')
    expect(report.metrics).toHaveLength(3)
    expect(report.issues).toHaveLength(1)
    expect(report.issues[0].message).toContain('头盔')
  })

  it('seeds default PaperDollRig from modular bodies and parts cleanly', () => {
    const rig = createDefaultPaperDollRig(
      [
        {
          version: 1,
          id: 'body_1',
          name: '女骑士素体',
          stylePackId: 's1',
          bodyType: 'female_standard',
          prompt: '',
          imageFile: 'image.png',
          createdAt: '2026-12-11T00:00:00Z',
          updatedAt: '2026-12-11T00:00:00Z',
        },
      ],
      [
        {
          version: 1,
          id: 'part_w1',
          name: '星耀长剑',
          slot: 'weapon_main',
          stylePackId: 's1',
          prompt: 'sword',
          imageFile: 'image.png',
          createdAt: '2026-12-11T00:00:00Z',
          updatedAt: '2026-12-11T00:00:00Z',
        },
      ]
    )
    expect(rig.baseBodyId).toBe('body_1')
    expect(rig.equippedPartIds.weapon_main).toBe('part_w1')
    expect(rig.sockets.weapon_main.zIndex).toBeGreaterThan(0)
    expect(rig.sockets.cloak.zIndex).toBeLessThan(0)
  })

  it('resolves active nav module cleanly for dedicated workshop routes without :workshop param', () => {
    expect(resolveActiveModule('/g/game_1/modular')).toBe('modular')
    expect(resolveActiveModule('/g/game_1/modular/bodies')).toBe('modular')
    expect(resolveActiveModule('/g/game_1/modular/body_1/compose')).toBe('modular')
    expect(resolveActiveModule('/g/game_1/character/hero_1/actions')).toBe('character')
    expect(resolveActiveModule('/g/game_1/scene', 'scene')).toBe('scene')
    expect(resolveActiveModule('/g/game_1/bundle/audit')).toBe('bundle')
    expect(resolveActiveModule('/styles/s1/benchmark')).toBe('style')
    expect(resolveActiveModule('/demo/modular')).toBe('modular')
    expect(resolveActiveModule('/demo/style')).toBe('style')
  })
})
