#!/usr/bin/env node
/**
 * Step 6: Zero-Dependency Node 22+ Native CDP Visual & Law 10 Zero-Error QA Script (`npm run qa:visual`)
 *
 * Borrowed directly from `live2d-forge/scripts/capture_qa.mjs`:
 * - Zero Puppeteer / Playwright npm dependencies (pure Node built-in `WebSocket` + `fetch`).
 * - Launches Chrome/Chromium headless at 1440x900 @ DPR=2 (Retina physical pixel audit).
 * - Listens to `Runtime.exceptionThrown`, `Runtime.consoleAPICalled` (error), and `Log.entryAdded` (error)
 *   to enforce a strict ZERO-ERROR gate (Law 10).
 * - Exercises real Demo-mode user flows:
 *     1. Concept Stage loads cleanly + Retina `<canvas>` backing pixels check + local `$0` Entry Audit click.
 *     2. Scene Workshop navigation + Step 3 Playtest + WebGL 2 HD-2D Relighting mood cycling
 *        (`暮光 / 烛火 / 月夜 + 🏮 提灯`) + real pointer movement & `KeyD` / `KeyJ` input dispatch.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function parseArgs(argv) {
  const opts = {
    url: process.env.PIXELFORGE_QA_URL || 'http://127.0.0.1:5173',
    outDir: '',
    dpr: 2,
    width: 1440,
    height: 900,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i]
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i]
    else if (a === '--dpr' && argv[i + 1]) opts.dpr = Math.max(1, Number(argv[++i]) || 2)
  }
  return opts
}

function findChromium() {
  const roots = [
    path.join(os.homedir(), 'Library/Caches/ms-playwright'),
    path.join(os.homedir(), '.cache/ms-playwright'),
  ]
  const hits = []
  for (const r of roots) {
    if (!fs.existsSync(r)) continue
    for (const d of fs.readdirSync(r)) {
      if (!d.startsWith('chromium_headless_shell-')) continue
      const p1 = path.join(r, d)
      for (const sub of fs.readdirSync(p1)) {
        const bin = path.join(p1, sub, 'chrome-headless-shell')
        if (fs.existsSync(bin)) hits.push(bin)
      }
    }
  }
  if (hits.length) return hits.sort().at(-1)
  for (const cand of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ]) {
    if (fs.existsSync(cand)) return cand
  }
  throw new Error('未找到本地 Chrome / Chromium 可执行文件，无法启动 CDP 视觉巡检。')
}

class CdpSession {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.onEvent = null
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolve(msg.result)
      } else if (this.onEvent) {
        this.onEvent(msg)
      }
    })
  }

  send(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails))
    }
    return res.result?.value
  }

  async waitFor(expression, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this.evalJs(expression)) return true
      await new Promise((r) => setTimeout(r, 120))
    }
    throw new Error(`Timeout waiting for: ${expression}`)
  }

  async screenshot(outPath) {
    if (!outPath) return
    const res = await this.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(outPath, Buffer.from(res.data, 'base64'))
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

async function launchCdp(width, height, dpr) {
  const bin = findChromium()
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-cdp-'))
  const isShell = path.basename(bin).includes('headless-shell')
  const args = [
    ...(isShell ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--use-angle=metal',
    `--window-size=${width},${height}`,
    'about:blank',
  ]
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome 启动超时: ${stderr}`)), 15000)
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) {
        clearTimeout(timer)
        resolve(m[1])
      }
    })
    proc.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Chrome 异常退出 (${code}): ${stderr}`))
    })
  })

  const port = new URL(wsUrl).port
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0]
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })

  const cdp = new CdpSession(ws)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile: false,
  })

  return {
    cdp,
    close: () => {
      cdp.close()
      try {
        proc.kill('SIGTERM')
      } catch {
        // ignore
      }
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    },
  }
}

async function clickButtonByText(cdp, textSnippet) {
  return cdp.evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const target = btns.find((b) => !b.disabled && (b.textContent || '').includes(${JSON.stringify(textSnippet)}));
    if (!target) return false;
    target.click();
    return true;
  })()`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.outDir) fs.mkdirSync(opts.outDir, { recursive: true })

  const browser = await launchCdp(opts.width, opts.height, opts.dpr)
  const { cdp } = browser

  const consoleErrors = []
  const pageExceptions = []
  const report = {
    url: opts.url,
    dpr: opts.dpr,
    checks: {},
    consoleErrors,
    pageExceptions,
    passed: false,
  }

  cdp.onEvent = (msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      const det = msg.params?.exceptionDetails
      pageExceptions.push(det?.exception?.description || det?.text || 'Uncaught exception')
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
      consoleErrors.push(text || 'console.error')
    } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      consoleErrors.push(msg.params.entry.text || 'browser log error')
    }
  }

  try {
    await cdp.send('Page.navigate', { url: opts.url })
    await cdp.waitFor(`Boolean(document.querySelector('#root') && document.body.innerText.length > 40)`, 15000)
    await new Promise((r) => setTimeout(r, 800))

    // Switch to Demo mode via exact sidebar pill ('演示') so all QA steps stay 100% $0
    await cdp.evalJs(`(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const demoBtn = btns.find((b) => (b.textContent || '').trim() === '演示');
      if (demoBtn) demoBtn.click();
    })()`)
    await new Promise((r) => setTimeout(r, 450))

    // Navigate to Step 1 ('角色定妆') so we always verify ConceptStage & Entry Audit regardless of saved project hydration
    await clickButtonByText(cdp, '角色定妆')
    await new Promise((r) => setTimeout(r, 500))

    // 1) Check Retina canvas scaling on Character Concept stage
    const conceptMetrics = await cdp.evalJs(`(() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      const visible = canvases
        .map((c) => {
          const r = c.getBoundingClientRect();
          return { w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height) };
        })
        .filter((c) => c.cssW > 20 && c.cssH > 20);
      return {
        title: document.title,
        dpr: window.devicePixelRatio,
        canvasCount: visible.length,
        canvases: visible,
      };
    })()`)
    report.checks.conceptStageLoaded = conceptMetrics

    // 2) Exercise Step 1 local Entry Audit button ($0 in Demo mode)
    const clickedAudit = await clickButtonByText(cdp, '入口体检')
    if (clickedAudit) {
      await new Promise((r) => setTimeout(r, 900))
      const auditRendered = await cdp.evalJs(
        `document.body.innerText.includes('入口体检通过') || document.body.innerText.includes('入口体检发现') || document.body.innerText.includes('入口待修')`
      )
      report.checks.masterEntryAudit = { clicked: true, rendered: Boolean(auditRendered) }
    } else {
      report.checks.masterEntryAudit = { clicked: false, rendered: false }
    }
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '01_concept_stage.png'))
    }

    // 3) Navigate to Scene Workshop -> Step 2 (Layer Stack + PSD/Heatmap controls) -> Step 3 Playtest + WebGL2 Relight
    const openedScene =
      (await clickButtonByText(cdp, '场景工坊')) || (await clickButtonByText(cdp, '场景与背景'))
    await new Promise((r) => setTimeout(r, 600))
    const openedDecompose = await clickButtonByText(cdp, '多图层拆解')
    await new Promise((r) => setTimeout(r, 500))
    const decomposeControls = await cdp.evalJs(`(() => {
      const txt = document.body.innerText;
      return {
        hasOpticalAnchorBtn: txt.includes('光学锚定'),
        hasPsdExportBtn: txt.includes('分层 .psd'),
        hasHeatmapTab: txt.includes('5×热力图'),
      };
    })()`)
    report.checks.sceneDecomposeStage = { openedDecompose, ...decomposeControls }
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '02_scene_decompose.png'))
    }

    const openedPlaytest =
      (await clickButtonByText(cdp, '入景试跑')) || (await clickButtonByText(cdp, '实景试跑'))
    await new Promise((r) => setTimeout(r, 700))

    const moodClicks = {}
    for (const label of ['暮光', '烛火', '月夜', '提灯']) {
      moodClicks[label] = await clickButtonByText(cdp, label)
      await new Promise((r) => setTimeout(r, 260))
    }

    // Dispatch real pointer move (lantern tracking) & keyboard walk/attack input
    const stageBox = await cdp.evalJs(`(() => {
      const c = document.querySelector('canvas');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { x: r.left + r.width * 0.6, y: r.top + r.height * 0.45, w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height) };
    })()`)

    if (stageBox) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: stageBox.x,
        y: stageBox.y,
      })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'd', code: 'KeyD' })
      await new Promise((r) => setTimeout(r, 220))
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'd', code: 'KeyD' })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'j', code: 'KeyJ' })
      await new Promise((r) => setTimeout(r, 150))
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'j', code: 'KeyJ' })
    }

    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '03_scene_relight_playtest.png'))
    }

    report.checks.sceneRelightPlaytest = {
      openedScene,
      openedPlaytest,
      moodClicks,
      stageBox,
      retinaOk: stageBox ? stageBox.w >= Math.floor(stageBox.cssW * 1.5) : true,
    }

    report.passed = consoleErrors.length === 0 && pageExceptions.length === 0
    console.log(JSON.stringify(report, null, 2))

    if (!report.passed) {
      process.exitCode = 1
    }
  } finally {
    browser.close()
  }
}

main().catch((err) => {
  console.error('[visual_qa] FATAL:', err)
  process.exit(1)
})
