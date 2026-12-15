# Kuro

**Kuro** es un IDE de escritorio *local-first* construido con **Tauri (Rust)** y **Vite + Tailwind CSS**. Está diseñado para ofrecer un flujo de trabajo rápido, limpio y enfocado en el código, integrando un agente de IA local junto con capacidades completas de edición, depuración, LSP, Git y terminal nativa.

![Versión](https://img.shields.io/badge/version-0.6.0-black)
![Tauri](https://img.shields.io/badge/Tauri-Rust-orange)
![Frontend](https://img.shields.io/badge/Frontend-Vite%20%2B%20Tailwind-blue)
![Licencia](https://img.shields.io/badge/License-Apache%202.0-lightgrey)

---

## Características principales

- **Agente de IA integrado:** Protocolo de agente dedicado (`agent.rs` / `agent-protocol.js`) con gestión persistente de chats, compactación de contexto e integración con modelos locales (como LM Studio).
- **Soporte completo de lenguajes (LSP):** Autocompletado, diagnósticos y navegación de código impulsados por un cliente/servidor LSP nativo en Rust (`lsp.rs`).
- **Depuración integrada (DAP):** Soporte para Debug Adapter Protocol (`dap.rs` / `debug.js`) para inspeccionar y depurar proyectos directamente desde el editor.
- **Control de versiones (Git):** Integración nativa con Git (`git.rs`) para revisar cambios y gestionar el repositorio sin salir del IDE.
- **Terminal y tareas:** Terminal embebida (`terminal.rs`) y ejecutor de tareas integradas.
- **Navegación rápida:** Explorador de archivos, soporte para `.editorconfig`, paleta de comandos, atajos personalizables y búsqueda difusa (*fuzzy search*) en todo el espacio de trabajo.
- **Interfaz y extras:** Estética minimalista con fondos dinámicos (`backdrop.js`), renderizado de Markdown, panel de configuración completo y un control multimedia flotante (`music-orb.js` / `media.rs`).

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
