import { useState } from 'react'
import {
  CheckCircle2,
  ExternalLink,
  FolderSync,
  Globe,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react'
import type {
  GeminiImageModel,
  GeminiImageSize,
  GeminiTextModel,
  ModelSettings,
  StudioStatusResponse,
  SyncExportConfig,
  SyncExportPreset,
} from '@shared/types'
import { saveStudioSettings, saveStudioWorkspaceConfig, testApiConnection } from '@/lib/api'

interface SettingsModalProps {
  open: boolean
  onClose: () => void
  status: StudioStatusResponse | null
  models: ModelSettings
  onStatusUpdated: (next: StudioStatusResponse) => void
  onModelsChange: (next: ModelSettings) => void
  syncExportConfig: SyncExportConfig
  onSyncExportConfigSaved: (next: SyncExportConfig) => void
  autoCalibrateOnGenerate?: boolean
  onAutoCalibrateChange?: (next: boolean) => void
}

export function SettingsModal({
  open,
  onClose,
  status,
  models,
  onStatusUpdated,
  onModelsChange,
  syncExportConfig,
  onSyncExportConfigSaved,
  autoCalibrateOnGenerate = true,
  onAutoCalibrateChange,
}: SettingsModalProps) {
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [proxyInput, setProxyInput] = useState(status?.network?.configuredProxyUrl || '')
  const [syncDraft, setSyncDraft] = useState<SyncExportConfig>(syncExportConfig)
  const [autoCalDraft, setAutoCalDraft] = useState<boolean>(autoCalibrateOnGenerate)
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setSyncDraft(syncExportConfig)
      setAutoCalDraft(autoCalibrateOnGenerate)
      setProxyInput(status?.network?.configuredProxyUrl || '')
    }
  }
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{
    ok: boolean
    message: string
  } | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (!open) return null

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    try {
      const updated = await saveStudioSettings({
        apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        proxyUrl: proxyInput,
        models,
      })
      onStatusUpdated(updated)
      const wsCfg = await saveStudioWorkspaceConfig({
        defaultSyncExport: syncDraft,
        autoCalibrateOnGenerate: autoCalDraft,
      })
      onSyncExportConfigSaved(wsCfg.defaultSyncExport)
      onAutoCalibrateChange?.(wsCfg.autoCalibrateOnGenerate !== false)
      setApiKeyInput('')
      setProxyInput(updated.network?.configuredProxyUrl || '')
      setTestResult({
        ok: true,
        message: `配置已保存（当前出口：${updated.network?.label || '自动识别'}；API Key 与代理配置仅存于本机 .env.local）。`,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    setError(null)
    try {
      const res = await testApiConnection(apiKeyInput.trim() || undefined, proxyInput)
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
    } finally {
      setTesting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Gemini API 与模型设置"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700/80 bg-[#111622] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-semibold text-white">Gemini API & Google AI Ultra 配置</h2>
              <p className="text-xs text-slate-400">
                SDK: @google/genai v{status?.sdkVersion || '3.5+'} (Interactions API)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-6 p-6">
          {/* Ultra Credit Guide Banner */}
          <div className="rounded-xl border border-cyan-500/25 bg-gradient-to-br from-cyan-950/40 via-slate-900/70 to-indigo-950/40 p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-cyan-200">
                <Sparkles className="h-4 w-4 text-cyan-400" />
                <span>如何使用你的 Google AI Ultra 会员权益调用 API？</span>
              </div>
              <a
                href="https://aistudio.google.com/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2 py-1 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20"
              >
                打开 Google AI Studio
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-slate-300">
              <li>
                使用开通 <strong className="text-white">Google AI Ultra</strong> 的同一个人 Google 账号登录{' '}
                <code className="rounded bg-slate-800 px-1 py-0.5 text-cyan-300">aistudio.google.com</code>。
              </li>
              <li>
                在左侧菜单点击 <strong className="text-white">Claim monthly credits / Billing</strong>，领取每月赠送的 Google Cloud 额度（Ultra 5x 为 $40/月，Ultra 20x 为 $100/月，优先抵扣付费 API 账单）。
              </li>
              <li>
                点击 <strong className="text-white">Get API key</strong> 生成密钥并粘贴到下方。一套完整 8 方向像素角色（5+镜像）仅消耗约{' '}
                <span className="font-mono text-emerald-300">$0.25</span>，月度额度可生成 150+ 个角色。
              </li>
            </ol>
          </div>

          {/* API Key Input */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="gemini-api-key" className="text-xs font-semibold text-slate-200">
                GEMINI_API_KEY
              </label>
              {status?.configured ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  当前已配置: {status.maskedKey} ({status.keySource === 'local_file' ? '.env.local' : '环境变量'})
                </span>
              ) : (
                <span className="text-[11px] text-amber-300">未配置（当前仅可用演示模式）</span>
              )}
            </div>
            <div className="flex gap-2">
              <input
                id="gemini-api-key"
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  status?.configured
                    ? '已配置密钥；输入新 Key 可覆盖，留空则保持不变'
                    : '粘贴 AIza... 开头的 Gemini API Key'
                }
                className="flex-1 rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 font-mono text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-500/20"
              />
              <button
                type="button"
                onClick={handleTest}
                disabled={testing || (!apiKeyInput.trim() && !status?.configured)}
                className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                测试连通
              </button>
            </div>
          </div>

          {/* Network Proxy / Outbound Egress */}
          <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="gemini-proxy-url"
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
            <input
              id="gemini-proxy-url"
              type="text"
              value={proxyInput}
              onChange={(e) => setProxyInput(e.target.value)}
              placeholder="留空 = 自动识别（环境变量 / macOS 系统代理）；或填 http://127.0.0.1:7897，填 direct 强制直连"
              className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
            />
            <p className="text-[11px] leading-relaxed text-slate-400">
              默认留空即可自动走本机系统代理（如 Clash 7897 / 7890）或环境变量 <code className="text-slate-300">HTTPS_PROXY</code>；建连超时 8 秒快速报错，无需干等 1 分钟。
            </p>
          </div>

          {/* Model Selection Grid */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="img-model" className="text-xs font-semibold text-slate-200">
                生图模型（Nano Banana 3）
              </label>
              <select
                id="img-model"
                value={models.imageModel}
                onChange={(e) =>
                  onModelsChange({ ...models, imageModel: e.target.value as GeminiImageModel })
                }
                className="w-full rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="gemini-nano-banana-3">
                  gemini-nano-banana-3（原生透明底 RGBA · $0.034/1K）
                </option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="txt-model" className="text-xs font-semibold text-slate-200">
                设定导演 & 质检模型
              </label>
              <select
                id="txt-model"
                value={models.textModel}
                onChange={(e) =>
                  onModelsChange({ ...models, textModel: e.target.value as GeminiTextModel })
                }
                className="w-full rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="gemini-4-hydrogen">gemini-4-hydrogen（推荐均衡主力）</option>
                <option value="gemini-4-neon">gemini-4-neon（前沿高智商）</option>
                <option value="gemini-4-argon">gemini-4-argon（高效推理）</option>
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite（极致低成本）</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="img-size" className="text-xs font-semibold text-slate-200">
                第 1 步定妆出图分辨率
              </label>
              <select
                id="img-size"
                value={models.imageSize}
                onChange={(e) =>
                  onModelsChange({ ...models, imageSize: e.target.value as GeminiImageSize })
                }
                className="w-full rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="1K">1K（推荐 · 1024×1024px · ~$0.03/张）</option>
                <option value="2K">2K（高清 · 2048×2048px · ~$0.05/张）</option>
                <option value="4K">4K（超清 · 4096×4096px · ~$0.11/张 · 约 15MB）</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="batch-img-size" className="text-xs font-semibold text-slate-200">
                第 2/3 步批量出图分辨率（独立防误刷）
              </label>
              <select
                id="batch-img-size"
                value={models.batchImageSize || '1K'}
                onChange={(e) =>
                  onModelsChange({
                    ...models,
                    batchImageSize: e.target.value as GeminiImageSize,
                  })
                }
                className="w-full rounded-lg border border-slate-700 bg-[#0B0E14] px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="1K">1K（强烈推荐 · 1024px · ~$0.03/张）</option>
                <option value="2K">2K（高清静态图 · 2048px · ~$0.05/张）</option>
                <option value="4K">4K（超清静态图 · 4096px · ~$0.11/张）</option>
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="vid-model" className="text-xs font-semibold text-slate-200">
                视频动作实验室模型
              </label>
              <input
                id="vid-model"
                type="text"
                readOnly
                value={models.videoModel}
                className="w-full rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 font-mono text-xs text-slate-400"
              />
            </div>

            <div className="rounded-lg border border-cyan-500/20 bg-[#0B0E14] px-3.5 py-2.5 sm:col-span-2">
              <label className="flex cursor-pointer items-center justify-between gap-3 text-xs font-medium text-slate-200">
                <span>生成完定妆 / 8 向锚点 / 动作后自动执行 1 次 AI 视觉定标（~$0.002/批）</span>
                <input
                  type="checkbox"
                  checked={autoCalDraft}
                  onChange={(e) => setAutoCalDraft(e.target.checked)}
                  className="h-4 w-4 shrink-0 cursor-pointer accent-cyan-400"
                />
              </label>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                自动排除高举长枪、护手、宽披风、光环与异形体型干扰，结果永久写入存档；仅在 AI 生成新图/新动作后触发，进入页面、刷新或切换项目绝不触发。
              </p>
            </div>
          </div>

          {/* Local Game Engine One-Click Sync Export Directory */}
          <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-[#0B0E14] p-4">
            <div className="flex items-center gap-2">
              <FolderSync className="h-4 w-4 text-emerald-400" />
              <span className="text-xs font-semibold text-white">
                默认游戏工程一键同步导出目录
              </span>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="sync-target-dir" className="text-[11px] text-slate-400">
                本地目标文件夹绝对路径（例如 Godot 的 assets/sprites 或 Unity 的 Assets/Sprites）
              </label>
              <input
                id="sync-target-dir"
                type="text"
                value={syncDraft.targetDir}
                onChange={(e) => setSyncDraft({ ...syncDraft, targetDir: e.target.value })}
                placeholder="/Users/你的用户名/my_godot_game/assets/sprites"
                className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="text-[11px] text-slate-400">同步内容格式</span>
                <select
                  value={syncDraft.preset}
                  onChange={(e) =>
                    setSyncDraft({ ...syncDraft, preset: e.target.value as SyncExportPreset })
                  }
                  className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  <option value="godot4">Godot 4 套装（透明总表 PNG + .tres + 设定卡）</option>
                  <option value="unity_phaser">Unity / Phaser 套装（总表 PNG + Atlas JSON + 设定卡）</option>
                  <option value="all">全格式完整同步（PNG + .tres + JSON + 单帧 + GIF）</option>
                </select>
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111622] px-3 py-2 text-xs text-slate-200">
                <span>按角色自动建子目录 (&lt;slug&gt;/)</span>
                <input
                  type="checkbox"
                  checked={syncDraft.createSubfolder}
                  onChange={(e) =>
                    setSyncDraft({ ...syncDraft, createSubfolder: e.target.checked })
                  }
                  className="h-4 w-4 accent-emerald-400"
                />
              </label>
            </div>
          </div>

          {testResult && (
            <div
              className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                testResult.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              )}
              <span className="leading-relaxed">{testResult.message}</span>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 bg-[#0D111A] px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            关闭
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            保存配置
          </button>
        </div>
      </div>
    </div>
  )
}
