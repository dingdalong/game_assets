#!/usr/bin/env node
/**
 * Zero-Dependency Node 22+ Native CDP Visual & Law 10 Zero-Error QA Script (`npm run qa:visual`)
 *
 * Adapted for Phase 1 5-step Character Workshop & URL routes:
 * - Launches Chrome/Chromium headless at 1440x900 @ DPR=2 (Retina physical pixel audit).
 * - Listens to `Runtime.exceptionThrown`, `Runtime.consoleAPICalled` (error), and `Log.entryAdded` (error)
 *   to enforce a strict ZERO-ERROR gate (Law 10).
 * - Exercises real Demo-mode user flows under `/demo/character/:step`:
 *     1. Step ① 定妆 (`/demo/character/master`): Retina `<canvas>` audit + local `$0` Entry Audit banner.
 *     2. Step ② 8 向锚点 (`anchors`): 3×3 compass grid canvas render check.
 *     3. Step ③ 动作生成 (`actions`): 8×N frame matrix & loop preview check.
 *     4. Step ④ 精修校准 (`refine`): Inline center-area ruler calibrator tool check.
 *     5. Step ⑤ 试玩导出 (`playtest`): `PlayableCharacterCanvas` Retina backing + `KeyD` / `KeyJ` input + Export tab.
 *     6. Demo guard (`/demo/scene`): `EmptyState` API Key setup guidance with zero console errors.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function parseArgs(argv) {
  const opts = {
    url: process.env.PIXELFORGE_QA_URL || 'http://localhost:5173',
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
    const btns = Array.from(document.querySelectorAll('button, [role="tab"]'));
    const target = btns.find((b) => !b.disabled && (b.textContent || '').includes(${JSON.stringify(textSnippet)}));
    if (!target) return false;
    target.click();
    return true;
  })()`)
}

async function collectVisibleCanvases(cdp) {
  return cdp.evalJs(`(() => {
    const canvases = Array.from(document.querySelectorAll('canvas'));
    const visible = canvases
      .map((c) => {
        const r = c.getBoundingClientRect();
        return { w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height) };
      })
      .filter((c) => c.cssW > 20 && c.cssH > 20);
    return {
      url: window.location.pathname,
      dpr: window.devicePixelRatio,
      canvasCount: visible.length,
      canvases: visible,
    };
  })()`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.outDir) fs.mkdirSync(opts.outDir, { recursive: true })
  const baseUrl = opts.url.replace(/\/$/, '')

  const browser = await launchCdp(opts.width, opts.height, opts.dpr)
  const { cdp } = browser

  const consoleErrors = []
  const pageExceptions = []
  const report = {
    url: baseUrl,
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
    // 1) Navigate straight to Step ① Master in Pure-Browser Demo Mode
    await cdp.send('Page.navigate', { url: `${baseUrl}/demo/character/master` })
    await cdp.waitFor(`Boolean(document.querySelector('#root') && document.body.innerText.includes('定妆'))`, 15000)
    await new Promise((r) => setTimeout(r, 900))

    const masterMetrics = await collectVisibleCanvases(cdp)
    report.checks.masterStep = masterMetrics

    // Trigger local `$0` entry audit
    const clickedAudit =
      (await clickButtonByText(cdp, '立即体检')) ||
      (await clickButtonByText(cdp, '重新体检')) ||
      (await clickButtonByText(cdp, '入口体检'))
    if (clickedAudit) {
      await new Promise((r) => setTimeout(r, 600))
      const auditRendered = await cdp.evalJs(
        `document.body.innerText.includes('本地演示体检') || document.body.innerText.includes('体检通过') || document.body.innerText.includes('主体')`
      )
      report.checks.masterEntryAudit = { clicked: true, rendered: Boolean(auditRendered) }
    } else {
      report.checks.masterEntryAudit = { clicked: false, rendered: false }
    }
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '01_master_step.png'))
    }

    // 2) Step ② 8 向锚点
    const openedAnchors = await clickButtonByText(cdp, '8 向锚点')
    await new Promise((r) => setTimeout(r, 600))
    const anchorsMetrics = await collectVisibleCanvases(cdp)
    report.checks.anchorsStep = { opened: openedAnchors, ...anchorsMetrics }
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '02_anchors_step.png'))
    }

    // 3) Step ③ 动作生成
    const openedActions = await clickButtonByText(cdp, '动作生成')
    await new Promise((r) => setTimeout(r, 700))
    const actionsMetrics = await collectVisibleCanvases(cdp)
    report.checks.actionsStep = { opened: openedActions, ...actionsMetrics }
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '03_actions_step.png'))
    }

    // 4) Step ④ 精修校准 (inline RulerCalibratorTool)
    const openedRefine = await clickButtonByText(cdp, '精修校准')
    await new Promise((r) => setTimeout(r, 600))
    const refineControls = await cdp.evalJs(`(() => {
      const txt = document.body.innerText;
      return {
        url: window.location.pathname,
        hasRulerTool: txt.includes('身高标尺定标'),
        hasPixelTool: txt.includes('单帧像素精修'),
        hasTrimmerTool: txt.includes('视频周期裁剪'),
      };
    })()`)
    report.checks.refineStep = { opened: openedRefine, ...refineControls }
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '04_refine_step.png'))
    }

    // 5) Step ⑤ 试玩导出 (PlayableCharacterCanvas + WASD / J + Export tab)
    const openedPlaytest = await clickButtonByText(cdp, '试玩导出')
    await new Promise((r) => setTimeout(r, 700))
    const playtestBox = await cdp.evalJs(`(() => {
      const c = document.querySelector('main canvas') || document.querySelector('canvas');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5, w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height) };
    })()`)
    if (playtestBox) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'd', code: 'KeyD' })
      await new Promise((r) => setTimeout(r, 220))
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'd', code: 'KeyD' })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'j', code: 'KeyJ' })
      await new Promise((r) => setTimeout(r, 150))
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'j', code: 'KeyJ' })
    }
    const openedExportTab = await clickButtonByText(cdp, '导出')
    await new Promise((r) => setTimeout(r, 350))
    if (opts.outDir) {
      await cdp.screenshot(path.join(opts.outDir, '05_playtest_step.png'))
    }
    report.checks.playtestStep = {
      opened: openedPlaytest,
      openedExportTab,
      playtestBox,
      retinaOk: playtestBox ? playtestBox.w >= Math.floor(playtestBox.cssW * 1.5) : true,
    }

    // 6) Demo-mode non-character workshop guard (`/demo/scene` -> EmptyState key guide)
    await cdp.send('Page.navigate', { url: `${baseUrl}/demo/scene` })
    await new Promise((r) => setTimeout(r, 600))
    const demoGuard = await cdp.evalJs(`(() => {
      const txt = document.body.innerText;
      return {
        url: window.location.pathname,
        hasKeyGuide: txt.includes('API Key') || txt.includes('演示模式'),
      };
    })()`)
    report.checks.demoOtherWorkshopGuard = demoGuard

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
