import type { ColorGradeConfig } from '@shared/types'
import { ColorGradeControls } from '../components/ColorGradeControls'

export interface BundleGradeTabProps {
  colorGrade: ColorGradeConfig
  onChange: (next: ColorGradeConfig) => void
  allowGlobalLut: boolean
  stylePackName?: string | null
  saveStatus: 'idle' | 'dirty' | 'saving' | 'error'
  onOpenStyleLab?: () => void
}

/**
 * Right Inspector Tab 2: 「调色」
 * Always accessible across all 3 steps; changes debounce-save via `trpc.bundle.updateColorGrade`
 * and flush cleanly on unmount/navigation.
 */
export function BundleGradeTab({
  colorGrade,
  onChange,
  allowGlobalLut,
  stylePackName,
  saveStatus,
  onOpenStyleLab,
}: BundleGradeTabProps) {
  return (
    <div className="@container min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-semibold text-slate-200">整包全局 LUT 调色</span>
        <span
          className={
            saveStatus === 'error'
              ? 'text-rose-300'
              : saveStatus === 'saving' || saveStatus === 'dirty'
                ? 'text-cyan-300'
                : 'text-slate-500'
          }
        >
          {saveStatus === 'saving'
            ? '保存中…'
            : saveStatus === 'dirty'
              ? '待自动保存'
              : saveStatus === 'error'
                ? '保存失败'
                : '已同步'}
        </span>
      </div>

      <ColorGradeControls
        colorGrade={colorGrade}
        onChange={onChange}
        allowGlobalLut={allowGlobalLut}
        stylePackName={stylePackName}
        onOpenStyleLab={onOpenStyleLab}
        compact
      />
    </div>
  )
}
