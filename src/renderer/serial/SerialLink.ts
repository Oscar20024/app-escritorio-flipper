import type { Transport } from '../../shared/transport/Transport';

/**
 * Conexión USB con el Flipper Zero (puerto serie CDC).
 *
 * Por USB el Flipper arranca en su consola de texto (CLI, prompt ">: ").
 * Para usar el RPC (archivos, pantalla, apps, puente de internet) se escribe
 * "start_rpc_session\r": el Flipper repite el comando y desde ese momento
 * habla protobuf. Al recibir PB.StopSession vuelve a la consola.
 *
 * Esta clase es dueña del puerto y reparte los bytes según el modo:
 *   - 'cli': texto para la pestaña Consola.
 *   - 'rpc': bytes crudos para el RpcClient (a través de un RpcChannel).
 */

/** Lo mínimo que se usa de un SerialPort (Web Serial). Permite probar con un puerto falso. */
export interface PortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
}

export type LinkMode = 'cli' | 'starting-rpc' | 'rpc' | 'closed';

export type OpenOptions = {
  /** Trama PB.StopSession, para recuperar un Flipper que quedó en modo RPC. */
  recoverFrame?: () => Uint8Array;
  promptTimeoutMs?: number;
};

export const CLI_PROMPT = '>: ';
const RPC_COMMAND = 'start_rpc_session';
const MAX_CLI_BUFFER = 64 * 1024;
const encoder = new TextEncoder();

