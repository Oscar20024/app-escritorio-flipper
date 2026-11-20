import { BrowserWindow, Menu, app, dialog, ipcMain, net, session, shell } from 'electron';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** USB del Flipper Zero (STMicroelectronics, puerto serie CDC). */
const FLIPPER_VID = 0x0483;
const FLIPPER_PID = 0x5740;
const MAX_WALK_ENTRIES = 20000;
const MAX_HTTP_TEXT = 512 * 1024;

let mainWindow: BrowserWindow | null = null;
let pendingSerialChoice: ((portId: string) => void) | null = null;

type SerialPortSummary = { portId: string; portName: string; displayName?: string; vendorId?: string; productId?: string };

function parseUsbId(value?: string): number {
  if (!value) return NaN;
  return /^0x/i.test(value) ? parseInt(value, 16) : parseInt(value, 10);
}

function isFlipper(p: SerialPortSummary): boolean {
  const vid = parseUsbId(p.vendorId);
  const pid = parseUsbId(p.productId);
  if (vid === FLIPPER_VID && pid === FLIPPER_PID) return true;
  // Algunos sistemas entregan los IDs en hexadecimal sin "0x".
  if (p.vendorId?.toLowerCase() === '483' && p.productId?.toLowerCase() === '5740') return true;
  return /flipper/i.test(`${p.displayName ?? ''} ${p.portName}`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#121212',
    title: 'Flipper Puente PC',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => (mainWindow = null));

  // Los enlaces externos se abren en el navegador, no dentro de la app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
}

function setupSerial() {
  const ses = session.defaultSession;

  // navigator.serial.requestPort(): elegir el Flipper automáticamente o preguntar.
  ses.on('select-serial-port', (event, portList, _webContents, callback) => {
    event.preventDefault();
    const ports: SerialPortSummary[] = portList.map((p) => ({
      portId: p.portId,
      portName: p.portName,
      displayName: p.displayName,
      vendorId: p.vendorId,
      productId: p.productId,
    }));
    const flippers = ports.filter(isFlipper);
    if (flippers.length === 1) {
      callback(flippers[0].portId);
      return;
    }
    if (ports.length === 0 || !mainWindow) {
      callback('');
      return;
    }
    // Varios puertos (o ninguno identificado como Flipper): que elija el usuario.
    pendingSerialChoice?.('');
    pendingSerialChoice = callback;
    mainWindow.webContents.send('serial:list', flippers.length > 1 ? flippers : ports);
  });

  ipcMain.on('serial:chosen', (_e, portId: unknown) => {
    const cb = pendingSerialChoice;
    pendingSerialChoice = null;
    cb?.(typeof portId === 'string' ? portId : '');
  });

  ses.setPermissionCheckHandler((_wc, permission) => permission === 'serial' || permission === 'clipboard-sanitized-write');
  ses.setDevicePermissionHandler((details) => details.deviceType === 'serial');
}

// ---------------- IPC: internet de la PC ----------------

function setupHttp() {
  ipcMain.handle('http:get', async (_e, url: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('URL inválida');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await net.fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'text/plain, application/json;q=0.9, text/html;q=0.8, */*;q=0.5',
          'User-Agent': 'curl/8.5.0 (FlipperPuente PC)',
        },
      });
      const text = await res.text();
      return { status: res.status, contentType: res.headers.get('content-type') ?? '', text: text.slice(0, MAX_HTTP_TEXT) };
    } catch (e) {
      const err = e as Error;
      throw new Error(err.name === 'AbortError' ? 'Tiempo de espera agotado' : err.message);
    } finally {
      clearTimeout(timer);
    }
  });
}

// ---------------- IPC: archivos de la PC ----------------

function requireString(value: unknown, what = 'ruta'): string {
  if (typeof value !== 'string' || !value) throw new Error(`Falta la ${what}`);
  return value;
}

type WalkEntry = { path: string; rel: string; isDir: boolean; size: number };

async function walk(root: string): Promise<WalkEntry[]> {
  const out: WalkEntry[] = [];
  const visit = async (dir: string, rel: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_WALK_ENTRIES) throw new Error(`La carpeta tiene más de ${MAX_WALK_ENTRIES} elementos`);
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out.push({ path: full, rel: relPath, isDir: true, size: 0 });
        await visit(full, relPath);
      } else if (entry.isFile()) {
        const st = await fs.stat(full);
        out.push({ path: full, rel: relPath, isDir: false, size: st.size });
      }
    }
  };
  await visit(root, '');
  return out;
}

function setupFiles() {
  ipcMain.handle('dialog:openFiles', async (_e, filters: unknown) => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      filters: Array.isArray(filters) ? (filters as Electron.FileFilter[]) : undefined,
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:openFolder', async (_e, title: unknown) => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: typeof title === 'string' ? title : undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('fs:stat', async (_e, p: unknown) => {
    const full = requireString(p);
    const st = await fs.stat(full);
    return { name: path.basename(full), isDir: st.isDirectory(), size: st.size };
  });

  ipcMain.handle('fs:walk', async (_e, p: unknown) => walk(requireString(p)));

  ipcMain.handle('fs:readFile', async (_e, p: unknown) => new Uint8Array(await fs.readFile(requireString(p))));

  ipcMain.handle('fs:md5', async (_e, p: unknown) => createHash('md5').update(await fs.readFile(requireString(p))).digest('hex'));

  ipcMain.handle('fs:writeFile', async (_e, p: unknown, data: unknown) => {
    const full = requireString(p);
    if (!(data instanceof Uint8Array)) throw new Error('Datos inválidos');
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
  });

  ipcMain.handle('fs:mkdir', async (_e, p: unknown) => {
    await fs.mkdir(requireString(p), { recursive: true });
  });

  ipcMain.handle('path:join', (_e, parts: unknown) => {
    if (!Array.isArray(parts) || parts.some((x) => typeof x !== 'string')) throw new Error('Ruta inválida');
    return path.join(...(parts as string[]));
  });

  ipcMain.handle('path:special', (_e, which: unknown) => {
    if (which === 'downloads') return app.getPath('downloads');
    if (which === 'temp') return path.join(os.tmpdir(), 'FlipperPuente');
    throw new Error('Carpeta desconocida');
  });

  ipcMain.handle('shell:openPath', async (_e, p: unknown) => {
    const error = await shell.openPath(requireString(p));
    if (error) throw new Error(error);
  });

  ipcMain.handle('shell:showItem', (_e, p: unknown) => {
    shell.showItemInFolder(requireString(p));
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  setupSerial();
  setupHttp();
  setupFiles();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
