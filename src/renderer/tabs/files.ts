import { Buffer } from 'buffer';

import { FlipperApi, FlipperFile, joinPath, parentPath } from '../../shared/rpc/FlipperApi';
import { RpcError } from '../../shared/rpc/RpcClient';
import { button, confirmBox, editText, formatSize, h, mount, muted, promptText, toast } from '../dom';
import { getState } from '../store';
import { notAvailable } from './common';

const MAX_EDIT_BYTES = 256 * 1024;
const TEXT_EXT = /\.(txt|sub|ir|nfc|rfid|ibtn|u2f|fmf|log|csv|json|js|ini|cfg|conf|md|key|dict|badusb|duck|pcap|xml|html|ps1|sh|bat)$/i;

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

function isExists(e: unknown): boolean {
  return e instanceof RpcError && e.statusName === 'ERROR_STORAGE_EXIST';
}

export class FilesTab {
  readonly el = h('div', { class: 'tab files' });
  private api: FlipperApi | null = null;
  private path = '/ext';
  private files: FlipperFile[] = [];
  private busy = false;
  private body = h('div', { class: 'tab-body' });
  private breadcrumb = h('div', { class: 'breadcrumb mono' });
  private list = h('div', { class: 'file-list' });
  private status = h('div', { class: 'status-line' });
  private progress = h('progress', { class: 'progress hidden', max: 1, value: 0 });
  private toolbar: HTMLButtonElement[] = [];

