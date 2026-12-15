# Kuro — contexto para el agente

Léelo antes de tocar nada. El detalle y las cifras están en `PLAN.md`.

## Qué es
IDE ligero de escritorio para Windows, hecho con Rust + Tauri 2 sobre WebView2. Versión 0.7.0. Sin telemetría y sin descargas automáticas.

## Cómo trabajar con el usuario
- Responde en español.
- No descargues ni instales nada sin permiso. Di qué es, de dónde sale y cuánto pesa, y espera.
- Prioridad: el editor primero.
- Hay repositorio git, pero casi todo el trabajo de 0.6.0 y 0.7.0 está sin commit: compruébalo con `git status` antes de tocar. Haz cambios pequeños, no borres archivos sin preguntar y no hagas commit sin que te lo pidan.

## Reglas del producto
- No modifiques la maqueta de la raíz: `index.html`, `app.js`, `styles.css`. La app vive en `kuro/`.
- La app no descarga extensiones, servidores ni actualizaciones.
- Si falta una herramienta, la app avisa y muestra el comando; instalarla lo decide el usuario.
- Estilos, fuentes e iconos van dentro de la app (sin CDN).
- Configuración y caché en una sola carpeta.
- El agente de IA tiene 3 modos de permisos locales: `Request Review` (confirmar ediciones y comandos), `Auto` (ediciones y comandos seguros automáticos; confirmar comandos destructivos) y `Turbo` (ejecución autónoma sin confirmación).
- Antes de ejecutar código o herramientas de un proyecto (servidores de lenguaje, depurador, git con configuración que ejecuta programas) se pide confiar en la carpeta. El botón seleccionado es «Cancel».
- En `Request Review` (y en `Auto`/`Turbo` si está activado «Review Plan First») el agente necesita un plan aprobado antes de escribir. Si el modelo no sabe usar `set_plan`, el usuario puede desbloquear la tarea.
- IA en la nube apagada por defecto. La clave la escribe el usuario y se guarda en el Administrador de credenciales de Windows.
- MCP solo local por `stdio`. Los servidores de `%LOCALAPPDATA%\Kuro\mcp.json` son del usuario; los de `.kuro/mcp.json` no se ejecutan hasta que el usuario confía en ese contenido (`trusted-mcp.json`, aparte de la confianza de LSP y Git). Una herramienta MCP pide confirmación también en Auto y Turbo hasta pulsar «Always Allow».

## Comandos (dentro de `kuro/`)
| Para | Comando |
|---|---|
| Ejecutar en desarrollo | `npm run app` |
| Compilar el ejecutable | `npm run dist` |
| Generar `kuro-portable/` | `npm run portable` |

Pruebas: `node --test tests/*.test.mjs` y, en `src-tauri/`, `cargo test`. Además se verifica probando en la app: varios fallos solo han salido así. Para no tocar los datos del usuario, crea `kuro-data/` junto al ejecutable (`src-tauri/target/debug/`) y bórrala después.

Sin conexión, añadir una dependencia de Rust hace que Cargo vuelva a resolver todo y falle. La entrada de `encoding_rs` en `Cargo.lock` se añadió a mano (`cargo check --locked` pasa).

## Mapa del código
Interfaz (`kuro/src/`, JavaScript sin framework, CodeMirror 6, xterm.js, Tailwind, Vite):

| Archivo | Contiene |
|---|---|
| `main.js` | Arranque y enlace de botones |
| `commands.js` | Registro de comandos: menús, paleta y atajos salen de aquí |
| `ui.js` | Paneles, diálogos, paleta, tema |
| `documents.js` | Archivos abiertos, pestañas, guardado, codificación, puntos de interrupción |
| `editor-setup.js` | Configuración de CodeMirror |
| `completions/` | Autocompletado: orquestador (`index.js`), snippets por lenguaje y Emmet (`emmet.js`) |
| `explorer.js` | Árbol de carpetas, búsqueda, símbolos |
| `terminal.js`, `terminal-layout.js` | Terminales: pestañas con hasta 3 paneles y perfiles |
| `html-preview.js`, `html-preview-view.js` | Vista previa de HTML (incrusta los recursos locales como `data:`) |
| `git.js` | Panel de Git |
| `lsp.js` | Cliente de servidores de lenguaje |
| `lsp-view.js` | Apariciones del símbolo, inlay hints y Peek Definition |
| `editor-visuals.js` | Guías de sangría, colores de paréntesis y barra fija de contexto |
| `merge-conflicts.js`, `merge-helpers.js` | Conflictos de merge |
| `git-gutter.js` | Marcas de cambios respecto a `HEAD` |
| `fim-helpers.js`, `ghost-text.js`, `inline-ai.js` | Autocompletado con IA local (FIM) |
| `linters.js`, `linters-helpers.js` | ESLint, Prettier y Ruff instalados: avisos en Problems y formato |
| `debug.js` | Depurador |
| `diff-view.js`, `diff-helpers.js` | Diferencias en paralelo (Git, Reemplazar, agente) |
| `agent.js`, `agent-protocol.js` | Panel del agente y protocolo con los modelos |
| `mcp-helpers.js`, `mcp-view.js` | Nombres `mcp__servidor__herramienta`, permisos y pestaña MCP Servers |
| `review-helpers.js` | Cambios por tarea, comentarios al plan y desbloqueo sin plan |

