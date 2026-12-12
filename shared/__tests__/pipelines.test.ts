import { describe, expect, it } from 'vitest'
import {
  assertStepReady,
  BUNDLE_STEPS,
  CHARACTER_STEPS,
  getFirstAccessibleStep,
  isValidStepId,
  MODULAR_STEPS,
  MOTION_STEPS,
  nextStep,
  PROP_STEPS,
  resolveSteps,
  SCENE_STEPS,
  StepNotReadyError,
  STYLE_STEPS,
  UI_STEPS,
  WORKSHOP_PIPELINES,
  type CharacterProgress,
  type StepDef,
} from '../pipelines.js'

describe('shared/pipelines core resolution and gating helpers', () => {
  it('resolves linear and multi-prerequisite steps with clear Chinese locked reasons', () => {
    interface CustomProgress {
      a: boolean
      b: boolean
      c: boolean
    }
    const customSteps: readonly StepDef<CustomProgress, 'a' | 'b' | 'c'>[] = [
      { id: 'a', label: '步骤甲', isDone: (p) => p.a },
      { id: 'b', label: '步骤乙', isDone: (p) => p.b },
      { id: 'c', label: '步骤丙', requires: ['a', 'b'], isDone: (p) => p.c },
    ]

    const noneDone = resolveSteps(customSteps, { a: false, b: false, c: false })
    expect(noneDone).toEqual([
      { id: 'a', label: '步骤甲', state: 'ready' },
      { id: 'b', label: '步骤乙', state: 'ready' },
      { id: 'c', label: '步骤丙', state: 'locked', lockedReason: '请先完成「步骤甲」、「步骤乙」' },
    ])

    const onlyA = resolveSteps(customSteps, { a: true, b: false, c: false })
    expect(onlyA[2]).toEqual({
      id: 'c',
      label: '步骤丙',
      state: 'locked',
      lockedReason: '请先完成「步骤乙」',
    })

    const bothDone = resolveSteps(customSteps, { a: true, b: true, c: false })
    expect(bothDone[2]).toEqual({ id: 'c', label: '步骤丙', state: 'ready' })
    expect(bothDone[2].lockedReason).toBeUndefined()
  })

  it('enforces transitive & external prerequisite locks even if a downstream flag is already true', () => {
    // Corrupted/partial data: hasAnchors=true while hasMaster=false must keep all MOTION_STEPS locked
    const states = resolveSteps(MOTION_STEPS, {
      hasMaster: false,
      hasAnchors: true,
      hasActions: true,
    })

    expect(states.map((s) => [s.id, s.state])).toEqual([
      ['anchors', 'locked'],
      ['actions', 'locked'],
      ['refine', 'locked'],
      ['playtest', 'locked'],
    ])
    expect(states[0].lockedReason).toBe('请先在「人物工坊」完成「定妆」')
    expect(states[1].lockedReason).toBe('请先在「人物工坊」完成「定妆」')
  })

  it('handles unknown or cyclic prerequisites defensively without infinite recursion', () => {
    const cyclicSteps: readonly StepDef<{ ok: boolean }, 'x' | 'y'>[] = [
      { id: 'x', label: 'X', requires: ['y'], isDone: (p) => p.ok },
      { id: 'y', label: 'Y', requires: ['x'], isDone: (p) => p.ok },
    ]
    const resolved = resolveSteps(cyclicSteps, { ok: true })
    expect(resolved[0].state).toBe('locked')
    expect(resolved[1].state).toBe('locked')

    const unknownReq: readonly StepDef<Record<string, never>, 'only'>[] = [
      { id: 'only', label: '唯一', requires: ['missing' as 'only'], isDone: () => true },
    ]
    const resUnknown = resolveSteps(unknownReq, {})
    expect(resUnknown[0]).toEqual({
      id: 'only',
      label: '唯一',
      state: 'locked',
      lockedReason: '请先完成「missing」',
    })
  })

  it('assertStepReady passes for ready/done steps and throws StepNotReadyError for locked/unknown steps', () => {
    const empty: CharacterProgress = {
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
    }

    // Ready step succeeds and returns resolved step
    const master = assertStepReady(CHARACTER_STEPS, empty, 'master')
    expect(master).toEqual({ id: 'master', label: '定妆', state: 'ready' })

    // Locked step in MOTION_STEPS (without anchors after master) throws structured StepNotReadyError
    const afterMaster: CharacterProgress = {
      hasMaster: true,
      hasAnchors: false,
      hasActions: false,
    }
    expect(() => assertStepReady(MOTION_STEPS, afterMaster, 'actions')).toThrow(StepNotReadyError)
    try {
      assertStepReady(MOTION_STEPS, afterMaster, 'actions')
    } catch (err) {
      expect(err).toBeInstanceOf(StepNotReadyError)
      const e = err as StepNotReadyError
      expect(e.code).toBe('STEP_LOCKED')
      expect(e.stepId).toBe('actions')
      expect(e.stepLabel).toBe('动作生成')
      expect(e.lockedReason).toBe('请先完成「8 向锚点」')
      expect(e.message).toContain('动作生成')
      expect(e.message).toContain('8 向锚点')
    }

    // Already-done step is also allowed (e.g. re-generating an existing step)
    const doneMaster = assertStepReady(
      CHARACTER_STEPS,
      { hasMaster: true, hasAnchors: false, hasActions: false },
      'master'
    )
    expect(doneMaster.state).toBe('done')

    // Unknown step id throws STEP_NOT_FOUND
    try {
      assertStepReady(CHARACTER_STEPS, empty, 'nonexistent' as 'master')
      expect.unreachable('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(StepNotReadyError)
      expect((err as StepNotReadyError).code).toBe('STEP_NOT_FOUND')
    }
  })

  it('getFirstAccessibleStep returns first non-locked step or null when all steps are locked', () => {
    const blank = resolveSteps(CHARACTER_STEPS, {
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
    })
    expect(getFirstAccessibleStep(blank)?.id).toBe('design')

    const allLockedMotion = resolveSteps(MOTION_STEPS, {
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
    })
    expect(getFirstAccessibleStep(allLockedMotion)).toBeNull()

    // Returns first non-locked step even when earlier steps are locked
    expect(
      getFirstAccessibleStep([
        { id: 'first', label: 'First', state: 'locked', lockedReason: 'locked' },
        { id: 'second', label: 'Second', state: 'ready' },
        { id: 'third', label: 'Third', state: 'done' },
      ])?.id
    ).toBe('second')
  })

  it('isValidStepId validates route step parameters strictly', () => {
    expect(isValidStepId(CHARACTER_STEPS, 'design')).toBe(true)
    expect(isValidStepId(CHARACTER_STEPS, 'portrait')).toBe(true)
    expect(isValidStepId(CHARACTER_STEPS, 'master')).toBe(true)
    expect(isValidStepId(CHARACTER_STEPS, 'refine')).toBe(false)
    expect(isValidStepId(MOTION_STEPS, 'anchors')).toBe(true)
    expect(isValidStepId(MOTION_STEPS, 'refine')).toBe(true)
    expect(isValidStepId(MOTION_STEPS, 'master')).toBe(false)
    expect(isValidStepId(STYLE_STEPS, 'benchmark')).toBe(true)
    expect(isValidStepId(STYLE_STEPS, 'pitch')).toBe(true)
    expect(isValidStepId(STYLE_STEPS, 'master')).toBe(false)
  })
})

describe('shared/pipelines Character & Motion split rules & nextStep', () => {
  it('CHARACTER_STEPS: design -> portrait (optional) -> master are all unlocked from start', () => {
    const fresh = resolveSteps(CHARACTER_STEPS, {
      hasBible: false,
      hasPortrait: false,
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
    })
    expect(fresh.map((s) => [s.id, s.state, Boolean(s.optional)])).toEqual([
      ['design', 'ready', false],
      ['portrait', 'ready', true],
      ['master', 'ready', false],
    ])
    expect(nextStep(fresh, 'design')?.id).toBe('master')
  })

  it('MOTION_STEPS: unlocks refine & anchors after master while keeping actions & playtest locked until anchors', () => {
    const afterMaster = resolveSteps(MOTION_STEPS, {
      hasMaster: true,
      hasAnchors: false,
      hasActions: false,
    })

    expect(afterMaster).toEqual([
      { id: 'anchors', label: '8 向锚点', state: 'ready' },
      { id: 'actions', label: '动作生成', state: 'locked', lockedReason: '请先完成「8 向锚点」' },
      { id: 'refine', label: '精修校准', state: 'ready', optional: true },
      { id: 'playtest', label: '试玩导出', state: 'locked', lockedReason: '请先完成「8 向锚点」' },
    ])

    // refine passes server gate as soon as master exists
    expect(
      assertStepReady(
        MOTION_STEPS,
        { hasMaster: true, hasAnchors: false, hasActions: false },
        'refine'
      ).state
    ).toBe('ready')

    expect(nextStep(afterMaster)?.id).toBe('anchors')
    expect(nextStep(afterMaster, 'anchors')).toBeNull()
    expect(nextStep(afterMaster, 'refine')).toBeNull()
  })

  it('MOTION_STEPS: unlocks playtest immediately after anchors and skips optional refine in nextStep', () => {
    const afterAnchors = resolveSteps(MOTION_STEPS, {
      hasMaster: true,
      hasAnchors: true,
      hasActions: false,
    })

    expect(afterAnchors.map((s) => [s.id, s.state, Boolean(s.optional)])).toEqual([
      ['anchors', 'done', false],
      ['actions', 'ready', false],
      ['refine', 'ready', true],
      ['playtest', 'ready', false],
    ])

    expect(
      assertStepReady(
        MOTION_STEPS,
        { hasMaster: true, hasAnchors: true, hasActions: false },
        'playtest'
      ).state
    ).toBe('ready')

    expect(nextStep(afterAnchors)?.id).toBe('actions')
    expect(nextStep(afterAnchors, 'anchors')?.id).toBe('actions')
    expect(nextStep(afterAnchors, 'actions')?.id).toBe('playtest')
    expect(nextStep(afterAnchors, 'refine')?.id).toBe('playtest')
    expect(nextStep(afterAnchors, 'playtest')).toBeNull()
  })

  it('MOTION_STEPS: steps sequentially through already-done non-optional steps and returns null at the end', () => {
    const allDone = resolveSteps(MOTION_STEPS, {
      hasMaster: true,
      hasAnchors: true,
      hasActions: true,
      hasRefined: false,
      hasExported: true,
    })

    expect(nextStep(allDone)).toBeNull()
    expect(nextStep(allDone, 'anchors')?.id).toBe('actions')
    expect(nextStep(allDone, 'actions')?.id).toBe('playtest')
    expect(nextStep(allDone, 'refine')?.id).toBe('playtest')
    expect(nextStep(allDone, 'playtest')).toBeNull()
    expect(nextStep(allDone, 'unknown' as 'anchors')).toBeNull()
  })
})

describe('shared/pipelines all 8 workshop definitions', () => {
  it('registers all 8 workshops in WORKSHOP_PIPELINES', () => {
    expect(Object.keys(WORKSHOP_PIPELINES).sort()).toEqual([
      'bundle',
      'character',
      'modular',
      'motion',
      'prop',
      'scene',
      'style',
      'ui',
    ])
    expect(WORKSHOP_PIPELINES.character).toBe(CHARACTER_STEPS)
    expect(WORKSHOP_PIPELINES.motion).toBe(MOTION_STEPS)
    expect(WORKSHOP_PIPELINES.style).toBe(STYLE_STEPS)
    expect(WORKSHOP_PIPELINES.modular).toBe(MODULAR_STEPS)
    expect(WORKSHOP_PIPELINES.scene).toBe(SCENE_STEPS)
    expect(WORKSHOP_PIPELINES.prop).toBe(PROP_STEPS)
    expect(WORKSHOP_PIPELINES.ui).toBe(UI_STEPS)
    expect(WORKSHOP_PIPELINES.bundle).toBe(BUNDLE_STEPS)
  })

  it('STYLE_STEPS: start -> iterate (optional) -> benchmark -> lock -> pitch (optional, req benchmark)', () => {
    const s0 = resolveSteps(STYLE_STEPS, {
      hasStart: false,
      hasIterated: false,
      hasBenchmark: false,
      isLocked: false,
      hasPitch: false,
    })
    expect(s0.map((s) => [s.id, s.state, Boolean(s.optional)])).toEqual([
      ['start', 'ready', false],
      ['iterate', 'locked', true],
      ['benchmark', 'locked', false],
      ['lock', 'locked', false],
      ['pitch', 'locked', true],
    ])
    expect(s0[1].lockedReason).toBe('请先完成「起点」')
    expect(s0[2].lockedReason).toBe('请先完成「起点」')
    expect(s0[3].lockedReason).toBe('请先完成「试样」')
    expect(s0[4].lockedReason).toBe('请先完成「试样」')

    const s1 = resolveSteps(STYLE_STEPS, {
      hasStart: true,
      hasIterated: false,
      hasBenchmark: false,
      isLocked: false,
      hasPitch: false,
    })
    expect(s1.map((s) => [s.id, s.state, Boolean(s.optional)])).toEqual([
      ['start', 'done', false],
      ['iterate', 'ready', true],
      ['benchmark', 'ready', false],
      ['lock', 'locked', false],
      ['pitch', 'locked', true],
    ])
    expect(nextStep(s1, 'start')?.id).toBe('benchmark')

    const s2 = resolveSteps(STYLE_STEPS, {
      hasStart: true,
      hasIterated: true,
      hasBenchmark: true,
      isLocked: true,
      hasPitch: true,
    })
    expect(s2.map((s) => [s.id, s.state])).toEqual([
      ['start', 'done'],
      ['iterate', 'done'],
      ['benchmark', 'done'],
      ['lock', 'done'],
      ['pitch', 'done'],
    ])
  })

  it('MODULAR_STEPS: bodies & parts unlocked from start, compose requires bodies only', () => {
    const s0 = resolveSteps(MODULAR_STEPS, {
      hasBodies: false,
      hasParts: false,
      hasComposites: false,
    })
    expect(s0.map((s) => [s.id, s.state])).toEqual([
      ['bodies', 'ready'],
      ['parts', 'ready'],
      ['compose', 'locked'],
    ])
    expect(s0[2].lockedReason).toBe('请先完成「素体」')

    // Having only parts still keeps compose locked
    const onlyParts = resolveSteps(MODULAR_STEPS, {
      hasBodies: false,
      hasParts: true,
      hasComposites: false,
    })
    expect(onlyParts[2].state).toBe('locked')

    // Having bodies unlocks compose even without parts
    const withBodies = resolveSteps(MODULAR_STEPS, {
      hasBodies: true,
      hasParts: false,
      hasComposites: false,
    })
    expect(withBodies.map((s) => [s.id, s.state])).toEqual([
      ['bodies', 'done'],
      ['parts', 'ready'],
      ['compose', 'ready'],
    ])
  })

  it('SCENE_STEPS: master -> layers (req master) & playtest (req master)', () => {
    const s0 = resolveSteps(SCENE_STEPS, { hasMaster: false, hasLayers: false })
    expect(s0.map((s) => [s.id, s.state])).toEqual([
      ['master', 'ready'],
      ['layers', 'locked'],
      ['playtest', 'locked'],
    ])

    const s1 = resolveSteps(SCENE_STEPS, { hasMaster: true, hasLayers: false })
    expect(s1.map((s) => [s.id, s.state])).toEqual([
      ['master', 'done'],
      ['layers', 'ready'],
      ['playtest', 'ready'],
    ])
    expect(nextStep(s1, 'master')?.id).toBe('layers')
    expect(nextStep(s1, 'layers')?.id).toBe('playtest')
  })

  it('PROP_STEPS: create -> inspect (req create) & export (req create)', () => {
    const s0 = resolveSteps(PROP_STEPS, { hasProps: false })
    expect(s0.map((s) => [s.id, s.state])).toEqual([
      ['create', 'ready'],
      ['inspect', 'locked'],
      ['export', 'locked'],
    ])
    expect(s0[1].lockedReason).toBe('请先完成「创作与变体」')
    expect(s0[2].lockedReason).toBe('请先完成「创作与变体」')

    const s1 = resolveSteps(PROP_STEPS, { hasProps: true, hasInspected: true, hasExported: false })
    expect(s1.map((s) => [s.id, s.state])).toEqual([
      ['create', 'done'],
      ['inspect', 'done'],
      ['export', 'ready'],
    ])
    expect(nextStep(s1, 'create')?.id).toBe('export')
  })

  it('UI_STEPS: create -> preview (req create) & export (req create)', () => {
    const s0 = resolveSteps(UI_STEPS, { hasAssets: false })
    expect(s0.map((s) => [s.id, s.state])).toEqual([
      ['create', 'ready'],
      ['preview', 'locked'],
      ['export', 'locked'],
    ])
    expect(s0[1].lockedReason).toBe('请先完成「生成」')

    const s1 = resolveSteps(UI_STEPS, { hasAssets: true })
    expect(s1.map((s) => [s.id, s.state])).toEqual([
      ['create', 'done'],
      ['preview', 'ready'],
      ['export', 'ready'],
    ])
  })

  it('BUNDLE_STEPS: audit, grade, export are all unlocked from the start', () => {
    const s0 = resolveSteps(BUNDLE_STEPS, { hasAudit: false, hasGrade: false })
    expect(s0.map((s) => [s.id, s.state])).toEqual([
      ['audit', 'ready'],
      ['grade', 'ready'],
      ['export', 'ready'],
    ])
    expect(nextStep(s0)?.id).toBe('audit')
    expect(nextStep(s0, 'audit')?.id).toBe('grade')
    expect(nextStep(s0, 'grade')?.id).toBe('export')
    expect(nextStep(s0, 'export')).toBeNull()
  })
})
