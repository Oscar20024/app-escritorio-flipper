import type { FlipperApi, InputKey } from '../../shared/rpc/FlipperApi';
import { button, card, formatSize, h, mount, muted } from '../dom';
import { getState } from '../store';
import { notAvailable } from './common';

const WIDTH = 128;
const HEIGHT = 64;
/** Nombres de apps integradas que reconoce el loader del firmware oficial. */
const APP_PRESETS = ['Sub-GHz', 'NFC', '125 kHz RFID', 'Infrared', 'iButton', 'GPIO', 'U2F', 'Bad USB'];

const KEYMAP: Record<string, InputKey> = {
  ArrowUp: 'UP',
  ArrowDown: 'DOWN',
  ArrowLeft: 'LEFT',
  ArrowRight: 'RIGHT',
  Enter: 'OK',
  ' ': 'OK',
  Backspace: 'BACK',
  Escape: 'BACK',
};

/** Dibuja un frame u8g2 (1024 bytes, 8 píxeles verticales por byte) en el canvas. */
export function drawFrame(ctx: CanvasRenderingContext2D, data: Uint8Array) {
  const img = ctx.createImageData(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const on = (data[(y >> 3) * WIDTH + x] >> (y & 7)) & 1;
      const i = (y * WIDTH + x) * 4;
      img.data[i] = on ? 0 : 0xff;
      img.data[i + 1] = on ? 0 : 0x82;
      img.data[i + 2] = 0;
      img.data[i + 3] = 0xff;
    }
  }
  ctx.putImageData(img, 0, 0);
}

export class ControlTab {
  readonly el = h('div', { class: 'tab control' });
  active = false;
  private api: FlipperApi | null = null;
  private unsubscribe: (() => void) | null = null;
  private streaming = false;
  private canvas = h('canvas', { class: 'screen', width: WIDTH, height: HEIGHT });
  private ctx = this.canvas.getContext('2d')!;
  private streamBtn = button('Ver pantalla', () => this.toggleStream(), 'primary');
  private longPress = h('input', { type: 'checkbox' });
  private output = h('pre', { class: 'output' }, 'Aquí aparecen los resultados.');
  private appName = h('input', { class: 'input', placeholder: 'Nombre o ruta (/ext/apps/…/app.fap)' });
  private body: HTMLElement;

