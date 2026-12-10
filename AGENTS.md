# Kuro — contexto para el agente

Léelo antes de tocar nada. El detalle y las cifras están en `PLAN.md`.

## Qué es
IDE ligero de escritorio para Windows, hecho con Rust + Tauri 2 sobre WebView2. Versión 0.6.0. Sin telemetría y sin descargas automáticas.

## Cómo trabajar con el usuario
- Responde en español.
- No descargues ni instales nada sin permiso. Di qué es, de dónde sale y cuánto pesa, y espera.
- Prioridad: el editor primero.
- No hay repositorio git: no existe historial para deshacer. Haz cambios pequeños y no borres archivos sin preguntar.

## Reglas del producto
- No modifiques la maqueta de la raíz: `index.html`, `app.js`, `styles.css`. La app vive en `kuro/`.
- La app no descarga extensiones, servidores ni actualizaciones.
- Si falta una herramienta, la app avisa y muestra el comando; instalarla lo decide el usuario.
- Estilos, fuentes e iconos van dentro de la app (sin CDN).
- Configuración y caché en una sola carpeta.
- El agente de IA tiene 3 modos de permisos locales: `Request Review` (confirmar ediciones y comandos), `Auto` (ediciones y comandos seguros automáticos; confirmar comandos destructivos) y `Turbo` (ejecución autónoma sin confirmación).
- Antes de ejecutar código o herramientas de un proyecto (servidores de lenguaje, depurador, git con configuración que ejecuta programas) se pide confiar en la carpeta. El botón seleccionado es «Cancel».
- IA en la nube apagada por defecto. La clave la escribe el usuario y se guarda en el Administrador de credenciales de Windows.

## Comandos (dentro de `kuro/`)
| Para | Comando |
|---|---|
| Ejecutar en desarrollo | `npm run app` |
| Compilar el ejecutable | `npm run dist` |
| Generar `kuro-portable/` | `npm run portable` |

No hay pruebas automáticas: se verifica compilando y probando en la app.

## Mapa del código
Interfaz (`kuro/src/`, JavaScript sin framework, CodeMirror 6, xterm.js, Tailwind, Vite):

| Archivo | Contiene |
|---|---|
| `main.js` | Arranque y enlace de botones |
| `commands.js` | Registro de comandos: menús, paleta y atajos salen de aquí |
| `ui.js` | Paneles, diálogos, paleta, tema |
| `documents.js` | Archivos abiertos, pestañas, guardado, puntos de interrupción |
| `editor-setup.js` | Configuración de CodeMirror |
| `explorer.js` | Árbol de carpetas, búsqueda, símbolos |
| `terminal.js` | Terminales |
| `git.js` | Panel de Git |
| `lsp.js` | Cliente de servidores de lenguaje |
| `debug.js` | Depurador |
| `agent.js`, `agent-protocol.js` | Panel del agente y protocolo con los modelos |

Backend (`kuro/src-tauri/src/`): `main.rs` (registro de órdenes Tauri), `files.rs`, `search.rs`, `terminal.rs` (PowerShell sobre ConPTY), `git.rs` (git instalado), `lsp.rs`, `dap.rs` (depurador), `agent.rs`.

## Estado
Fases 0 a 5 terminadas. De la fase 6 (cierre) solo falta decidir las opciones sin función.

### Pendiente de decisión (no lo implementes ni lo quites sin preguntar)
En gris en los menús (`unavailable(...)` en `commands.js`):

| Opción | Recomendación |
|---|---|
| Next Window, Previous Window | Implementar |
| Check for Updates, Extensions | Quitar (contradicen las reglas) |
| Select Icon Theme, Open Remote | Quitar |
| View License | Quitar, salvo que el usuario elija una licencia |

Tampoco existen renombrar símbolo ni formatear documento.

### Sin probar
- Agente: solo con un LM Studio simulado; falta un modelo real y la nube.
- Depurador con `lldb-dap`. Con `debugpy` y `codelldb` sí está probado.
- Servidores de lenguaje: solo `rust-analyzer` real (la vía `.cmd`, simulada).
- Copiar/pegar, arrastrar la ventana, añadir segunda carpeta, push/pull con credenciales.

## Detalles que conviene saber
- `codelldb` se conecta por un puerto local: por stdout mezcla la salida del programa con el protocolo.
- Para depurar Rust hay que compilar antes (tarea `cargo build`).
- Archivos por proyecto en `.kuro/`: `settings.json`, `tasks.json`, `debug.json`.
- Atajos del depurador: F5, F10, Ctrl+F11, Shift+F11, Shift+F5. F11 es pantalla completa.
