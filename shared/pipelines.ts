/**
 * Single source of truth for all 8 workshop pipelines, step prerequisites,
 * progress resolution, next-step navigation, and server-side step gating.
 *
 * Consumed by both frontend (StepRail, AssetList progress dots, route guards)
 * and backend (tRPC procedures, jobEngine prepare gates).
 */

import type { JobWorkshopKind } from './jobs.js'

export type WorkshopKind = JobWorkshopKind

export type StepState = 'done' | 'ready' | 'locked'

export interface StepDef<P, Id extends string = string> {
  readonly id: Id
  readonly label: string
  readonly requires?: readonly Id[]
  readonly optional?: boolean
  /** Optional external prerequisite check (e.g. Motion Workshop requiring Character Master). */
  readonly lockedReason?: (progress: P) => string | null
  readonly isDone: (progress: P) => boolean
}

export interface ResolvedStep<Id extends string = string> {
  id: Id
  label: string
  state: StepState
  optional?: boolean
  lockedReason?: string
}

export class StepNotReadyError extends Error {
  readonly code: 'STEP_NOT_FOUND' | 'STEP_LOCKED'
  readonly stepId: string
  readonly stepLabel?: string
  readonly lockedReason?: string

  constructor(params: {
    code: 'STEP_NOT_FOUND' | 'STEP_LOCKED'
    stepId: string
    stepLabel?: string
    lockedReason?: string
    message: string
  }) {
    super(params.message)
    this.name = 'StepNotReadyError'
    this.code = params.code
    this.stepId = params.stepId
    this.stepLabel = params.stepLabel
    this.lockedReason = params.lockedReason
  }
}

function formatMissingPrerequisites(labels: readonly string[]): string {
  if (labels.length === 1) {
    return `请先完成「${labels[0]}」`
  }
  return `请先完成${labels.map((label) => `「${label}」`).join('、')}`
}

/**
 * Evaluate each step's state (`done` / `ready` / `locked`) against current asset progress.
 * A step is `locked` whenever any of its `requires` prerequisites is not resolved as `done`
 * (including transitive prerequisite locks and cyclic guards).
 */
export function resolveSteps<P, Id extends string>(
  steps: readonly StepDef<P, Id>[],
  progress: P
): ResolvedStep<Id>[] {
  const stepById = new Map<Id, StepDef<P, Id>>()
  for (const step of steps) {
    stepById.set(step.id, step)
  }

  const cache = new Map<Id, ResolvedStep<Id>>()

  const resolveOne = (step: StepDef<P, Id>, visiting: Set<Id>): ResolvedStep<Id> => {
    const cached = cache.get(step.id)
    if (cached) return cached

    visiting.add(step.id)
    const missingLabels: string[] = []

    if (step.requires && step.requires.length > 0) {
      for (const reqId of step.requires) {
        const reqDef = stepById.get(reqId)
        if (!reqDef) {
          missingLabels.push(reqId)
          continue
        }
        if (visiting.has(reqId)) {
          missingLabels.push(reqDef.label)
          continue
        }
        const reqResolved = resolveOne(reqDef, visiting)
        if (reqResolved.state !== 'done') {
          missingLabels.push(reqDef.label)
        }
      }
    }

    visiting.delete(step.id)

    const customLockedReason = step.lockedReason?.(progress) ?? null
    let resolved: ResolvedStep<Id>
    if (customLockedReason || missingLabels.length > 0) {
      resolved = {
        id: step.id,
        label: step.label,
        state: 'locked',
        ...(step.optional ? { optional: true } : {}),
        lockedReason: customLockedReason ?? formatMissingPrerequisites(missingLabels),
      }
    } else {
      resolved = {
        id: step.id,
        label: step.label,
        state: step.isDone(progress) ? 'done' : 'ready',
        ...(step.optional ? { optional: true } : {}),
      }
    }

    cache.set(step.id, resolved)
    return resolved
  }

  return steps.map((step) => resolveOne(step, new Set<Id>()))
}

/**
 * Return the recommended next non-optional step to navigate to.
 * - When `currentId` is omitted: returns the first non-optional `ready` step (or `null` if all done/locked).
 * - When `currentId` is provided: looks strictly after `currentId`, preferring the first non-optional
 *   `ready` step and falling back to the first non-optional `done` step; returns `null` if none are unlocked.
 */
export function nextStep<Id extends string>(
  states: readonly ResolvedStep<Id>[],
  currentId?: Id
): ResolvedStep<Id> | null {
  if (currentId === undefined) {
    return states.find((s) => !s.optional && s.state === 'ready') ?? null
  }
  const currentIndex = states.findIndex((s) => s.id === currentId)
  if (currentIndex < 0) return null

  const remaining = states.slice(currentIndex + 1)
  return (
    remaining.find((s) => !s.optional && s.state === 'ready') ??
    remaining.find((s) => !s.optional && s.state === 'done') ??
    null
  )
}

