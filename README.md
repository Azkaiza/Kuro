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
├── kuro/                     # Aplicación principal de escritorio (Tauri)
│   ├── src/                  # Frontend modular (JS, Tailwind CSS, Vite)
│   │   ├── agent.js          # Interfaz y lógica del agente de IA
│   │   ├── editor-setup.js   # Configuración del editor y documentos
│   │   ├── lsp.js / debug.js # Clientes LSP y DAP
│   │   ├── git.js            # Interfaz de control de versiones
│   │   ├── terminal.js       # Terminal integrada
│   │   ├── music-orb.js      # Control multimedia en la interfaz
│   │   └── settings-modal.js # Panel de configuración
│   ├── src-tauri/            # Backend nativo en Rust
│   │   └── src/              # Módulos: agent, chats, dap, files, git, lsp, media, search, terminal
│   ├── scripts/              # Scripts de empaquetado (versión portable)
│   └── tests/                # Pruebas unitarias (protocolo, fuzzy, helpers, LSP)
├── kuro-release/             # Instalador compilado (Kuro_0.6.0_x64-setup.exe)
├── AGENTS.md                 # Guías y reglas para agentes de desarrollo
├── PLAN.md                   # Hoja de ruta y planificación del proyecto
└── LICENSE                   # Licencia del repositorio
