# Problemas encontrados y requisitos

Esta guía junta todo lo que falló al poner en marcha **Flipper Puente PC** con un Flipper real, por qué pasó y cómo se resolvió. También explica qué hace falta para que la app del **celular** (`flipper-puente/app-movil`) funcione sin los mismos problemas.

Configuración con la que todo funciona hoy:

| Pieza | Versión |
|---|---|
| Firmware del Flipper | **Momentum mntm-012** (API **87.1**) |
| App del Flipper (`internet_bridge.fap`) | compilada con el SDK de Momentum mntm-012 (API **87.1**) |
| Conexión PC | cable USB‑C de datos, puerto COM del Flipper |

---

## 1. La regla más importante: firmware y `.fap` deben coincidir

La app del Flipper (`internet_bridge.fap`) se compila para **un firmware concreto**. Si el Flipper tiene otro firmware, la app abre con un aviso que pide "Continuar", el Flipper no entiende los mensajes de la PC o del celular (`ERROR_APP_CMD_ERROR`) y hasta puede reiniciarse.

**Cómo comprobarlo:**

1. Al compilar con `ufbt`, la última línea dice `APPCHK ... Target: 7, API: X.Y`. Esa es la API de la app.
2. En la app de la PC, pestaña **Inicio**, mira **Origen** y **API**. Esa es la API del firmware.
3. Tienen que coincidir. Como mínimo, el primer número (la versión mayor) debe ser igual y el segundo de la app no puede ser mayor que el del firmware.

**Comando para compilar según el firmware del Flipper** (en `flipper-puente/app-flipper/internet_bridge`):

| Firmware (Inicio → Origen) | Comando antes de compilar |
|---|---|
| Momentum (el actual) | `ufbt update --index-url=https://up.momentum-fw.dev/firmware/directory.json` |
| Oficial | `ufbt update --channel=release` |
| Unleashed | `ufbt update --index-url=https://up.unleashedflip.com/directory.json` |
| Xtreme | No publica SDK y ya no se mantiene: cambiar a Momentum (es su continuación) |

Después de `ufbt update`, compilar con `ufbt`. El archivo queda en `dist/internet_bridge.fap`.

**Cada vez que actualices el firmware del Flipper, vuelve a compilar la `.fap`.** La app de la PC detecta que cambió y la instala sola al conectar.

> `ufbt` queda instalado en `C:\Users\oscos\AppData\Local\Python\pythoncore-3.14-64\Scripts\ufbt.exe`, que no está en el PATH. Úsalo con la ruta completa:
> ```powershell
> $ufbt = "C:\Users\oscos\AppData\Local\Python\pythoncore-3.14-64\Scripts\ufbt.exe"
> & $ufbt update --index-url=https://up.momentum-fw.dev/firmware/directory.json
> & $ufbt
> ```

---

## 2. Requisitos para la app de la PC

- Windows 10/11 y Node.js 22 o más nuevo.
- Cable USB‑C **de datos** (algunos cables solo cargan).
- **Solo un programa puede usar el puerto del Flipper a la vez.** Antes de abrir la app, cierra qFlipper, lab.flipper.net, el actualizador web de Momentum y cualquier `ufbt launch` o `ufbt cli`. Y al revés: para actualizar el firmware o usar esos programas, cierra primero la app.
- La `.fap` compilada para el firmware del Flipper (sección 1). Se elige **una vez** con **Internet → Instalar/actualizar .fap desde la PC**; la app recuerda la ruta y la actualiza sola.
- `npm start` se ejecuta en la carpeta `app-escritorio-flipper`, no en la carpeta de la app del Flipper.

## 3. Requisitos para la app del celular (`app-movil`)

La app del celular usa **la misma app del Flipper** (`/ext/apps/Tools/internet_bridge.fap`) y el mismo protocolo. Para que no tenga los problemas de esta guía:

