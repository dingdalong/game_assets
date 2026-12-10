/**
 * Phase 6: 2D Modular Paper-Doll / Socket Rigging & Spine / Godot 4 Exporter
 * Reuses Phase 2's Base Bodies & Equipment Parts for instant $0 runtime equipment swapping
 * (no rubbery puppet distortion — clean Z-ordered Sprite2D / Spine slot attachment rig!).
 */

import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type ModularPartSlot,
  type PaperDollRigConfig,
  type PaperDollSlotId,
  type PaperDollSocketTransform,
} from '@shared/types'

export const PAPER_DOLL_SLOT_ORDER: readonly PaperDollSlotId[] = [
  'cloak',
  'legs',
  'chest',
  'head',
  'weapon_off',
  'weapon_main',
] as const

export const PAPER_DOLL_SLOT_META: Record<
  PaperDollSlotId,
  {
    id: PaperDollSlotId
    label: string
    boneName: string
    godotNodeName: string
    sourceModularSlots: ModularPartSlot[]
  }
> = {
  cloak: {
    id: 'cloak',
    label: '披风 / 背饰（后层）',
    boneName: 'socket_cloak',
    godotNodeName: 'CloakSocket',
    sourceModularSlots: ['back_or_offhand'],
  },
  legs: {
    id: 'legs',
    label: '下装 / 护腿',
    boneName: 'socket_legs',
    godotNodeName: 'LegsSocket',
    sourceModularSlots: ['outfit'],
  },
  chest: {
    id: 'chest',
    label: '胸甲 / 服饰主层',
    boneName: 'socket_chest',
    godotNodeName: 'ChestSocket',
    sourceModularSlots: ['outfit'],
  },
  head: {
    id: 'head',
    label: '头盔 / 头饰',
    boneName: 'socket_head',
    godotNodeName: 'HeadSocket',
    sourceModularSlots: ['head'],
  },
  weapon_off: {
    id: 'weapon_off',
    label: '副手 / 盾牌',
    boneName: 'socket_weapon_off',
    godotNodeName: 'OffhandSocket',
    sourceModularSlots: ['back_or_offhand', 'weapon_main'],
  },
  weapon_main: {
    id: 'weapon_main',
    label: '主手武器（前层）',
    boneName: 'socket_weapon_main',
    godotNodeName: 'MainWeaponSocket',
    sourceModularSlots: ['weapon_main'],
  },
}

/** Maps a Phase 2 ModularEquipmentPart slot into its most natural Paper-Doll socket slot. */
export function mapModularSlotToPaperDollSlot(slot: ModularPartSlot): PaperDollSlotId {
  if (slot === 'head') return 'head'
  if (slot === 'weapon_main') return 'weapon_main'
  if (slot === 'back_or_offhand') return 'cloak'
  return 'chest'
}

export function createDefaultPaperDollRig(
  bodies: ModularBaseBody[],
  parts: ModularEquipmentPart[]
): PaperDollRigConfig {
  const equippedPartIds: Partial<Record<PaperDollSlotId, string>> = {}
  for (const part of parts) {
    const targetSlot = mapModularSlotToPaperDollSlot(part.slot)
    if (!equippedPartIds[targetSlot]) {
      equippedPartIds[targetSlot] = part.id
    }
  }
  return {
    baseBodyId: bodies[0]?.id ?? null,
    equippedPartIds,
    sockets: {
      cloak: { ...DEFAULT_PAPER_DOLL_SOCKETS.cloak },
      legs: { ...DEFAULT_PAPER_DOLL_SOCKETS.legs },
      chest: { ...DEFAULT_PAPER_DOLL_SOCKETS.chest },
      head: { ...DEFAULT_PAPER_DOLL_SOCKETS.head },
      weapon_off: { ...DEFAULT_PAPER_DOLL_SOCKETS.weapon_off },
      weapon_main: { ...DEFAULT_PAPER_DOLL_SOCKETS.weapon_main },
    },
  }
}

export interface PaperDollExportPartRef {
  slotId: PaperDollSlotId
  partId: string
  partName: string
  textureRelPath: string
  transform: PaperDollSocketTransform
}

/**
 * Generates a Spine 4.x-compatible JSON skeleton rig (`skeleton / bones / slots / skins / animations`)
 * with subtle `idle_breathe` animation and swap-ready equipment attachment skins.
 */
