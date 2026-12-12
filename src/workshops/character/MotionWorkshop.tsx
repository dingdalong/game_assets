import { CharacterWorkshop } from './CharacterWorkshop'

export interface MotionWorkshopProps {
  /** Explicitly force demo mode when mounted on `/demo/motion/:step?` */
  demoMode?: boolean
}

/**
 * 动作工坊 (Motion Workshop):
 * Dedicated 4-step animation pipeline (① 8 向锚点 → ② 动作生成 → ③ 精修校准 → ④ 试玩导出)
 * sharing the exact same CharacterRecord archive, pixel derivation, and hierarchical job locks
 * as Character Workshop (`人物工坊`), with a two-level Character ▸ Action navigation tree.
 */
export function MotionWorkshop({ demoMode }: MotionWorkshopProps = {}) {
  return <CharacterWorkshop mode="motion" demoMode={demoMode} />
}
