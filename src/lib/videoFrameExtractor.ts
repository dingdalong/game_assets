/**
 * Zero-FFmpeg browser-native video frame extractor.
 * Works with Gemini Omni 1.2 Flash MP4 clips AND externally imported Google Flow / Veo videos.
 */

import type { PixelBuffer } from './pixelCore'

export async function extractFramesFromVideoSource(
  videoSrc: string,
  frameCount: number
): Promise<PixelBuffer[]> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.crossOrigin = 'anonymous'
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = videoSrc

    video.onerror = () => reject(new Error('无法解码视频文件，请确认是标准 MP4 / WebM 格式。'))

    video.onloadedmetadata = async () => {
      try {
        const duration = video.duration
        if (!Number.isFinite(duration) || duration <= 0) {
          reject(new Error('视频时长无效。'))
          return
        }

        // Crop center square from 16:9 / 9:16 video so the character fills the tile cleanly
        const vw = video.videoWidth
        const vh = video.videoHeight
        const side = Math.min(vw, vh)
        const sx = Math.floor((vw - side) / 2)
        const sy = Math.floor((vh - side) / 2)

        const canvas = document.createElement('canvas')
        canvas.width = side
        canvas.height = side
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!

        const buffers: PixelBuffer[] = []
        const safeCount = Math.max(2, Math.min(24, frameCount))

        for (let i = 0; i < safeCount; i++) {
          // Avoid seeking to exact 100% end where browsers sometimes decode black frames
          const t = (duration * 0.94 * i) / safeCount
          await seekVideo(video, t)
          ctx.clearRect(0, 0, side, side)
          ctx.drawImage(video, sx, sy, side, side, 0, 0, side, side)
          const imgData = ctx.getImageData(0, 0, side, side)
          buffers.push({
            width: side,
            height: side,
            data: new Uint8ClampedArray(imgData.data),
          })
        }

        resolve(buffers)
      } catch (err) {
        reject(err)
      }
    }
  })
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('视频抽帧定位失败'))
    }
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
    }
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('error', onError)
    video.currentTime = timeSec
  })
}
