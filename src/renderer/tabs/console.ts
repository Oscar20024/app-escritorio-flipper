import { backToRpc, connect, openConsole } from '../connection';
import { button, card, h, mount, muted } from '../dom';
import type { SerialLink } from '../serial/SerialLink';
import { getState } from '../store';

const MAX_OUTPUT = 200_000;

/** Atajos de la consola del firmware oficial. "help" muestra todos los comandos de tu firmware. */
const QUICK: Array<[string, string]> = [
  ['Ayuda', 'help'],
  ['Info del equipo', 'info'],
  ['Batería', 'power info'],
  ['Memoria', 'free'],
  ['Procesos', 'ps'],
  ['Tiempo encendido', 'uptime'],
  ['Fecha', 'date'],
  ['Tarjeta SD', 'storage info /ext'],
  ['Listar /ext', 'storage list /ext'],
  ['Apps', 'loader list'],
  ['LED verde', 'led g 255'],
  ['LED apagado', 'led g 0'],
  ['Vibrar', 'vibro 1'],
  ['Parar vibración', 'vibro 0'],
];

export class ConsoleTab {
  readonly el = h('div', { class: 'tab console' });
  private link: SerialLink | null = null;
  private unsubscribe: (() => void) | null = null;
  private output = h('pre', { class: 'terminal' });
  private input = h('input', { class: 'input mono', placeholder: 'Escribe un comando y presiona Enter (ej.: help)', spellcheck: false });
  private history: string[] = [];
  private historyIndex = -1;
  private live: HTMLElement;
  private lastMode: string | null = null;

  constructor() {
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.live = h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'row between' },
        h('h3', null, 'Consola del Flipper'),
        h(
          'div',
          { class: 'row' },
          button('Ctrl+C', () => this.send('\x03'), 'secondary', { small: true, title: 'Detiene el comando en curso' }),
          button('Limpiar', () => (this.output.textContent = ''), 'secondary', { small: true }),
          button('Volver al modo normal', () => backToRpc(), 'primary', { small: true }),
        ),
      ),
      this.output,
      h('div', { class: 'row' }, h('span', { class: 'mono prompt' }, '>:'), this.input, button('Enviar', () => this.submit(), 'primary')),
      h('div', { class: 'toolbar' }, QUICK.map(([label, cmd]) => button(label, () => this.run(cmd), 'ghost', { small: true, title: cmd }))),
      muted('Los comandos dependen del firmware. Algunos (subghz rx, nfc, top…) siguen corriendo hasta que presionas Ctrl+C.'),
    );
  }

  update() {
    const s = getState();
    const modeKey = `${s.status}:${s.mode}:${s.busy ?? ''}`;
    if (s.link !== this.link) {
      this.unsubscribe?.();
      this.unsubscribe = null;
      this.link = s.link;
      if (this.link) {
        this.unsubscribe = this.link.onCliText((text) => this.append(text));
      }
    }
    if (modeKey === this.lastMode) return;
    this.lastMode = modeKey;

    if (s.status !== 'connected' || !this.link) {
      mount(
        this.el,
        card(
          h('h3', null, 'Consola del Flipper'),
          muted('Conecta el Flipper por USB para usar su consola de comandos.'),
          button('Conectar', () => connect(), 'primary', { disabled: s.status === 'connecting' }),
        ),
      );
      return;
    }
    if (s.mode !== 'cli') {
      mount(
        this.el,
        card(
          h('h3', null, 'Consola del Flipper'),
          h(
            'p',
            null,
            'La consola de texto da acceso a todos los comandos del Flipper (subghz, ir, nfc, rfid, gpio, led, storage, loader…). ',
            'Mientras está abierta se pausan Archivos, Control e Internet.',
          ),
          button(s.busy ?? 'Abrir consola', () => openConsole(), 'primary', { disabled: !!s.busy }),
        ),
      );
      return;
    }
    mount(this.el, card(this.live));
    this.append('\n— consola abierta —\n');
    setTimeout(() => this.input.focus(), 0);
    // Pedir un prompt nuevo para que se vea dónde escribir.
    void this.link.sendCli('\r').catch(() => undefined);
  }

  private append(text: string) {
    const next = (this.output.textContent ?? '') + text;
    this.output.textContent = next.length > MAX_OUTPUT ? next.slice(-MAX_OUTPUT) : next;
    this.output.scrollTop = this.output.scrollHeight;
  }

  private send(raw: string) {
    const link = this.link;
    if (!link || getState().mode !== 'cli') return;
    link.sendCli(raw).catch((e: Error) => this.append(`\n[error] ${e.message}\n`));
  }

  private run(cmd: string) {
    this.history = [cmd, ...this.history.filter((c) => c !== cmd)].slice(0, 50);
    this.historyIndex = -1;
    this.send(`${cmd}\r`);
  }

  private submit() {
    const cmd = this.input.value;
    this.input.value = '';
    if (!cmd.trim()) {
      this.send('\r');
      return;
    }
    this.run(cmd.trim());
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      this.submit();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.historyIndex < this.history.length - 1) this.historyIndex++;
      this.input.value = this.history[this.historyIndex] ?? '';
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (this.historyIndex > 0) this.historyIndex--;
      else this.historyIndex = -1;
      this.input.value = this.historyIndex >= 0 ? this.history[this.historyIndex] : '';
    } else if (e.key === 'c' && e.ctrlKey && this.input.selectionStart === this.input.selectionEnd) {
      e.preventDefault();
      this.send('\x03');
    }
  }
}
