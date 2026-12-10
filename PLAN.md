# Kuro — Plan del IDE

## Decisiones (2026-12-09)
- Tecnología: Rust + Tauri 2, con el diseño de la maqueta sobre WebView2.
- Prioridad: el editor primero.
- IA: modelos locales (LM Studio, Ollama) y nube opcional con clave propia, apagada por defecto.
- Lenguajes: todos los principales.

## Reglas
- Los archivos de la maqueta (`index.html`, `app.js`, `styles.css`) no se modifican; la app vive en `kuro/`.
- La app no descarga extensiones, servidores ni actualizaciones, y no envía telemetría.
- Si falta una herramienta, avisa y muestra el comando; instalarla lo decide el usuario.
- Estilos, fuentes e iconos van dentro de la app (sin CDN).
- Configuración y caché en una sola carpeta.

## Fases
| Fase | Contenido | Se da por hecha cuando |
|---|---|---|
| 0. Base | Tauri, diseño migrado, recursos locales | La ventana se ve igual que la maqueta sin internet |
| 1. Editor | Carpetas, árbol, CodeMirror 6, guardar, pestañas, vista dividida, buscar, menús, atajos, paleta | Se puede programar un día normal en él |
| 2. Herramientas | Terminal (ConPTY + xterm.js), Git del sistema, búsqueda en proyecto | Compilar, ver cambios y hacer commit sin salir |
| 3. Código | Cliente LSP genérico: errores, autocompletado, definición, referencias, símbolos | Funciona con cada servidor instalado |
| 4. Agente | LM Studio, Ollama, nube opcional; streaming, plan, @archivos, diffs con aprobación | Ningún cambio se aplica sin aprobarlo |
| 5. Depurador | Cliente DAP: puntos de interrupción, pasos, variables | Se depura un programa en Rust |
| 6. Cierre | Ajustes, mapa de teclas, ejecutable portable, medir RAM y tamaño | Cifras medidas y documentadas |

## Estado (2026-12-09)
Fases 0 a 5 hechas en `kuro/`; de la 6 solo falta decidir las opciones sin función.
Compilar: `npm run dist` dentro de `kuro/`. Carpeta portátil (`kuro-portable/`): `npm run portable`.

Terminal: PowerShell sobre ConPTY. Git: el instalado; si `.git/config` puede ejecutar programas, queda en pausa hasta confiar en la carpeta. Tareas: `.kuro/tasks.json`. Servidores de lenguaje: solo los instalados y solo tras confiar en la carpeta.

Agente: LM Studio, Ollama, OpenAI y Anthropic (URLs fijas). Probado solo con un LM Studio simulado; falta probarlo con un modelo real y con la nube. No ejecuta órdenes; cada cambio requiere Apply.
Depurador (fase 5): cliente DAP con adaptadores ya instalados (`debugpy`; `codelldb` o `lldb-dap` para Rust), solo tras confiar en la carpeta. Configuración en `.kuro/debug.json`. Teclas: F5, F10, Ctrl+F11, Shift+F11, Shift+F5 (F11 sigue siendo pantalla completa).
Fase 5 hecha (2026-12-09), probada de punta a punta con Rust (`codelldb` 1.12.3) y Python (`debugpy`): puntos de interrupción (con condición en Python), pila, variables, pasos, evaluar, salida del programa, reiniciar y detener. `codelldb` se conecta por un puerto local porque por stdout mezcla la salida del programa con el protocolo.
Pausa y la elección entre varias configuraciones también probadas (Python). Sin probar: `lldb-dap`. Antes de depurar Rust hay que compilar (tarea `cargo build`).
Fase 6: ajustes (`settings.json`), mapa de teclas (`keymap.json`), maximizar, minimizar y pantalla completa probados. En las preguntas de confianza el botón seleccionado es «Cancel».

## Medidas (2026-12-09, versión 0.6.0)
`kuro.exe`: 12,3 MB (necesita WebView2). Arranque hasta ver el editor: alrededor de 1 s.

| Situación (carpeta pequeña, un archivo) | Memoria privada | Conjunto de trabajo privado |
|---|---|---|
| Solo el editor | 254 MB | 107 MB |
| Con una terminal | 345 MB | 142 MB |
| Con `rust-analyzer` | 611 MB | 494 MB |

Incluye los procesos hijos. De la primera fila, 7 MB (4 MB de trabajo) son de `kuro.exe`; el resto, WebView2.

Probado con servidor real: Rust (`rust-analyzer` 1.100.0, instalado el 2026-12-09). La vía `.cmd` (npm), con un servidor simulado. Los demás lenguajes, sin probar.
Sin probar: copiar/pegar, arrastrar la ventana, añadir segunda carpeta, push/pull con credenciales.
Pendiente de decidir: renombrar símbolo y formatear documento (no estaban en la maqueta).

## IA en la nube
Apagada hasta que se active. La clave la escribe el usuario en la app y se guarda en el Administrador de credenciales de Windows. Se avisa de que el código enviado sale del equipo.

## Servidores de lenguaje en este equipo (2026-12-09)
Instalado: `rust-analyzer`. No encontrados en el PATH: `clangd`, `typescript-language-server`, `pyright`, `gopls`, `dart` (el PATH apunta a un Flutter que ya no existe).

## Menús sin implementar en la maqueta
Quedan 7 en gris: `Check for Updates`, `Select Icon Theme`, `Extensions`, `Open Remote`, `Next Window`, `Previous Window` y `View License`. Falta que el usuario decida si se quitan o se implementan.