/**
 * Assert that `stepId` exists and is unlocked (`ready` or `done`) for the given progress.
 * Throws `StepNotReadyError` if the step does not exist or its prerequisites are unsatisfied.
 */
export function assertStepReady<P, Id extends string>(
  steps: readonly StepDef<P, Id>[],
  progress: P,
  stepId: Id
): ResolvedStep<Id> {
  const resolved = resolveSteps(steps, progress)
  const target = resolved.find((s) => s.id === stepId)
  if (!target) {
    throw new StepNotReadyError({
      code: 'STEP_NOT_FOUND',
      stepId,
      message: `未知步骤「${stepId}」`,
    })
  }
  if (target.state === 'locked') {
    const reason = target.lockedReason ?? `步骤「${target.label}」前置条件未满足`
    throw new StepNotReadyError({
      code: 'STEP_LOCKED',
      stepId: target.id,
      stepLabel: target.label,
      lockedReason: reason,
      message: `无法进入「${target.label}」：${reason}`,
    })
  }
  return target
}

/**
 * Return the first accessible (non-locked) step in pipeline order, or `null` if every step is locked.
 * Used by route guards when deep-linking directly to a locked step.
 */
export function getFirstAccessibleStep<Id extends string>(
  states: readonly ResolvedStep<Id>[]
): ResolvedStep<Id> | null {
  return states.find((s) => s.state !== 'locked') ?? null
}

/**
 * Type guard checking whether a raw route param matches a valid step id for a workshop pipeline.
 */
export function isValidStepId<P, Id extends string>(
  steps: readonly StepDef<P, Id>[],
  stepId: string
): stepId is Id {
  return steps.some((s) => s.id === stepId)
}

// ============================================================================
// 1. 人物工坊 (Character Workshop) & 2. 动作工坊 (Motion Workshop)
// ============================================================================

export type CharacterStepId = 'design' | 'portrait' | 'master'
export type MotionStepId = 'anchors' | 'actions' | 'refine' | 'playtest'

export interface CharacterProgress {
  hasBible?: boolean
  hasPortrait?: boolean
  hasMaster: boolean
  hasAnchors: boolean
  hasActions: boolean
  hasRefined?: boolean
  hasExported?: boolean
}

export const CHARACTER_STEPS: readonly StepDef<CharacterProgress, CharacterStepId>[] = [
  {
    id: 'design',
    label: '设定',
    isDone: (p) => Boolean(p.hasBible) || p.hasMaster,
  },
  {
    id: 'portrait',
    label: '立绘',
    optional: true,
    isDone: (p) => Boolean(p.hasPortrait),
  },
  {
    id: 'master',
    label: '定妆',
    isDone: (p) => p.hasMaster,
  },
] as const

const requireCharacterMaster = (p: CharacterProgress): string | null =>
  p.hasMaster ? null : '请先在「人物工坊」完成「定妆」'

export const MOTION_STEPS: readonly StepDef<CharacterProgress, MotionStepId>[] = [
  {
    id: 'anchors',
    label: '8 向锚点',
    lockedReason: requireCharacterMaster,
    isDone: (p) => p.hasAnchors,
  },
  {
    id: 'actions',
    label: '动作生成',
    requires: ['anchors'],
    lockedReason: requireCharacterMaster,
    isDone: (p) => p.hasActions,
  },
  {
    id: 'refine',
    label: '精修校准',
    optional: true,
    lockedReason: requireCharacterMaster,
    isDone: (p) => Boolean(p.hasRefined),
  },
  {
    id: 'playtest',
    label: '试玩导出',
    requires: ['anchors'],
    lockedReason: requireCharacterMaster,
    isDone: (p) => Boolean(p.hasExported),
  },
] as const

// ============================================================================
// 3. 风格实验室 (Style Lab)
// ============================================================================

export type StyleStepId = 'start' | 'iterate' | 'benchmark' | 'lock' | 'pitch'

export interface StyleProgress {
  hasStart: boolean
  hasIterated?: boolean
  hasBenchmark: boolean
  isLocked: boolean
  hasPitch?: boolean
}

export const STYLE_STEPS: readonly StepDef<StyleProgress, StyleStepId>[] = [
  {
    id: 'start',
    label: '起点',
    isDone: (p) => p.hasStart,
  },
  {
    id: 'iterate',
    label: '打磨',
    requires: ['start'],
    optional: true,
    isDone: (p) => Boolean(p.hasIterated),
  },
  {
    id: 'benchmark',
    label: '试样',
    requires: ['start'],
    isDone: (p) => p.hasBenchmark,
  },
  {
    id: 'lock',
    label: '锁定',
    requires: ['benchmark'],
    isDone: (p) => p.isLocked,
  },
  {
    id: 'pitch',
    label: '立项样张',
    requires: ['benchmark'],
    optional: true,
    isDone: (p) => Boolean(p.hasPitch),
  },
] as const

