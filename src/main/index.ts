// free signals: https://194-242-56-10.sslip.io/m/gh
import { app, BrowserWindow, nativeTheme, shell, type TitleBarOverlay } from 'electron'
import { join } from 'node:path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { registerIpc } from './ipc'
import { realtimeEngine } from './realtime/RealtimeEngine'

/**
 * Jev Realtime — one window, one engine. Paper agents on this computer,
 * checked every second through the session on a live tape from the
 * operator's own Alpaca key and decided by TypeSafe's Jev (a System One
 * model). Nothing here talks to anything but Alpaca and TypeSafe.
 */

/**
 * The window has no title bar of its own: the app's header is the title bar.
 * On Windows and Linux the native buttons are drawn over the header's right
 * end, on a backdrop the colour of the header (`--color-bg` in index.css) so
 * they read as part of it; on macOS the traffic lights sit inset at its left.
 * The renderer makes room for either through the Window Controls Overlay's
 * `titlebar-area-*` CSS variables.
 */
const HEADER_H = 48
const BG = { dark: '#0b0c0e', light: '#f8f9fa' }
const overlay = (): TitleBarOverlay => (nativeTheme.shouldUseDarkColors ? { color: BG.dark, symbolColor: '#ececef', height: HEADER_H } : { color: BG.light, symbolColor: '#121418', height: HEADER_H })

function createWindow(): void {
  const mac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1440,
    height: 860,
    minWidth: 1100,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: 'Jev Realtime',
    backgroundColor: nativeTheme.shouldUseDarkColors ? BG.dark : BG.light,
    titleBarStyle: 'hidden',
    ...(mac ? { titleBarOverlay: true, trafficLightPosition: { x: 16, y: 17 } } : { titleBarOverlay: overlay() }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // The page follows the OS scheme; the native buttons' backdrop follows it too.
  const onTheme = (): void => {
    if (win.isDestroyed()) return
    win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? BG.dark : BG.light)
    if (!mac) win.setTitleBarOverlay(overlay())
  }
  nativeTheme.on('updated', onTheme)
  const off = registerIpc(win)
  win.on('closed', () => {
    nativeTheme.off('updated', onTheme)
    off()
  })
  win.on('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.jevrealtime.app')
  app.on('browser-window-created', (_, win) => optimizer.watchWindowShortcuts(win))
  realtimeEngine.init()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  realtimeEngine.disposeAll()
})
