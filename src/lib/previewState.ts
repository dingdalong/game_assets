/**
 * Pure, DOM-free 3-state interactive preview controller (`idle` / `walk` / `attack`)
 * with automatic per-direction static 8-direction anchor fallback so missing actions
 * or partial directions never render blank frames.
 */

import {
  DIRECTIONS_8,
  MIRROR_SOURCE,
  type Direction8,
  type DirectionMode,
} from '@shared/types'

export type PreviewActionState = 'idle' | 'walk' | 'attack'

export const PREVIEW_STATE_LABELS_ZH: Record<PreviewActionState, string> = {
  idle: '待机',
  walk: '行走',
  attack: '攻击',
}

/** Brief hold duration when triggering attack without generated attack frames (shows static 8-dir anchor) */
export const STATIC_ATTACK_HOLD_SEC = 0.45

export interface PreviewControllerState {
  mode: PreviewActionState
  direction: Direction8
  /** Elapsed animation progress measured in frames for the active state */
  animTime: number
  /** Countdown seconds for a static-fallback attack before returning to idle/walk */
  staticAttackRemainingSec: number
}

export interface PreviewStepInput {
  dt: number
  dx: number
  dy: number
  attackTriggered: boolean
  forceIdle?: boolean
  fpsByState: Record<PreviewActionState, number>
  frameCount: number
  /** Returns true when `(state, dir)` has real generated animation frames (false -> static 8-dir anchor fallback) */
  hasRealFrames: (state: PreviewActionState, dir: Direction8) => boolean
}

export interface PreviewStepOutput {
  state: PreviewControllerState
  frameIndex: number
  isStaticFallback: boolean
  shouldTranslate: boolean
  moveVx: number
  moveVy: number
}

export function createInitialPreviewState(direction: Direction8 = 'S'): PreviewControllerState {
  return {
    mode: 'idle',
    direction,
    animTime: 0,
    staticAttackRemainingSec: 0,
  }
}

export function vectorToDirection8(dx: number, dy: number): Direction8 | null {
  if (dx === 0 && dy === 0) return null
  if (dx === 0 && dy > 0) return 'S'
  if (dx < 0 && dy > 0) return 'SW'
  if (dx < 0 && dy === 0) return 'W'
  if (dx < 0 && dy < 0) return 'NW'
  if (dx === 0 && dy < 0) return 'N'
  if (dx > 0 && dy < 0) return 'NE'
  if (dx > 0 && dy === 0) return 'E'
  return 'SE'
}

/**
 * Resolve which of the 8 directions have real generated animation frames for an action.
 * In `mirror_5` mode, mirrored directions count as animated only when their canonical source has frames.
 */
export function resolveAnimatedDirections(
  rawMap: Partial<Record<Direction8, readonly unknown[]>> | undefined,
  directionMode: DirectionMode
): Direction8[] {
  if (!rawMap) return []
  const animated = new Set<Direction8>()
  for (const dir of DIRECTIONS_8) {
    if ((rawMap[dir]?.length || 0) > 0) {
      animated.add(dir)
    }
  }
  if (directionMode === 'mirror_5') {
    for (const [targetDir, sourceDir] of Object.entries(MIRROR_SOURCE) as [
      Direction8,
      Direction8,
    ][]) {
      if ((rawMap[sourceDir]?.length || 0) > 0) {
        animated.add(targetDir)
      }
    }
  }
  return DIRECTIONS_8.filter((d) => animated.has(d))
}

/**
 * Advance the interactive 3-state character controller by one frame (`dt` seconds):
 * - Moving plays `walk`
 * - Stopping plays `idle`
 * - Attacking plays one full `attack` cycle (or holds static 8-dir anchor briefly if missing),
 *   then automatically returns to `walk` (if movement input is still held) or `idle`.
 */
export function stepPreviewController(
  prev: PreviewControllerState,
  input: PreviewStepInput
): PreviewStepOutput {
  const dt = Math.max(0, input.dt)
  const frameCount = Math.max(1, Math.round(input.frameCount))
  const inputDir = vectorToDirection8(input.dx, input.dy)
  const isMovingInput = inputDir !== null

  let mode: PreviewActionState = prev.mode
  let direction: Direction8 = prev.direction
  let animTime = prev.animTime
  let staticAttackRemainingSec = prev.staticAttackRemainingSec

  if (input.forceIdle) {
    mode = 'idle'
    animTime = 0
    staticAttackRemainingSec = 0
  } else if (input.attackTriggered) {
    direction = inputDir ?? prev.direction
    mode = 'attack'
    animTime = 0
    staticAttackRemainingSec = input.hasRealFrames('attack', direction) ? 0 : STATIC_ATTACK_HOLD_SEC
  } else if (prev.mode === 'attack') {
    if (prev.staticAttackRemainingSec > 0) {
      const rem = prev.staticAttackRemainingSec - dt
      if (rem <= 0) {
        mode = isMovingInput ? 'walk' : 'idle'
        direction = inputDir ?? prev.direction
        animTime = 0
        staticAttackRemainingSec = 0
      } else {
        staticAttackRemainingSec = rem
      }
    } else {
      const nextAnim = prev.animTime + dt * Math.max(1, input.fpsByState.attack)
      if (nextAnim >= frameCount) {
        mode = isMovingInput ? 'walk' : 'idle'
        direction = inputDir ?? prev.direction
        animTime = 0
        staticAttackRemainingSec = 0
      } else {
        animTime = nextAnim
      }
    }
  } else if (isMovingInput) {
    direction = inputDir
    if (prev.mode !== 'walk') {
      mode = 'walk'
      animTime = 0
    } else {
      animTime = prev.animTime + dt * Math.max(1, input.fpsByState.walk)
    }
    staticAttackRemainingSec = 0
  } else {
    if (prev.mode !== 'idle') {
      mode = 'idle'
      animTime = 0
    } else {
      animTime = prev.animTime + dt * Math.max(1, input.fpsByState.idle)
    }
    staticAttackRemainingSec = 0
  }

  const isReal = input.hasRealFrames(mode, direction)
  const isStaticFallback = !isReal
  let frameIndex = 0
  if (!isStaticFallback) {
    if (mode === 'attack') {
      frameIndex = Math.min(frameCount - 1, Math.max(0, Math.floor(animTime)))
    } else {
      frameIndex = Math.max(0, Math.floor(animTime)) % frameCount
    }
  }

  const shouldTranslate = mode === 'walk' && isMovingInput
  let moveVx = 0
  let moveVy = 0
  if (shouldTranslate) {
    const len = Math.hypot(input.dx, input.dy) || 1
    moveVx = input.dx / len
    moveVy = input.dy / len
  }

  return {
    state: {
      mode,
      direction,
      animTime,
      staticAttackRemainingSec,
    },
    frameIndex,
    isStaticFallback,
    shouldTranslate,
    moveVx,
    moveVy,
  }
}