1. **La `.fap` debe ser la compilada para el firmware actual** (sección 1). Si ya la instaló la app de la PC, sirve tal cual para el celular. Si actualizas el firmware, recompílala y vuelve a instalarla desde la PC (o con el botón *Instalar/actualizar .fap* del celular).
2. **Una sola conexión con el puente a la vez.** El puente abierto desde la PC queda unido a la conexión USB; el celular no puede usarlo. Antes de usar el celular: en la PC presiona **Cerrar** en Internet (o desconecta la app de la PC) y luego abre el puente desde el celular.
3. **Bluetooth:** en el Flipper, *Settings → Bluetooth → ON*. Cierra la app oficial de Flipper en el celular (solo una app puede conectarse por Bluetooth).
4. **Después de cambiar de firmware**, si el celular no conecta o no pide el PIN, olvida el Flipper en los ajustes de Bluetooth de Android y vuelve a emparejarlo.
5. **Si el Flipper muestra un aviso con "Continuar"** al abrir el puente, la `.fap` no coincide con el firmware: no continúes, recompílala (sección 1).
6. La app del celular todavía **no** tiene las mejoras de la PC (comprobar si la `.fap` está instalada, esperar el aviso "Continuar", no abrir el puente dos veces, reconexión automática). Con firmware y `.fap` coincidiendo no hacen falta, pero conviene pasarlas.

---

## 4. Problemas que tuvimos

| # | Síntoma | Causa | Solución |
|---|---|---|---|
| 1 | Actividad solo mostraba "Abriendo Puente Internet…" y nada pasaba | La `.fap` nunca se había compilado: la carpeta `internet_bridge` solo tenía el código fuente | Compilar con `ufbt` e instalarla. La app ahora revisa si la `.fap` está en el Flipper y lo dice en Actividad |
| 2 | `ufbt : El término 'ufbt' no se reconoce…` | `pip` instaló `ufbt` en una carpeta que no está en el PATH | Usar la ruta completa de `ufbt.exe` (ver sección 1) |
| 3 | "El Flipper no respondió a tiempo" al abrir el puente | El Flipper mostraba un aviso ("Continuar") y esperaba al usuario; mientras tanto no responde a la PC | Era por firmware distinto (problema 5). La app ahora espera hasta 45 s y avisa "presiona Continuar en el Flipper" |
| 4 | `ERROR_APP_SYSTEM_LOCKED` ("Hay otra app abierta") | Se presionó **Abrir puente** con el puente ya abierto | El botón se desactiva con el puente abierto; si hay otra app abierta, la app intenta cerrarla y reintenta |
| 5 | `ERROR_APP_CMD_ERROR` al elegir *Mi IP pública* o *Clima* | La `.fap` se compiló para el firmware **oficial 1.5.1 (API 88.2)** pero el Flipper tenía **Xtreme XFW‑0053 (API 54.0)**: los mensajes se numeran distinto y el Flipper rechazaba las respuestas | Cambiar el firmware a **Momentum mntm‑012** y recompilar la `.fap` con su SDK (API 87.1) |
| 6 | El Flipper se cerraba y se desconectaba (se reiniciaba) | Un arreglo provisional intentó leer los datos a pesar del firmware distinto y el Flipper fallaba | Se quitó. Nunca usar una `.fap` compilada para otro firmware |
| 7 | La app "se clavaba" o se paralizaba | Las peticiones podían esperar para siempre si el Flipper o el USB dejaban de responder; la app del Flipper se quedaba en "Pidiendo…" | Todas las peticiones tienen tiempo límite; si una falla, un ping comprueba el Flipper y, si no responde, la app reconecta sola; cerrar la conexión nunca se cuelga (máx. ~5 s); la app del Flipper muestra "Sin respuesta" a los 20 s |
| 8 | Se perdió un arreglo de `InternetBridge.ts` | Una operación de git devolvió el archivo a la versión anterior | Hacer commit después de cada cambio que funcione |
| 9 | `npm start` → `ENOENT ... package.json` | Se ejecutó en la carpeta de la app del Flipper | Ejecutarlo en `app-escritorio-flipper` |
| 10 | El actualizador web de Momentum se quedaba en "Connecting" | No se eligió el Flipper en la ventana de puertos (el log decía "User canceled port selection"); también falla si otro programa ocupa el puerto | Cerrar la app de la PC, elegir **L1tv3rz (COM3)** y presionar **Conectar** |
| 11 | Xtreme sin SDK para `ufbt` | Xtreme dejó de desarrollarse | Pasar a Momentum, que sí publica su índice para `ufbt` |

---

## 5. Lista rápida antes de usar el puente

- [ ] Origen y API en **Inicio** coinciden con la API de la última compilación de la `.fap`.
- [ ] Ningún otro programa usa el Flipper (qFlipper, web updater, la app del celular con el puente abierto).
- [ ] La `.fap` está elegida en **Internet** (se ve su ruta bajo el interruptor **Automático**).
- [ ] Al abrir el puente **no** aparece el aviso "Continuar" en el Flipper. Si aparece, recompila la `.fap`.
