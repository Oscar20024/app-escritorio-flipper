import { InternetBridge } from '../shared/bridge/InternetBridge';
import { PB } from '../shared/proto/flipper';
import { FlipperApi } from '../shared/rpc/FlipperApi';
import { frame } from '../shared/rpc/framing';
import { RpcClient } from '../shared/rpc/RpcClient';
import { SerialLink } from './serial/SerialLink';
import { getState, resetState, setState } from './store';

const FLIPPER_VID = 0x0483;
const FLIPPER_PID = 0x5740;

let queue: Promise<unknown> = Promise.resolve();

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

async function pickPort(): Promise<SerialPort> {
  const known = (await navigator.serial.getPorts()).filter((p) => {
    const info = p.getInfo();
    return info.usbVendorId === FLIPPER_VID && info.usbProductId === FLIPPER_PID;
  });
  if (known.length === 1) return known[0];
  // Sin filtros: el proceso principal elige el Flipper o pregunta (main.ts → select-serial-port).
  return navigator.serial.requestPort();
}

async function startRpc(link: SerialLink): Promise<void> {
  const transport = await link.startRpc();
  const rpc = new RpcClient(transport);
  const api = new FlipperApi(rpc);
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

export function connect(): Promise<void> {
  return exclusive(async () => {
    if (getState().status !== 'disconnected') return;
    setState({ status: 'connecting', error: null, busy: 'Buscando el Flipper por USB…' });
    let link: SerialLink | null = null;
    try {
      const port = await pickPort();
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
    } catch (e) {
      const s = getState();
      s.bridge?.dispose();
      await link?.close().catch(() => undefined);
      resetState({ error: friendlyError(e) });
    }
  });
}

export function disconnect(): Promise<void> {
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
    } catch (e) {
      setState({ busy: null, error: friendlyError(e) });
    }
  });
}
