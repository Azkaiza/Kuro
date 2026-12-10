# Análisis Técnico y Funcional de Kuro (v0.6.0)

> Documento generado para analizar la arquitectura actual de **Kuro**, sus módulos, comandos, capacidades e ideas de futuras integraciones.

---

## 1. Arquitectura y Stack Tecnológico

**Kuro** es un IDE de escritorio ligero para Windows diseñado bajo una filosofía **local-first**, sin telemetría, sin CDN externos y sin descargas automáticas de extensiones o binarios.

| Capa | Tecnología / Dependencia | Detalles |
|---|---|---|
| **Runtime de Escritorio** | Rust + **Tauri 2** (`tauri`, `tauri-plugin-dialog`) sobre **WebView2** | Ventana sin bordes nativos (`decorations(false)`), tamaño mínimo `900×560`, barra de título personalizada con `data-tauri-drag-region`. |
| **Frontend** | HTML5 + JavaScript puro (ES Modules, sin framework) | Bundled con **Vite 8.4.2**, **Tailwind CSS 3.4** y **PostCSS**. |
| **Editor de Código** | **CodeMirror 6** (`@codemirror/view`, `state`, `commands`, `autocomplete`, `search`, `language`, `language-data`, `lint`) | Soporta múltiples lenguajes, pestañas, split view y gutter de breakpoints. |
| **Terminal Integrada** | **xterm.js 6.0** + `@xterm/addon-fit` + `portable-pty` (Rust) | Sesiones PowerShell sobre ConPTY. |
| **Tipografía e Iconos** | `@fontsource/inter`, `@fontsource/source-code-pro`, `material-symbols` | Empaquetados localmente dentro del build (cero peticiones externas). |
| **Almacenamiento Local** | `%LOCALAPPDATA%` o carpeta `kuro-data/` (modo portable) + `.kuro/` por proyecto + **Windows Credential Manager** (`keyring`) + `IndexedDB` | Configuración, sesión, reglas, skills, claves de API y fondos personalizados. |

---

## 2. Mapa de Archivos del Proyecto

### 2.1 Frontend (`kuro/src/`)

| Archivo | Responsabilidad |
|---|---|
| `main.js` | Arranque de la app, atajos globales, enlace de controles de ventana/docks, resizer izquierdo, snapshot/restauración de sesión. |
| `commands.js` | Registro central de comandos, menús superiores (`Kuro`, `File`, `Edit`, `Selection`, `View`, `Go`, `Run`, `Window`, `Help`), paleta de comandos (`Ctrl+Shift+P`), atajos y zoom. |
| `ui.js` | Gestión de paneles (`left`, `right`, `bottom`), diálogos, paleta, cambio de temas (`THEMES`, `isDarkTheme`, `setTheme`) e indicadores de estado. |
| `documents.js` | Manejo de buffers abiertos, pestañas, guardado, detección de cambios externos, split view y breakpoints. |
| `editor-setup.js` | Configuración e instancias de CodeMirror 6. |
| `explorer.js` | Árbol de carpetas y archivos del workspace, búsqueda en proyecto, símbolos (Outline) y menú contextual. |
| `terminal.js` | Múltiples sesiones de terminal xterm.js conectadas a ConPTY. |
| `git.js` | Panel de control de versiones (status, stage/unstage, diff, commit, branches, log, pull/push). |
| `keybind-helpers.js` | Validación y normalización pura de atajos de teclado (`isValidChord`, `normalizeChord`, soporte `Ctrl--` y secuencias). |
| `lsp.js` | Cliente de Language Server Protocol (diagnósticos, símbolos, sincronización incremental vía `lsp-helpers.js`, `applyWorkspaceEdit`, `formatDocument`, `renameSymbol`, `codeAction`). |
| `lsp-helpers.js` | Helpers puros LSP (`incrementalRangeFromStrings`, `applyTextEditsToString`, `validateWorkspaceEditDocs`). |
| `debug.js` | Cliente DAP (breakpoints, paso a paso, variables, consola de depuración). |
| `agent.js` | Panel **Kuro Autonomous Workspace**: selector de modelos, bucle agéntico con herramientas, `01. Plan Graph`, chips `@file` y `/skill`, tarjetas de diff, medidor de contexto y telemetría (`t/s`, `TTFT`). |
| `agent-protocol.js` | Construcción de payloads para APIs OpenAI/Anthropic/Google, parser SSE, detección de comandos sensibles, resolución de rutas y diff por líneas. |
| `settings-modal.js` | Modal de configuración en 2 columnas (`Ctrl+,`): `Models & Engine`, `Skills`, `Rules`, `Permissions` e `Interface`. |
| `backdrop.js` | Motor de apariencia avanzada: overrides de color, fondos con imagen/GIF (`IndexedDB` + `DataURL`), 7 animaciones ASCII nativas + ASCII personalizado, y `--glass-blur`. |
| `music-orb.js` | Reproductor integrado estilo Apple Music al pie del explorador, sincronizado vía SMTC de Windows. |
| `styles.css` | Tokens de los 8 temas, glassmorphism (`body.has-custom-bg`), scrollbars, animaciones de popovers/menús y estilos de paneles. |

