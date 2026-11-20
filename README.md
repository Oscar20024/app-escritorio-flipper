# Flipper Puente PC

App de escritorio (Windows) para el **Flipper Zero** conectado por **cable USB**. Es la versión para computadora de `app-movil/`.

| Pestaña | Qué hace |
|---|---|
| **Inicio** | Conecta el Flipper y muestra nombre, firmware, batería y espacio libre. |
| **Archivos** | Navega la tarjeta SD (`/ext`) y la memoria interna (`/int`). Sube archivos o **carpetas completas** desde la PC (también arrastrándolos desde el Explorador), descarga archivos o carpetas a la PC, edita textos, renombra, elimina y abre archivos con el programa de Windows. |
| **Control** | Pantalla del Flipper en vivo y control con botones o con el teclado (flechas, Enter = OK, Retroceso = Atrás, Shift = pulsación larga). Ping, info, batería, hora, alerta, reiniciar, abrir y cerrar apps. |
| **Consola** | La **consola de comandos completa** del Flipper (`help`, `subghz`, `ir`, `nfc`, `rfid`, `gpio`, `led`, `storage`, `loader`…), con historial y Ctrl+C. |
| **Internet** | Puente de internet: la app **Puente Internet** del Flipper pide páginas y la PC las descarga con su conexión. También manda mensajes a la pantalla del Flipper y permite probar una URL. |

> ⚠️ **Antes de usar el puente de internet, lee [PROBLEMAS-Y-REQUISITOS.md](PROBLEMAS-Y-REQUISITOS.md).** La app del Flipper (`internet_bridge.fap`) debe compilarse para el mismo firmware que tiene el Flipper (hoy: Momentum mntm‑012, API 87.1). Ahí también están los requisitos para la app del celular y todos los problemas que ya se resolvieron.

## Cómo funciona

- Por USB el Flipper expone un puerto serie (COM). La app lo abre con la **Web Serial API** de Electron, así que no hace falta instalar drivers ni compilar módulos nativos.
- El Flipper arranca en su consola de texto. Para Archivos, Control e Internet la app abre una sesión **RPC** (`start_rpc_session`, protobuf oficial). La pestaña Consola vuelve al modo texto. Las dos cosas no pueden pasar a la vez por el mismo cable: mientras la consola está abierta, las otras pestañas se pausan.
- El cliente RPC, las definiciones protobuf y la lógica del puente son los mismos de `app-movil/` (copiados en `src/shared/`).

```
app-escritorio/
├── src/main/main.ts          ← proceso principal: ventana, permisos USB, internet y archivos de la PC
├── src/main/preload.ts       ← API segura que ve la interfaz (window.pc)
├── src/renderer/serial/      ← enlace USB: consola ⇄ RPC
├── src/renderer/tabs/        ← pestañas
├── src/shared/               ← RPC, protobuf y puente (iguales a la app móvil)
├── tests/serial.selftest.ts  ← prueba del enlace USB con un Flipper simulado
└── build/icon.png            ← icono de la app
```

## Requisitos

- Windows 10 u 11 y **Node.js 22 o más nuevo** (tienes Node instalado; revisa la versión con `node -v`).
- Un cable USB‑C **de datos**.

## Usar en modo desarrollo

```bash
cd app-escritorio
npm install
npm start
```

## Crear el instalador (.exe)

```bash
npm run dist
```

En `release/` quedan dos archivos:

- `Flipper Puente PC Setup 1.0.0.exe`: instalador con acceso directo en el escritorio.
- `FlipperPuentePC-1.0.0-portable.exe`: versión portátil, no necesita instalarse.

Windows puede mostrar "Windows protegió su PC" porque el ejecutable no está firmado: usa **Más información → Ejecutar de todas formas**.

## Pruebas

```bash
npm run typecheck   # TypeScript
npm test            # enlace USB (consola, cambio a RPC, reconexión) contra un Flipper simulado
```

## Uso

1. Conecta el Flipper por USB y desbloquéalo. **Cierra qFlipper** y lab.flipper.net, porque solo un programa puede usar el puerto a la vez.
2. Abre la app y presiona **Conectar**. Si hay varios puertos COM y no reconoce el Flipper, te pide elegir uno.
3. **Internet:** compila `internet_bridge.fap` para el firmware de tu Flipper (ver [PROBLEMAS-Y-REQUISITOS.md](PROBLEMAS-Y-REQUISITOS.md)) y elígela una vez con *Instalar/actualizar .fap desde la PC*. Con el interruptor **Automático** activado, al conectar el Flipper la app instala o actualiza la `.fap` sola y abre el puente.

La app se conecta sola al abrirla y cada vez que enchufas el Flipper. Si el Flipper deja de responder, reconecta sola.

## Límites conocidos

- Solo USB. Bluetooth desde la PC no está incluido; se podría agregar como otro `Transport`.
- Eliminar en el Flipper es permanente.
- Probado con un Flipper real con firmware Momentum mntm‑012 (puente de internet funcionando).
