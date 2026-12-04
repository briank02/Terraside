import { app, BrowserWindow, ipcMain, dialog, protocol, nativeImage, net } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'
import { createLibraryRoot, resolveLibraryEntry } from './library-access'
import type { LibraryRoot } from './library-access'

const bundleDirectory = path.dirname(fileURLToPath(import.meta.url))
const rendererDirectory = path.join(bundleDirectory, '..', 'dist')
const appOrigin = 'terraside://app'
const rendererUrl = new URL(process.env.VITE_DEV_SERVER_URL || `${appOrigin}/index.html`)
const rendererOrigin = process.env.VITE_DEV_SERVER_URL ? rendererUrl.origin : appOrigin
const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.gif', 'image/gif'], ['.avif', 'image/avif'],
])
const thumbnailSizes = new Map([
  ['/thumb', { width: 200, height: 200 }],
  ['/cover', { width: 400, height: 600 }],
])
const appCsp = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' terraside://media", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')

protocol.registerSchemesAsPrivileged([{ scheme: 'terraside', privileges: { standard: true, secure: true } }])

let win: BrowserWindow | null = null
let library: LibraryRoot | null = null
let selectingLibrary = false
let legacyPreferences: ReturnType<typeof readLegacyPreferences> | undefined
const coverCache = new Map<string, Promise<string | null>>()
const librarySettingsPath = () => path.join(app.getPath('userData'), 'library.json')

async function restoreLibraryRoot() {
  try {
    const saved: { path?: string; realPath?: string } = JSON.parse(await fs.readFile(librarySettingsPath(), 'utf8'))
    const root = await createLibraryRoot(saved.path)
    return root?.realPath === saved.realPath ? root : null
  } catch {
    return null
  }
}

