import { useState } from 'react'
import { PackageCheck, Shirt, SlidersHorizontal } from 'lucide-react'
import type { CharacterSummary } from '@shared/character'
import type {
  ColorGradeConfig,
  ModularBaseBody,
  ModularEquipmentPart,
  PaperDollRigConfig,
  PropIconAsset,
  SceneRecord,
  SceneSummary,
  StylePack,
  UiAsset,
} from '@shared/types'
import { ColorGradeControls } from '../components/ColorGradeControls'
import { LiveGradeStageCanvas } from '../components/LiveGradeStageCanvas'
import { PaperDollRigStage } from '../components/PaperDollRigStage'

export interface GradeStepProps {
  gameId: string | null
  activeStylePack: StylePack | null
  allowGlobalLut: boolean
  colorGrade: ColorGradeConfig
  effectiveColorGrade: ColorGradeConfig
  onColorGradeChange: (next: ColorGradeConfig) => void
  paperDollRig: PaperDollRigConfig
  onPaperDollRigChange: (next: PaperDollRigConfig) => void
  characters: readonly CharacterSummary[]
  preferredCharacterId?: string | null
  modularBodies: readonly ModularBaseBody[]
  modularParts: readonly ModularEquipmentPart[]
  scenes: readonly SceneSummary[]
  activeScene: SceneRecord | null
  onSelectScene: (sceneId: string) => void
  props: readonly PropIconAsset[]
  uiAssets: readonly UiAsset[]
  active: boolean
  onOpenStyleLab?: () => void
  onJumpToModular: () => void
  onGoToExport: () => void
}

/**
 * Step ②: Unified LUT Color Grading & Full-Category Live Vertical Slice
 * (`@container` adaptive so 1440×900 3-column ~648px center pane stays crisp with 0px squeeze).
 */
export function GradeStep({
  gameId,
  activeStylePack,
  allowGlobalLut,
  colorGrade,
  effectiveColorGrade,
  onColorGradeChange,
  paperDollRig,
  onPaperDollRigChange,
  characters,
  preferredCharacterId,
  modularBodies,
  modularParts,
  scenes,
  activeScene,
  onSelectScene,
  props,
  uiAssets,
  active,
  onOpenStyleLab,
  onJumpToModular,
  onGoToExport,
}: GradeStepProps) {
  const [subMode, setSubMode] = useState<'lut_stage' | 'paper_doll'>('lut_stage')

  return (
    <div className="@container min-w-0 space-y-4 p-4">
      {/* Sub-mode switcher header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1">
          <button
            type="button"
            aria-pressed={subMode === 'lut_stage'}
            onClick={() => setSubMode('lut_stage')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              subMode === 'lut_stage'
                ? 'bg-teal-500/20 text-teal-100 ring-1 ring-teal-400/45'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
            <span>全品类同屏调色试玩</span>
          </button>
          <button
            type="button"
            aria-pressed={subMode === 'paper_doll'}
            onClick={() => setSubMode('paper_doll')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              subMode === 'paper_doll'
                ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/45'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Shirt className="size-3.5 shrink-0" aria-hidden="true" />
            <span>2D 换装挂点骨架 ($0)</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onGoToExport}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-500/25"
        >
          <PackageCheck className="size-3.5 shrink-0" aria-hidden="true" />
          <span>下一步：全品类整包交付 →</span>
        </button>
      </div>

      {subMode === 'lut_stage' ? (
        <div className="grid grid-cols-1 gap-4 @[960px]:grid-cols-12">
          <div className="min-w-0 @[960px]:col-span-8">
            <LiveGradeStageCanvas
              gameId={gameId}
              activeStylePack={activeStylePack}
              effectiveColorGrade={effectiveColorGrade}
              characters={characters}
              preferredCharacterId={preferredCharacterId}
              scenes={scenes}
              activeScene={activeScene}
              onSelectScene={onSelectScene}
              props={props}
              modularParts={modularParts}
              uiAssets={uiAssets}
              active={active && subMode === 'lut_stage'}
            />
          </div>

          {/* Inline LUT Desk (stacks cleanly below stage on 648px center column, side-by-side when wide) */}
          <div className="@container min-w-0 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[960px]:col-span-4">
            <h2 className="mb-3 text-xs font-bold text-white">整包 LUT 调色台</h2>
            <ColorGradeControls
              colorGrade={colorGrade}
              onChange={onColorGradeChange}
              allowGlobalLut={allowGlobalLut}
              stylePackName={activeStylePack?.name}
              onOpenStyleLab={onOpenStyleLab}
            />
          </div>
        </div>
      ) : (
        <PaperDollRigStage
          paperDollRig={paperDollRig}
          onPaperDollRigChange={onPaperDollRigChange}
          modularBodies={modularBodies}
          modularParts={modularParts}
          effectiveColorGrade={effectiveColorGrade}
          active={active && subMode === 'paper_doll'}
          onJumpToModular={onJumpToModular}
        />
      )}
    </div>
  )
}
