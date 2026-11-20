import { BRIDGE_FAP_PATH, InternetBridge, fetchForFlipper, normalizeUrl } from '../../shared/bridge/InternetBridge';
import { getAutoBridge, getFapPath, installFap, setAutoBridge } from '../connection';
import { button, card, h, mount, muted, toast } from '../dom';
import { getState } from '../store';
import { notAvailable } from './common';

export class InternetTab {
  readonly el = h('div', { class: 'tab internet' });
  private bridge: InternetBridge | null = null;
  private unsubscribe: (() => void) | null = null;
  private statusDot = h('span', { class: 'dot' });
  private statusText = h('span', null, 'Puente cerrado');
  private log = h('div', { class: 'log mono' });
  private message = h('input', { class: 'input', placeholder: 'Hola desde la PC' });
  private sendBtn: HTMLButtonElement;
  private testUrl = h('input', { class: 'input mono', placeholder: 'wttr.in/Bogota?format=3', value: 'wttr.in/Bogota?format=3' });
  private testOut = h('pre', { class: 'output' }, 'Aquí ves exactamente lo que recibiría el Flipper.');
  private autoCheck = h('input', { type: 'checkbox', checked: getAutoBridge() });
  private fapInfo = h('p', { class: 'muted' });
  private openBtn = button('Abrir puente en el Flipper', () => this.guard(async (b) => b.launch()));
  private body: HTMLElement;

  constructor() {
    this.autoCheck.addEventListener('change', () => {
      setAutoBridge(this.autoCheck.checked);
      toast(this.autoCheck.checked ? 'El puente se abrirá solo al conectar el Flipper.' : 'Puente automático desactivado.', 'info');
    });
    this.sendBtn = button('Enviar', () => this.sendMessage(), 'primary', { small: true });
    this.message.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.sendMessage();
    });
    this.testUrl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.testFetch();
    });

    this.body = h(
      'div',
      { class: 'grid-2' },
      h(
        'div',
        { class: 'stack' },
        card(
          h('h3', null, 'Puente de internet'),
          h(
            'p',
            null,
            'El Flipper no tiene Wi‑Fi: la app "Puente Internet" del Flipper le pide páginas a la PC por el cable USB, ',
            'la PC las descarga con su internet y le devuelve el texto.',
          ),
          h('div', { class: 'row' }, this.statusDot, this.statusText),
          h(
            'div',
            { class: 'toolbar' },
            this.openBtn,
            button('Cerrar', () => this.guard(async (b) => b.close()), 'secondary'),
            button('Instalar/actualizar .fap desde la PC', () => this.installFap(), 'secondary'),
          ),
          h('label', { class: 'check' }, this.autoCheck, ' Automático: al conectar el Flipper, instalar/actualizar la app y abrir el puente'),
          this.fapInfo,
        ),
        card(
          h('h3', null, 'Mensaje a la pantalla del Flipper'),
          h('div', { class: 'row' }, this.message, this.sendBtn),
          muted('Necesita el puente abierto en el Flipper.'),
        ),
        card(
          h('h3', null, 'Probar una URL'),
          muted('Descarga una página con el internet de la PC y la recorta como lo vería el Flipper (sin enviarla).'),
          h('div', { class: 'row' }, this.testUrl, button('Probar', () => this.testFetch(), 'secondary', { small: true })),
          this.testOut,
        ),
      ),
      card(h('div', { class: 'row between' }, h('h3', null, 'Actividad'), muted('lo más nuevo arriba')), this.log),
    );
  }

  private viewKey = '';

  update() {
    const s = getState();
    const key = s.bridge ? 'bridge' : `na:${s.status}:${s.mode}:${s.busy ?? ''}`;
    if (s.bridge === this.bridge && key === this.viewKey) return;
    this.viewKey = key;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.bridge = s.bridge;
    if (!this.bridge) {
      mount(this.el, notAvailable(s));
      return;
    }
    const bridge = this.bridge;
    this.renderFapInfo();
    this.unsubscribe = bridge.subscribe(() => this.renderBridge());
    mount(this.el, this.body);
    this.renderBridge();
  }

  private renderBridge() {
    const b = this.bridge;
    if (!b) return;
    this.statusDot.className = `dot ${b.appRunning ? 'dot-ok' : ''}`;
    this.statusText.textContent = b.appRunning ? 'Puente activo en el Flipper' : 'Puente cerrado';
    this.sendBtn.disabled = !b.appRunning;
    this.openBtn.disabled = b.appRunning || b.launching;
    this.openBtn.textContent = b.launching ? 'Abriendo…' : b.appRunning ? 'Puente abierto' : 'Abrir puente en el Flipper';
    mount(
      this.log,
      b.log.length
        ? b.log.map((e) =>
            h(
              'div',
              { class: `log-${e.direction}` },
              h('span', { class: 'muted' }, e.time, ' '),
              e.direction === 'in' ? '⬅ ' : e.direction === 'out' ? '➡ ' : '• ',
              e.text,
            ),
          )
        : muted('Sin actividad todavía.'),
    );
  }

  private renderFapInfo() {
    const path = getFapPath();
    this.fapInfo.textContent = path
      ? `App del Flipper: ${path} (se copia a ${BRIDGE_FAP_PATH} cuando cambia).`
      : `La app del Flipper se instala en ${BRIDGE_FAP_PATH}. Elígela una vez con el botón de arriba (app-flipper/internet_bridge/dist/internet_bridge.fap).`;
  }

  private async guard(fn: (b: InternetBridge) => Promise<void>) {
    const b = this.bridge;
    if (!b) return;
    try {
      await fn(b);
    } catch (e) {
      toast((e as Error).message, 'error', 7000);
    }
  }

  private sendMessage() {
    const text = this.message.value.trim();
    if (!text) return;
    return this.guard(async (b) => {
      await b.sendMessage(text);
      this.message.value = '';
    });
  }

  private async installFap() {
    const api = getState().api;
    if (!api) return;
    const [file] = await window.pc.openFiles([{ name: 'App de Flipper', extensions: ['fap'] }]);
    if (!file) return;
    try {
      await installFap(api, file);
      this.renderFapInfo();
      toast('App instalada en el Flipper. La próxima vez se actualizará sola si la recompilas.', 'ok', 6000);
    } catch (e) {
      toast((e as Error).message, 'error', 7000);
    }
  }

  private async testFetch() {
    const raw = this.testUrl.value.trim();
    if (!raw) return;
    const url = normalizeUrl(raw);
    this.testOut.textContent = `Descargando ${url}…`;
    const reply = await fetchForFlipper(url, (u) => window.pc.httpGet(u));
    this.testOut.textContent = reply;
  }
}