  constructor() {
    this.ctx.fillStyle = '#FF8200';
    this.ctx.fillRect(0, 0, WIDTH, HEIGHT);

    const pad = (label: string, key: InputKey) =>
      button(label, () => this.press(key), 'secondary', { class: 'btn btn-secondary pad-btn', title: `Tecla: ${label}` });

    this.body = h(
      'div',
      { class: 'grid-2' },
      card(
        h('h3', null, 'Pantalla del Flipper'),
        h('div', { class: 'screen-wrap' }, this.canvas),
        h('div', { class: 'row' }, this.streamBtn, h('label', { class: 'check' }, this.longPress, ' Pulsación larga')),
        h(
          'div',
          { class: 'dpad' },
          h('div', null),
          pad('▲', 'UP'),
          h('div', null),
          pad('◀', 'LEFT'),
          pad('OK', 'OK'),
          pad('▶', 'RIGHT'),
          h('div', null),
          pad('▼', 'DOWN'),
          pad('↩', 'BACK'),
        ),
        muted('Con esta pestaña abierta también puedes usar el teclado: flechas, Enter = OK, Retroceso o Esc = Atrás. Shift + tecla = pulsación larga.'),
      ),
      h(
        'div',
        { class: 'stack' },
        card(
          h('h3', null, 'Sistema'),
          h(
            'div',
            { class: 'toolbar' },
            button('Ping', () => this.guard('Ping', async (api) => `${await api.ping()} ms`), 'secondary', { small: true }),
            button('Info', () => this.guard('Información', (api) => api.deviceInfo()), 'secondary', { small: true }),
            button('Batería', () => this.guard('Batería', (api) => api.powerInfo()), 'secondary', { small: true }),
            button('Espacio SD', () => this.guard('Tarjeta SD', async (api) => {
              const r = await api.storageInfo('/ext');
              return `Libre: ${formatSize(r.free)} de ${formatSize(r.total)}`;
            }), 'secondary', { small: true }),
            button('Sincronizar hora', () => this.guard('Hora', async (api) => {
              await api.syncDateTime();
              return `Hora puesta: ${new Date().toLocaleString()}`;
            }), 'secondary', { small: true }),
            button('Alerta (LED + vibración)', () => this.guard('Alerta', async (api) => {
              await api.playAlert();
              return 'Enviada';
            }), 'secondary', { small: true }),
            button('Reiniciar', () => this.guard('Reiniciar', async (api) => {
              await api.reboot('OS');
              return 'El Flipper se está reiniciando. Vuelve a conectar en unos segundos.';
            }), 'danger', { small: true }),
          ),
        ),
        card(
          h('h3', null, 'Apps'),
          h('div', { class: 'toolbar' }, APP_PRESETS.map((name) => button(name, () => this.startApp(name), 'secondary', { small: true }))),
          h('div', { class: 'row' }, this.appName, button('Abrir', () => this.startApp(this.appName.value.trim()), 'primary', { small: true })),
          button('Cerrar la app abierta', () => this.guard('Cerrar app', async (api) => {
            await api.appExit();
            return 'App cerrada';
          }), 'secondary', { small: true }),
          muted('Si el Flipper dice que hay otra app abierta, ciérrala primero.'),
        ),
        card(h('h3', null, 'Resultado'), this.output),
      ),
    );

    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  private viewKey = '';

  update() {
    const s = getState();
    const key = s.api ? 'api' : `na:${s.status}:${s.mode}:${s.busy ?? ''}`;
    if (s.api === this.api && key === this.viewKey) return;
    this.viewKey = key;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.streaming = false;
    this.streamBtn.textContent = 'Ver pantalla';
    this.api = s.api;
    if (!this.api) {
      mount(this.el, notAvailable(s));
      return;
    }
    this.unsubscribe = this.api.rpc.onUnsolicited((msg) => {
      if (msg.content === 'guiScreenFrame' && msg.guiScreenFrame?.data) drawFrame(this.ctx, msg.guiScreenFrame.data);
    });
    mount(this.el, this.body);
  }

  /** Al salir de la pestaña se detiene la transmisión para no cargar el USB. */
  setActive(active: boolean) {
    this.active = active;
    if (!active && this.streaming) void this.toggleStream();
  }

  private show(title: string, data: unknown) {
    this.output.textContent = `${title}\n${typeof data === 'string' ? data : JSON.stringify(data, null, 2)}`;
  }

  private async guard(title: string, fn: (api: FlipperApi) => Promise<unknown>) {
    const api = this.api;
    if (!api) return;
    try {
      this.show(title, await fn(api));
    } catch (e) {
      this.show(`${title}: error`, (e as Error).message);
    }
  }

  private async toggleStream() {
    const api = this.api;
    if (!api) return;
    try {
      if (this.streaming) {
        this.streaming = false;
        this.streamBtn.textContent = 'Ver pantalla';
        await api.stopScreenStream();
      } else {
        await api.startScreenStream();
        this.streaming = true;
        this.streamBtn.textContent = 'Dejar de ver pantalla';
      }
    } catch (e) {
      this.show('Pantalla: error', (e as Error).message);
    }
  }

  private press(key: InputKey, long = this.longPress.checked) {
    return this.guard(`Botón ${key}${long ? ' (largo)' : ''}`, async (api) => {
      await api.pressButton(key, long);
      return 'OK';
    });
  }

  private startApp(name: string) {
    if (!name) return;
    return this.guard(`Abrir ${name}`, async (api) => {
      await api.appStart(name, '');
      return 'Abierta';
    });
  }

  private onKey(e: KeyboardEvent) {
    if (!this.active || !this.api) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (document.querySelector('.modal-backdrop')) return;
    const key = KEYMAP[e.key];
    if (!key) return;
    e.preventDefault();
    void this.press(key, e.shiftKey || this.longPress.checked);
  }
}
