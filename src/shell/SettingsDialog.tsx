import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FolderSync,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import type {
  GeminiImageModel,
  GeminiImageSize,
  GeminiTextModel,
  ModelSettings,
  StudioStatusResponse,
  SyncExportConfig,
  SyncExportPreset,
} from '@shared/types'
import { trpc, useTRPC } from '@/app/trpc'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

export interface SettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (updatedStatus: StudioStatusResponse) => void
}

const DEFAULT_MODELS: ModelSettings = {
  imageModel: 'gemini-nano-banana-3',
  textModel: 'gemini-4-hydrogen',
  videoModel: 'gemini-omni-1.2-flash',
  imageSize: '1K',
  batchImageSize: '1K',
}

const DEFAULT_SYNC_CONFIG: SyncExportConfig = {
  targetDir: '',
  preset: 'godot4',
  createSubfolder: true,
}

export function SettingsDialog({ open, onOpenChange, onSaved }: SettingsDialogProps) {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()

  const statusQuery = useQuery({
    ...trpcApi.system.status.queryOptions(),
    enabled: open,
  })
  const studioConfigQuery = useQuery({
    ...trpcApi.system.getStudioConfig.queryOptions(),
    enabled: open,
  })
  const csdStatusQuery = useQuery({
    ...trpcApi.system.csdStatus.queryOptions(),
    enabled: open,
    refetchInterval: (query) => (query.state.data?.state === 'downloading' ? 1200 : false),
  })

  const saveSettingsMutation = useMutation(trpcApi.system.saveSettings.mutationOptions())
  const updateStudioConfigMutation = useMutation(
    trpcApi.system.updateStudioConfig.mutationOptions()
  )
  const testConnectionMutation = useMutation(trpcApi.system.testConnection.mutationOptions())
  const downloadCsdMutation = useMutation(trpcApi.system.downloadCsdModel.mutationOptions())

  const [apiKeyInput, setApiKeyInput] = useState('')
  const [proxyInput, setProxyInput] = useState('')
  const [modelsDraft, setModelsDraft] = useState<ModelSettings>(DEFAULT_MODELS)
  const [syncDraft, setSyncDraft] = useState<SyncExportConfig>(DEFAULT_SYNC_CONFIG)
  const [autoCalDraft, setAutoCalDraft] = useState<boolean>(true)
  const [csdEnabledDraft, setCsdEnabledDraft] = useState<boolean>(true)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const status = statusQuery.data ?? null
  const studioConfig = studioConfigQuery.data ?? null
  const csdStatus = csdStatusQuery.data ?? null

  useEffect(() => {
    if (!open) return
    setApiKeyInput('')
    setTestResult(null)
    setError(null)
  }, [open])

  useEffect(() => {
    if (!open || !status) return
    setProxyInput(status.network?.configuredProxyUrl || '')
    setModelsDraft({
      ...DEFAULT_MODELS,
      ...status.models,
      batchImageSize: status.models.batchImageSize || '1K',
    })
  }, [open, status])

  useEffect(() => {
    if (!open || !studioConfig) return
    setSyncDraft(studioConfig.defaultSyncExport ?? DEFAULT_SYNC_CONFIG)
    setAutoCalDraft(studioConfig.autoCalibrateOnGenerate !== false)
    setCsdEnabledDraft(studioConfig.csdScoringEnabled !== false)
  }, [open, studioConfig])

  const saving = saveSettingsMutation.isPending || updateStudioConfigMutation.isPending
  const testing = testConnectionMutation.isPending

  const handleSave = async () => {
    setError(null)
    try {
      const updated = await saveSettingsMutation.mutateAsync({
        apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        proxyUrl: proxyInput,
        models: modelsDraft,
      })
      const wsCfg = await updateStudioConfigMutation.mutateAsync({
        defaultSyncExport: syncDraft,
        autoCalibrateOnGenerate: autoCalDraft,
        csdScoringEnabled: csdEnabledDraft,
      })

      queryClient.setQueryData(trpc.system.status.queryKey(), updated)
      queryClient.setQueryData(trpc.system.getStudioConfig.queryKey(), wsCfg)
      void queryClient.invalidateQueries({ queryKey: trpc.system.status.queryKey() })
      void queryClient.invalidateQueries({ queryKey: trpc.system.getStudioConfig.queryKey() })
      void queryClient.invalidateQueries({ queryKey: trpc.system.csdStatus.queryKey() })

      setApiKeyInput('')
      setProxyInput(updated.network?.configuredProxyUrl || '')
      setTestResult({
        ok: true,
        message: `配置已保存（当前出口：${updated.network?.label || '自动识别'}；API Key 与代理配置仅存于本机 .env.local）。`,
      })
      toast.success('设置已保存', {
        description: '模型偏好、代理与同步导出目录已写入本地配置。',
      })
      onSaved?.(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleTest = async () => {
    setTestResult(null)
    setError(null)
    try {
      const res = await testConnectionMutation.mutateAsync({
        apiKey: apiKeyInput.trim() || undefined,
        proxyUrl: proxyInput,
      })
      if (res.ok) {
        setTestResult({
          ok: true,
          message: `连通成功！模型响应: "${res.reply}" (${res.latencyMs}ms${res.egressLabel ? ` · 出口：${res.egressLabel}` : ''})`,
        })
      } else {
        setTestResult({ ok: false, message: res.error || '连通测试失败' })
      }
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleDownloadCsd = async () => {
    try {
      const next = await downloadCsdMutation.mutateAsync()
      queryClient.setQueryData(trpc.system.csdStatus.queryKey(), next)
      void queryClient.invalidateQueries({ queryKey: trpc.system.csdStatus.queryKey() })
      toast.info('已开始在后台下载 CSD 画风评分模型（约 582 MB）')
    } catch (err) {
      toast.error('启动 CSD 模型下载失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const formatMb = (bytes?: number) => {
    if (!bytes || !Number.isFinite(bytes)) return null
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden border-slate-700/80 bg-[#111622] p-0 text-slate-100 sm:max-w-2xl">
        <DialogHeader className="border-b border-slate-800 px-6 py-4 pr-12">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 shrink-0 text-cyan-400" aria-hidden="true" />
            <div className="min-w-0">
              <DialogTitle className="text-base text-white">
                Gemini API &amp; Google AI Ultra 配置
              </DialogTitle>
              <DialogDescription className="mt-1 text-xs text-slate-400">
                SDK: @google/genai v{status?.sdkVersion || '3.7+'} (Interactions API)
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="studio-scroll flex-1 space-y-5 overflow-y-auto p-6">
          {/* Ultra Credit Guide Banner */}
          <div className="rounded-xl border border-cyan-500/25 bg-gradient-to-br from-cyan-950/40 via-slate-900/70 to-indigo-950/40 p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-cyan-200">
                <Sparkles className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                <span>如何使用你的 Google AI Ultra 会员权益调用 API？</span>
              </div>
              <a
                href="https://aistudio.google.com/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2 py-1 text-[11px] font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20"
              >
                打开 Google AI Studio
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
            <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-slate-300">
              <li>
                使用开通 <strong className="text-white">Google AI Ultra</strong> 的同一个人 Google
                账号登录{' '}
                <code className="rounded bg-slate-800 px-1 py-0.5 text-cyan-300">
                  aistudio.google.com
                </code>
                。
              </li>
              <li>
                在左侧菜单点击 <strong className="text-white">Claim monthly credits / Billing</strong>
                ，领取每月赠送的 Google Cloud 额度（优先抵扣付费 API 账单）。
              </li>
              <li>
                点击 <strong className="text-white">Get API key</strong> 生成密钥并粘贴到下方。一套完整
                8 方向角色仅消耗约 <span className="font-mono text-emerald-300">$0.25</span>。
              </li>
            </ol>
          </div>

          {/* API Key Input */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="settings-gemini-api-key" className="text-xs font-semibold text-slate-200">
                GEMINI_API_KEY
              </label>
              {status?.configured ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  当前已配置: {status.maskedKey}（
                  {status.keySource === 'local_file' ? '.env.local' : '环境变量'}）
                </span>
              ) : (
                <span className="text-[11px] text-amber-300">未配置（当前仅可用免 Key 演示模式）</span>
              )}
            </div>
            <div className="flex gap-2">
              <Input
                id="settings-gemini-api-key"
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  status?.configured
                    ? '已配置密钥；输入新 Key 可覆盖，留空则保持不变'
                    : '粘贴 AIza... 开头的 Gemini API Key'
                }
                className="flex-1 border-slate-700 bg-[#0B0E14] font-mono text-xs text-white placeholder:text-slate-500"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleTest()}
                disabled={testing || (!apiKeyInput.trim() && !status?.configured)}
                className="h-9 shrink-0 px-3 text-xs"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                测试连通
              </Button>
            </div>
          </div>

          {/* Network Proxy */}
          <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="settings-gemini-proxy-url"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200"
              >
                <Globe className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                <span>API 网络代理（可选）</span>
              </label>
              {status?.network && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-cyan-300">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      status.network.effectiveProxyUrl ? 'bg-emerald-400' : 'bg-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  当前出口：{status.network.label}
                </span>
              )}
            </div>
            <Input
              id="settings-gemini-proxy-url"
              type="text"
              value={proxyInput}
              onChange={(e) => setProxyInput(e.target.value)}
              placeholder="留空 = 自动识别（环境变量 / macOS 系统代理）；或填 http://127.0.0.1:7897，填 direct 强制直连"
              className="border-slate-700 bg-[#111622] font-mono text-xs text-slate-100 placeholder:text-slate-500"
            />
            <p className="text-[11px] leading-relaxed text-slate-400">
              默认留空即可自动走本机系统代理或环境变量{' '}
              <code className="text-slate-300">HTTPS_PROXY</code>；建连超时 8 秒快速报错。
            </p>
          </div>

          {/* Model Selection Grid */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-200">
                生图模型（Nano Banana 3）
              </label>
              <Select
                value={modelsDraft.imageModel}
                onValueChange={(val) =>
                  setModelsDraft((prev) => ({ ...prev, imageModel: val as GeminiImageModel }))
                }
              >
                <SelectTrigger className="w-full border-slate-700 bg-[#0B0E14] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="gemini-nano-banana-3">
                    gemini-nano-banana-3（原生透明底 · $0.034/1K）
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-200">设定导演 &amp; 质检模型</label>
              <Select
                value={modelsDraft.textModel}
                onValueChange={(val) =>
                  setModelsDraft((prev) => ({ ...prev, textModel: val as GeminiTextModel }))
                }
              >
                <SelectTrigger className="w-full border-slate-700 bg-[#0B0E14] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="gemini-4-hydrogen">gemini-4-hydrogen（推荐均衡主力）</SelectItem>
                  <SelectItem value="gemini-4-neon">gemini-4-neon（前沿高智商）</SelectItem>
                  <SelectItem value="gemini-4-argon">gemini-4-argon（高效推理）</SelectItem>
                  <SelectItem value="gemini-3.5-flash-lite">
                    gemini-3.5-flash-lite（极致低成本）
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-200">第 1 步定妆出图分辨率</label>
              <Select
                value={modelsDraft.imageSize}
                onValueChange={(val) =>
                  setModelsDraft((prev) => ({ ...prev, imageSize: val as GeminiImageSize }))
                }
              >
                <SelectTrigger className="w-full border-slate-700 bg-[#0B0E14] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1K">1K（推荐 · 1024×1024px · ~$0.03/张）</SelectItem>
                  <SelectItem value="2K">2K（高清 · 2048×2048px · ~$0.05/张）</SelectItem>
                  <SelectItem value="4K">4K（超清 · 4096×4096px · ~$0.11/张）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-200">
                第 2/3 步批量出图分辨率（独立防误刷）
              </label>
              <Select
                value={modelsDraft.batchImageSize || '1K'}
                onValueChange={(val) =>
                  setModelsDraft((prev) => ({ ...prev, batchImageSize: val as GeminiImageSize }))
                }
              >
                <SelectTrigger className="w-full border-slate-700 bg-[#0B0E14] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1K">1K（强烈推荐 · 1024px · ~$0.03/张）</SelectItem>
                  <SelectItem value="2K">2K（高清静态图 · 2048px · ~$0.05/张）</SelectItem>
                  <SelectItem value="4K">4K（超清静态图 · 4096px · ~$0.11/张）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="settings-vid-model" className="text-xs font-semibold text-slate-200">
                视频动作实验室模型
              </label>
              <Input
                id="settings-vid-model"
                type="text"
                readOnly
                value={modelsDraft.videoModel}
                className="border-slate-800 bg-slate-900/70 font-mono text-xs text-slate-400"
              />
            </div>

            <div className="rounded-lg border border-cyan-500/20 bg-[#0B0E14] px-3.5 py-2.5 sm:col-span-2">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="settings-auto-cal"
                  className="cursor-pointer text-xs font-medium text-slate-200"
                >
                  生成完定妆 / 8 向锚点 / 动作后自动执行 1 次 AI 视觉定标（~$0.002/批）
                </label>
                <Switch
                  id="settings-auto-cal"
                  checked={autoCalDraft}
                  onCheckedChange={setAutoCalDraft}
                />
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                自动排除高举长枪、护手、宽披风与光环干扰，结果永久写入存档；进入页面或切换项目绝不触发。
              </p>
            </div>

            <div className="space-y-2.5 rounded-lg border border-violet-500/25 bg-[#0B0E14] px-3.5 py-3 sm:col-span-2">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="settings-csd-scoring"
                  className="cursor-pointer text-xs font-medium text-slate-200"
                >
                  画风相似度打分（本地 CSD 模型 · $0 离线计算）
                </label>
                <Switch
                  id="settings-csd-scoring"
                  checked={csdEnabledDraft}
                  onCheckedChange={setCsdEnabledDraft}
                />
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">
                在风格实验室的「打磨」与「试样」阶段，自动对比同品类参考图输出 0–100 客观画风相似度分数与轮次趋势。关闭后不显示也不计算 CSD 分数。
              </p>

              <div
                role="status"
                aria-live="polite"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#111622] px-3 py-2 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {csdStatus?.state === 'ready' ? (
                    <>
                      <CheckCircle2 className="size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                      <span className="font-medium text-emerald-200">
                        模型已就绪
                        {formatMb(csdStatus.fileSizeBytes) ? `（${formatMb(csdStatus.fileSizeBytes)}）` : ''}
                      </span>
                    </>
                  ) : csdStatus?.state === 'downloading' ? (
                    <>
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
                      <span className="font-medium text-cyan-200 tabular-nums">
                        模型下载中…
                        {formatMb(csdStatus.downloadedBytes)
                          ? ` ${formatMb(csdStatus.downloadedBytes)}${
                              formatMb(csdStatus.totalBytes) ? ` / ${formatMb(csdStatus.totalBytes)}` : ''
                            }`
                          : ''}
                      </span>
                    </>
                  ) : csdStatus?.state === 'failed' ? (
                    <>
                      <XCircle className="size-3.5 shrink-0 text-rose-400" aria-hidden="true" />
                      <span className="truncate font-medium text-rose-200">
                        模型加载/下载失败：{csdStatus.error || '未知错误'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
                      <span className="text-slate-300">
                        模型尚未下载（约 582 MB，首次开启打分时自动或手动下载）
                      </span>
                    </>
                  )}
                </div>

                {csdStatus?.state !== 'ready' && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={
                      downloadCsdMutation.isPending || csdStatus?.state === 'downloading'
                    }
                    onClick={() => void handleDownloadCsd()}
                    className="shrink-0 border-violet-500/40 bg-violet-500/10 text-[11px] text-violet-200 hover:bg-violet-500/20"
                  >
                    {csdStatus?.state === 'downloading' ? (
                      <>
                        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        <span>下载中</span>
                      </>
                    ) : csdStatus?.state === 'failed' ? (
                      <>
                        <RefreshCw className="size-3" aria-hidden="true" />
                        <span>重试下载</span>
                      </>
                    ) : (
                      <>
                        <Download className="size-3" aria-hidden="true" />
                        <span>下载模型</span>
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* Local Game Engine Sync Export Directory */}
          <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-[#0B0E14] p-4">
            <div className="flex items-center gap-2">
              <FolderSync className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <span className="text-xs font-semibold text-white">
                默认游戏工程一键同步导出目录
              </span>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="settings-sync-target-dir" className="text-[11px] text-slate-400">
                本地目标文件夹绝对路径（例如 Godot 的 assets/sprites 或 Unity 的 Assets/Sprites）
              </label>
              <Input
                id="settings-sync-target-dir"
                type="text"
                value={syncDraft.targetDir}
                onChange={(e) => setSyncDraft({ ...syncDraft, targetDir: e.target.value })}
                placeholder="/Users/你的用户名/my_godot_game/assets/sprites"
                className="border-slate-700 bg-[#111622] font-mono text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="text-[11px] text-slate-400">同步内容格式</span>
                <Select
                  value={syncDraft.preset}
                  onValueChange={(val) =>
                    setSyncDraft({ ...syncDraft, preset: val as SyncExportPreset })
                  }
                >
                  <SelectTrigger size="sm" className="w-full border-slate-700 bg-[#111622] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="godot4">Godot 4 套装（PNG + .tres + 设定卡）</SelectItem>
                    <SelectItem value="unity_phaser">
                      Unity / Phaser 套装（PNG + Atlas JSON）
                    </SelectItem>
                    <SelectItem value="all">全格式完整同步（PNG + .tres + JSON + GIF）</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111622] px-3 py-2 text-xs text-slate-200">
                <label htmlFor="settings-sync-subfolder" className="cursor-pointer">
                  按角色自动建子目录 (&lt;slug&gt;/)
                </label>
                <Switch
                  id="settings-sync-subfolder"
                  checked={syncDraft.createSubfolder}
                  onCheckedChange={(checked) =>
                    setSyncDraft({ ...syncDraft, createSubfolder: checked })
                  }
                />
              </div>
            </div>
          </div>

          {testResult && (
            <div
              role="status"
              className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                testResult.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              )}
              <span className="leading-relaxed">{testResult.message}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200"
            >
              {error}
            </div>
          )}
        </div>

        <DialogFooter className="border-t border-slate-800 bg-[#0D111A] px-6 py-3.5">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void handleSave()}
            disabled={saving}
            className="bg-cyan-500 font-semibold text-slate-950 hover:bg-cyan-400"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            保存配置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