/** Quita colores ANSI y caracteres de control; normaliza saltos de línea. */
export function cleanCliText(raw: string): string {
  return raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

type Waiter = { check: () => boolean; done: () => void };

/** Espera una promesa como máximo ms milisegundos; nunca lanza error. */
function withTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

export class SerialLink {
  mode: LinkMode = 'cli';

  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private writeChain: Promise<void> = Promise.resolve();
  private textDecoder = new TextDecoder();
  private cliBuffer = '';
  private cliListeners = new Set<(text: string) => void>();
  private closeListeners = new Set<(reason?: string) => void>();
  private waiters: Waiter[] = [];
  private handshake: Uint8Array = new Uint8Array(0);
  private channel: RpcChannel | null = null;
  private closing = false;
  private readonly done: Promise<void>;

  private constructor(private port: PortLike) {
    if (!port.readable || !port.writable) throw new Error('El puerto USB no está abierto');
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    this.done = this.readLoop();
  }

  /** Abre el puerto y espera el prompt de la consola del Flipper. */
  static async open(port: PortLike, options: OpenOptions = {}): Promise<SerialLink> {
    await port.open({ baudRate: 230400 });
    const link = new SerialLink(port);
    const wait = options.promptTimeoutMs ?? 1500;
    try {
      if (await link.waitForCli(CLI_PROMPT, wait)) return link;
      await link.writeText('\r');
      if (await link.waitForCli(CLI_PROMPT, wait)) return link;
      if (options.recoverFrame) {
        // Puede que una sesión RPC anterior haya quedado abierta: cerrarla.
        await link.writeRaw(options.recoverFrame());
        await link.writeText('\r');
        if (await link.waitForCli(CLI_PROMPT, wait * 2)) return link;
      }
    } catch (e) {
      await link.close();
      throw e;
    }
    await link.close();
    throw new Error('El Flipper no respondió por USB. Desconecta el cable, vuelve a conectarlo e inténtalo otra vez.');
  }

  // ---------------- Eventos ----------------

  /** Texto que imprime la consola del Flipper (solo en modo 'cli'). */
  onCliText(listener: (text: string) => void): () => void {
    this.cliListeners.add(listener);
    return () => this.cliListeners.delete(listener);
  }

  /** Se llama una vez cuando el puerto se cierra. reason es undefined si lo cerró la app. */
  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  // ---------------- Consola ----------------

  /** Escribe texto tal cual en la consola (incluye "\r" para ejecutar). */
  sendCli(text: string): Promise<void> {
    if (this.mode !== 'cli') return Promise.reject(new Error('La consola no está activa'));
    return this.writeText(text);
  }

  // ---------------- RPC ----------------

  /** Cambia el Flipper a modo RPC y devuelve un Transport para el RpcClient. */
  async startRpc(timeoutMs = 3000): Promise<Transport> {
    if (this.mode !== 'cli') throw new Error('No se puede iniciar el RPC en este momento');
    const channel = new RpcChannel(this);
    this.channel = channel;
    this.handshake = new Uint8Array(0);
    this.mode = 'starting-rpc';
    try {
      await this.writeText(`${RPC_COMMAND}\r`);
    } catch (e) {
      this.mode = 'cli';
      this.channel = null;
      throw e;
    }
    const ok = await this.waitFor(() => this.mode === 'rpc', timeoutMs);
    if (!ok) {
      if (this.mode === 'starting-rpc') {
        this.mode = 'cli';
        this.channel = null;
      }
      throw new Error('El Flipper no abrió la sesión RPC por USB');
    }
    return channel;
  }

  /** Lo llama RpcChannel.close(): vuelve a la consola de texto. */
  async leaveRpc(channel: RpcChannel): Promise<void> {
    if (this.channel !== channel) return;
    this.channel = null;
    if (this.mode === 'rpc' || this.mode === 'starting-rpc') {
      this.mode = 'cli';
      this.cliBuffer = '';
      this.textDecoder = new TextDecoder();
    }
    channel.emitClose('Sesión RPC cerrada');
    if (this.mode !== 'cli') return;
    if (await this.waitForCli(CLI_PROMPT, 1500)) return;
    await this.writeText('\r').catch(() => undefined);
    await this.waitForCli(CLI_PROMPT, 1500);
  }

  // ---------------- Escritura y cierre ----------------

  writeRaw(bytes: Uint8Array): Promise<void> {
    if (this.mode === 'closed') return Promise.reject(new Error('La conexión USB está cerrada'));
    const job = this.writeChain.then(() => this.writer.write(bytes));
    this.writeChain = job.catch(() => undefined);
    return job;
  }

  private writeText(text: string): Promise<void> {
    return this.writeRaw(encoder.encode(text));
  }

  async close(): Promise<void> {
    if (this.mode === 'closed') return;
    this.closing = true;
    // Dar un momento a lo que se está enviando, pero nunca quedarse esperando.
    await withTimeout(this.writeChain, 1000);
    await this.release();
    await withTimeout(this.done, 2000);
    this.finish(undefined);
  }

  private async release(): Promise<void> {
    await withTimeout(this.reader.cancel(), 1000);
    try {
      this.reader.releaseLock();
    } catch {
      // ya liberado
    }
    // abort() descarta escrituras trabadas; releaseLock() solo no las cancela.
    await withTimeout(this.writer.abort(), 1000);
    try {
      this.writer.releaseLock();
    } catch {
      // ya liberado
    }
    await withTimeout(this.port.close(), 2000);
  }

  // ---------------- Lectura ----------------

  private async readLoop(): Promise<void> {
    let reason: string | undefined = 'Se desconectó el Flipper';
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value && value.length) this.onBytes(value);
      }
    } catch (e) {
      reason = `Se perdió la conexión USB (${(e as Error).message})`;
    }
    if (this.closing) return;
    // Cable desconectado o error: avisar y liberar el puerto para poder reconectar.
    this.finish(reason);
    void this.release();
  }

  private onBytes(bytes: Uint8Array) {
    switch (this.mode) {
      case 'rpc':
        this.channel?.push(bytes);
        return;
      case 'starting-rpc': {
        const merged = concat(this.handshake, bytes);
        const text = latin1(merged);
        const idx = text.indexOf(RPC_COMMAND);
        const nl = idx >= 0 ? text.indexOf('\n', idx) : -1;
        if (nl < 0) {
          this.handshake = merged;
          return;
        }
        this.handshake = new Uint8Array(0);
        this.mode = 'rpc';
        const rest = merged.subarray(nl + 1);
        if (rest.length) this.channel?.push(rest);
        this.notify();
        return;
      }
      case 'cli':
        this.emitCli(this.textDecoder.decode(bytes, { stream: true }));
        return;
      default:
        return;
    }
  }

  private emitCli(raw: string) {
    const text = cleanCliText(raw);
    if (!text) return;
    this.cliBuffer = (this.cliBuffer + text).slice(-MAX_CLI_BUFFER);
    this.cliListeners.forEach((l) => l(text));
    this.notify();
  }

  private finish(reason?: string) {
    if (this.mode === 'closed') return;
    this.mode = 'closed';
    const channel = this.channel;
    this.channel = null;
    channel?.emitClose(reason ?? 'Conexión cerrada');
    this.notify();
    this.closeListeners.forEach((l) => l(reason));
  }

  // ---------------- Esperas ----------------

  private waitForCli(pattern: string, timeoutMs: number): Promise<boolean> {
    return this.waitFor(() => this.cliBuffer.includes(pattern), timeoutMs);
  }

  private waitFor(test: () => boolean, timeoutMs: number): Promise<boolean> {
    if (test()) return Promise.resolve(true);
    if (this.mode === 'closed') return Promise.resolve(false);
    return new Promise((resolve) => {
      const waiter: Waiter = {
        check: () => test() || this.mode === 'closed',
        done: () => {
          clearTimeout(timer);
          resolve(test());
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        resolve(false);
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  private notify() {
    const ready = this.waiters.filter((w) => w.check());
    if (!ready.length) return;
    this.waiters = this.waiters.filter((w) => !ready.includes(w));
    ready.forEach((w) => w.done());
  }
}

/** Transport para el RpcClient mientras el Flipper está en modo RPC. */
export class RpcChannel implements Transport {
  readonly name = 'USB';
  private dataListeners: Array<(bytes: Uint8Array) => void> = [];
  private closeListeners: Array<(reason?: string) => void> = [];
  private backlog: Uint8Array[] = [];
  private closed = false;

  constructor(private link: SerialLink) {}

  /** Bytes que llegan del Flipper. Si aún no hay oyente, se guardan. */
  push(bytes: Uint8Array) {
    if (this.closed) return;
    if (this.dataListeners.length === 0) {
      this.backlog.push(bytes.slice());
      return;
    }
    this.dataListeners.forEach((l) => l(bytes));
  }

  write(bytes: Uint8Array): Promise<void> {
    if (this.closed) return Promise.reject(new Error('La sesión RPC está cerrada'));
    return this.link.writeRaw(bytes);
  }

  onData(listener: (bytes: Uint8Array) => void): void {
    this.dataListeners.push(listener);
    const pending = this.backlog;
    this.backlog = [];
    pending.forEach((b) => listener(b));
  }

  onClose(listener: (reason?: string) => void): void {
    this.closeListeners.push(listener);
  }

  emitClose(reason?: string) {
    if (this.closed) return;
    this.closed = true;
    this.backlog = [];
    this.closeListeners.forEach((l) => l(reason));
  }

  close(): Promise<void> {
    return this.link.leaveRpc(this);
  }
}