### 2.2 Backend Rust (`kuro/src-tauri/src/`)

| Módulo | Responsabilidad |
|---|---|
| `main.rs` | Inicialización de Tauri, gestión de `data_dir` (normal o portable) y registro de todos los comandos `invoke_handler`. |
| `files.rs` | Sistema de archivos, diálogos nativos, recientes, estado de sesión, portapapeles (`arboard`), papelera (`trash`) y multi-ventana Win32 (`new_window`, `focus_window`). |
| `search.rs` | Listado rápido respetando `.gitignore` (`ignore`) y búsqueda de texto con expresiones regulares (`regex`). |
| `terminal.rs` | Backend PTY (`portable-pty`) para abrir, escribir, redimensionar y cerrar terminales. |
| `git.rs` | Wrapper sobre `git` instalado con verificación de confianza en la carpeta (`git_trust`). |
| `lsp.rs` | Gestión de procesos de servidores de lenguaje locales con verificación de confianza (`lsp_trust`). |
| `dap.rs` | Gestión de adaptadores de depuración (`debugpy`, `codelldb`, `lldb-dap`). |
| `agent.rs` | Cliente HTTP (`ureq`) para motores locales y en nube, cancelación de streaming, ejecución controlada de comandos, gestión de skills (`.kuro/skills/`), reglas (`AGENTS.md`, `rules.md`) y claves en Windows Credential Manager. |
| `media.rs` | Worker persistente conectado a `GlobalSystemMediaTransportControlsSessionManager` (Windows SMTC) para leer canción, artista, álbum, carátula Base64 y enviar `toggle`/`next`/`prev`. |

---

## 3. Catálogo de Comandos Tauri (IPC)

Los 61 comandos expuestos por el backend hacia el frontend son:

- **Archivos, Sesión y Ventanas (`files.rs`):** `pick_folder`, `pick_files`, `pick_save_path`, `recent`, `reopen`, `read_file`, `write_file`, `stat_files`, `list_dir`, `create_entry`, `rename_entry`, `trash_entry`, `load_state`, `save_state`, `read_config`, `write_config`, `clipboard_read`, `clipboard_write`, `new_window`, `is_new_window`, `focus_window`.
- **Búsqueda (`search.rs`):** `list_files`, `search_files`.
- **Terminal (`terminal.rs`):** `term_open`, `term_write`, `term_resize`, `term_close`.
- **Git (`git.rs`):** `git_trust`, `git_status`, `git_stage`, `git_unstage`, `git_discard`, `git_diff`, `git_commit`, `git_branches`, `git_switch`, `git_log`, `git_sync`, `git_init`.
- **LSP (`lsp.rs`):** `lsp_trust`, `lsp_start`, `lsp_send`, `lsp_stop`.
- **Depurador (`dap.rs`):** `dap_start`, `dap_send`, `dap_stop`.
- **Agente IA y Configuración (`agent.rs`):** `ai_settings`, `ai_set_cloud`, `ai_set_key`, `ai_models`, `ai_chat`, `ai_cancel`, `agent_run_command`, `agent_list_skills`, `agent_save_skill`, `agent_delete_skill`, `agent_read_rules`, `agent_write_rules`.
- **Multimedia (`media.rs`):** `media_status`, `media_action`, `media_stop`.

---

## 4. Capacidades y Funciones Actuales