async function saveLibraryRoot(root: LibraryRoot) {
  const settings = librarySettingsPath()
  const temporary = `${settings}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, JSON.stringify(root), { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporary, settings)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function scanDirectory(root: LibraryRoot, requestedPath: unknown) {
  const directory = await resolveLibraryEntry(root, requestedPath, 'directory')
  if (!directory) return null
  try {
    const contents = await fs.readdir(directory.realPath, { withFileTypes: true })
    const subfolders = contents.filter(entry => entry.isDirectory())
      .map(entry => ({ name: entry.name }))
      .sort((a, b) => nameCollator.compare(a.name, b.name))
    return { path: directory.path, subfolders }
  } catch {
    return null
  }
}

async function findCover(root: LibraryRoot, requestedPath: string): Promise<string | null> {
  const directory = await resolveLibraryEntry(root, requestedPath, 'directory')
  if (!directory || root !== library) return null
  try {
    const entries = await fs.readdir(directory.realPath, { withFileTypes: true })
    entries.sort((a, b) => nameCollator.compare(a.name, b.name))
    const image = entries.find(entry => entry.isFile() && imageTypes.has(path.extname(entry.name).toLowerCase()))
    if (image) return path.join(directory.path, image.name)
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const cover = await findCover(root, path.join(directory.path, entry.name))
      if (cover) return cover
    }
  } catch {
    return null
  }
  return null
}

async function serveMedia(url: URL) {
  const root = library
  if (!root || (url.pathname !== '/image' && !thumbnailSizes.has(url.pathname))) return new Response(null, { status: 404 })
  const entry = await resolveLibraryEntry(root, url.searchParams.get('path'), 'file')
  const contentType = entry && imageTypes.get(path.extname(entry.realPath).toLowerCase())
  if (!entry || !contentType || root !== library) return new Response(null, { status: 404 })

  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  })
  const size = thumbnailSizes.get(url.pathname)
  if (size) {
    const thumbnail = await nativeImage.createThumbnailFromPath(entry.realPath, size).catch(() => null)
    if (root !== library) return new Response(null, { status: 404 })
    if (thumbnail && !thumbnail.isEmpty()) {
      headers.set('Content-Type', 'image/png')
      return new Response(new Uint8Array(thumbnail.toPNG()), { headers })
    }
  }

  // Recheck before the thumbnail fallback, which can run after an asynchronous decode.
  const file = size ? await resolveLibraryEntry(root, entry.path, 'file') : entry
  if (file?.realPath !== entry.realPath || root !== library) return new Response(null, { status: 404 })
  const response = await net.fetch(pathToFileURL(file.realPath).href)
  if (root !== library || !response.ok) {
    await response.body?.cancel()
    return new Response(null, { status: 404 })
  }
  return new Response(response.body, { headers })
}

async function serveTerraside(request: Request & { initiatorOrigin?: string }) {
  if (request.method !== 'GET') return new Response(null, { status: 405 })
  try {
    const url = new URL(request.url)
    if (url.host === 'media' && request.initiatorOrigin === rendererOrigin) return await serveMedia(url)
    if (url.host === 'app' && (url.pathname === '/index.html' || /^\/assets\/[\w.-]+$/.test(url.pathname))) {
      const response = await net.fetch(pathToFileURL(path.join(rendererDirectory, url.pathname)).href)
      const headers = new Headers(response.headers)
      headers.set('Content-Security-Policy', appCsp)
      headers.set('X-Content-Type-Options', 'nosniff')
      return new Response(response.body, { status: response.status, headers })
    }
  } catch {
    return new Response(null, { status: 404 })
  }
  return new Response(null, { status: 404 })
}

function trustedWindow(event: IpcMainEvent | IpcMainInvokeEvent) {
  const frame = event.senderFrame
  if (!win || event.sender !== win.webContents || !frame || frame !== event.sender.mainFrame || frame.origin !== rendererOrigin) return null
  return frame.url === rendererUrl.href ? win : null
}

async function readLegacyPreferences(): Promise<Array<[string, string]> | null> {
  if (process.env.VITE_DEV_SERVER_URL) return []

  // Read the previous file:// storage in a hidden window with page JavaScript and IPC disabled.
  const legacy = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } })
  try {
    await legacy.loadFile(path.join(rendererDirectory, 'index.html'))
    const entries: unknown = await legacy.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `
      Object.entries(localStorage).filter(([key]) =>
        /^(gridColumns|theme|readingDir|scrollSpeed|viewMode)$/.test(key) ||
        /^(rating|progress|finished):/.test(key)
      )
    ` }])
    return Array.isArray(entries) ? entries : null
  } catch {
    return null
  } finally {
    legacy.destroy()
  }
}

function createWindow() {
  const window = new BrowserWindow({
    frame: false,
    show: false,
    webPreferences: {
      preload: path.join(bundleDirectory, 'preload.js'),
      webSecurity: true,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  win = window

  window.webContents.on('will-frame-navigate', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.setMenuBarVisibility(false)
  window.maximize()
  window.show()

  window.on('maximize', () => window.webContents.send('window:state-change', true))
  window.on('unmaximize', () => window.webContents.send('window:state-change', false))
  window.on('closed', () => { win = null })
  void window.loadURL(rendererUrl.href)
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.whenReady().then(async () => {
  library = await restoreLibraryRoot()
  protocol.handle('terraside', serveTerraside)

  ipcMain.on('window:minimize', event => trustedWindow(event)?.minimize())
  ipcMain.handle('window:isMaximized', event => trustedWindow(event)?.isMaximized() ?? false)
  ipcMain.on('window:maximize', event => {
    const window = trustedWindow(event)
    if (!window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  ipcMain.on('window:close', event => trustedWindow(event)?.close())

  ipcMain.handle('preferences:readLegacy', event => {
    if (!trustedWindow(event)) return null
    legacyPreferences ??= readLegacyPreferences()
    return legacyPreferences
  })

  ipcMain.handle('dialog:openDirectory', async event => {
    const window = trustedWindow(event)
    if (!window || selectingLibrary) return null
    selectingLibrary = true
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
      if (canceled || trustedWindow(event) !== window) return null
      const root = await createLibraryRoot(filePaths[0])
      if (!root) return null
      const result = await scanDirectory(root, root.path)
      if (!result || trustedWindow(event) !== window) return null
      await saveLibraryRoot(root)
      library = root
      coverCache.clear()
      return result
    } catch (error) {
      console.error('Could not save the selected library', error)
      return null
    } finally {
      selectingLibrary = false
    }
  })

  ipcMain.handle('folder:restore', async (event, requestedPath: unknown) => {
    const root = library
    if (!trustedWindow(event) || !root) return null
    const result = await scanDirectory(root, requestedPath) ?? await scanDirectory(root, root.path)
    if (!result || root !== library) return null
    const history: string[] = []
    for (let folder = result.path; path.relative(root.path, folder) !== ''; folder = path.dirname(folder)) {
      history.unshift(path.dirname(folder))
    }
    return { ...result, history }
  })

  ipcMain.handle('folder:read', async (event, requestedPath: unknown) => {
    const root = library
    if (!trustedWindow(event) || !root) return null
    const result = await scanDirectory(root, requestedPath)
    return root === library ? result : null
  })

  ipcMain.handle('folder:getCover', async (event, requestedPath: unknown) => {
    const root = library
    if (!trustedWindow(event) || !root) return null
    const directory = await resolveLibraryEntry(root, requestedPath, 'directory')
    if (!directory || root !== library) return null
    let cover = coverCache.get(directory.path)
    if (!cover) {
      cover = findCover(root, directory.path)
      coverCache.set(directory.path, cover)
    }
    const result = await cover
    return root === library ? result : null
  })

  ipcMain.handle('folder:getImages', async (event, requestedPath: unknown) => {
    const root = library
    if (!trustedWindow(event) || !root) return []
    const directory = await resolveLibraryEntry(root, requestedPath, 'directory')
    if (!directory || root !== library) return []
    try {
      const files = await fs.readdir(directory.realPath, { withFileTypes: true })
      if (root !== library) return []
      return files.filter(file => file.isFile() && imageTypes.has(path.extname(file.name).toLowerCase()))
        .map(file => file.name)
        .sort(nameCollator.compare)
        .map(file => path.join(directory.path, file))
    } catch {
      return []
    }
  })

  createWindow()
  app.on('activate', () => { if (!win) createWindow() })
})
