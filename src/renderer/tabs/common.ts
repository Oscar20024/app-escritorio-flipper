import { backToRpc, connect } from '../connection';
import { button, card, h, muted } from '../dom';
import type { AppState } from '../store';

/** Aviso para las pestañas que necesitan el modo RPC. */
export function notAvailable(s: AppState): HTMLElement {
  if (s.status !== 'connected') {
    return card(
      h('h3', null, 'Flipper desconectado'),
      muted('Conecta el Flipper por USB para usar esta pestaña.'),
      button('Conectar', () => connect(), 'primary', { disabled: s.status === 'connecting' }),
    );
  }
  if (s.mode === 'cli') {
    return card(
      h('h3', null, 'La consola está usando la conexión'),
      muted('Mientras la consola de texto está abierta, el Flipper no atiende archivos, control ni internet.'),
      button('Volver al modo normal', () => backToRpc()),
    );
  }
  return card(muted(s.busy ?? 'Preparando…'));
}
