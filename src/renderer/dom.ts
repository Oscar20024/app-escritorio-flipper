/** Utilidades mínimas de interfaz (sin frameworks). */

export type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = String(value);
      else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      else if (key in el) (el as unknown as Record<string, unknown>)[key] = value;
      else el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  append(el, children);
  return el;
}

export function append(el: Node & ParentNode, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : String(c));
  }
}

export function mount(el: HTMLElement, ...children: Child[]) {
  el.replaceChildren();
  append(el, children);
}

export type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'ghost-danger';

export function button(label: string, onClick: () => unknown, variant: Variant = 'primary', extra: Props = {}): HTMLButtonElement {
  const b = h('button', { class: `btn btn-${variant}${extra.small ? ' btn-small' : ''}`, type: 'button', ...extra, small: undefined }, label);
  b.addEventListener('click', () => {
    void onClick();
  });
  return b;
}

export function card(...children: Child[]) {
  return h('section', { class: 'card' }, ...children);
}

export function muted(text: Child) {
  return h('p', { class: 'muted' }, text);
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------- Avisos ----------------

export function toast(message: string, kind: 'info' | 'ok' | 'error' = 'info', ms = 4000) {
  let box = document.getElementById('toasts');
  if (!box) {
    box = h('div', { id: 'toasts' });
    document.body.append(box);
  }
  const t = h('div', { class: `toast toast-${kind}` }, message);
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------------- Diálogos ----------------

function openModal(build: (close: () => void) => HTMLElement, onDismiss: () => void): () => void {
  const backdrop = h('div', { class: 'modal-backdrop' });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      onDismiss();
    }
  };
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) {
      close();
      onDismiss();
    }
  });
  document.addEventListener('keydown', onKey, true);
  backdrop.append(build(close));
  document.body.append(backdrop);
  return close;
}

export function promptText(title: string, initial = '', okLabel = 'Aceptar'): Promise<string | null> {
  return new Promise((resolve) => {
    openModal(
      (close) => {
        const input = h('input', { class: 'input', value: initial, spellcheck: false });
        const submit = () => {
          const v = input.value.trim();
          if (!v) return;
          close();
          resolve(v);
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') submit();
        });
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
        return h(
          'div',
          { class: 'modal' },
          h('h3', null, title),
          input,
          h(
            'div',
            { class: 'row end' },
            button('Cancelar', () => {
              close();
              resolve(null);
            }, 'secondary'),
            button(okLabel, submit),
          ),
        );
      },
      () => resolve(null),
    );
  });
}

export function confirmBox(title: string, message: string, okLabel = 'Aceptar', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    openModal(
      (close) =>
        h(
          'div',
          { class: 'modal' },
          h('h3', null, title),
          h('p', null, message),
          h(
            'div',
            { class: 'row end' },
            button('Cancelar', () => {
              close();
              resolve(false);
            }, 'secondary'),
            button(okLabel, () => {
              close();
              resolve(true);
            }, danger ? 'danger' : 'primary'),
          ),
        ),
      () => resolve(false),
    );
  });
}

export function chooseOne<T>(title: string, message: string, options: Array<{ label: string; detail?: string; value: T }>): Promise<T | null> {
  return new Promise((resolve) => {
    openModal(
      (close) =>
        h(
          'div',
          { class: 'modal' },
          h('h3', null, title),
          muted(message),
          h(
            'div',
            { class: 'choice-list' },
            options.map((o) =>
              h(
                'button',
                {
                  class: 'choice',
                  type: 'button',
                  onclick: () => {
                    close();
                    resolve(o.value);
                  },
                },
                h('strong', null, o.label),
                o.detail ? h('span', { class: 'muted' }, o.detail) : null,
              ),
            ),
          ),
          h('div', { class: 'row end' }, button('Cancelar', () => {
            close();
            resolve(null);
          }, 'secondary')),
        ),
      () => resolve(null),
    );
  });
}

/** Editor de texto a pantalla completa. Devuelve el texto nuevo o null si se cancela. */
export function editText(title: string, text: string): Promise<string | null> {
  return new Promise((resolve) => {
    openModal(
      (close) => {
        const area = h('textarea', { class: 'input editor', value: text, spellcheck: false });
        setTimeout(() => area.focus(), 0);
        area.addEventListener('keydown', (e) => {
          if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            close();
            resolve(area.value);
          }
        });
        return h(
          'div',
          { class: 'modal modal-wide' },
          h('h3', { class: 'mono' }, title),
          area,
          h(
            'div',
            { class: 'row end' },
            muted('Ctrl+S para guardar'),
            button('Cancelar', () => {
              close();
              resolve(null);
            }, 'secondary'),
            button('Guardar en el Flipper', () => {
              close();
              resolve(area.value);
            }),
          ),
        );
      },
      () => resolve(null),
    );
  });
}
