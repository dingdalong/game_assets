import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { createVersionStore, SLOT_VERSION_LIMITS } from '../versionStore.js'

const tempDirs: string[] = []

function makeTempAssetDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-vstore-'))
  tempDirs.push(dir)
  return dir
}

function makePngBuffer(
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [200, 40, 40, 255],
  size = 24
): Buffer {
  const png = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      const inCenter = x >= size * 0.3 && x < size * 0.7 && y >= size * 0.25 && y < size * 0.8
      const c = inCenter ? fgRgba : bgRgba
      png.data[idx] = c[0]
      png.data[idx + 1] = c[1]
      png.data[idx + 2] = c[2]
      png.data[idx + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('versionStore', () => {
  it('detects per-version chromaSource automatically and restores versions via pointer movement without data loss', () => {
    const dir = makeTempAssetDir()
    const store = createVersionStore(dir)

    const greenPng = makePngBuffer([0, 255, 0, 255], [220, 40, 40, 255])
    const magentaPng = makePngBuffer([255, 0, 255, 255], [40, 120, 240, 255])
    const transparentPng = makePngBuffer([0, 0, 0, 0], [80, 200, 120, 255])

    const v1 = store.add({
      slot: 'master',
      label: '定妆 v1 (绿幕)',
      files: { image: { filename: 'image.png', data: greenPng } },
    })
    const v2 = store.add({
      slot: 'master',
      label: '定妆 v2 (粉幕)',
      files: { image: { filename: 'image.png', data: magentaPng } },
    })
    const v3 = store.add({
      slot: 'master',
      label: '定妆 v3 (透明)',
      files: { image: { filename: 'image.png', data: transparentPng } },
    })

    expect(v1.number).toBe(1)
    expect(v2.number).toBe(2)
    expect(v3.number).toBe(3)
    expect(v1.meta.chromaSource).toBe('#00FF00')
    expect(v2.meta.chromaSource).toBe('#FF00FF')
    expect(v3.meta.chromaSource).toBe('transparent')
    expect(store.active('master')?.id).toBe(v3.id)

    // Switch active pointer back to v1 -> version count stays 3 (+0), v1 bytes & chroma remain intact
    store.activate(v1.id)
    expect(store.list('master')).toHaveLength(3)
    expect(store.active('master')?.id).toBe(v1.id)
    expect(store.active('master')?.meta.chromaSource).toBe('#00FF00')

    const v1File = store.resolveFile(v1.id, 'image.png')
    const v2File = store.resolveFile(v2.id, 'image.png')
    expect(v1File).not.toBeNull()
    expect(v2File).not.toBeNull()
    expect(Buffer.compare(fs.readFileSync(v1File!.absPath), greenPng)).toBe(0)
    expect(Buffer.compare(fs.readFileSync(v2File!.absPath), magentaPng)).toBe(0)
  })

  it('evicts batches FIRST (Revision 11), unlocking unreferenced old members while protecting kept-batch members', () => {
    const dir = makeTempAssetDir()
    // Tight limits to exercise exact 2-phase eviction semantics
    const store = createVersionStore(dir, {
      limits: {
        anchors: 1,
        anchor: 1,
      },
    })
    const png = makePngBuffer([0, 255, 0, 255])

    // Batch 1 referencing anchor:E v1 & anchor:N v1
    const e1 = store.add({
      slot: 'anchor:E',
      label: 'E v1',
      files: { image: { filename: 'image.png', data: png } },
    })
    const n1 = store.add({
      slot: 'anchor:N',
      label: 'N v1',
      files: { image: { filename: 'image.png', data: png } },
    })
    const b1 = store.addBatch({
      slot: 'anchors',
      label: 'Batch 1',
      members: { 'anchor:E': e1.id, 'anchor:N': n1.id },
    })

    // Add standalone anchor:E v2 (exceeds anchor cap=1), but b1 is still kept (anchors cap=1) -> e1 MUST be protected!
    const e2 = store.add({
      slot: 'anchor:E',
      label: 'E v2 standalone',
      files: { image: { filename: 'image.png', data: png } },
    })
    expect(store.get(b1.id)).not.toBeNull()
    expect(store.get(e1.id)).not.toBeNull()
    expect(store.get(e2.id)).not.toBeNull()

    // Add anchor:N v2 and Batch 2 (members: e2, n2).
    // Now Batch 2 is active and anchors cap=1 -> Phase 1 evicts Batch 1 FIRST,
    // which immediately releases e1 & n1 so Phase 2 evicts e1 & n1 (removing their folders from disk!).
    const n2 = store.add({
      slot: 'anchor:N',
      label: 'N v2',
      files: { image: { filename: 'image.png', data: png } },
    })
    const b2 = store.addBatch({
      slot: 'anchors',
      label: 'Batch 2',
      members: { 'anchor:E': e2.id, 'anchor:N': n2.id },
    })

    expect(store.get(b1.id)).toBeNull()
    expect(store.get(e1.id)).toBeNull()
    expect(store.get(n1.id)).toBeNull()
    expect(fs.existsSync(path.join(dir, 'v', e1.id))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'v', n1.id))).toBe(false)

    expect(store.get(b2.id)).not.toBeNull()
    expect(store.get(e2.id)).not.toBeNull()
    expect(store.get(n2.id)).not.toBeNull()
  })

  it('protects starred versions, active versions, and batch-referenced versions from eviction and manual removal', () => {
    const dir = makeTempAssetDir()
    const store = createVersionStore(dir, {
      limits: {
        anchor: 2,
        anchors: 2,
      },
    })
    const png = makePngBuffer([0, 255, 0, 255])

    const v1 = store.add({
      slot: 'anchor:E',
      label: 'E v1 starred',
      files: { image: { filename: 'image.png', data: png } },
    })
    store.star(v1.id, true)

    const v2 = store.add({
      slot: 'anchor:E',
      label: 'E v2 in batch',
      files: { image: { filename: 'image.png', data: png } },
    })
    const batch = store.addBatch({
      slot: 'anchors',
      label: 'Kept Batch',
      members: { 'anchor:E': v2.id },
    })

    // Add 4 more unstarred single versions (cap = 2)
    let latestId = ''
    for (let i = 0; i < 4; i++) {
      const added = store.add({
        slot: 'anchor:E',
        label: `E extra #${i}`,
        files: { image: { filename: 'image.png', data: png } },
      })
      latestId = added.id
    }

    // Starred v1, batch-referenced v2, and active latestId must all survive
    expect(store.get(v1.id)?.starred).toBe(true)
    expect(store.get(v2.id)).not.toBeNull()
    expect(store.active('anchor:E')?.id).toBe(latestId)
    // Unstarred count excluding starred v1 respects cap/protection (v2 referenced + latest active = 2)
    const unstarredE = store.list('anchor:E').filter((e) => !e.starred)
    expect(unstarredE.length).toBeLessThanOrEqual(2)

    // Manual removal protections:
    // 1. Cannot remove active version
    expect(() => store.remove(latestId)).toThrow(/当前正在使用的版本不能删除/)
    // 2. Cannot remove starred version
    expect(() => store.remove(v1.id)).toThrow(/已星标保护的版本不能删除/)
    // 3. Cannot remove version referenced by batch
    expect(() => store.remove(v2.id)).toThrow(/仍被批次/)

    // Removing the non-active, unstarred batch unlocks removing v2
    store.remove(batch.id)
    expect(store.get(batch.id)).toBeNull()
    store.remove(v2.id)
    expect(store.get(v2.id)).toBeNull()

    // Default SLOT_VERSION_LIMITS sanity check
    expect(SLOT_VERSION_LIMITS.master).toBe(10)
    expect(SLOT_VERSION_LIMITS.anchors).toBe(6)
    expect(SLOT_VERSION_LIMITS.actions).toBe(8)
  })

  it('activates a batch atomically and clears diverged batch active pointer when a single slot diverges', () => {
    const dir = makeTempAssetDir()
    const store = createVersionStore(dir)
    const png = makePngBuffer([0, 255, 0, 255])

    const e1 = store.add({
      slot: 'action:walk:E',
      label: 'walk E v1',
      files: { strip: { filename: 'strip.png', data: png } },
    })
    const s1 = store.add({
      slot: 'action:walk:S',
      label: 'walk S v1',
      files: { strip: { filename: 'strip.png', data: png } },
    })
    const batch1 = store.addBatch({
      slot: 'actions:walk',
      label: 'walk batch 1',
      members: { 'action:walk:E': e1.id, 'action:walk:S': s1.id },
    })

    const e2 = store.add({
      slot: 'action:walk:E',
      label: 'walk E v2',
      files: { strip: { filename: 'strip.png', data: png } },
    })
    // Diverging E clears batch1 as active batch pointer
    expect(store.active('actions:walk')).toBeNull()
    expect(store.active('action:walk:E')?.id).toBe(e2.id)

    // Activating batch1 switches BOTH E and S pointers back atomically
    store.activate(batch1.id)
    expect(store.active('actions:walk')?.id).toBe(batch1.id)
    expect(store.active('action:walk:E')?.id).toBe(e1.id)
    expect(store.active('action:walk:S')?.id).toBe(s1.id)
  })

  it('putBaked retains only the single latest baked hash PNG per version and putFile/deleteFile manage overrides cleanly', () => {
    const dir = makeTempAssetDir()
    const store = createVersionStore(dir)
    const rawPng = makePngBuffer([0, 255, 0, 255])
    const baked1 = makePngBuffer([0, 0, 0, 0], [180, 40, 40, 255])
    const baked2 = makePngBuffer([0, 0, 0, 0], [40, 180, 220, 255])

    const v = store.add({
      slot: 'master',
      label: 'master v1',
      files: { image: { filename: 'image.png', data: rawPng } },
    })

    const afterBake1 = store.putBaked(v.id, {
      processHash: 'v1|hd_smooth|128|hashA',
      pngBuffer: baked1,
      frameSize: 128,
    })
    const firstFile = afterBake1.meta.baked!.file
    expect(firstFile).toMatch(/^baked\/[0-9a-f]{16}\.png$/)
    expect(store.resolveFile(v.id, firstFile)).not.toBeNull()

    const afterBake2 = store.putBaked(v.id, {
      processHash: 'v1|hd_smooth|256|hashB',
      pngBuffer: baked2,
      frameSize: 256,
    })
    const secondFile = afterBake2.meta.baked!.file
    expect(secondFile).not.toBe(firstFile)
    // Previous baked hash file MUST be cleaned up automatically
    expect(store.resolveFile(v.id, firstFile)).toBeNull()
    expect(store.resolveFile(v.id, secondFile)).not.toBeNull()

    const bakedDirFiles = fs.readdirSync(path.join(dir, 'v', v.id, 'baked'))
    expect(bakedDirFiles).toHaveLength(1)
    expect(store.list('master')).toHaveLength(1)

    // Override putFile / deleteFile
    store.putFile(v.id, 'overrides/f0.png', baked1)
    expect(store.resolveFile(v.id, 'overrides/f0.png')).not.toBeNull()
    store.deleteFile(v.id, 'overrides/f0.png')
    expect(store.resolveFile(v.id, 'overrides/f0.png')).toBeNull()
  })

  it('blocks path traversal attempts in resolveFile and putFile', () => {
    const dir = makeTempAssetDir()
    const store = createVersionStore(dir)
    const png = makePngBuffer([0, 255, 0, 255])
    fs.writeFileSync(path.join(dir, 'asset.json'), '{"secret":true}\n')

    const v = store.add({
      slot: 'master',
      label: 'master v1',
      files: { image: { filename: 'image.png', data: png } },
    })

    expect(() => store.resolveFile(v.id, '../../asset.json')).toThrow(/越界/)
    expect(() => store.resolveFile(v.id, '../versions.json')).toThrow(/越界/)
    expect(() => store.resolveFile(v.id, 'overrides/../../asset.json')).toThrow(/越界/)
    expect(() => store.resolveFile(v.id, 'bad\\path.png')).toThrow(/越界/)
    expect(() => store.resolveFile(v.id, 'bad\0.png')).toThrow(/越界/)
    expect(() => store.resolveFile('../escape', 'image.png')).toThrow(/越界/)
    expect(() => store.putFile(v.id, '../../pwn.txt', Buffer.from('nope'))).toThrow(/越界/)

    // Missing file inside valid dir returns null (not an error)
    expect(store.resolveFile(v.id, 'nonexistent.png')).toBeNull()
  })
})
