import fs from 'node:fs'
import path from 'node:path'

const PROJECTS_DIR = path.join(process.cwd(), 'projects')

export interface SavedProjectSummary {
  id: string
  name: string
  updatedAt: string
  spriteSize: number
  directionMode: string
  previewDataUrl?: string
}

function ensureDir(): void {
  if (!fs.existsSync(PROJECTS_DIR)) {
    fs.mkdirSync(PROJECTS_DIR, { recursive: true })
  }
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || `char_${Date.now()}`
}

export function listProjects(): SavedProjectSummary[] {
  ensureDir()
  const files = fs.readdirSync(PROJECTS_DIR).filter((f) => f.endsWith('.json'))
  const list: SavedProjectSummary[] = []
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(PROJECTS_DIR, file), 'utf-8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      list.push({
        id: String(parsed.id || file.replace('.json', '')),
        name: String(parsed.name || '未命名角色'),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        spriteSize: Number(parsed.spriteSize || 48),
        directionMode: String(parsed.directionMode || 'mirror_5'),
        previewDataUrl:
          typeof parsed.previewDataUrl === 'string' ? parsed.previewDataUrl : undefined,
      })
    } catch {
      // Skip malformed files
    }
  }
  return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function saveProject(id: string, payload: Record<string, unknown>): SavedProjectSummary {
  ensureDir()
  const safeId = sanitizeId(id)
  const updatedAt = new Date().toISOString()
  const record: Record<string, unknown> = {
    ...payload,
    id: safeId,
    updatedAt,
  }
  fs.writeFileSync(path.join(PROJECTS_DIR, `${safeId}.json`), JSON.stringify(record), 'utf-8')
  return {
    id: safeId,
    name: String(record.name || '未命名角色'),
    updatedAt,
    spriteSize: Number(record.spriteSize || 48),
    directionMode: String(record.directionMode || 'mirror_5'),
    previewDataUrl: typeof record.previewDataUrl === 'string' ? record.previewDataUrl : undefined,
  }
}

export function loadProject(id: string): Record<string, unknown> | null {
  ensureDir()
  const safeId = sanitizeId(id)
  const filePath = path.join(PROJECTS_DIR, `${safeId}.json`)
  if (!fs.existsSync(filePath)) return null
  return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>
}

export function deleteProject(id: string): boolean {
  ensureDir()
  const safeId = sanitizeId(id)
  const filePath = path.join(PROJECTS_DIR, `${safeId}.json`)
  if (!fs.existsSync(filePath)) return false
  fs.unlinkSync(filePath)
  return true
}
