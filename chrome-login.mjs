// chrome-login.mjs — magpie 插件共享浏览器登录模块
//
// 用途：为插件提供"每次登录都开一个独立的、与用户日常 Chrome 完全隔离的浏览器窗口"。
// 原理：spawn 一个独立的 Chrome/Edge 进程，--user-data-dir 指向一次性临时目录，
//       与用户已有 profile、已有 Chrome 进程互不干扰；登录态/cookie 全部落在这个
//       一次性 profile 里，窗口关闭即作废。
// 注意：openIsolatedWindow 是 **async** —— 它会等 spawn 的 error 事件确认进程真的
//       起来了才 resolve，调用方必须 await + try/catch，并按实际结果设置 opened。
//
// 导出：
//   openIsolatedWindow(url, { title })        — async；打开独立浏览器窗口并导航到 url
//   waitForLoopbackQuery({ port, timeoutMs }) — 在 127.0.0.1:port 起一个一次性 HTTP 服务，
//                                               等待 OAuth 回调，resolve { query, url }
//   sleep(ms) / uuid()
//
// 仅依赖 Node/Bun 内置模块，零第三方依赖，可整文件拷贝进任何插件。

import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"

// ---------------------------------------------------------------------------
// 浏览器探测：Chrome 优先，其次 Edge 兜底，最后 PATH 上的 chrome。
// ---------------------------------------------------------------------------

const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
]

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
]

export function findBrowser() {
  for (const p of CHROME_CANDIDATES) {
    if (p && existsSync(p)) return { exe: p, kind: "chrome" }
  }
  for (const p of EDGE_CANDIDATES) {
    if (p && existsSync(p)) return { exe: p, kind: "edge" }
  }
  // PATH 兜底
  const pathDirs = (process.env.PATH ?? "").split(";")
  for (const dir of pathDirs) {
    for (const name of ["chrome.exe", "chrome.cmd", "msedge.exe"]) {
      const p = join(dir, name)
      if (p && existsSync(p)) return { exe: p, kind: name.includes("edge") ? "edge" : "chrome" }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 打开独立隔离窗口（async；每次调用 = 全新窗口 + 全新一次性 profile）
// ---------------------------------------------------------------------------

// 尽力清理 24h 前残留的一次性 profile 目录（上次异常退出留下的）。
// 失败静默 —— 清理是 best-effort，不影响登录。
function cleanupStaleProfiles() {
  try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith("magpie-chrome-login-")) continue
      const dir = join(tmpdir(), name)
      try {
        if (existsSync(dir)) {
          const st = statSync(dir)
          if (st.mtimeMs < cutoff) rmSync(dir, { recursive: true, force: true })
        }
      } catch {}
    }
  } catch {}
}

export async function openIsolatedWindow(url, { title } = {}) {
  const browser = findBrowser()
  if (!browser) {
    throw new Error("未找到 Chrome/Edge，请手动在浏览器中打开：" + url)
  }
  // 一次性临时 profile：与用户日常 Chrome 完全隔离，每次登录都是全新窗口
  const dir = mkdtempSync(join(tmpdir(), "magpie-chrome-login-"))
  const args = [
    `--user-data-dir=${dir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=ChromeWhatsNewUI",
    "--window-size=1100,860",
    url,
  ]
  // title 仅作为日志/提示用途，Chrome 无对应命令行参数，不传入
  cleanupStaleProfiles()
  return await new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(browser.exe, args, { detached: false, stdio: "ignore", windowsHide: false })
    } catch (err) {
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
      reject(new Error("启动浏览器失败：" + (err?.message ?? String(err))))
      return
    }
    child.on("error", (err) => {
      try { rmSync(dir, { recursive: true, force: true }) } catch {}
      reject(new Error("启动浏览器失败：" + (err?.message ?? String(err))))
    })
    // spawn 成功（spawn 事件已发出、进程活着）即算打开成功；
    // 窗口退出（用户关闭）后 2s 清理临时 profile。
    child.once("spawn", () => {
      child.unref()
      resolve({ reused: false, browser, pid: child.pid })
    })
    // Bun 下没有 spawn 事件时，进程句柄存在且未立即退出也视为成功
    setTimeout(() => {
      if (child.exitCode === null && !child.killed) {
        child.unref()
        resolve({ reused: false, browser, pid: child.pid })
      }
    }, 300).unref?.()
    child.on("exit", () => {
      const timer = setTimeout(() => {
        try { rmSync(dir, { recursive: true, force: true }) } catch {}
      }, 2000)
      timer.unref?.()
    })
  })
}

// ---------------------------------------------------------------------------
// OAuth loopback 回调等待
// ---------------------------------------------------------------------------

// 起一次性 HTTP 服务等回调；成功后返回页面提示并自动关闭。
// redirectPath 用于设备码流里可选的本地回调（默认接收任意 GET）。
export function waitForLoopbackQuery({ port, host = "127.0.0.1", timeoutMs = 600_000, successHtml } = {}) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url, `http://${host}:${port}`)
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(
        successHtml ??
          `<!doctype html><meta charset="utf-8"><title>magpie 登录</title>` +
            `<body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:90vh">` +
            `<div style="text-align:center"><h2>✅ 登录完成</h2><p>可以关闭这个窗口，回到 magpie 继续等待。</p></div></body>`,
      )
      const query = Object.fromEntries(u.searchParams.entries())
      // 给浏览器一点时间渲染提示页
      setTimeout(() => {
        server.close()
        resolve({ query, url: u.toString() })
      }, 400)
    })
    server.on("error", (err) => {
      reject(new Error(`loopback 端口 ${port} 监听失败：${err?.message ?? err}`))
    })
    server.listen(port, host, () => {
      const timer = setTimeout(() => {
        server.close()
        reject(new Error(`等待登录回调超时（${Math.round(timeoutMs / 1000)}s）`))
      }, timeoutMs)
      timer.unref?.()
      // resolve/reject 之前取消超时
      const origClose = server.close.bind(server)
      server.close = (...a) => {
        clearTimeout(timer)
        return origClose(...a)
      }
    })
  })
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

import { statSync } from "node:fs"

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const uuid = () => randomUUID()