export function buildSpineCompatibleRigJson(params: {
  rigName: string
  canvasSizePx?: number
  bodyTextureRelPath: string
  equippedParts: PaperDollExportPartRef[]
}) {
  const size = params.canvasSizePx ?? 512
  const sortedSlots = [...params.equippedParts].sort(
    (a, b) => a.transform.zIndex - b.transform.zIndex
  )
  const behindBody = sortedSlots.filter((p) => p.transform.zIndex < 0)
  const inFrontOfBody = sortedSlots.filter((p) => p.transform.zIndex >= 0)

  const bones: Array<Record<string, unknown>> = [
    { name: 'root' },
    { name: 'torso', parent: 'root', x: 0, y: Math.round(size * 0.5) },
  ]

  for (const slotId of PAPER_DOLL_SLOT_ORDER) {
    const meta = PAPER_DOLL_SLOT_META[slotId]
    const match = sortedSlots.find((p) => p.slotId === slotId)
    const tr = match?.transform ?? DEFAULT_PAPER_DOLL_SOCKETS[slotId]
    bones.push({
      name: meta.boneName,
      parent: 'torso',
      x: Math.round(tr.x * size),
      y: Math.round(-tr.y * size),
      rotation: Number((-tr.rotationDeg).toFixed(2)),
      scaleX: Number((tr.flipX ? -tr.scale : tr.scale).toFixed(3)),
      scaleY: Number(tr.scale.toFixed(3)),
    })
  }

  const slots: Array<{ name: string; bone: string; attachment: string }> = [
    ...behindBody.map((p) => ({
      name: PAPER_DOLL_SLOT_META[p.slotId].boneName,
      bone: PAPER_DOLL_SLOT_META[p.slotId].boneName,
      attachment: p.partId,
    })),
    { name: 'base_body', bone: 'torso', attachment: 'base_body' },
    ...inFrontOfBody.map((p) => ({
      name: PAPER_DOLL_SLOT_META[p.slotId].boneName,
      bone: PAPER_DOLL_SLOT_META[p.slotId].boneName,
      attachment: p.partId,
    })),
  ]

  const attachments: Record<string, Record<string, Record<string, unknown>>> = {
    base_body: {
      base_body: {
        path: params.bodyTextureRelPath,
        width: size,
        height: size,
      },
    },
  }
  for (const p of sortedSlots) {
    const slotKey = PAPER_DOLL_SLOT_META[p.slotId].boneName
    attachments[slotKey] = {
      [p.partId]: {
        name: p.partName,
        path: p.textureRelPath,
        width: size,
        height: size,
      },
    }
  }

  return {
    skeleton: {
      hash: `pixelforge_${Date.now().toString(36)}`,
      spine: '4.1.00',
      width: size,
      height: size,
      images: './',
      generator: 'PixelForge Studio 2D Socket Rig',
    },
    bones,
    slots,
    skins: [
      {
        name: params.rigName || 'default',
        attachments,
      },
    ],
    animations: {
      idle_breathe: {
        bones: {
          torso: {
            translate: [
              { time: 0, y: 0 },
              { time: 0.75, y: 4 },
              { time: 1.5, y: 0 },
            ],
            scale: [
              { time: 0, x: 1, y: 1 },
              { time: 0.75, x: 1.01, y: 0.99 },
              { time: 1.5, x: 1, y: 1 },
            ],
          },
          socket_weapon_main: {
            rotate: [
              { time: 0, value: 0 },
              { time: 0.75, value: -2.5 },
              { time: 1.5, value: 0 },
            ],
          },
        },
      },
    },
  }
}

/**
 * Generates a drop-in Godot 4 `Node2D` Paper-Doll `.tscn` scene with Z-sorted `Sprite2D` sockets
 * so developers can swap equipment textures at runtime via `$MainWeaponSocket.texture = load(...)`.
 */
export function buildGodot4PaperDollTscn(params: {
  nodeName: string
  canvasSizePx?: number
  bodyResPath: string
  equippedParts: PaperDollExportPartRef[]
}): string {
  const size = params.canvasSizePx ?? 512
  const safeNode = params.nodeName.replace(/[^a-zA-Z0-9_]/g, '_') || 'ModularHeroRig'
  const sorted = [...params.equippedParts].sort((a, b) => a.transform.zIndex - b.transform.zIndex)

  const extLines: string[] = [
    `[ext_resource type="Texture2D" path="res://${params.bodyResPath}" id="1_body"]`,
  ]
  sorted.forEach((p, idx) => {
    extLines.push(
      `[ext_resource type="Texture2D" path="res://${p.textureRelPath}" id="${idx + 2}_${p.slotId}"]`
    )
  })

  const nodeLines: string[] = [
    `[node name="${safeNode}" type="Node2D"]`,
    ``,
    `[node name="BaseBody" type="Sprite2D" parent="."]`,
    `z_index = 0`,
    `texture = ExtResource("1_body")`,
  ]

  sorted.forEach((p, idx) => {
    const meta = PAPER_DOLL_SLOT_META[p.slotId]
    const px = Math.round(p.transform.x * size)
    const py = Math.round(p.transform.y * size)
    const sx = Number((p.transform.flipX ? -p.transform.scale : p.transform.scale).toFixed(3))
    const sy = Number(p.transform.scale.toFixed(3))
    const rotRad = Number(((p.transform.rotationDeg * Math.PI) / 180).toFixed(4))
    nodeLines.push(
      ``,
      `[node name="${meta.godotNodeName}" type="Sprite2D" parent="."]`,
      `z_index = ${p.transform.zIndex}`,
      `position = Vector2(${px}, ${py})`,
      `rotation = ${rotRad}`,
      `scale = Vector2(${sx}, ${sy})`,
      `texture = ExtResource("${idx + 2}_${p.slotId}")`
    )
  })

  return `[gd_scene load_steps=${extLines.length + 1} format=3]\n\n${extLines.join('\n')}\n\n${nodeLines.join('\n')}\n`
}
