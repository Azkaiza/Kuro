# Kuro

**Kuro** es un IDE de escritorio *local-first* construido con **Tauri (Rust)** y **Vite + Tailwind CSS**. Está diseñado para ofrecer un flujo de trabajo rápido, limpio y enfocado en el código, integrando un agente de IA local junto con capacidades completas de edición, depuración, LSP, Git y terminal nativa.

![Versión](https://img.shields.io/badge/version-0.6.0-black)
![Tauri](https://img.shields.io/badge/Tauri-Rust-orange)
![Frontend](https://img.shields.io/badge/Frontend-Vite%20%2B%20Tailwind-blue)
![Licencia](https://img.shields.io/badge/License-Apache%202.0-lightgrey)

---

## Características principales

- **Agente de IA integrado:** Protocolo dedicado (`agent.rs` / `agent-protocol.js`) con modos *Ask* y *Agent*, permisos (*Request Review*, *Auto*, *Turbo*), plan comentable antes de editar, revisión consolidada de cambios (`Changed Files`), puntos de restauración automáticos (`.kuro/snapshots/`), menciones de contexto (`@archivo`, `@diff`, `@problems`, `@terminal`), skills y soporte para modelos locales (LM Studio).
- **Autocompletado contextual y FIM local:** Sugerencias basadas en la posición exacta del cursor (CodeMirror 6) sin mezclas entre lenguajes, snippets con salto por `Tab` (`.kuro/snippets.json`), Emmet real offline en HTML/CSS/JSX y texto fantasma con IA local (`fim.rs` / `ghost-text.js`) mediante FIM, cancelación en vuelo y control rápido desde la barra de estado.
- **Lenguajes (LSP) y linters externos:** Cliente LSP nativo en Rust (`lsp.rs` / `lsp-view.js`) con Outline, resaltado de apariciones (`documentHighlight`), *Peek Definition* (`Alt+F12`), *Inlay Hints*, renombrar (`F2`) y formateo al guardar. Integración local con ESLint, Prettier y Ruff (`linters.rs`) respetando la confianza de carpeta.
- **Control de versiones (Git):** Integración nativa (`git.rs`) con estado, *stage* por bloques, ramas, historial, *blame*, *stash*, diff lado a lado, marcas de cambios en el margen (`git-gutter.js`) y resolución visual de conflictos de merge (`merge-conflicts.js`).
- **Editor y navegación rápida:** Detección de cambios en disco en tiempo real (`notify`), buscar y reemplazar en el proyecto con vista previa, soporte seguro para UTF-16 y Windows-1252 (`encoding.rs`), guías de sangría, colores de paréntesis, barra fija de contexto (`editor-visuals.js`), `.editorconfig`, paleta de comandos y búsqueda difusa (*fuzzy search*).
- **Depuración, terminal y tareas:** Soporte para Debug Adapter Protocol (`dap.rs` / `debug.js`), terminal embebida (`terminal.rs` / `xterm.js`) con pestañas y ejecutor de tareas (`.kuro/tasks.json`).
- **Privacidad, interfaz y extras:** Cero telemetría, cero CDN, sin descargas automáticas y nube apagada por defecto. Incluye modo portable, estética minimalista con fondos dinámicos (`backdrop.js`), vista previa de Markdown y control multimedia flotante (`music-orb.js` / `media.rs`).

---

## Arquitectura del proyecto

```text
azkaiza/kuro
├── kuro/                       # Aplicación principal de escritorio (Tauri 2)
│   ├── src/                    # Frontend modular (Vanilla JS, CodeMirror 6, Vite)
│   │   ├── completions/        # Catálogos por lenguaje (Rust, JS, Python, HTML, CSS, SQL, C#, C) y Emmet
│   │   ├── agent.js            # Interfaz y lógica del agente de IA
│   │   ├── review-helpers.js   # Revisión de cambios (Changed Files) y plan comentable
│   │   ├── editor-setup.js     # Configuración del editor, CM6 y documentos
│   │   ├── editor-visuals.js   # Guías de sangría, colores de paréntesis y sticky scroll
│   │   ├── fim-helpers.js      # Lógica de prompts FIM, caché y saneamiento
│   │   ├── ghost-text.js       # Renderizado de texto fantasma y atajos (Tab, Ctrl+→, Esc)
│   │   ├── inline-ai.js        # Orquestación de autocompletado IA en línea
│   │   ├── lsp.js / lsp-view.js# Cliente LSP, documentHighlight, Peek Definition e Inlay Hints
│   │   ├── debug.js            # Cliente de depuración (DAP)
│   │   ├── git.js              # Control de versiones y diff lado a lado
│   │   ├── git-gutter.js       # Marcas de cambios Git en el margen contra HEAD
│   │   ├── merge-conflicts.js  # Resolución visual de conflictos de merge (y merge-helpers.js)
│   │   ├── terminal.js         # Terminal integrada (xterm.js)
│   │   ├── music-orb.js        # Control multimedia en la interfaz
│   │   └── settings-modal.js   # Panel de configuración (y settings-helpers.js)
│   ├── src-tauri/              # Backend nativo en Rust
│   │   └── src/                # Módulos: agent, chats, dap, encoding, files, fim, git, linters, lsp, media, search, snapshots, terminal, watch
│   ├── scripts/                # Scripts de empaquetado (versión portable)
│   └── tests/                  # Pruebas unitarias (130 JS / 45 Rust: completado, FIM, merge, Emmet, linters, LSP)
├── kuro-release/               # Instalador compilado (Kuro_0.6.0_x64-setup.exe)
├── AGENTS.md                   # Guías y reglas para agentes de desarrollo
├── FUNCIONES_KURO.md           # Matriz de estado de funciones del IDE
├── PLAN.md                     # Hoja de ruta y planificación del proyecto
└── LICENSE                     # Licencia del repositorio