### 4.1 Editor, LSP y Espacio de Trabajo
- Múltiples pestañas, división vertical (*Split View*), atajos de teclado configurables y paleta de comandos (`Ctrl+Shift+P`).
- Multi-ventana con navegación `Window > Next Window` / `Previous Window`.
- Paneles laterales (Explorador y Agente) redimensionables con barra divisoria arrastrable, y dock inferior para Terminal y Depurador.
- Scrollbar personalizada en el editor de código (`.cm-scroller`) visible tanto en temas sólidos como sobre fondos transparentes.
- **LSP avanzado:** sincronización incremental unificada (`lsp-helpers.js`), `workspace/configuration`, `workspace/applyEdit` (permite buffers sucios sincronizados, aborta si hay sucios sin servidor), `Format Document` (`Shift+Alt+F`), `Rename Symbol` (`F2`) y `Quick Fix / Code Action...` (`Ctrl+.`).
- **Autoguardado (`K-07`):** configurable en Settings > Interface (`off` / `afterDelay` / `onFocusChange`) en `documents.js`.
- **Búsqueda y Archivos:** `search_files` devuelve todas las coincidencias por línea (`find_iter`) agrupadas con columnas en la UI, polling suave cada 5 s que refresca árbol/Git y avisa una vez por `mtime` si un archivo sucio cambia en disco (`M-06`).

### 4.2 Agente Autónomo (`Kuro Autonomous Workspace`)
- **Motores soportados:**
  - Locales: **LM Studio** (`http://localhost:1234/v1`), **Ollama**, o endpoints compatibles con OpenAI.
  - Nube (apagada por defecto, clave guardada en Windows Credential Manager): **Google AI Studio**, **OpenAI**, **Anthropic**, **Custom / OpenRouter / Bedrock**.
- **Modos:** `Ask` (solo lectura/respuesta) vs `Agent` (bucle agéntico con Tool Calling).
- **Permisos locales:**
  - `Request Review`: muestra tarjeta de diff (`Accept` / `Reject`) y pide confirmación antes de escribir o ejecutar comandos.
  - `Auto`: lecturas y ediciones seguras automáticas; confirmación en comandos destructivos y lista de permitidos (`commandAllowlist`).
  - `Turbo`: ejecución autónoma sin confirmaciones.
- **Herramientas expuestas al modelo:** `read_file`, `list_files`, `search_text`, `edit_file` (recarga el editor al instante), `create_file` y `run_command`.
- **Contexto, Skills y Reglas:**
  - Adjunto automático del archivo abierto con números de línea, selección y pestañas activas.
  - Menciones `@file` mediante popover filtrable.
  - Skills en Markdown (`.kuro/skills/*.md` o `skills/*.md`) activables por `/skill` o botón `Skills`, más creación/edición/eliminación desde Settings.
  - Reglas de proyecto (`AGENTS.md`) y globales del usuario (`rules.md`) inyectadas en el `system_prompt`.
- **Telemetría, Compactación y Visibilidad:** `01. Plan Graph` dinámico, anillo circular de uso de ventana de contexto con popover detallado (`Instructions & tools`, `Conversation`, `Free`, `t/s`, `TTFT ms`, tokens generados) y compactación automática proporcional a `contextWindow` al superar el 80%.
- **Seguridad en Backend (`agent_run_command`):** validación de `cwd` con `Access::check()`, timeout duro de 120 s matando el árbol completo (`taskkill /T /F`), lectura compartida `Arc<Mutex>` para no perder salida truncada a 64 KB, y detección destructiva por posición de mando.

### 4.3 Personalización, Temas y Efecto Glass
- **8 Temas integrados:** `light`, `dark`, `washi`, `blueprint`, `eink`, `amber-charcoal`, `midnight-nord`, `forest-olive`.
- **Ajustes visuales en `Settings > Interface`:** contraste (`Default` / `Strong`), tipografía UI y tamaño, colores personalizados (`Background`, `Foreground`, `Accent`).
- **Fondos personalizados (`backdrop.js`):**
  - **Imagen / GIF animado:** persistido en `IndexedDB` como `DataURL`, con control de opacidad y desenfoque de imagen (`bgBlur`).
  - **Fondo ASCII animado:** 7 estilos integrados (`matrix`, `stars`, `waves`, `plasma`, `snow`, `pagoda` *Autumn Pagoda Maples*, `redwood` *Redwood Forest Light*) + modo `custom` (carga `.txt`/`.json`/`.ascii` o editor de frames separado por `---`), con controles de caracteres, color, velocidad, tamaño, layout y **Glass Blur** (`0px–24px`).
- **Glassmorphism:** paneles translúcidos sin bordes duros cuando hay fondo personalizado, menús desplegables con mayor opacidad (`92%`) para lectura nítida.