// ============================================================================
// 3. 体模装备工坊 (Modular Workshop)
// ============================================================================

export type ModularStepId = 'bodies' | 'parts' | 'compose'

export interface ModularProgress {
  hasBodies: boolean
  hasParts: boolean
  hasComposites: boolean
}

export const MODULAR_STEPS: readonly StepDef<ModularProgress, ModularStepId>[] = [
  {
    id: 'bodies',
    label: '素体',
    isDone: (p) => p.hasBodies,
  },
  {
    id: 'parts',
    label: '装备件',
    isDone: (p) => p.hasParts,
  },
  {
    id: 'compose',
    label: '合成',
    requires: ['bodies'],
    isDone: (p) => p.hasComposites,
  },
] as const

// ============================================================================
// 4. 场景工坊 (Scene Workshop)
// ============================================================================

export type SceneStepId = 'master' | 'layers' | 'playtest'

export interface SceneProgress {
  hasMaster: boolean
  hasLayers: boolean
  hasPlaytested?: boolean
}

export const SCENE_STEPS: readonly StepDef<SceneProgress, SceneStepId>[] = [
  {
    id: 'master',
    label: '定调',
    isDone: (p) => p.hasMaster,
  },
  {
    id: 'layers',
    label: '分层',
    requires: ['master'],
    isDone: (p) => p.hasLayers,
  },
  {
    id: 'playtest',
    label: '试跑',
    requires: ['master'],
    isDone: (p) => Boolean(p.hasPlaytested),
  },
] as const

// ============================================================================
// 5. 道具工坊 (Prop Workshop)
// ============================================================================

export type PropStepId = 'create' | 'inspect' | 'export'

export interface PropProgress {
  hasProps: boolean
  hasInspected?: boolean
  hasExported?: boolean
}

export const PROP_STEPS: readonly StepDef<PropProgress, PropStepId>[] = [
  {
    id: 'create',
    label: '创作与变体',
    isDone: (p) => p.hasProps,
  },
  {
    id: 'inspect',
    label: '剪影与实景',
    requires: ['create'],
    isDone: (p) => Boolean(p.hasInspected),
  },
  {
    id: 'export',
    label: '图集与导出',
    requires: ['create'],
    isDone: (p) => Boolean(p.hasExported),
  },
] as const

// ============================================================================
// 6. UI 工坊 (UI Workshop)
// ============================================================================

export type UiStepId = 'create' | 'preview' | 'export'

export interface UiProgress {
  hasAssets: boolean
  hasPreviewed?: boolean
  hasExported?: boolean
}

export const UI_STEPS: readonly StepDef<UiProgress, UiStepId>[] = [
  {
    id: 'create',
    label: '生成',
    isDone: (p) => p.hasAssets,
  },
  {
    id: 'preview',
    label: '预览',
    requires: ['create'],
    isDone: (p) => Boolean(p.hasPreviewed),
  },
  {
    id: 'export',
    label: '导出',
    requires: ['create'],
    isDone: (p) => Boolean(p.hasExported),
  },
] as const

// ============================================================================
// 7. 整包工坊 (Bundle Hub)
// ============================================================================

export type BundleStepId = 'audit' | 'grade' | 'export'

export interface BundleProgress {
  hasAudit: boolean
  hasGrade: boolean
  hasExported?: boolean
}

export const BUNDLE_STEPS: readonly StepDef<BundleProgress, BundleStepId>[] = [
  {
    id: 'audit',
    label: '体检',
    isDone: (p) => p.hasAudit,
  },
  {
    id: 'grade',
    label: '调色',
    isDone: (p) => p.hasGrade,
  },
  {
    id: 'export',
    label: '导出',
    isDone: (p) => Boolean(p.hasExported),
  },
] as const

// ============================================================================
// Unified Registry
// ============================================================================

export const WORKSHOP_PIPELINES = {
  character: CHARACTER_STEPS,
  motion: MOTION_STEPS,
  style: STYLE_STEPS,
  modular: MODULAR_STEPS,
  scene: SCENE_STEPS,
  prop: PROP_STEPS,
  ui: UI_STEPS,
  bundle: BUNDLE_STEPS,
} as const

export type AnyStepId =
  | CharacterStepId
  | MotionStepId
  | StyleStepId
  | ModularStepId
  | SceneStepId
  | PropStepId
  | UiStepId
  | BundleStepId
