import { useMemo } from 'react'
import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  type PaperDollRigConfig,
} from '@shared/types'
import type { ModularStepId } from '@shared/pipelines'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import {
  downloadEquipmentIconPng,
  exportIconPackZipBlob,
  type IconExportSize,
  type IconRarityFrame,
} from '@/lib/iconExport'
import {
  buildGodot4PaperDollTscn,
  buildSpineCompatibleRigJson,
  PAPER_DOLL_SLOT_ORDER,
  type PaperDollExportPartRef,
} from '@/lib/paperDollRig'
import type { ModularBodyItem, ModularCompositeItem, ModularPartItem } from '../types'

export interface ModularExportTabProps {
  currentStep: ModularStepId
  selectedBody: ModularBodyItem | null
  selectedPart: ModularPartItem | null
  activeComposite: ModularCompositeItem | null
  bodies: readonly ModularBodyItem[]
  parts: readonly ModularPartItem[]
  paperDollRig: PaperDollRigConfig
  iconRarity: IconRarityFrame
  isPixelStyle: boolean
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function downloadText(content: string, filename: string, mime = 'text/plain;charset=utf-8') {
  downloadBlob(new Blob([content], { type: mime }), filename)
}

export function ModularExportTab({
  currentStep,
  selectedBody,
  selectedPart,
  activeComposite,
  bodies,
  parts,
  paperDollRig,
  iconRarity,
  isPixelStyle,
}: ModularExportTabProps) {
  const partsWithImage = useMemo(() => parts.filter((p) => Boolean(p.imageUrl)), [parts])

  const paperDollBody = useMemo(
    () => bodies.find((b) => b.id === paperDollRig.baseBodyId) ?? bodies[0] ?? null,
    [bodies, paperDollRig.baseBodyId]
  )

  const buildPaperDollPartRefs = (): PaperDollExportPartRef[] => {
    const out: PaperDollExportPartRef[] = []
    for (const slotId of PAPER_DOLL_SLOT_ORDER) {
      const partId = paperDollRig.equippedPartIds[slotId]
      if (!partId) continue
      const part = parts.find((p) => p.id === partId)
      if (!part) continue
      out.push({
        slotId,
        partId: part.id,
        partName: part.name,
        textureRelPath: `modular/parts/${part.slot}_${part.id}.png`,
        transform: paperDollRig.sockets[slotId] ?? DEFAULT_PAPER_DOLL_SOCKETS[slotId],
      })
    }
    return out
  }

  const primaryAction: ExportActionItem | undefined = useMemo(() => {
    if (currentStep === 'parts' && partsWithImage.length > 0) {
      return {
        id: 'parts-icon-zip',
        label: `下载全套装备图标包 (.ZIP · ${partsWithImage.length} 件)`,
        description: '包含 32 / 64 / 128 / 256px PNG、图集 PNG 与 TexturePacker / Godot JSON',
        icon: 'zip',
        onExport: async () => {
          const blob = await exportIconPackZipBlob({
            items: partsWithImage.map((p) => ({
              id: p.id,
              name: p.name,
              category: p.slot,
              imageUrl: p.imageUrl!,
              rarity: iconRarity,
              pixelCrisp: isPixelStyle,
            })),
            sizes: [32, 64, 128, 256],
            overrideRarity: iconRarity,
            includeAtlas: true,
          })
          downloadBlob(blob, 'modular_equipment_icons.zip')
        },
      }
    }

    if (currentStep === 'compose' && activeComposite?.imageUrl) {
      return {
        id: 'composite-png',
        label: `下载融合定妆原图（${activeComposite.name}）`,
        description: '原生透明背景 1024px PNG，可直接用于角色立绘或外部编辑',
        icon: 'png',
        onExport: () =>
          downloadEquipmentIconPng({
            imageUrl: activeComposite.imageUrl!,
            filename: `${activeComposite.id}.png`,
            size: 1024,
            rarity: 'none',
            pixelCrisp: isPixelStyle,
          }),
      }
    }

    if (selectedBody?.imageUrl) {
      return {
        id: 'body-png',
        label: `下载素体原图（${selectedBody.name}）`,
        description: '标准透明背景 1024px 素体 PNG',
        icon: 'png',
        onExport: () =>
          downloadEquipmentIconPng({
            imageUrl: selectedBody.imageUrl!,
            filename: `${selectedBody.id}.png`,
            size: 1024,
            rarity: 'none',
            pixelCrisp: isPixelStyle,
          }),
      }
    }

    return undefined
  }, [currentStep, partsWithImage, iconRarity, isPixelStyle, activeComposite, selectedBody])

  const actions = useMemo<ExportActionItem[]>(() => {
    const list: ExportActionItem[] = []

    if (selectedPart?.imageUrl) {
      for (const sz of [32, 64, 128, 256] as IconExportSize[]) {
        list.push({
          id: `part-${sz}`,
          label: `${sz}×${sz} 图标`,
          description: selectedPart.name,
          icon: 'png',
          badge: `${sz}px`,
          onExport: () =>
            downloadEquipmentIconPng({
              imageUrl: selectedPart.imageUrl!,
              filename: `${selectedPart.id}_icon_${sz}px.png`,
              size: sz,
              rarity: iconRarity,
              pixelCrisp: isPixelStyle,
            }),
        })
      }
    }

    if (paperDollBody) {
      list.push({
        id: 'spine-rig',
        label: 'Spine 4.x 纸娃娃骨架',
        description: '含 idle_breathe 与 6 挂点皮肤',
        icon: 'json',
        badge: 'JSON',
        onExport: () => {
          const json = buildSpineCompatibleRigJson({
            rigName: paperDollBody.name,
            bodyTextureRelPath: `modular/bodies/${paperDollBody.id}.png`,
            equippedParts: buildPaperDollPartRefs(),
          })
          downloadText(
            `${JSON.stringify(json, null, 2)}\n`,
            `${paperDollBody.id}_spine_rig.json`,
            'application/json'
          )
        },
      })
      list.push({
        id: 'godot-rig',
        label: 'Godot 4 纸娃娃场景',
        description: 'Node2D + Z 序 Sprite2D 挂点',
        icon: 'godot',
        badge: '.tscn',
        onExport: () => {
          const tscn = buildGodot4PaperDollTscn({
            nodeName: 'ModularHeroRig',
            bodyResPath: `modular/bodies/${paperDollBody.id}.png`,
            equippedParts: buildPaperDollPartRefs(),
          })
          downloadText(tscn, `${paperDollBody.id}_paper_doll.tscn`)
        },
      })
    }

    return list
  }, [selectedPart, iconRarity, isPixelStyle, paperDollBody, paperDollRig, parts])

  return (
    <ExportPanel
      primaryAction={primaryAction}
      actions={actions}
      actionsTitle="单项导出与引擎骨架"
      hideSyncSection
    />
  )
}