  constructor() {
    const roots = [
      button('Tarjeta SD', () => this.go('/ext'), 'secondary', { small: true }),
      button('Interno', () => this.go('/int'), 'secondary', { small: true }),
    ];
    this.toolbar = [
      ...roots,
      button('⬆ Subir nivel', () => this.go(parentPath(this.path)), 'secondary', { small: true }),
      button('Subir archivos', () => this.uploadPicked(), 'primary', { small: true }),
      button('Subir carpeta', () => this.uploadFolder(), 'primary', { small: true }),
      button('Nueva carpeta', () => this.mkdir(), 'secondary', { small: true }),
      button('Refrescar', () => this.refresh(), 'secondary', { small: true }),
    ];

    this.list.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.list.classList.add('dragging');
    });
    this.list.addEventListener('dragleave', () => this.list.classList.remove('dragging'));
    this.list.addEventListener('drop', (e) => {
      e.preventDefault();
      this.list.classList.remove('dragging');
      const files = Array.from(e.dataTransfer?.files ?? []);
      const paths = files.map((f) => window.pc.pathForFile(f)).filter(Boolean);
      if (paths.length) void this.uploadPaths(paths);
    });

    mount(
      this.body,
      h('div', { class: 'toolbar' }, this.toolbar),
      this.breadcrumb,
      h('div', { class: 'row' }, this.progress, this.status),
      this.list,
      muted('Arrastra archivos o carpetas desde el Explorador de Windows a la lista para copiarlos al Flipper. Doble clic en una carpeta para entrar.'),
    );
  }

  private viewKey = '';

  update() {
    const s = getState();
    const key = s.api ? 'api' : `na:${s.status}:${s.mode}:${s.busy ?? ''}`;
    if (s.api === this.api && key === this.viewKey) return;
    this.viewKey = key;
    this.api = s.api;
    if (!this.api) {
      mount(this.el, notAvailable(s));
      return;
    }
    mount(this.el, this.body);
    void this.refresh();
  }

  // ---------------- Navegación ----------------

  private go(path: string) {
    if (this.busy) return;
    this.path = path === '/' ? '/ext' : path;
    void this.refresh();
  }

  private async refresh() {
    const api = this.api;
    if (!api) return;
    this.renderBreadcrumb();
    mount(this.list, muted('Cargando…'));
    try {
      this.files = await api.list(this.path);
      this.renderList();
    } catch (e) {
      this.files = [];
      mount(this.list, h('p', { class: 'error' }, (e as Error).message));
    }
  }

  private renderBreadcrumb() {
    const parts = this.path.split('/').filter(Boolean);
    const crumbs = parts.map((part, i) => {
      const target = '/' + parts.slice(0, i + 1).join('/');
      return h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), this.go(target)) }, part);
    });
    mount(this.breadcrumb, crumbs.flatMap((c) => [h('span', { class: 'muted' }, ' / '), c]));
  }

  private renderList() {
    if (!this.files.length) {
      mount(this.list, h('div', { class: 'empty' }, 'Carpeta vacía. Arrastra archivos aquí para copiarlos.'));
      return;
    }
    mount(
      this.list,
      h(
        'table',
        { class: 'files-table' },
        h('thead', null, h('tr', null, h('th', null, 'Nombre'), h('th', { class: 'num' }, 'Tamaño'), h('th', null, ''))),
        h(
          'tbody',
          null,
          this.files.map((f) => {
            const row = h(
              'tr',
              { ondblclick: () => (f.isDir ? this.go(joinPath(this.path, f.name)) : this.openOnPc(f)) },
              h('td', { class: 'name' }, f.isDir ? '📁 ' : '📄 ', f.name),
              h('td', { class: 'num muted' }, f.isDir ? '' : formatSize(f.size)),
              h(
                'td',
                { class: 'actions' },
                f.isDir
                  ? [
                      button('Abrir', () => this.go(joinPath(this.path, f.name)), 'ghost', { small: true }),
                      button('Descargar', () => this.download(f), 'ghost', { small: true }),
                    ]
                  : [
                      button('Descargar', () => this.download(f), 'ghost', { small: true }),
                      button('Abrir en PC', () => this.openOnPc(f), 'ghost', { small: true }),
                      f.size <= MAX_EDIT_BYTES && (TEXT_EXT.test(f.name) || f.size < 4096)
                        ? button('Editar', () => this.edit(f), 'ghost', { small: true })
                        : null,
                    ],
                button('Renombrar', () => this.rename(f), 'ghost', { small: true }),
                button('Eliminar', () => this.remove(f), 'ghost-danger', { small: true }),
              ),
            );
            return row;
          }),
        ),
      ),
    );
  }

  // ---------------- Operaciones ----------------

  private async run(label: string, fn: (api: FlipperApi) => Promise<void>) {
    const api = this.api;
    if (!api || this.busy) return;
    this.busy = true;
    this.toolbar.forEach((b) => (b.disabled = true));
    this.setStatus(label);
    try {
      await fn(api);
    } catch (e) {
      toast((e as Error).message, 'error', 7000);
    } finally {
      this.busy = false;
      this.toolbar.forEach((b) => (b.disabled = false));
      this.setStatus('');
      this.setProgress(null);
      if (this.api === api) await this.refresh();
    }
  }

  private setStatus(text: string) {
    this.status.textContent = text;
  }

  private setProgress(fraction: number | null) {
    if (fraction == null) {
      this.progress.classList.add('hidden');
      return;
    }
    this.progress.classList.remove('hidden');
    this.progress.value = fraction;
  }

  private async uploadPicked() {
    const paths = await window.pc.openFiles();
    if (paths.length) await this.uploadPaths(paths);
  }

  private async uploadFolder() {
    const folder = await window.pc.openFolder('Elige la carpeta que quieres copiar al Flipper');
    if (folder) await this.uploadPaths([folder]);
  }

  /** Copia archivos y carpetas de la PC a la carpeta actual del Flipper. */
  private uploadPaths(paths: string[]) {
    const target = this.path;
    return this.run('Preparando…', async (api) => {
      const plan: Array<{ local: string; remote: string; isDir: boolean; size: number }> = [];
      for (const p of paths) {
        const st = await window.pc.stat(p);
        const remoteBase = joinPath(target, st.name);
        if (st.isDir) {
          plan.push({ local: p, remote: remoteBase, isDir: true, size: 0 });
          for (const e of await window.pc.walk(p)) {
            plan.push({ local: e.path, remote: `${remoteBase}/${e.rel}`, isDir: e.isDir, size: e.size });
          }
        } else {
          plan.push({ local: p, remote: remoteBase, isDir: false, size: st.size });
        }
      }
      const totalBytes = plan.reduce((n, x) => n + x.size, 0) || 1;
      const fileCount = plan.filter((x) => !x.isDir).length;
      let doneBytes = 0;
      let doneFiles = 0;
      for (const item of plan) {
        if (item.isDir) {
          await api.mkdir(item.remote).catch((e) => {
            if (!isExists(e)) throw e;
          });
          continue;
        }
        doneFiles++;
        this.setStatus(`Copiando ${doneFiles}/${fileCount}: ${baseName(item.local)} (${formatSize(item.size)})`);
        this.setProgress(doneBytes / totalBytes);
        const data = await window.pc.readFile(item.local);
        await api.write(item.remote, data);
        doneBytes += item.size;
      }
      this.setProgress(1);
      toast(`${fileCount} archivo(s) copiados al Flipper`, 'ok');
    });
  }

  private mkdir() {
    return this.run('Creando carpeta…', async (api) => {
      const name = await promptText('Nombre de la carpeta nueva');
      if (name) await api.mkdir(joinPath(this.path, name));
    });
  }

  private rename(f: FlipperFile) {
    return this.run('Renombrando…', async (api) => {
      const name = await promptText('Nuevo nombre', f.name, 'Renombrar');
      if (name && name !== f.name) await api.rename(joinPath(this.path, f.name), joinPath(this.path, name));
    });
  }

  private async remove(f: FlipperFile) {
    const ok = await confirmBox(
      'Eliminar',
      `¿Eliminar "${f.name}"${f.isDir ? ' y todo su contenido' : ''}? En el Flipper no hay papelera.`,
      'Eliminar',
      true,
    );
    if (!ok) return;
    await this.run('Eliminando…', async (api) => {
      await api.remove(joinPath(this.path, f.name), true);
    });
  }

  private edit(f: FlipperFile) {
    const full = joinPath(this.path, f.name);
    return this.run('Leyendo archivo…', async (api) => {
      const data = await api.read(full);
      this.setStatus('');
      const text = await editText(full, Buffer.from(data).toString('utf8'));
      if (text == null) return;
      this.setStatus('Guardando…');
      await api.write(full, new Uint8Array(Buffer.from(text, 'utf8')));
      toast('Guardado en el Flipper', 'ok');
    });
  }

  /** Copia un archivo o carpeta del Flipper a una carpeta de la PC. */
  private download(f: FlipperFile) {
    return this.run('Copiando a la PC…', async (api) => {
      const dest = await window.pc.openFolder('¿En qué carpeta de la PC lo guardo?');
      if (!dest) return;
      let count = 0;
      const copy = async (remote: string, localDir: string, entry: FlipperFile): Promise<void> => {
        const local = await window.pc.join(localDir, entry.name);
        if (entry.isDir) {
          await window.pc.mkdir(local);
          for (const child of await api.list(remote)) await copy(joinPath(remote, child.name), local, child);
          return;
        }
        count++;
        this.setStatus(`Descargando ${count}: ${entry.name} (${formatSize(entry.size)})`);
        await window.pc.writeFile(local, await api.read(remote));
      };
      await copy(joinPath(this.path, f.name), dest, f);
      const saved = await window.pc.join(dest, f.name);
      toast(`${count} archivo(s) guardados en ${saved}`, 'ok', 6000);
      void window.pc.showItem(saved);
    });
  }

  /** Descarga a una carpeta temporal y lo abre con el programa de Windows asociado. */
  private openOnPc(f: FlipperFile) {
    return this.run('Abriendo…', async (api) => {
      const temp = await window.pc.specialFolder('temp');
      const local = await window.pc.join(temp, f.name);
      await window.pc.writeFile(local, await api.read(joinPath(this.path, f.name)));
      await window.pc.openPath(local);
    });
  }
}
