# StockSys — Sistema Local de Mostrador y Stock

Aplicación web **100% local** (funciona sin internet en **Windows** y **Mac**) pensada para casas de empanadas artesanales, con soporte para futuras categorías (pizzas, bebidas, promos) e impresión térmica **POS80-CX (80mm ESC/POS)**.

## Requisitos
- **Node.js 22 o superior** (usa el módulo nativo `node:sqlite`, no requiere compilación C++ ni herramientas extra en Windows).

## Inicio rápido

### En Mac / Desarrollo
```bash
npm run install:all
npm run build
npm start
```
Abrí `http://localhost:3456`.

Para desarrollo con recarga en vivo:
```bash
npm run dev
```

### En Windows (PC del local)
Hacé doble click en `iniciar-windows.bat`. Instala dependencias si faltan, compila si es la primera vez, levanta el servidor local y abre `http://localhost:3456`.

## Usuarios iniciales (PIN)
- **Dueño:** `1234` (acceso total + mostrador)
- **Empleado:** `0000` (mostrador, horno, caja y stock según permisos)

Podés cambiar los PINs y permisos desde **Config → Usuarios y PINs**.

## Base de datos y Backups
Toda la información se guarda en un único archivo SQLite: `data/stocksys.db`.
Desde **Config → Descargar Backup (.db)** se descarga una copia consistente en 1 click.

## Impresora POS80-CX (80mm ESC/POS)
Desde la pestaña **Impresora** podés elegir:
- **Vista Previa:** muestra el rollo de 80mm en pantalla (ideal sin impresora conectada).
- **LAN (`IP:9100`):** envía comandos ESC/POS directo por red al puerto `9100`.
- **USB Windows:** envía comandos RAW directo a la cola de impresión de Windows (sin cartel de impresión).

## Pruebas automatizadas
```bash
npm test
```

## Instalador Windows (`.exe`) y Actualizaciones Automáticas (GitHub Releases)

StockSys incluye **Electron + `electron-builder` + `electron-updater`** y un flujo de **GitHub Actions** (`.github/workflows/release-windows.yml`) para compilar `StockSys-Setup-X.Y.Z.exe` automáticamente en Windows sin necesitar una PC con Windows.

- La base de datos se guarda fuera del programa en `%APPDATA%\StockSys\stocksys.db` (en Mac: `~/Library/Application Support/StockSys/stocksys.db`).
- Antes de aplicar cada actualización, StockSys genera automáticamente un backup en la subcarpeta `backups/`.

### Publicar una nueva versión desde Mac
1. Editá y probá los cambios localmente (`npm test && npm run build`).
2. Actualizá la versión en `package.json` y subí el tag a GitHub:
```bash
npm version patch   # o minor / major (crea commit + tag v1.0.1)
git push --follow-tags
```
3. GitHub Actions compila `StockSys-Setup-1.0.1.exe`, `latest.yml` y `.blockmap`, y los publica en **Releases**.
4. La PC del cliente descarga la actualización en segundo plano sin interrumpir ventas y la aplica al cerrar/abrir (o desde **Config → Reiniciar y actualizar ahora**).

> Para probar el modo escritorio en tu Mac:
> ```bash
> npm run electron:dev
> ```

