import { contextBridge, ipcRenderer, webUtils } from 'electron';

/** Errores de ipcRenderer.invoke llegan como "Error invoking remote method 'x': Error: ...". */
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T;
  } catch (e) {
    const message = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    throw new Error(message);
  }
}

export type HttpResult = { status: number; contentType: string; text: string };
export type LocalStat = { name: string; isDir: boolean; size: number };
export type LocalEntry = { path: string; rel: string; isDir: boolean; size: number };
export type SerialChoice = { portId: string; portName: string; displayName?: string; vendorId?: string; productId?: string };
export type FileFilter = { name: string; extensions: string[] };

const api = {
  /** Descarga una URL con el internet de la PC (sin restricciones CORS). */
  httpGet: (url: string) => invoke<HttpResult>('http:get', url),

  openFiles: (filters?: FileFilter[]) => invoke<string[]>('dialog:openFiles', filters),
  openFolder: (title?: string) => invoke<string | null>('dialog:openFolder', title),

  stat: (p: string) => invoke<LocalStat>('fs:stat', p),
  walk: (p: string) => invoke<LocalEntry[]>('fs:walk', p),
  readFile: (p: string) => invoke<Uint8Array>('fs:readFile', p),
  md5: (p: string) => invoke<string>('fs:md5', p),
  writeFile: (p: string, data: Uint8Array) => invoke<void>('fs:writeFile', p, data),
  mkdir: (p: string) => invoke<void>('fs:mkdir', p),
  join: (...parts: string[]) => invoke<string>('path:join', parts),
  specialFolder: (which: 'downloads' | 'temp') => invoke<string>('path:special', which),

  openPath: (p: string) => invoke<void>('shell:openPath', p),
  showItem: (p: string) => invoke<void>('shell:showItem', p),

  /** Ruta en disco de un archivo o carpeta arrastrado desde el Explorador. */
  pathForFile: (file: File) => webUtils.getPathForFile(file),

  /** El proceso principal pide elegir un puerto cuando no reconoce el Flipper. */
  onSerialChoice: (listener: (ports: SerialChoice[]) => void) => {
    const handler = (_e: unknown, ports: SerialChoice[]) => listener(ports);
    ipcRenderer.on('serial:list', handler);
    return () => {
      ipcRenderer.removeListener('serial:list', handler);
    };
  },
  chooseSerial: (portId: string) => ipcRenderer.send('serial:chosen', portId),

  platform: process.platform,
};

export type PcApi = typeof api;

contextBridge.exposeInMainWorld('pc', api);