Backend (`kuro/src-tauri/src/`): `main.rs` (registro de órdenes Tauri), `files.rs`, `search.rs`, `terminal.rs` (ConPTY), `profiles.rs` (shells instalados y perfiles propios), `preview.rs` (protocolo `kuro-preview` y lectura de recursos), `git.rs` (git instalado), `lsp.rs`, `dap.rs` (depurador), `linters.rs` (linters y formateadores por `stdin`), `agent.rs`, `fim.rs` (petición FIM cancelable y carga del modelo), `encoding.rs` (UTF-16 y Windows-1252 sin cambiar bytes), `mcp.rs` (cliente MCP; Job Object para no dejar procesos huérfanos), `watch.rs` (cambios en disco con `notify`), `snapshots.rs` (puntos de restauración del agente en `.kuro/snapshots/`).

## Estado
Fases 0 a 6 terminadas; ya no quedan opciones sin función en los menús. Después se añadieron autocompletado FIM, conflictos de merge, marcas de Git, Emmet, ocurrencias, Peek, inlay hints, ayudas visuales, codificaciones y revisión del agente. Renombrar símbolo (`F2`) y formatear documento (`Shift+Alt+F`) existen. El inventario está en `FUNCIONES_KURO.md`.

`kuro-release/` es anterior a todo lo de después de la fase 6.

### Sin probar
- ESLint, Prettier y Ruff reales (no están instalados): en la app se probó con imitaciones en `node_modules/.bin`; la salida de Ruff, solo con pruebas unitarias.
- Perfiles de PowerShell 7 y WSL (no están instalados), arrastrar el divisor con el ratón, `Ctrl+Shift+5` en teclado físico y la vista previa de un HTML suelto sin carpeta.
- MCP con un servidor real de terceros: solo con `tests/fixtures/mock-mcp-server.mjs` y un modelo simulado. SSE/HTTP no está implementado.
- Agente en la app: solo con modelos simulados. Falta un modelo real con el plan comentable, y la nube.
- Depurador con `lldb-dap`. Con `debugpy` y `codelldb` se probó antes; hoy no están instalados.
- Servidores de lenguaje: solo `rust-analyzer` real (la vía `.cmd`, simulada).
- FIM con Ollama y en la nube.
- Copiar/pegar, arrastrar la ventana, añadir segunda carpeta, push/pull con credenciales.
- La vista web se cerró sola una vez al enviar una tarea al agente con `Ctrl+Enter` simulado; no se ha reproducido.

## Detalles que conviene saber
- Linters: en una carpeta sin confiar no se ejecuta nada, tampoco los globales, porque sus configuraciones son código. Nunca escriben archivos; si faltan o no hay confianza, formatea el servidor de lenguaje como antes. Ajuste `editor.externalTools` (herramientas, `lintOnType` apagado por defecto y `formatters` por lenguaje; el servidor de lenguaje es siempre el último eslabón). Los avisos se etiquetan `lsp`/`eslint`/`ruff` y cada fuente tiene su propio mapa en `lsp.js`.
- `tokio` es dependencia directa (`process`); se resolvió sin red.
- La interfaz nunca manda la ruta de un shell: envía el id del perfil. `terminal.profiles` de `.kuro/settings.json` solo se ejecuta tras confiar en la carpeta.
- El iframe de la vista previa no puede usar `srcdoc` (heredaría la CSP). En él existe `__TAURI_INTERNALS__` (wry no respeta «solo marco principal»), pero no llega a Rust: `connect-src 'none'` y WebView2 no entrega los mensajes de un iframe. No relajes esa CSP ni añadas `allow-same-origin`.
- `codelldb` se conecta por un puerto local: por stdout mezcla la salida del programa con el protocolo.
- Para depurar Rust hay que compilar antes (tarea `cargo build`).
- Archivos por proyecto en `.kuro/`: `settings.json`, `tasks.json`, `debug.json`, `snippets.json`.
- Atajos del depurador: F5, F10, Ctrl+F11, Shift+F11, Shift+F5. F11 es pantalla completa.
- `Alt+F12` abre Peek; `Alt+\` (o `Alt+º`) fuerza una sugerencia de IA; `Tab` acepta primero la lista de sugerencias y luego el texto fantasma.
- FIM necesita un modelo de una familia con FIM (Qwen Coder, DeepSeek Coder, StarCoder2, Codestral, Mellum). Un modelo de chat no sirve.
