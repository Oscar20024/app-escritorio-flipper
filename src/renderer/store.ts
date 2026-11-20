import type { InternetBridge } from '../shared/bridge/InternetBridge';
import type { FlipperApi } from '../shared/rpc/FlipperApi';
import type { SerialLink } from './serial/SerialLink';

export type Status = 'disconnected' | 'connecting' | 'connected';

export type AppState = {
  status: Status;
  /** 'rpc': archivos, control e internet disponibles. 'cli': la consola de texto tiene el puerto. */
  mode: 'rpc' | 'cli' | null;
  deviceName: string | null;
  info: Record<string, string> | null;
  error: string | null;
  /** Texto de una operación en curso (conectando, cambiando de modo…). */
  busy: string | null;
  link: SerialLink | null;
  api: FlipperApi | null;
  bridge: InternetBridge | null;
};

const initial: AppState = {
  status: 'disconnected',
  mode: null,
  deviceName: null,
  info: null,
  error: null,
  busy: null,
  link: null,
  api: null,
  bridge: null,
};

let state: AppState = { ...initial };
const listeners = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function resetState(patch: Partial<AppState> = {}) {
  setState({ ...initial, ...patch });
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
