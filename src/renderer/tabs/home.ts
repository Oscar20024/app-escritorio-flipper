import { connect, disconnect } from '../connection';
import { button, card, formatSize, h, mount, muted } from '../dom';
import { getState } from '../store';

const INFO_ROWS: Array<[string, string[]]> = [
  ['Nombre', ['hardware_name', 'hardware.name']],
  ['Modelo', ['hardware_model', 'hardware.model']],
  ['Firmware', ['firmware_version', 'firmware.version']],
  ['Rama', ['firmware_branch', 'firmware.branch.name']],
  ['Origen', ['firmware_origin_fork', 'firmware.origin.fork']],
  ['API', ['firmware_api_major', 'firmware.api.major']],
  ['Compilado', ['firmware_build_date', 'firmware.build.date']],
  ['Protocolo RPC', ['protobuf_version_major', 'protobuf.version.major']],
  ['Batería', ['charge_level', 'charge.level']],
  ['Voltaje', ['battery_voltage', 'battery.voltage']],
  ['Cargando', ['charge_state', 'charge.state']],
];

export function renderHome(root: HTMLElement) {
  const s = getState();

  if (s.status !== 'connected') {
    mount(
      root,
      card(
        h('h2', null, 'Conectar el Flipper Zero por USB'),
        h(
          'ol',
          { class: 'steps' },
          h('li', null, 'Conecta el Flipper a la PC con un cable USB-C de datos (algunos cables solo cargan).'),
          h('li', null, 'Desbloquea el Flipper y deja la pantalla principal.'),
          h('li', null, 'Cierra qFlipper o lab.flipper.net si están abiertos: solo un programa puede usar el puerto.'),
        ),
        button(s.status === 'connecting' ? 'Conectando…' : 'Conectar', () => connect(), 'primary', {
          disabled: s.status === 'connecting',
          class: 'btn btn-primary btn-big',
        }),
        s.busy ? muted(s.busy) : null,
        s.error ? h('p', { class: 'error' }, s.error) : null,
      ),
      card(
        h('h3', null, '¿Qué puedes hacer?'),
        h(
          'ul',
          { class: 'features' },
          h('li', null, h('strong', null, 'Archivos: '), 'pasar archivos y carpetas completas entre la PC y la tarjeta SD (también arrastrando), editar, renombrar y borrar.'),
          h('li', null, h('strong', null, 'Control: '), 'ver la pantalla del Flipper en vivo y manejarlo con el teclado.'),
          h('li', null, h('strong', null, 'Consola: '), 'la consola de comandos completa del Flipper (subghz, ir, nfc, gpio, led…).'),
          h('li', null, h('strong', null, 'Internet: '), 'el Flipper navega con el internet de la PC usando la app "Puente Internet".'),
        ),
      ),
    );
    return;
  }

  const info = s.info ?? {};
  const pick = (keys: string[]) => keys.map((k) => info[k]).find(Boolean);
  const rows = INFO_ROWS.map(([label, keys]) => {
    let value = pick(keys);
    if (value && label === 'Batería') value = `${value} %`;
    if (value && label === 'Voltaje') value = `${(Number(value) / 1000).toFixed(2)} V`;
    if (value && label === 'API') {
      const minor = pick(['firmware_api_minor', 'firmware.api.minor']);
      value = `${value}.${minor ?? '?'} (la app del Flipper se compiló para 88.2)`;
    }
    return value ? h('tr', null, h('td', { class: 'muted' }, label), h('td', null, value)) : null;
  });

  const storage = h('div', { class: 'storage' }, muted('Leyendo almacenamiento…'));
  if (s.api) {
    const api = s.api;
    Promise.all(
      ['/ext', '/int'].map((p) =>
        api
          .storageInfo(p)
          .then((r) => ({ p, ...r }))
          .catch(() => null),
      ),
    ).then((list) => {
      mount(
        storage,
        list.map((r) => {
          if (!r || !r.total) return null;
          const used = r.total - r.free;
          const pct = Math.round((used / r.total) * 100);
          return h(
            'div',
            { class: 'storage-row' },
            h('div', { class: 'row between' }, h('span', null, r.p === '/ext' ? 'Tarjeta SD' : 'Memoria interna'), h('span', { class: 'muted' }, `${formatSize(r.free)} libres de ${formatSize(r.total)}`)),
            h('div', { class: 'bar' }, h('div', { class: 'bar-fill', style: { width: `${pct}%` } })),
          );
        }),
      );
    });
  }

  mount(
    root,
    card(
      h('div', { class: 'row between' }, h('h2', null, `Conectado a ${s.deviceName ?? 'Flipper'}`), button('Desconectar', () => disconnect(), 'danger')),
      s.mode === 'cli' ? h('p', { class: 'warn' }, 'La consola está usando la conexión. Vuelve al modo normal desde la pestaña Consola.') : muted('Conexión USB activa (modo RPC).'),
      h('table', { class: 'info' }, h('tbody', null, rows)),
    ),
    s.mode === 'rpc' ? card(h('h3', null, 'Almacenamiento'), storage) : null,
    s.error ? h('p', { class: 'error' }, s.error) : null,
  );
}