### 4.4 Integración Multimedia (Apple Music / SMTC)
- Reproductor integrado al final del panel del Explorador de archivos.
- Conecta con la sesión multimedia activa de Windows (priorizando `AppleMusic` / `iTunes`) mediante worker bajo demanda (`media_status`, `media_action`, `media_stop`).
- Muestra carátula (`44×44`), título, `Artista — Álbum`, barra de progreso (`GetTimelineProperties`) y controles **Anterior / Play-Pause / Siguiente**, con toggle **Apple Music Bar** en Settings.

---

## 5. Pruebas y Puntos Sin Probar

- **Agente:** probado inicialmente con LM Studio simulado; validar flujos largos de Tool Calling con modelos reales y proveedores en nube.
- **Depurador:** probado con `debugpy` y `codelldb`; falta probar con `lldb-dap`.
- **LSP:** probado con `rust-analyzer` real; la vía `.cmd` solo simulada.
- **Pruebas unitarias activas:** `node --test tests/*.test.mjs` (**9 pruebas**: `agent-protocol.test.mjs`, `lsp-helpers.test.mjs`, `keybind-helpers.test.mjs`) y `cargo test` (**3 pruebas**).
- **Seguridad y estabilidad aplicadas:** autoguardado silencioso y secuencial sin modales ni resucitar borrados (`R-01`, `R-02`, `Auto Save Delay`), `atomic_write` con secuencia atómica + `sync_all()` + filtrado de temporales (`E-01`), refresco coalescido al guardar (`E-02`), `validateWorkspaceEditDocs` + `expectedMtime` en `applyWorkspaceEdit` (`M-01`, `R-07`), `didChange` incremental unificado (`lsp-helpers.js`), `taskkill /T /F` + buffer compartido `Arc<Mutex>` en `agent_run_command`, hooks activos en `git.rs` (`E-07`), Save & Test sin activar nube global ni HTTP inseguro sin confirmar (`G-01`, `G-03`, `G-05`), parser Anthropic defensivo + `reasoning_effort` solo OpenAI (`G-02`), deduplicación y límite de 8 adjuntos (`E-03`, `E-06`), compactación preservando cola reciente (`R-05`), `normalizeChord` con `Ctrl--` (`R-08`), clic en número de línea sin toggle de breakpoint (`D-02`), tick barato SMTC (`R-09`), botón `TASKS` en barra inferior y trampa de `Tab` en diálogos.
- **Casos por probar a fondo:** copiar/pegar en ciertos contextos, arrastrar ventana, añadir segunda carpeta al workspace, `git push/pull` con credenciales.

---

## 6. Siguientes Integraciones Pendientes

1. **Reemplazar en archivos (`K-08`)** en el panel de búsqueda con escritura atómica.
2. **Persistencia de conversaciones del Agente en `.kuro/chats/` (`K-10`)** y menciones `@diff` / `@terminal` (`F-03`).
3. **Git multi-raíz, `git blame`, `stash` y stage por hunk (`K-11`)**.
4. **Previsualización de Markdown (`F-01`)**, **Diff side-by-side (`F-02`)**, **Drag & Drop (`F-06`)** y **Presets exportables (`F-07`)**.
5. **Dependencias opcionales (requieren permiso explícito):** `notify` para watcher en tiempo real (`K-04`) y `encoding_rs` para archivos no-UTF8 (`K-09`).


---

## Actualización final (10/12/2026)

- **T-01**: El formulario «Conectar» en `settings-modal.js` guarda y restaura el estado previo de `ai_set_cloud` para no activar la nube de forma permanente si estaba apagada.
- **T-02 / T-04**: Añadido `ai_model_limits` en `agent.rs` (registrado en `main.rs`) y actualizado `buildBody` en `agent-protocol.js` para derivar `max_tokens` de `maxTokens` / `contextWindow` con tope seguro (`1024..8192`), eliminando la heurística por nombre.
- **T-08 / T-25**: Ajustado el filtro `EXECUTABLE_KEY` en `settings-helpers.js` para bloquear ejecutables (`server.path`, `overrideCommand`, `extraEnv`, etc.) sin bloquear `check.command`. Añadido `tests/settings-helpers.test.mjs`.
- **Limpieza**: Eliminados archivos duplicados y obsoletos (`ANALISIS_KURO - copia.md`, `MEJORAS_PARA_ANTIGRAVITY.md`, `MEJORAS_RESTANTES_ANTIGRAVITY.md`).
- **Verificación**: `node --test tests/*.test.mjs` (21/21 ok), `cargo test` (7/7 ok) y `npm run dist` ejecutados sin errores.
