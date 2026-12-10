/**
 * Unified lightweight rollback snapshot utility shared across Modular, Scene, Prop, UI, and Style stores.
 * Stores up to `MAX_ASSET_SNAPSHOTS` rolling PNG backups inside `<assetDir>/_history/<snapId>/`
 * before any destructive overwrite (regeneration, re-decomposition, or 2K/4K upscaling).
 */

import fs from 'node:fs'
import path from 'node:path'
import type { AssetHistorySnapshot } from '../../shared/types.js'

export const MAX_ASSET_SNAPSHOTS = 5

const HISTORY_DIR_NAME = '_history'
let snapSeq = 0

function safeRelTarget(relPath: string): string {
  const cleaned = relPath.replace(/^\/+/, '').replace(/\\/g, '/')
  if (!cleaned || cleaned.includes('..')) {
    throw new Error('快照目标文件路径非法')
  }
  return cleaned
}

function assertInsideAssetDir(assetDir: string, targetPath: string): string {
  const root = path.resolve(assetDir)
  const resolved = path.resolve(targetPath)
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('快照路径越界，已拒绝操作')
  }
  return resolved
}

export function listAssetSnapshots(
  assetDir: string,
  filterTargetFile?: string
): AssetHistorySnapshot[] {
  const histRoot = path.join(assetDir, HISTORY_DIR_NAME)
  if (!fs.existsSync(histRoot)) return []
  const items: AssetHistorySnapshot[] = []
  for (const ent of fs.readdirSync(histRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue
    const metaPath = path.join(histRoot, ent.name, 'meta.json')
    if (!fs.existsSync(metaPath)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<AssetHistorySnapshot>
      if (!parsed.id || !parsed.targetFile) continue
      if (filterTargetFile && parsed.targetFile !== filterTargetFile) continue
      items.push({
        id: String(parsed.id),
        targetFile: String(parsed.targetFile),
        label: String(parsed.label || '旧版留档'),
        createdAt: String(parsed.createdAt || ''),
      })
    } catch {
      // skip corrupt metadata
    }
  }
  return items.sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
  )
}

/**
 * Snapshot an existing file inside `assetDir` BEFORE overwriting it.
 * Automatically prunes oldest snapshots beyond `MAX_ASSET_SNAPSHOTS` per `targetFile`.
 */
export function recordAssetFileSnapshot(
  assetDir: string,
  targetRelFile: string,
  label: string
): AssetHistorySnapshot | null {
  const safeTarget = safeRelTarget(targetRelFile)
  const srcAbs = assertInsideAssetDir(assetDir, path.join(assetDir, safeTarget))
  if (!fs.existsSync(srcAbs)) return null

  const histRoot = path.join(assetDir, HISTORY_DIR_NAME)
  snapSeq = (snapSeq + 1) % 1_000_000
  const snapId = `${String(Date.now()).padStart(14, '0')}_${String(snapSeq).padStart(6, '0')}`
  const snapDir = assertInsideAssetDir(assetDir, path.join(histRoot, snapId))
  fs.mkdirSync(snapDir, { recursive: true })

  const entry: AssetHistorySnapshot = {
    id: snapId,
    targetFile: safeTarget,
    label: label.trim() || '覆盖前自动留档',
    createdAt: new Date().toISOString(),
  }

  fs.copyFileSync(srcAbs, path.join(snapDir, 'payload.bin'))
  fs.writeFileSync(path.join(snapDir, 'meta.json'), `${JSON.stringify(entry, null, 2)}\n`, 'utf8')

  // Rolling retention per targetFile
  const allForTarget = listAssetSnapshots(assetDir, safeTarget)
  if (allForTarget.length > MAX_ASSET_SNAPSHOTS) {
    for (const old of allForTarget.slice(MAX_ASSET_SNAPSHOTS)) {
      try {
        const oldDir = assertInsideAssetDir(assetDir, path.join(histRoot, old.id))
        if (fs.existsSync(oldDir)) fs.rmSync(oldDir, { recursive: true, force: true })
      } catch {
        // ignore prune errors
      }
    }
  }

  return entry
}

/**
 * Restore the latest (or a specific) snapshot for `targetRelFile` inside `assetDir`.
 * Removes the consumed snapshot so repeated undo steps naturally walk backward through history.
 */
export function restoreAssetFileSnapshot(
  assetDir: string,
  targetRelFile: string,
  snapshotId?: string
): AssetHistorySnapshot | null {
  const safeTarget = safeRelTarget(targetRelFile)
  const list = listAssetSnapshots(assetDir, safeTarget)
  const chosen = snapshotId ? list.find((s) => s.id === snapshotId) : list[0]
  if (!chosen) return null

  const histRoot = path.join(assetDir, HISTORY_DIR_NAME)
  const snapDir = assertInsideAssetDir(assetDir, path.join(histRoot, chosen.id))
  const payloadPath = path.join(snapDir, 'payload.bin')
  if (!fs.existsSync(payloadPath)) return null

  const dstAbs = assertInsideAssetDir(assetDir, path.join(assetDir, safeTarget))
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true })
  const tmpPath = `${dstAbs}.${process.pid}.${Date.now()}.tmp`
  fs.copyFileSync(payloadPath, tmpPath)
  fs.renameSync(tmpPath, dstAbs)

  // Pop restored snapshot so another click walks to the previous one cleanly
  fs.rmSync(snapDir, { recursive: true, force: true })
  return chosen
}
