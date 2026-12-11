import { describe, expect, it } from 'vitest'
import { computeBakedProcessHash, computeCanonicalBodyPx, resolveWorldMetrics } from '@shared/types'
import type { CharacterView } from '@shared/character'
import { DEFAULT_CHARACTER_CONFIG, DEFAULT_CHARACTER_PROCESS_CONFIG } from '../../constants'
import {
  computeCharacterExpectedBakedHashes,
  shouldUseBakedAsset,
} from '../useVersionFrames'

describe('useVersionFrames · baked fast-path eligibility', () => {
  it('uses baked asset without raw download only when URL, hash match, !preferRaw, and not failed', () => {
    expect(
      shouldUseBakedAsset({
        bakedUrl: '/api/assets/character/c1/v/v1/baked/abc.png',
        bakedProcessHash: 'abc',
        expectedHash: 'abc',
        preferRaw: false,
      })
    ).toBe(true)

    // Mismatched hash -> must fall back to raw
    expect(
      shouldUseBakedAsset({
        bakedUrl: '/api/assets/character/c1/v/v1/baked/abc.png',
        bakedProcessHash: 'abc',
        expectedHash: 'xyz',
        preferRaw: false,
      })
    ).toBe(false)

    // preferRaw (e.g. Step ④ Refine) -> must load raw
    expect(
      shouldUseBakedAsset({
        bakedUrl: '/api/assets/character/c1/v/v1/baked/abc.png',
        bakedProcessHash: 'abc',
        expectedHash: 'abc',
        preferRaw: true,
      })
    ).toBe(false)

    // Explicit null expectedHash (pending local frame override) -> must load raw
    expect(
      shouldUseBakedAsset({
        bakedUrl: '/api/assets/character/c1/v/v1/baked/abc.png',
        bakedProcessHash: 'abc',
        expectedHash: null,
        preferRaw: false,
      })
    ).toBe(false)

    // Baked fetch failed -> must fall back to raw
    expect(
      shouldUseBakedAsset({
        bakedUrl: '/api/assets/character/c1/v/v1/baked/abc.png',
        bakedProcessHash: 'abc',
        expectedHash: 'abc',
        preferRaw: false,
        bakedLoadFailed: true,
      })
    ).toBe(false)

    // Missing bakedUrl or bakedProcessHash -> must load raw
    expect(
      shouldUseBakedAsset({
        bakedUrl: null,
        bakedProcessHash: 'abc',
        expectedHash: 'abc',
      })
    ).toBe(false)
  })

  it('computes expected master and per-action hashes matching computeBakedProcessHash and invalidates on pending overrides', () => {
    const config = { ...DEFAULT_CHARACTER_CONFIG, heightScale: 1.0 }
    const processConfig = { ...DEFAULT_CHARACTER_PROCESS_CONFIG, targetSize: 96 }
    const view = {
      id: 'char_1',
      actions: {
        walk: {
          S: {
            versionId: 'v1',
            stripUrl: '/strip.png',
            cols: 8,
            rows: 1,
            frameCount: 8,
            overrideUrls: { 2: '/ov2.png' },
          },
        },
      },
    } as unknown as CharacterView

    const { expectedMasterBakedHash, getExpectedActionDirBakedHash } =
      computeCharacterExpectedBakedHashes({
        view,
        config,
        processConfig,
        calibrations: { anchors: {}, actions: {} },
        actionOffsets: {},
        pendingFrameOverrides: { 'walk:E:1': { actionType: 'walk', direction: 'E', frameIndex: 1, buffer: null } },
        stylePack: null,
        motionCatalog: [],
      })

    const worldMetrics = resolveWorldMetrics(null, true)
    const canonicalBodyPx = computeCanonicalBodyPx(96, worldMetrics, 1.0)
    expect(expectedMasterBakedHash).toBe(
      computeBakedProcessHash({
        processConfig,
        canonicalBodyPx,
        targetSize: 96,
        calibration: null,
      })
    )

    // walk:S has persisted override index 2 -> deterministic hash string
    expect(getExpectedActionDirBakedHash('walk', 'S')).toBe(
      computeBakedProcessHash({
        processConfig,
        canonicalBodyPx,
        targetSize: 96,
        calibration: null,
        offsets: undefined,
        overrideKeys: [2],
        matchAnchorColorDir: false,
      })
    )

    // walk:E has a pending local override -> returns null to force raw strip load
    expect(getExpectedActionDirBakedHash('walk', 'E')).toBeNull()
  })
})
