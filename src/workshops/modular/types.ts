import type {
  AssetChromaSource,
  AssetLineageEntry,
  ModularBaseBody,
  ModularCompositeRecord,
  ModularEquipmentPart,
} from '@shared/types'
import type { VersionPanelEntry } from '@/components/VersionPanel'

export interface ModularBodyItem extends ModularBaseBody {
  activeVersionId?: string | null
  chromaSource?: AssetChromaSource | null
  versions?: VersionPanelEntry[]
  lineage?: AssetLineageEntry[]
  referencedBy?: string[]
}

export interface ModularPartItem extends ModularEquipmentPart {
  activeVersionId?: string | null
  chromaSource?: AssetChromaSource | null
  versions?: VersionPanelEntry[]
  lineage?: AssetLineageEntry[]
  referencedBy?: string[]
}

export interface ModularCompositeItem extends ModularCompositeRecord {
  activeVersionId?: string | null
  chromaSource?: AssetChromaSource | null
  versions?: VersionPanelEntry[]
  lineage?: AssetLineageEntry[]
  referencedBy?: string[]
}

export interface CharacterOptionSummary {
  id: string
  name: string
  masterUrl?: string | null
  previewUrl?: string | null
}
