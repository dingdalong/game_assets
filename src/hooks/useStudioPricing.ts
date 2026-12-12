import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  estimateImageUnitUsd,
  estimateTextCallFallbackUsd,
  GEMINI_IMAGE_SIZE_PIXELS,
  resolveNb3ThinkingLevel,
  resolveTextThinkingLevel,
  type EstimateImageUnitOptions,
  type EstimateTextCallOptions,
  type GeminiImageSize,
  type GeminiTextModel,
  type Nb3TaskKind,
  type Nb3ThinkingPreference,
  type StudioQualityTier,
  type TextTaskKind,
  type TextThinkingPreference,
} from '@shared/types'
import { useTRPC } from '@/app/trpc'
import type { ResolutionOption } from '@/components/ResolutionPicker'

export interface StudioPricingHelpers {
  textModel: GeminiTextModel
  qualityTier: StudioQualityTier
  imageThinkingPref: Nb3ThinkingPreference
  textThinkingPref: TextThinkingPreference
  estimateImage: (
    size: GeminiImageSize,
    taskKind?: Nb3TaskKind,
    options?: Omit<EstimateImageUnitOptions, 'thinkingLevel'>
  ) => number
  estimateText: (
    taskKind: TextTaskKind,
    options?: Omit<EstimateTextCallOptions, 'model' | 'thinkingLevel'>
  ) => number
  getImageResolutionOptions: (taskKind?: Nb3TaskKind) => ResolutionOption<GeminiImageSize>[]
}

/**
 * Shared live pricing hook reading the user's cached `system.status` (`textModel`) and
 * `system.getStudioConfig` (`qualityTier`, `imageThinkingLevel`, `textThinkingLevel`) so every
 * workshop button, resolution picker, and Style Lab card reflects current user defaults.
 */
export function useStudioPricing(): StudioPricingHelpers {
  const trpc = useTRPC()
  const statusQuery = useQuery(trpc.system.status.queryOptions())
  const studioConfigQuery = useQuery(trpc.system.getStudioConfig.queryOptions())

  const textModel: GeminiTextModel = statusQuery.data?.models.textModel ?? 'gemini-4-hydrogen'
  const qualityTier: StudioQualityTier = studioConfigQuery.data?.qualityTier ?? 'preview_1k'
  const imageThinkingPref: Nb3ThinkingPreference =
    studioConfigQuery.data?.imageThinkingLevel ?? 'auto'
  const textThinkingPref: TextThinkingPreference =
    studioConfigQuery.data?.textThinkingLevel ?? 'auto'

  return useMemo(() => {
    const estimateImage: StudioPricingHelpers['estimateImage'] = (
      size,
      taskKind = 'character_master',
      options
    ) => {
      const thinkingLevel = resolveNb3ThinkingLevel(taskKind, qualityTier, imageThinkingPref)
      return estimateImageUnitUsd(size, { ...options, thinkingLevel })
    }

    const estimateText: StudioPricingHelpers['estimateText'] = (taskKind, options) => {
      const thinkingLevel = resolveTextThinkingLevel(taskKind, textModel, textThinkingPref)
      return estimateTextCallFallbackUsd({
        ...options,
        model: textModel,
        thinkingLevel,
      })
    }

    const getImageResolutionOptions = (
      taskKind: Nb3TaskKind = 'character_master'
    ): ResolutionOption<GeminiImageSize>[] => [
      {
        value: '1K',
        label: '1K',
        dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['1K']}px`,
        description: '迭代快、成本低，适合常规预览与批量锚点',
        badge: '推荐',
        unitCostUsd: estimateImage('1K', taskKind),
      },
      {
        value: '2K',
        label: '2K',
        dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['2K']}px`,
        description: '高清细节，适合正式定妆图、场景定调与高清 2D',
        unitCostUsd: estimateImage('2K', taskKind),
      },
      {
        value: '4K',
        label: '4K',
        dimensionHint: `${GEMINI_IMAGE_SIZE_PIXELS['4K']}px`,
        description: '超清母版，生成耗时与单次费用显著更高',
        unitCostUsd: estimateImage('4K', taskKind),
      },
    ]

    return {
      textModel,
      qualityTier,
      imageThinkingPref,
      textThinkingPref,
      estimateImage,
      estimateText,
      getImageResolutionOptions,
    }
  }, [textModel, qualityTier, imageThinkingPref, textThinkingPref])
}
