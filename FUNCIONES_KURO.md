# Funciones de Kuro 0.6.0

Estado a 14 de diciembre de 2026.

| Marca | Significado |
|---|---|
| ✅ | Hecha y probada en la app en esta ronda |
| ☑️ | Está en el código, sin probar en la app en esta ronda |
| 🟡 | Parcial |
| ❌ | Falta |

---

## 1. Editor

| Función | Estado | Nota |
|---|---|---|
| Arranque y restauración de sesión | ✅ | |
| Pestañas (fijar, reordenar, cerrar varias) | ☑️ | |
| Vista dividida en dos paneles | ☑️ | |
| Guardar, guardar como, autoguardado | 🟡 | Probado solo guardar |
| Deshacer, cortar, copiar, pegar | ☑️ | |
| Buscar y reemplazar en el archivo | ☑️ | |
| Buscar y reemplazar en el proyecto, con vista previa | ☑️ | |
| Varios cursores y selección por sintaxis | ☑️ | |
| Menú contextual del editor | ✅ | |
| Plegado de código y ajuste de línea | ☑️ | |
| Formatear al guardar (con servidor de lenguaje) | ✅ | Probado en Rust |
| Detectar cambios en disco | ✅ | Sin bucles al guardar |
| `.editorconfig` | ☑️ | |
| Vista previa de Markdown | ☑️ | |
| Archivos que no son UTF-8 | ✅ | UTF-16 y Windows-1252, sin cambiar bytes |
| Minimapa, guías de sangría, sticky scroll, colores de paréntesis | 🟡 | Guías, barra fija y colores hechos y probados; falta el minimapa |
| Más de dos paneles | ❌ | |
| Marcas de cambios de Git en el margen | ✅ | No en archivos que no son UTF-8 |
| Vista previa de HTML | ❌ | |
| Resolver conflictos de merge | ✅ |  |

## 2. Autocompletado

