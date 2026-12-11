import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FolderPlus, Palette, Sparkles } from 'lucide-react'
import { useNavigate, useOutletContext, useSearchParams } from 'react-router'
import { useTRPC } from '@/app/trpc'
import { Button } from '@/components/ui/button'
import type { AppShellContext } from './AppShell'

/**
 * Onboarding route `/games/new` when API key is configured and user creates their first (or new) game.
 * Supports `?stylePackId=<id>` from StyleWorkshop LockStep to preselect the chosen style pack.
 */
export function NewGameRoute() {
  const trpc = useTRPC()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { openGameDialog } = useOutletContext<AppShellContext>()
  const stylesQuery = useQuery(trpc.styles.list.queryOptions())
  const preselectStyleId = searchParams.get('stylePackId')
  const autoOpenedKeyRef = useRef<string | null>(null)

  useEffect(() => {
    const key = preselectStyleId ?? '__default__'
    if (autoOpenedKeyRef.current === key) return
    autoOpenedKeyRef.current = key
    openGameDialog('create', preselectStyleId)
  }, [openGameDialog, preselectStyleId])

  return (
    <main
      id="studio-main"
      className="mx-auto flex w-full max-w-[1560px] flex-1 items-center justify-center px-4 py-10 lg:px-6"
    >
      <section className="mx-auto max-w-2xl rounded-2xl border border-slate-800/90 bg-[#111622] p-8 text-center shadow-xl">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-500/35 bg-cyan-500/12">
          <Sparkles className="h-6 w-6 text-cyan-300" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-white">
          先创建一个游戏项目，并锁定它的画风基准
        </h1>
        <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-slate-400">
          PixelForge 采用「全局风格实验室 + 独立游戏项目」双层架构：创建项目时选定一套风格包，后续角色、体模、场景、道具、UI
          与后期能力都会自动保持 100% 统一；需要微调时随时去风格实验室调整或派生子风格。
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button
            type="button"
            onClick={() => openGameDialog('create', preselectStyleId)}
            className="bg-cyan-400 px-5 text-xs font-semibold text-slate-950 hover:bg-cyan-300"
          >
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            <span>
              新建游戏项目
              {stylesQuery.data ? `（内置 ${stylesQuery.data.length} 套风格可选）` : ''}
            </span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate('/styles')}
            className="border-amber-500/40 bg-amber-500/12 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 hover:text-amber-100"
          >
            <Palette className="h-4 w-4" aria-hidden="true" />
            <span>先去风格实验室自定义 / 派生画风</span>
          </Button>
        </div>
        <div className="mt-5">
          <button
            type="button"
            onClick={() => navigate('/demo/character/master')}
            className="cursor-pointer text-[11px] text-slate-500 underline-offset-4 hover:text-slate-300 hover:underline"
          >
            或先进入免 Key 演示模式体验功能
          </button>
        </div>
      </section>
    </main>
  )
}
