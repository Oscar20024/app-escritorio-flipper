/**
 * Prueba sin hardware del enlace USB: un puerto serie falso que imita la
 * consola del Flipper (prompt ">: ", eco de lo que se escribe) y el cambio
 * a modo RPC con "start_rpc_session".
 * Ejecutar con: npm test
 */
import assert from 'node:assert/strict';

import { PortLike, SerialLink } from '../src/renderer/serial/SerialLink';

const enc = new TextEncoder();
const dec = new TextDecoder();
/** Bytes que en esta prueba representan la trama PB.StopSession. */
const STOP = Uint8Array.from([0x03, 0x9a, 0x01, 0x00]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type FakeOptions = { bannerOnOpen?: boolean; startInRpc?: boolean; rpcGreeting?: Uint8Array; stuckInRpc?: boolean };

class FakeFlipperPort implements PortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  mode: 'cli' | 'rpc' = 'cli';
  rpcReceived: Uint8Array[] = [];
  cliCommands: string[] = [];
  closed = false;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private line = '';

  constructor(private opts: FakeOptions = {}) {
    if (opts.startInRpc) this.mode = 'rpc';
  }

  async open() {
    this.readable = new ReadableStream<Uint8Array>({ start: (c) => (this.controller = c) });
    this.writable = new WritableStream<Uint8Array>({ write: (chunk) => this.onWrite(chunk) });
    if (this.opts.bannerOnOpen) setTimeout(() => this.say('\x1b[32m  Flipper Zero\x1b[0m\r\nWelcome!\r\n\r\n>: '), 5);
  }

  async close() {
    this.closed = true;
  }

  say(text: string) {
    this.sendBytes(enc.encode(text));
  }

  sendBytes(bytes: Uint8Array) {
    if (this.closed) return; // puerto cerrado: el Flipper ya no puede "hablar"
    try {
      this.controller.enqueue(bytes);
    } catch {
      // la app canceló la lectura
    }
  }

  unplug() {
    this.controller.error(new Error('device lost'));
  }

  private onWrite(chunk: Uint8Array): void | Promise<void> {
    if (this.mode === 'rpc' && this.opts.stuckInRpc) return new Promise<void>(() => undefined); // el Flipper deja de leer
    if (this.mode === 'rpc') {
      if (chunk.length === STOP.length && chunk.every((b, i) => b === STOP[i])) {
        this.mode = 'cli';
        setTimeout(() => this.say('\r\n\r\n>: '), 5);
      } else {
        this.rpcReceived.push(chunk.slice());
      }
      return;
    }
    for (const ch of dec.decode(chunk)) {
      if (ch === '\r') {
        const cmd = this.line;
        this.line = '';
        this.cliCommands.push(cmd);
        if (cmd === 'start_rpc_session') {
          this.mode = 'rpc';
          // Eco del comando y, en el mismo trozo, los primeros bytes RPC.
          const greeting = this.opts.rpcGreeting ?? new Uint8Array(0);
          const echo = enc.encode('\r\n');
          const out = new Uint8Array(echo.length + greeting.length);
          out.set(echo, 0);
          out.set(greeting, echo.length);
          setTimeout(() => this.sendBytes(out), 5);
        } else if (cmd === '') {
          setTimeout(() => this.say('\r\n>: '), 5);
        } else {
          setTimeout(() => this.say(`\r\nresultado de ${cmd}\r\n\r\n>: `), 5);
        }
      } else {
        this.line += ch;
        // El Flipper repite cada letra que recibe.
        this.say(ch);
      }
    }
  }
}

