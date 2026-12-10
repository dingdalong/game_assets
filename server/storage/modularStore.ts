/**
 * Folder-based local Modular Character Asset store (`modular/bodies/<id>/` and `modular/parts/<id>/`).
 * Stores structured metadata (`body.json` / `part.json`) separately from native transparent RGBA PNGs
 * (`body.png` / `part.png`) so base bodies and equipment parts/icons can be shared across characters.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  MODULAR_PART_SLOTS,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularEquipmentPart,
  type ModularPartSlot,
} from '../../shared/types.js'

const DEFAULT_MODULAR_DIR = path.join(process.cwd(), 'modular')
const VALID_SLOTS = new Set<string>(MODULAR_PART_SLOTS)

export function sanitizeModularId(raw: string, prefix: 'body' | 'part'): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || `${prefix}_${Date.now().toString(36)}`
}

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

function decodeDataUrlOrBase64(dataUrlOrB64: string): Buffer {
  const commaIdx = dataUrlOrB64.indexOf(',')
  const payload =
    dataUrlOrB64.startsWith('data:') && commaIdx >= 0
      ? dataUrlOrB64.slice(commaIdx + 1)
      : dataUrlOrB64
  return Buffer.from(payload, 'base64')
}

export interface CreateBaseBodyInput {
  id?: string
  name: string
  stylePackId?: string | null
  bodyType: ModularBodyType
  prompt: string
  skinTone?: string
  hairStyle?: string
  sourceSummary?: string
}

export interface UpdateBaseBodyPatch {
  name?: string
  stylePackId?: string | null
  bodyType?: ModularBodyType
  prompt?: string
  skinTone?: string
  hairStyle?: string
  sourceSummary?: string
}

export interface CreateEquipmentPartInput {
  id?: string
  name: string
  slot: ModularPartSlot
  stylePackId?: string | null
  prompt: string
  paletteNote?: string
  sourceSummary?: string
  extractedFromProjectId?: string | null
}

export interface UpdateEquipmentPartPatch {
  name?: string
  slot?: ModularPartSlot
  stylePackId?: string | null
  prompt?: string
  paletteNote?: string
  sourceSummary?: string
}

export function createModularStore(rootDir = DEFAULT_MODULAR_DIR) {
  const bodiesRoot = path.join(rootDir, 'bodies')
  const partsRoot = path.join(rootDir, 'parts')

  const ensureRoots = () => {
    fs.mkdirSync(bodiesRoot, { recursive: true })
    fs.mkdirSync(partsRoot, { recursive: true })
  }

  const getItemDir = (kind: 'bodies' | 'parts', rawId: string) => {
    const base = kind === 'bodies' ? bodiesRoot : partsRoot
    const safeId = sanitizeModularId(rawId, kind === 'bodies' ? 'body' : 'part')
    const dir = path.resolve(base, safeId)
    const resolvedBase = path.resolve(base)
    if (!dir.startsWith(`${resolvedBase}${path.sep}`)) {
      throw new Error('非法模块化资产路径')
    }
    return { safeId, dir }
  }

  const hydrateBodyUrl = (body: ModularBaseBody): ModularBaseBody => ({
    ...body,
    imageUrl: `/api/modular/asset/bodies/${encodeURIComponent(body.id)}/${body.imageFile}?v=${encodeURIComponent(body.updatedAt)}`,
  })

  const hydratePartUrl = (part: ModularEquipmentPart): ModularEquipmentPart => ({
    ...part,
    imageUrl: `/api/modular/asset/parts/${encodeURIComponent(part.id)}/${part.imageFile}?v=${encodeURIComponent(part.updatedAt)}`,
  })

  const readBodyFromDir = (dir: string): ModularBaseBody | null => {
    const metaPath = path.join(dir, 'body.json')
    if (!fs.existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<ModularBaseBody>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeModularId(String(parsed.id || path.basename(dir)), 'body')
      const body: ModularBaseBody = {
        version: 1,
        id,
        name: String(parsed.name || '未命名体模'),
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        bodyType: (parsed.bodyType as ModularBodyType) || 'female_standard',
        prompt: String(parsed.prompt || ''),
        skinTone: parsed.skinTone ? String(parsed.skinTone) : undefined,
        hairStyle: parsed.hairStyle ? String(parsed.hairStyle) : undefined,
        sourceSummary: parsed.sourceSummary ? String(parsed.sourceSummary) : undefined,
        imageFile: String(parsed.imageFile || 'body.png'),
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      }
      return hydrateBodyUrl(body)
    } catch {
      return null
    }
  }

  const readPartFromDir = (dir: string): ModularEquipmentPart | null => {
    const metaPath = path.join(dir, 'part.json')
    if (!fs.existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<ModularEquipmentPart>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeModularId(String(parsed.id || path.basename(dir)), 'part')
      const rawSlot = String(parsed.slot || 'outfit')
      const slot: ModularPartSlot = VALID_SLOTS.has(rawSlot)
        ? (rawSlot as ModularPartSlot)
        : 'outfit'
      const part: ModularEquipmentPart = {
        version: 1,
        id,
        name: String(parsed.name || '未命名装备'),
        slot,
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        prompt: String(parsed.prompt || ''),
        paletteNote: parsed.paletteNote ? String(parsed.paletteNote) : undefined,
        sourceSummary: parsed.sourceSummary ? String(parsed.sourceSummary) : undefined,
        extractedFromProjectId: parsed.extractedFromProjectId
          ? String(parsed.extractedFromProjectId)
          : null,
        imageFile: String(parsed.imageFile || 'part.png'),
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      }
      return hydratePartUrl(part)
    } catch {
      return null
    }
  }

  const listBaseBodies = (stylePackId?: string | null): ModularBaseBody[] => {
    ensureRoots()
    const entries = fs.readdirSync(bodiesRoot, { withFileTypes: true })
    const items: ModularBaseBody[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const item = readBodyFromDir(path.join(bodiesRoot, ent.name))
      if (!item) continue
      if (stylePackId && item.stylePackId !== stylePackId) continue
      items.push(item)
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadBaseBody = (id: string): ModularBaseBody | null => {
    try {
      const { dir } = getItemDir('bodies', id)
      return readBodyFromDir(dir)
    } catch {
      return null
    }
  }

  const saveBaseBody = (input: CreateBaseBodyInput, imageDataUrl: string): ModularBaseBody => {
    ensureRoots()
    const baseId = sanitizeModularId(
      input.id || `${input.bodyType}_${Date.now().toString(36)}`,
      'body'
    )
    let safeId = baseId
    let suffix = 2
    while (fs.existsSync(path.join(bodiesRoot, safeId))) {
      safeId = `${baseId}_${suffix++}`
    }
    const { dir } = getItemDir('bodies', safeId)
    const now = new Date().toISOString()
    const imageFile = 'body.png'
    const raw: ModularBaseBody = {
      version: 1,
      id: safeId,
      name: input.name.trim() || '新建标准体模',
      stylePackId: input.stylePackId ?? null,
      bodyType: input.bodyType || 'female_standard',
      prompt: input.prompt || '',
      skinTone: input.skinTone?.trim() || undefined,
      hairStyle: input.hairStyle?.trim() || undefined,
      sourceSummary: input.sourceSummary?.trim() || undefined,
      imageFile,
      createdAt: now,
      updatedAt: now,
    }
    atomicWriteFile(path.join(dir, imageFile), decodeDataUrlOrBase64(imageDataUrl))
    atomicWriteFile(path.join(dir, 'body.json'), JSON.stringify(raw, null, 2))
    return hydrateBodyUrl(raw)
  }

  const updateBaseBody = (id: string, patch: UpdateBaseBodyPatch): ModularBaseBody => {
    const existing = loadBaseBody(id)
    if (!existing) throw new Error('体模不存在')
    const { dir } = getItemDir('bodies', existing.id)
    const { imageUrl: _ignored, ...clean } = existing
    const updated: ModularBaseBody = {
      ...clean,
      name: patch.name !== undefined ? patch.name.trim() || clean.name : clean.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : clean.stylePackId,
      bodyType: patch.bodyType ?? clean.bodyType,
      prompt: patch.prompt ?? clean.prompt,
      skinTone: patch.skinTone !== undefined ? patch.skinTone : clean.skinTone,
      hairStyle: patch.hairStyle !== undefined ? patch.hairStyle : clean.hairStyle,
      sourceSummary: patch.sourceSummary !== undefined ? patch.sourceSummary : clean.sourceSummary,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteFile(path.join(dir, 'body.json'), JSON.stringify(updated, null, 2))
    return hydrateBodyUrl(updated)
  }

  const deleteBaseBody = (id: string): boolean => {
    try {
      const { dir } = getItemDir('bodies', id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const readBaseBodyDataUrl = (id: string): string | null => {
    try {
      const body = loadBaseBody(id)
      if (!body) return null
      const filePath = resolveModularAssetPath('bodies', body.id, body.imageFile)
      if (!filePath || !fs.existsSync(filePath)) return null
      return `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`
    } catch {
      return null
    }
  }

  const listEquipmentParts = (filter?: {
    stylePackId?: string | null
    slot?: ModularPartSlot
  }): ModularEquipmentPart[] => {
    ensureRoots()
    const entries = fs.readdirSync(partsRoot, { withFileTypes: true })
    const items: ModularEquipmentPart[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const item = readPartFromDir(path.join(partsRoot, ent.name))
      if (!item) continue
      if (filter?.stylePackId && item.stylePackId !== filter.stylePackId) continue
      if (filter?.slot && item.slot !== filter.slot) continue
      items.push(item)
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadEquipmentPart = (id: string): ModularEquipmentPart | null => {
    try {
      const { dir } = getItemDir('parts', id)
      return readPartFromDir(dir)
    } catch {
      return null
    }
  }

  const saveEquipmentPart = (
    input: CreateEquipmentPartInput,
    imageDataUrl: string
  ): ModularEquipmentPart => {
    ensureRoots()
    const slot: ModularPartSlot = VALID_SLOTS.has(input.slot) ? input.slot : 'outfit'
    const baseId = sanitizeModularId(input.id || `${slot}_${Date.now().toString(36)}`, 'part')
    let safeId = baseId
    let suffix = 2
    while (fs.existsSync(path.join(partsRoot, safeId))) {
      safeId = `${baseId}_${suffix++}`
    }
    const { dir } = getItemDir('parts', safeId)
    const now = new Date().toISOString()
    const imageFile = 'part.png'
    const raw: ModularEquipmentPart = {
      version: 1,
      id: safeId,
      name: input.name.trim() || '新建装备部件',
      slot,
      stylePackId: input.stylePackId ?? null,
      prompt: input.prompt || '',
      paletteNote: input.paletteNote?.trim() || undefined,
      sourceSummary: input.sourceSummary?.trim() || undefined,
      extractedFromProjectId: input.extractedFromProjectId ?? null,
      imageFile,
      createdAt: now,
      updatedAt: now,
    }
    atomicWriteFile(path.join(dir, imageFile), decodeDataUrlOrBase64(imageDataUrl))
    atomicWriteFile(path.join(dir, 'part.json'), JSON.stringify(raw, null, 2))
    return hydratePartUrl(raw)
  }

  const updateEquipmentPart = (id: string, patch: UpdateEquipmentPartPatch): ModularEquipmentPart => {
    const existing = loadEquipmentPart(id)
    if (!existing) throw new Error('装备部件不存在')
    const { dir } = getItemDir('parts', existing.id)
    const { imageUrl: _ignored, ...clean } = existing
    const nextSlot =
      patch.slot && VALID_SLOTS.has(patch.slot) ? patch.slot : clean.slot
    const updated: ModularEquipmentPart = {
      ...clean,
      name: patch.name !== undefined ? patch.name.trim() || clean.name : clean.name,
      slot: nextSlot,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : clean.stylePackId,
      prompt: patch.prompt ?? clean.prompt,
      paletteNote: patch.paletteNote !== undefined ? patch.paletteNote : clean.paletteNote,
      sourceSummary: patch.sourceSummary !== undefined ? patch.sourceSummary : clean.sourceSummary,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteFile(path.join(dir, 'part.json'), JSON.stringify(updated, null, 2))
    return hydratePartUrl(updated)
  }

  const deleteEquipmentPart = (id: string): boolean => {
    try {
      const { dir } = getItemDir('parts', id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const readEquipmentPartDataUrl = (id: string): string | null => {
    try {
      const part = loadEquipmentPart(id)
      if (!part) return null
      const filePath = resolveModularAssetPath('parts', part.id, part.imageFile)
      if (!filePath || !fs.existsSync(filePath)) return null
      return `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`
    } catch {
      return null
    }
  }

  const replaceBodyImage = (id: string, imageDataUrl: string): ModularBaseBody => {
    const existing = loadBaseBody(id)
    if (!existing) throw new Error('体模不存在')
    const { dir } = getItemDir('bodies', existing.id)
    const { imageUrl: _ignored, ...clean } = existing
    const updated: ModularBaseBody = { ...clean, updatedAt: new Date().toISOString() }
    atomicWriteFile(path.join(dir, clean.imageFile), decodeDataUrlOrBase64(imageDataUrl))
    atomicWriteFile(path.join(dir, 'body.json'), JSON.stringify(updated, null, 2))
    return hydrateBodyUrl(updated)
  }

  const replacePartImage = (id: string, imageDataUrl: string): ModularEquipmentPart => {
    const existing = loadEquipmentPart(id)
    if (!existing) throw new Error('装备散件不存在')
    const { dir } = getItemDir('parts', existing.id)
    const { imageUrl: _ignored, ...clean } = existing
    const updated: ModularEquipmentPart = { ...clean, updatedAt: new Date().toISOString() }
    atomicWriteFile(path.join(dir, clean.imageFile), decodeDataUrlOrBase64(imageDataUrl))
    atomicWriteFile(path.join(dir, 'part.json'), JSON.stringify(updated, null, 2))
    return hydratePartUrl(updated)
  }

  const resolveModularAssetPath = (
    kind: 'bodies' | 'parts',
    id: string,
    relPath: string
  ): string | null => {
    if (kind !== 'bodies' && kind !== 'parts') return null
    try {
      const { dir } = getItemDir(kind, id)
      const cleaned = relPath.replace(/^\/+/, '')
      if (!cleaned || cleaned.includes('..') || cleaned.includes('\\')) return null
      const target = path.resolve(dir, cleaned)
      if (!target.startsWith(`${dir}${path.sep}`)) return null
      return target
    } catch {
      return null
    }
  }

  return {
    listBaseBodies,
    loadBaseBody,
    saveBaseBody,
    updateBaseBody,
    replaceBodyImage,
    deleteBaseBody,
    readBaseBodyDataUrl,
    listEquipmentParts,
    loadEquipmentPart,
    saveEquipmentPart,
    updateEquipmentPart,
    replacePartImage,
    deleteEquipmentPart,
    readEquipmentPartDataUrl,
    resolveModularAssetPath,
  }
}

const defaultStore = createModularStore()

export const listBaseBodies = defaultStore.listBaseBodies
export const loadBaseBody = defaultStore.loadBaseBody
export const saveBaseBody = defaultStore.saveBaseBody
export const updateBaseBody = defaultStore.updateBaseBody
export const replaceBodyImage = defaultStore.replaceBodyImage
export const deleteBaseBody = defaultStore.deleteBaseBody
export const readBaseBodyDataUrl = defaultStore.readBaseBodyDataUrl
export const listEquipmentParts = defaultStore.listEquipmentParts
export const loadEquipmentPart = defaultStore.loadEquipmentPart
export const saveEquipmentPart = defaultStore.saveEquipmentPart
export const updateEquipmentPart = defaultStore.updateEquipmentPart
export const replacePartImage = defaultStore.replacePartImage
export const deleteEquipmentPart = defaultStore.deleteEquipmentPart
export const readEquipmentPartDataUrl = defaultStore.readEquipmentPartDataUrl
export const resolveModularAssetPath = defaultStore.resolveModularAssetPath
