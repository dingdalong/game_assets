import {
  DIRECTION_ANGLES_EN,
  type CharacterBible,
  type ChromaKeyColor,
  type Direction8,
  type ModelSettings,
  type OmniVideoResult,
} from '../../shared/types.js'
import { estimateVideoCostUsd } from '../config.js'
import {
  createGeminiClient,
  extractVideoFromInteraction,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'

/**
 * Generate a seamless looping pixel character animation clip with Gemini Omni 1.2 Flash
 * (`gemini-omni-1.2-flash`), binding the standing anchor as BOTH first and last frame.
 * Users can preview it live OR extract frames right in the browser canvas into our pixel engine!
 */
export async function generateOmniWalkLoopVideo(params: {
  anchorDataUrl: string
  direction: Direction8
  actionPrompt: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  durationSec: number
  resolution: '360p' | '720p' | '1080p'
  settings: ModelSettings
}): Promise<OmniVideoResult> {
  const ai = createGeminiClient()
  const {
    anchorDataUrl,
    direction,
    actionPrompt,
    bible,
    chromaHex,
    durationSec,
    resolution,
    settings,
  } = params

  const clampedDuration = Math.max(3, Math.min(10, Math.round(durationSec)))
  const anchor = parseDataUrl(anchorDataUrl)

  const prompt = `Use the first image as the starting frame and the second image as the final frame to create a seamless looping pixel art game sprite animation in a single unbroken static-camera shot.

Subject: The exact pixel art character "${bible.name}" (${bible.englishPrompt}), strictly ${DIRECTION_ANGLES_EN[direction]}.
Motion: ${actionPrompt || 'Smooth rhythmic walking-in-place cycle with clear alternating leg strides and arm swings, keeping the feet anchored at the exact same spot on screen'}.

STRICT RULES:
- Static locked camera, zero zoom, zero pan, zero scene cuts.
- Keep the background 100% pure flat solid ${chromaHex} with no ground shadow and no environment elements.
- Preserve crisp retro pixel art style and exact character colors throughout the entire loop.
- Silent video, no dialogue, no music, no extra visual effects.`

  const interaction = await ai.interactions.create({
    model: settings.videoModel,
    input: toUserInput([
      { type: 'image', data: anchor.data, mime_type: anchor.mime_type },
      { type: 'image', data: anchor.data, mime_type: anchor.mime_type },
      { type: 'text', text: prompt },
    ]) as never,
    response_format: {
      type: 'video',
      aspect_ratio: '16:9',
      resolution,
      duration: `${clampedDuration}s`,
    } as never,
  })

  const video = extractVideoFromInteraction(interaction)
  if (!video) {
    throw new Error('Gemini Omni 1.2 Flash 未返回视频数据，请稍后重试或检查账户配额。')
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    videoDataUrl: toDataUrl(video.data, video.mimeType || 'video/mp4'),
    durationSec: clampedDuration,
    resolution,
    estimatedCostUsd: estimateVideoCostUsd(resolution, clampedDuration),
  }
}
