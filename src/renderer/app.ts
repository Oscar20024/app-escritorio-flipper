import { connect, disconnect, watchUsb } from './connection';
import { button, chooseOne, h, mount } from './dom';
import { getState, subscribe } from './store';
import { ConsoleTab } from './tabs/console';
import { ControlTab } from './tabs/control';
import { FilesTab } from './tabs/files';
import { renderHome } from './tabs/home';
import { InternetTab } from './tabs/internet';

type TabKey = 'home' | 'files' | 'control' | 'console' | 'internet';

const files = new FilesTab();
const control = new ControlTab();
const consoleTab = new ConsoleTab();
const internet = new InternetTab();
const homeEl = h('div', { class: 'tab home' });

const TABS: Array<{ key: TabKey; label: string; icon: string; el: HTMLElement }> = [
  { key: 'home', label: 'Inicio', icon: '📡', el: homeEl },
  { key: 'files', label: 'Archivos', icon: '🗂', el: files.el },
  { key: 'control', label: 'Control', icon: '🎮', el: control.el },
  { key: 'console', label: 'Consola', icon: '⌨', el: consoleTab.el },
  { key: 'internet', label: 'Internet', icon: '🌐', el: internet.el },
];

let active: TabKey = 'home';

const statusDot = h('span', { class: 'dot' });
const statusText = h('span', { class: 'status-text' });
const headerActions = h('div', { class: 'row' });
const nav = h('nav', { class: 'tabs' });
const main = h('main', { class: 'content' }, TABS.map((t) => t.el));

function renderNav() {
  mount(
    nav,
    TABS.map((t) =>
      h(
        'button',
        {
          class: `tab-btn${t.key === active ? ' active' : ''}`,
          type: 'button',
          onclick: () => selectTab(t.key),
        },
        h('span', { class: 'tab-icon' }, t.icon),
        t.label,
      ),
    ),
  );
}

function selectTab(key: TabKey) {
  active = key;
  TABS.forEach((t) => t.el.classList.toggle('hidden', t.key !== key));
  control.setActive(key === 'control');
  renderNav();
}

function renderHeader() {
  const s = getState();
  statusDot.className = `dot ${s.status === 'connected' ? (s.mode === 'cli' ? 'dot-warn' : 'dot-ok') : s.status === 'connecting' ? 'dot-busy' : ''}`;
  statusText.textContent =
    s.busy ??
    (s.status === 'connected'
      ? `${s.deviceName ?? 'Flipper'} · USB · ${s.mode === 'cli' ? 'consola' : 'modo normal'}`
      : s.status === 'connecting'
        ? 'Conectando…'
        : 'Desconectado');
  mount(
    headerActions,
    s.status === 'connected'
      ? button('Desconectar', () => disconnect(), 'secondary', { small: true })
      : button('Conectar', () => connect(), 'primary', { small: true, disabled: s.status === 'connecting' }),
  );
}

function render() {
  renderHeader();
  renderHome(homeEl);
  files.update();
  control.update();
  consoleTab.update();
  internet.update();
}

// Cuando hay varios puertos serie y ninguno parece un Flipper, el proceso principal pregunta.
window.pc.onSerialChoice(async (ports) => {
  const choice = await chooseOne(
    'Elige el puerto del Flipper',
    'No reconocí el Flipper automáticamente. Elige su puerto COM:',
    ports.map((p) => ({ label: p.displayName || p.portName, detail: p.portName, value: p.portId })),
  );
  window.pc.chooseSerial(choice ?? '');
});

document.body.append(
  h(
    'header',
    { class: 'topbar' },
    h('div', { class: 'brand' }, h('span', { class: 'logo' }, '◆'), 'Flipper Puente ', h('span', { class: 'brand-pc' }, 'PC')),
    h('div', { class: 'row status' }, statusDot, statusText),
    headerActions,
  ),
  h('div', { class: 'layout' }, nav, main),
);

subscribe(render);
selectTab('home');
render();
watchUsb();