async function main() {
  // 1. Abre, espera el prompt, ejecuta un comando de consola.
  {
    const port = new FakeFlipperPort({ bannerOnOpen: true });
    const link = await SerialLink.open(port);
    assert.equal(link.mode, 'cli');
    let output = '';
    link.onCliText((t) => (output += t));
    await link.sendCli('help\r');
    await sleep(40);
    assert.ok(output.includes('resultado de help'), output);
    assert.ok(!output.includes('\x1b'), 'quita los colores ANSI');
    assert.ok(!output.includes('\r'), 'normaliza saltos de línea');
    await link.close();
    assert.equal(port.closed, true);
    console.log('✔ consola: prompt, comando y cierre');
  }

  // 2. Sin banner al abrir: debe mandar "\r" para obtener el prompt.
  {
    const port = new FakeFlipperPort();
    const link = await SerialLink.open(port, { promptTimeoutMs: 100 });
    assert.deepEqual(port.cliCommands, ['']);
    await link.close();
    console.log('✔ consola: pide el prompt si el Flipper no saluda');
  }

  // 3. Cambio a RPC: los bytes que llegan pegados al eco van al canal RPC.
  {
    const greeting = Uint8Array.from([0x0a, 0x0b, 0x0c]);
    const port = new FakeFlipperPort({ bannerOnOpen: true, rpcGreeting: greeting });
    const link = await SerialLink.open(port);
    let cliAfterRpc = '';
    link.onCliText((t) => (cliAfterRpc += t));
    const transport = await link.startRpc();
    assert.equal(link.mode, 'rpc');
    cliAfterRpc = '';

    const received: number[] = [];
    transport.onData((b) => received.push(...b));
    assert.deepEqual(received, [0x0a, 0x0b, 0x0c], 'entrega lo que llegó antes de suscribirse');

    port.sendBytes(Uint8Array.from([0x3e, 0x3a, 0x20, 0x01])); // bytes que parecen texto
    await sleep(10);
    assert.deepEqual(received.slice(3), [0x3e, 0x3a, 0x20, 0x01], 'en RPC nada va a la consola');
    assert.equal(cliAfterRpc, '');

    await transport.write(Uint8Array.from([1, 2, 3]));
    assert.deepEqual(Array.from(port.rpcReceived[0]), [1, 2, 3]);

    // Volver a la consola: StopSession y luego cerrar el canal.
    let channelClosed = false;
    transport.onClose(() => (channelClosed = true));
    await transport.write(STOP);
    await transport.close();
    assert.equal(channelClosed, true);
    assert.equal(link.mode, 'cli');
    await assert.rejects(transport.write(Uint8Array.from([9])), /cerrada/);

    let out = '';
    link.onCliText((t) => (out += t));
    await link.sendCli('ps\r');
    await sleep(40);
    assert.ok(out.includes('resultado de ps'), out);

    // Y otra vez a RPC.
    await link.startRpc();
    assert.equal(link.mode, 'rpc');
    await link.close();
    console.log('✔ RPC: cambio de modo, bytes pegados al eco, regreso a la consola y de nuevo a RPC');
  }

  // 4. Flipper que quedó en RPC de una sesión anterior: se recupera con StopSession.
  {
    const port = new FakeFlipperPort({ startInRpc: true });
    const link = await SerialLink.open(port, { promptTimeoutMs: 100, recoverFrame: () => STOP });
    assert.equal(link.mode, 'cli');
    await link.close();
    console.log('✔ recuperación de una sesión RPC que quedó abierta');
  }

  // 5. Flipper mudo: error claro.
  {
    const port = new FakeFlipperPort({ startInRpc: true });
    await assert.rejects(SerialLink.open(port, { promptTimeoutMs: 50 }), /no respondió/);
    assert.equal(port.closed, true);
    console.log('✔ error claro si el Flipper no responde');
  }

  // 6. Cable desconectado en modo RPC: avisa al canal y al enlace.
  {
    const port = new FakeFlipperPort({ bannerOnOpen: true });
    const link = await SerialLink.open(port);
    const transport = await link.startRpc();
    let linkReason: string | undefined;
    let channelReason: string | undefined;
    link.onClose((r) => (linkReason = r));
    transport.onClose((r) => (channelReason = r));
    port.unplug();
    await sleep(20);
    assert.equal(link.mode, 'closed');
    assert.match(linkReason ?? '', /Se perdió la conexión USB/);
    assert.match(channelReason ?? '', /Se perdió la conexión USB/);
    assert.equal(port.closed, true, 'libera el puerto para poder reconectar');
    console.log('✔ desconexión del cable');
  }

  // 7. El eco del comando llega partido en varios trozos.
  {
    const port = new FakeFlipperPort({ bannerOnOpen: true });
    const link = await SerialLink.open(port);
    const p = link.startRpc();
    await p;
    assert.equal(link.mode, 'rpc');
    await link.close();
    console.log('✔ eco partido letra por letra');
  }

  // 8. El Flipper deja de leer (escritura trabada): cerrar no se queda colgado.
  {
    const port = new FakeFlipperPort({ bannerOnOpen: true, stuckInRpc: true });
    const link = await SerialLink.open(port);
    const transport = await link.startRpc();
    void transport.write(Uint8Array.from([1, 2, 3])).catch(() => undefined); // nunca termina
    const started = Date.now();
    await link.close();
    const ms = Date.now() - started;
    assert.equal(link.mode, 'closed');
    assert.equal(port.closed, true);
    assert.ok(ms < 5000, `cerró en ${ms} ms`);
    console.log(`✔ escritura trabada: la conexión se cierra igual (${ms} ms)`);
  }

  console.log('\nTodas las pruebas del enlace USB pasaron.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
