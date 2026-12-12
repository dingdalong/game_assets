import { describe, expect, it } from 'vitest'
import { CHARACTER_STEPS, MOTION_STEPS, resolveSteps } from '@shared/pipelines'
import { DIRECTIONS_8 } from '@shared/types'
import { summarizeCharacterProgress } from '@shared/character'
import { createPixelBuffer } from '@shared/pixelCore'
import { DEMO_PRESETS } from '@/lib/demoSprites'
import {
  buildDemoCharacterBundle,
  runLocalDemoMasterAudit,
} from '../demoSource'

describe('demoSource — pure-browser isomorphic CharacterView', () => {
  it('converts every DemoPreset into a server-isomorphic CharacterView with all 5 steps unlocked', () => {
    for (const preset of DEMO_PRESETS) {
      const bundle = buildDemoCharacterBundle({ preset })
      const { view } = bundle

      expect(view.isDemo).toBe(true)
      expect(view.id).toBe(`demo:${preset.id}`)
      expect(view.name).toBe(preset.bible.name)
      expect(view.master).not.toBeNull()
      expect(view.master?.versionId).toContain(preset.id)
      expect(view.master?.imageUrl).toBeTruthy()
      expect(view.master?.chromaSource).toBeTruthy()

      // All 8 directions present in anchors & activeVersions
      for (const dir of DIRECTIONS_8) {
        expect(view.anchors[dir]).toBeDefined()
        expect(view.activeVersions.anchors[dir]).toBeTruthy()
      }

      // Walk action populated with canonical directions
      expect(view.actions.walk).toBeDefined()
      expect(Object.keys(view.actions.walk || {}).length).toBeGreaterThanOrEqual(5)
      expect(view.versions.length).toBeGreaterThan(5)

      // Progress & pipeline step resolution match shared/pipelines.ts
      const progress = summarizeCharacterProgress(view)
      expect(view.progress).toEqual(progress)
      expect(progress.hasMaster).toBe(true)
      expect(progress.hasAnchors).toBe(true)
      expect(progress.hasActions).toBe(true)

      const charResolved = resolveSteps(CHARACTER_STEPS, view.progress)
      expect(charResolved).toHaveLength(3)
      for (const step of charResolved) {
        expect(step.state).not.toBe('locked')
      }
      expect(charResolved.find((s) => s.id === 'design')?.state).toBe('done')
      expect(charResolved.find((s) => s.id === 'portrait')?.state).toBe('ready')
      expect(charResolved.find((s) => s.id === 'master')?.state).toBe('done')

      const motionResolved = resolveSteps(MOTION_STEPS, view.progress)
      expect(motionResolved).toHaveLength(4)
      for (const step of motionResolved) {
        expect(step.state).not.toBe('locked')
      }
      expect(motionResolved.find((s) => s.id === 'anchors')?.state).toBe('done')
      expect(motionResolved.find((s) => s.id === 'actions')?.state).toBe('done')
      expect(motionResolved.find((s) => s.id === 'refine')?.state).toBe('ready')
      expect(motionResolved.find((s) => s.id === 'playtest')?.state).toBe('ready')
    }
  })

  it('reflects in-memory local edits (calibrations, frame offsets, pixel overrides) in progress and view', () => {
    const preset = DEMO_PRESETS[0]
    const overrideBuf = createPixelBuffer(32, 32)
    overrideBuf.data[0] = 255
    overrideBuf.data[3] = 255

    const bundle = buildDemoCharacterBundle({
      preset,
      edits: {
        name: '自定义演示武神',
        frameOverrides: {
          'walk:S:0': overrideBuf,
        },
        actionOffsets: {
          walk: {
            S: [{ dx: 2, dy: -1 }],
          },
        },
        calibrations: {
          master: {
            coreTopNorm: 0.14,
            coreBottomNorm: 0.9,
            pivotXNorm: 0.5,
            source: 'manual',
            updatedAt: '2026-12-11T00:00:00.000Z',
          },
          anchors: {},
          actions: {},
        },
      },
    })

    expect(bundle.view.name).toBe('自定义演示武神')
    expect(bundle.view.progress.hasRefined).toBe(true)
    expect(bundle.view.actions.walk?.S?.overrideUrls[0]).toBeTruthy()
    expect(bundle.view.actionOffsets.walk?.S?.[0]).toEqual({ dx: 2, dy: -1 })

    const resolved = resolveSteps(MOTION_STEPS, bundle.view.progress)
    expect(resolved.find((s) => s.id === 'refine')?.state).toBe('done')
  })

  it('runs pure-browser $0 master entry audit cleanly on both padded and clipped sprites', () => {
    const padded = createPixelBuffer(64, 64)
    for (let y = 12; y < 56; y++) {
      for (let x = 18; x < 46; x++) {
        const p = (y * 64 + x) * 4
        padded.data[p] = 120
        padded.data[p + 1] = 180
        padded.data[p + 2] = 220
        padded.data[p + 3] = 255
      }
    }
    const okAudit = runLocalDemoMasterAudit(padded)
    expect(okAudit.strictPass).toBe(true)
    expect(okAudit.issues).toHaveLength(0)

    const clipped = createPixelBuffer(64, 64)
    for (let y = 0; y < 64; y++) {
      for (let x = 20; x < 44; x++) {
        const p = (y * 64 + x) * 4
        clipped.data[p] = 200
        clipped.data[p + 3] = 255
      }
    }
    const warnAudit = runLocalDemoMasterAudit(clipped)
    expect(warnAudit.strictPass).toBe(false)
    expect(warnAudit.issues.length).toBeGreaterThan(0)
  })
})
