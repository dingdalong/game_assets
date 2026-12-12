import { describe, expect, it } from 'vitest'
import {
  findLockConflict,
  hasLockConflict,
  isLocalOnlyJob,
  isLockConflict,
  isRetryableJobItemState,
  isSameJobScope,
  isTerminalJobState,
  jobScopeKey,
  normalizeLockPath,
  TERMINAL_JOB_STATES,
  type JobItemState,
  type JobScope,
  type JobState,
} from '../jobs.js'

describe('shared/jobs hierarchical path lock conflict logic', () => {
  it('normalizes redundant slashes and segment whitespace', () => {
    expect(normalizeLockPath('character:1')).toBe('character:1')
    expect(normalizeLockPath(' /character:1//anchors/ ')).toBe('character:1/anchors')
    expect(normalizeLockPath('scene:s1 / layers / layer_0/')).toBe('scene:s1/layers/layer_0')
    expect(normalizeLockPath('')).toBe('')
    expect(normalizeLockPath('   ///  ')).toBe('')
  })

  it('detects exact matches and ancestor/descendant prefix conflicts on slash boundaries', () => {
    expect(isLockConflict('character:1', 'character:1')).toBe(true)
    expect(isLockConflict('character:1', 'character:1/anchors')).toBe(true)
    expect(isLockConflict('character:1/anchors', 'character:1')).toBe(true)
    expect(isLockConflict('character:1', 'character:1/actions/attack/E')).toBe(true)
    expect(isLockConflict('character:1/anchors', 'character:1/anchors/E')).toBe(true)
    expect(isLockConflict('character:1/anchors/E', 'character:1/anchors')).toBe(true)
    expect(isLockConflict('character:1/actions/walk', 'character:1/actions/walk/SE')).toBe(true)
    expect(isLockConflict('scene:s1/layers', 'scene:s1/layers/layer_1')).toBe(true)
    expect(isLockConflict('character:1/', 'character:1/anchors/')).toBe(true)
  })

  it('does NOT falsely conflict on shared string prefixes across different segments', () => {
    expect(isLockConflict('character:1', 'character:10')).toBe(false)
    expect(isLockConflict('character:10', 'character:1')).toBe(false)
    expect(isLockConflict('character:1/anchors', 'character:10/anchors')).toBe(false)
    expect(isLockConflict('character:1/actions/walk', 'character:1/actions/walk_fast')).toBe(false)
    expect(isLockConflict('scene:s1/layers/layer_1', 'scene:s1/layers/layer_10')).toBe(false)
  })

  it('allows disjoint sibling branches and unrelated entities to run concurrently', () => {
    expect(isLockConflict('character:1/anchors/E', 'character:1/anchors/N')).toBe(false)
    expect(isLockConflict('character:1/anchors', 'character:1/actions/walk')).toBe(false)
    expect(isLockConflict('character:1/actions/walk/E', 'character:1/actions/idle/E')).toBe(false)
    expect(isLockConflict('character:1', 'character:2')).toBe(false)
    expect(isLockConflict('character:1', 'scene:1')).toBe(false)
  })

  it('treats empty or slash-only locks as non-conflicting', () => {
    expect(isLockConflict('', 'character:1')).toBe(false)
    expect(isLockConflict('character:1', '')).toBe(false)
    expect(isLockConflict('', '')).toBe(false)
    expect(isLockConflict('///', 'character:1/anchors')).toBe(false)
  })

  it('checks lock arrays via hasLockConflict and returns first pair via findLockConflict', () => {
    const active = ['character:hero_1/anchors/E', 'scene:forest/layers']

    expect(hasLockConflict([], active)).toBe(false)
    expect(hasLockConflict(['character:hero_1/anchors/N'], [])).toBe(false)

    // Disjoint sibling & unrelated IDs
    expect(
      hasLockConflict(
        ['character:hero_1/anchors/N', 'character:hero_10', 'scene:forest_2/layers'],
        active
      )
    ).toBe(false)
    expect(
      findLockConflict(['character:hero_1/anchors/N', 'character:hero_10'], active)
    ).toBeNull()

    // Parent lock conflicts with active child lock
    expect(hasLockConflict(['character:hero_1/anchors'], active)).toBe(true)
    expect(findLockConflict(['character:hero_1/anchors'], active)).toEqual({
      requested: 'character:hero_1/anchors',
      active: 'character:hero_1/anchors/E',
    })

    // Child lock conflicts with active parent lock
    expect(
      hasLockConflict(['prop:chest_1', 'scene:forest/layers/layer_2'], active)
    ).toBe(true)
    expect(
      findLockConflict(['prop:chest_1', 'scene:forest/layers/layer_2'], active)
    ).toEqual({
      requested: 'scene:forest/layers/layer_2',
      active: 'scene:forest/layers',
    })

    // Whole-character master regeneration conflicts with any descendant lock
    expect(hasLockConflict(['character:hero_1'], active)).toBe(true)
  })
})

describe('shared/jobs scope and state helpers', () => {
  it('generates stable scope keys and compares scopes accurately', () => {
    const gameA: JobScope = { kind: 'game', gameId: 'rpg_1' }
    const gameA2: JobScope = { kind: 'game', gameId: 'rpg_1' }
    const gameB: JobScope = { kind: 'game', gameId: 'rpg_2' }
    const styles: JobScope = { kind: 'styles' }

    expect(jobScopeKey(gameA)).toBe('game:rpg_1')
    expect(jobScopeKey(styles)).toBe('styles')

    expect(isSameJobScope(gameA, gameA2)).toBe(true)
    expect(isSameJobScope(gameA, gameB)).toBe(false)
    expect(isSameJobScope(gameA, styles)).toBe(false)
    expect(isSameJobScope(styles, { kind: 'styles' })).toBe(true)
  })

  it('classifies terminal job states and retryable item states', () => {
    const allStates: JobState[] = [
      'running',
      'succeeded',
      'partial',
      'failed',
      'cancelled',
      'interrupted',
    ]
    expect(isTerminalJobState('running')).toBe(false)
    for (const s of TERMINAL_JOB_STATES) {
      expect(isTerminalJobState(s)).toBe(true)
    }
    expect(allStates.filter(isTerminalJobState)).toEqual([...TERMINAL_JOB_STATES])

    const retryable: JobItemState[] = ['failed', 'interrupted', 'cancelled', 'skipped']
    const nonRetryable: JobItemState[] = ['queued', 'running', 'succeeded']
    for (const s of retryable) {
      expect(isRetryableJobItemState(s)).toBe(true)
    }
    for (const s of nonRetryable) {
      expect(isRetryableJobItemState(s)).toBe(false)
    }
  })

  it('identifies local-only pixel upscale jobs that do not require a Gemini API Key', () => {
    expect(isLocalOnlyJob({ kind: 'bundle.upscale', input: { targetResolution: 'pixel_2x' } })).toBe(
      true
    )
    expect(isLocalOnlyJob({ kind: 'bundle.upscale', input: { targetResolution: 'pixel_4x' } })).toBe(
      true
    )
    expect(isLocalOnlyJob({ kind: 'bundle.upscale', input: { targetResolution: '2K' } })).toBe(
      false
    )
    expect(isLocalOnlyJob({ kind: 'bundle.upscale', input: { targetResolution: '4K' } })).toBe(
      false
    )
    expect(isLocalOnlyJob({ kind: 'bundle.audit', input: {} })).toBe(false)
    expect(isLocalOnlyJob({ kind: 'character.master', input: {} })).toBe(false)
  })
})