| Función | Estado | Nota |
|---|---|---|
| Lista según el lenguaje bajo el cursor | 🟡 | Probado en la app con Rust, JavaScript, HTML, CSS y JSX; el resto, con pruebas automáticas |
| Snippets con huecos y salto con `Tab` | ✅ | |
| Snippets propios (`.kuro/snippets.json`) | ☑️ | |
| Sugerencias del servidor de lenguaje | ✅ | `rust-analyzer` |
| IA en línea (FIM) con LM Studio | ✅ | Qwen2.5-Coder 1.5B medido fuera de la app; dentro se probaron otros modelos |
| IA en línea con Ollama | ☑️ | Ollama no está instalado |
| IA en línea en la nube | ☑️ | Apagada por defecto |
| `Tab`, `Ctrl+→`, `Esc`, `Alt+\` | ✅ | |
| Botón para activar y desactivar | ✅ | Botón `AI` de la barra de estado |
| Desactivar por lenguaje | ☑️ | Clic derecho en el botón |
| Pausa mientras trabaja el agente | ☑️ | Activada por defecto |
| Emmet completo en HTML | ✅ | HTML, CSS y JSX |

## 3. Lenguajes

| Función | Estado | Nota |
|---|---|---|
| Ir a definición, declaración, tipo y referencias | ☑️ | |
| Llamadas entrantes y salientes | ☑️ | |
| Ayuda al pasar el ratón y de parámetros | ☑️ | |
| Renombrar símbolo (`F2`) | ☑️ | |
| Formatear documento | ☑️ | |
| Acciones rápidas (`Ctrl+.`) | ☑️ | |
| Diagnósticos y saltar entre problemas | ☑️ | |
| Outline con símbolos del servidor | ✅ | |
| Buscar símbolos en el proyecto | ☑️ | |
| Resaltado semántico | ☑️ | |
| Rust (`rust-analyzer`) | ✅ | |
| TypeScript, Python, C/C++, Go, Java, C#, Dart, HTML, CSS, JSON | 🟡 | Configurados; ningún servidor instalado |
| PHP, Ruby, Kotlin, Lua, Vue, Svelte, Tailwind | ❌ | Sin servidor registrado |
| Pistas en línea (inlay hints) | ✅ | Se pueden apagar |
| Resaltar apariciones del símbolo y "peek" de definición | ✅ | `Alt+F12` |

## 4. Git

| Función | Estado | Nota |
|---|---|---|
| Estado, preparar, descartar, confirmar | ☑️ | |
| Preparar por bloques | ☑️ | |
| Ramas, historial, blame, stash | ☑️ | |
| Push y pull | ☑️ | Sin probar con credenciales |
| Diff lado a lado | ✅ | Desde conflictos y revisión del agente |

## 5. Terminal, tareas y depuración

| Función | Estado | Nota |
|---|---|---|
| Terminales con varias pestañas | ☑️ | |
| Tareas (`.kuro/tasks.json`) | ☑️ | |
| Depurar Python y Rust | ☑️ | Faltan adaptadores en este equipo |
| Puntos de interrupción y condicionales | ☑️ | |
| Depurar Node, Go y C/C++ | ❌ | |
| Terminales divididas y perfiles | ❌ | |
| Explorador de pruebas | ❌ | |
| Linters y formateadores externos (ESLint, Prettier, Ruff) | ❌ | |

## 6. Agente

| Función | Estado | Nota |
|---|---|---|
| Modos Ask y Agent | ☑️ | |
| Permisos Request Review, Auto y Turbo | 🟡 | `Request Review` y `Auto` probados con modelo simulado; `Turbo`, no |
| Listar, leer, buscar, editar y crear archivos, ejecutar comandos | ☑️ | `read_file` y `edit_file` probados con Nanbeige fuera de la app |
| Plan de la tarea | ✅ | Comentable antes de ejecutar (modelo simulado) |
| Desbloqueo para modelos sin `set_plan` | ✅ | Probado en la app con modelo simulado |
| Menciones `@archivo`, `@diff`, `@problems`, `@terminal` | ☑️ | |
| Puntos de restauración | ✅ | Revertir un archivo o toda la tarea |
| Historial de conversaciones | ☑️ | |
| Skills y reglas | ☑️ | |
| Proveedores en la nube | ☑️ | Apagados por defecto |
| Revisar todos los cambios archivo por archivo al terminar | ✅ | `Changed Files (N)` (modelo simulado) |
| Plan y resumen como documentos comentables | 🟡 | El plan sí; el resumen de cambios no admite comentarios |
| Varios agentes en paralelo | ❌ | |
| Cliente MCP | ❌ | |
| Navegador para probar la web | ❌ | |

## 7. Aplicación

| Función | Estado | Nota |
|---|---|---|
| Explorador de archivos | 🟡 | Probado abrir; crear, renombrar y borrar, no |
| Paleta de comandos, ir a archivo y a línea | ☑️ | |
| Atajos configurables | ☑️ | |
| Ajustes de usuario y de proyecto | 🟡 | Probada la sección de autocompletado |
| Temas, fuentes, fondos y zoom | ☑️ | |
| Varias ventanas | ☑️ | |
| Arrastrar y soltar archivos | ☑️ | |
| Control de música | ☑️ | |
| Modo portable | ✅ | |
| Accesibilidad e idioma de la interfaz | ❌ | |

---

## Lo que falta, por prioridad

**Media**
1. Linters y formateadores externos.
2. Explorador de pruebas.
3. Minimapa.
4. Más de dos paneles.
5. Perfiles de terminal y terminales divididas.

**Baja**
1. Depuración de Node, Go y C/C++.
2. Vista previa de HTML.
3. Accesibilidad e idioma.

**Agente**
1. Comentarios sobre el resumen de cambios.
2. Agentes en paralelo, MCP y navegador.

**Fuera por las reglas del producto:** tienda de extensiones, actualizaciones automáticas, telemetría y sincronización en la nube.

## Por probar antes de añadir nada

1. El agente dentro de la app con Nanbeige, incluido el plan y el desbloqueo.
2. Git completo, incluido push y pull.
3. Los servidores de TypeScript y Python (hay que instalarlos).
4. El depurador (hay que instalar `debugpy` o `codelldb`).
