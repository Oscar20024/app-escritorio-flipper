import { BRIDGE_FAP_PATH, InternetBridge } from '../shared/bridge/InternetBridge';
import { PB } from '../shared/proto/flipper';
import { FlipperApi } from '../shared/rpc/FlipperApi';
import { frame } from '../shared/rpc/framing';
import { RpcClient } from '../shared/rpc/RpcClient';
import { SerialLink } from './serial/SerialLink';
import { getState, resetState, setState } from './store';

const FLIPPER_VID = 0x0483;
const FLIPPER_PID = 0x5740;

let queue: Promise<unknown> = Promise.resolve();
/** Si el usuario desconectó a mano, no reconectar solo hasta que vuelva a enchufar el Flipper. */
let manualDisconnect = false;
/** Puerto de la conexión actual, para poder reconectar solo. */
let currentPort: SerialPort | null = null;
let checkingHealth = false;

// ---------------- Preferencias (se guardan en esta PC) ----------------

const AUTO_BRIDGE_KEY = 'autoBridge';
const FAP_PATH_KEY = 'fapPath';

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // sin almacenamiento: la preferencia dura hasta cerrar la app
  }
}

/** Abrir el puente de internet automáticamente al conectar (activado por defecto). */
export function getAutoBridge(): boolean {
  return readPref(AUTO_BRIDGE_KEY) !== '0';
}

export function setAutoBridge(on: boolean) {
  writePref(AUTO_BRIDGE_KEY, on ? '1' : '0');
}

/** Ruta en la PC del internet_bridge.fap que se instaló la última vez. */
export function getFapPath(): string | null {
  return readPref(FAP_PATH_KEY);
}

export function setFapPath(path: string) {
  writePref(FAP_PATH_KEY, path);
}

/** Las operaciones de conexión se hacen de a una. */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const job = queue.then(fn);
  queue = job.catch(() => undefined);
  return job;
}

function stopSessionFrame(): Uint8Array {
  return frame(PB.Main.encode(PB.Main.create({ commandId: 0, stopSession: {} } as never)).finish());
}

function friendlyError(e: unknown): string {
  const err = e as Error;
  const msg = err?.message ?? String(e);
  if (err?.name === 'NotFoundError') return 'No se encontró ningún Flipper por USB. Conéctalo con el cable y desbloquéalo.';
  if (err?.name === 'NetworkError' || /Failed to open serial port/i.test(msg)) {
    return 'No se pudo abrir el puerto USB. Cierra qFlipper, lab.flipper.net o cualquier otro programa que esté usando el Flipper.';
  }
  return msg;
}

function isFlipperPort(p: SerialPort): boolean {
  const info = p.getInfo();
  return info.usbVendorId === FLIPPER_VID && info.usbProductId === FLIPPER_PID;
}

async function pickPort(): Promise<SerialPort> {
  const known = (await navigator.serial.getPorts()).filter(isFlipperPort);
  if (known.length === 1) return known[0];
  // Sin filtros: el proceso principal elige el Flipper o pregunta (main.ts → select-serial-port).
  return navigator.serial.requestPort();
}

async function startRpc(link: SerialLink): Promise<void> {
  const transport = await link.startRpc();
  const rpc = new RpcClient(transport);
  const api = new FlipperApi(rpc);
  rpc.onTimeout(() => checkHealth(api));
  transport.onClose(() => {
    const s = getState();
    if (s.api !== api) return;
    s.bridge?.dispose();
    setState({ api: null, bridge: null, mode: link.mode === 'cli' ? 'cli' : s.mode });
  });
  try {
    await api.ping();
  } catch (e) {
    await rpc.close().catch(() => undefined);
    throw e;
  }
  const info = await api.deviceInfo().catch(() => ({}) as Record<string, string>);
  const power = await api.powerInfo().catch(() => ({}) as Record<string, string>);
  const bridge = new InternetBridge(api, (url) => window.pc.httpGet(url));
  setState({
    api,
    bridge,
    mode: 'rpc',
    info: { ...info, ...power },
    deviceName: info.hardware_name || info['hardware.name'] || 'Flipper Zero',
  });
}

export function connect(knownPort?: SerialPort): Promise<void> {
  manualDisconnect = false;
  return exclusive(async () => {
    if (getState().status !== 'disconnected') return;
    setState({ status: 'connecting', error: null, busy: 'Buscando el Flipper por USB…' });
    let link: SerialLink | null = null;
    try {
      const port = knownPort ?? (await pickPort());
      currentPort = port;
      setState({ busy: 'Abriendo la conexión…' });
      link = await SerialLink.open(port, { recoverFrame: stopSessionFrame });
      const current = link;
      link.onClose((reason) => {
        if (getState().link !== current) return;
        getState().bridge?.dispose();
        resetState({ error: reason ?? null });
      });
      setState({ link, busy: 'Iniciando sesión RPC…' });
      await startRpc(link);
      setState({ status: 'connected', busy: null });
      void autoBridge();
    } catch (e) {
      const s = getState();
      s.bridge?.dispose();
      await link?.close().catch(() => undefined);
      resetState({ error: friendlyError(e) });
    }
  });
}

