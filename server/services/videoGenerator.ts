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
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import { padSquareAnchorTo16x9PngBuffer } from './videoWalkPipeline.js'

/**
 * Generate a seamless looping pixel character animation clip with Gemini Omni 1.2 Flash
 * (`gemini-omni-1.2-flash`), binding the 16:9-padded standing anchor as BOTH first and last frame.
 * Users can preview it live OR extract single-cycle frames right in the browser canvas into our pixel engine!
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
  const paddedB64 = padSquareAnchorTo16x9PngBuffer(anchorDataUrl, chromaHex, 1280, 720).toString('base64')

  const prompt = `Use the first image as the starting frame and the second image as the final frame to create a seamless looping pixel art game sprite animation in a single unbroken static-camera shot.

Subject: The exact pixel art character "${bible.name}" (${bible.englishPrompt}), strictly ${DIRECTION_ANGLES_EN[direction]}.
Motion: ${actionPrompt || 'Smooth rhythmic walking-in-place cycle (2 complete alternating left-and-right strides like walking on an invisible treadmill) with clear leg strides, subtle head bobbing, counter-swinging arms, and natural hair/cape secondary motion, keeping the character centered at the exact same spot on screen'}.

STRICT RULES:
- Static locked camera, zero zoom, zero pan, zero scene cuts.
- Keep the background 100% pure flat solid ${chromaHex} with no ground shadow and no environment elements.
- Preserve crisp pixel art style and exact character colors throughout the entire loop.
- Silent video, no dialogue, no music, no extra visual effects.`

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.videoModel,
      input: toUserInput([
        { type: 'image', data: paddedB64, mime_type: 'image/png' },
        { type: 'image', data: paddedB64, mime_type: 'image/png' },
        { type: 'text', text: prompt },
      ]) as never,
      response_format: {
        type: 'video',
        aspect_ratio: '16:9',
        resolution,
        duration: `${clampedDuration}s`,
      } as never,
    })
  )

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