export function disconnect(): Promise<void> {
  manualDisconnect = true;
  return exclusive(async () => {
    const s = getState();
    if (!s.link) return;
    setState({ busy: 'Desconectando…' });
    s.bridge?.dispose();
    if (s.api) await s.api.rpc.close().catch(() => undefined);
    await s.link.close().catch(() => undefined);
    resetState();
  });
}

/** Pasa el puerto a la consola de texto (CLI). Pausa archivos, control e internet. */
export function openConsole(): Promise<void> {
  return exclusive(async () => {
    const s = getState();
    if (!s.link || s.mode !== 'rpc') return;
    setState({ busy: 'Abriendo la consola…' });
    try {
      s.bridge?.dispose();
      if (s.api) await s.api.rpc.close();
      setState({ mode: 'cli', api: null, bridge: null, busy: null });
    } catch (e) {
      setState({ busy: null, error: friendlyError(e) });
    }
  });
}

/** Vuelve al modo normal (RPC) desde la consola. */
export function backToRpc(): Promise<void> {
  return exclusive(async () => {
    const s = getState();
    if (!s.link || s.mode !== 'cli') return;
    setState({ busy: 'Volviendo al modo normal…' });
    try {
      await startRpc(s.link);
      setState({ busy: null });
      void autoBridge();
    } catch (e) {
      setState({ busy: null, error: friendlyError(e) });
    }
  });
}

// ---------------- Automático ----------------

/**
 * Conecta solo si hay un Flipper enchufado al que ya se le dio permiso.
 * Nunca abre el selector de puertos.
 */
export async function autoConnect(): Promise<void> {
  if (manualDisconnect || getState().status !== 'disconnected') return;
  const ports = await navigator.serial.getPorts().catch(() => [] as SerialPort[]);
  const flipper = ports.find(isFlipperPort);
  if (flipper) await connect(flipper);
}

/** Conectar al abrir la app y cada vez que se enchufa el Flipper (o termina de reiniciarse). */
export function watchUsb() {
  if (!('serial' in navigator)) return;
  navigator.serial.addEventListener('connect', () => {
    manualDisconnect = false;
    // El Flipper tarda un momento en tener lista su consola USB.
    setTimeout(() => void autoConnect(), 1500);
  });
  void autoConnect();
}

/** Copia la .fap recordada al Flipper si falta o si cambió (por ejemplo, después de recompilarla). */
async function syncFap(api: FlipperApi, bridge: InternetBridge): Promise<void> {
  const local = getFapPath();
  if (!local) return;
  let localMd5: string;
  try {
    localMd5 = await window.pc.md5(local);
  } catch {
    bridge.note(`No encontré ${local} en la PC; usa "Instalar/actualizar .fap desde la PC".`);
    return;
  }
  const remoteMd5 = await api.md5(BRIDGE_FAP_PATH).catch(() => '');
  if (remoteMd5.toLowerCase() === localMd5.toLowerCase()) return;
  bridge.note(remoteMd5 ? 'Hay una versión nueva de la app del Flipper: actualizándola…' : 'Instalando la app "Puente Internet" en el Flipper…');
  await installFap(api, local);
  bridge.note('App del Flipper instalada.');
}

/** Sube una .fap de la PC a /ext/apps/Tools/ del Flipper. */
export async function installFap(api: FlipperApi, localPath: string): Promise<void> {
  const data = await window.pc.readFile(localPath);
  await api.mkdir('/ext/apps').catch(() => undefined);
  await api.mkdir('/ext/apps/Tools').catch(() => undefined);
  await api.write(BRIDGE_FAP_PATH, data);
  setFapPath(localPath);
}

/** Al conectar: instala o actualiza la .fap y abre el puente, si está activado. */
export async function autoBridge(): Promise<void> {
  const { api, bridge } = getState();
  if (!api || !bridge || !getAutoBridge() || bridge.appRunning) return;
  try {
    await syncFap(api, bridge);
    if (getState().bridge !== bridge) return;
    await bridge.launch();
  } catch {
    // El motivo ya quedó anotado en la actividad del puente.
  }
}

// ---------------- Vigilancia: nada se queda colgado ----------------

/**
 * Una petición quedó sin respuesta. Si un ping corto tampoco responde,
 * el Flipper (o el USB) se trabó: cerrar todo y reconectar solo.
 */
function checkHealth(api: FlipperApi) {
  const s = getState();
  // Mientras el Flipper espera que el usuario presione "Continuar", no responde: es normal.
  if (checkingHealth || s.api !== api || s.bridge?.launching) return;
  checkingHealth = true;
  api.rpc
    .request({ systemPingRequest: { data: Uint8Array.from([7]) } }, 3000)
    .then(() => undefined)
    .catch(() => {
      if (getState().api === api) void recover('El Flipper dejó de responder. Reconectando…');
    })
    .finally(() => {
      checkingHealth = false;
    });
}

/** Cierra la conexión trabada y vuelve a conectar al mismo puerto. */
async function recover(reason: string): Promise<void> {
  const s = getState();
  const port = currentPort;
  if (!s.link) return;
  s.bridge?.note(reason);
  setState({ busy: reason });
  s.bridge?.dispose();
  await s.link.close().catch(() => undefined);
  resetState({ error: reason });
  manualDisconnect = false;
  if (port) setTimeout(() => void connect(port), 1500);
}
