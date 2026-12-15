# Kuro 0.6.0 · Informe para análisis

Fecha: 14 de diciembre de 2026. Cubre el trabajo de esta sesión y el estado actual.

## 1. Resumen

| Dato | Valor |
|---|---|
| Pruebas JavaScript | 103 de 103 |
| Pruebas Rust | 26 de 26, más 1 que solo corre contra LM Studio |
| Commit | **Ninguno.** Todo está sin confirmar sobre `Initial commit` |
| Cambios seguidos por Git | 26 archivos, +1570 −315 (más los archivos nuevos sin seguimiento) |
| `kuro-release/` | No recompilado; el instalador es del 10 de diciembre y **no incluye nada de esto** |
| Tus ajustes (`%LOCALAPPDATA%\Kuro`) | No se han tocado |

La diferencia con `HEAD` incluye trabajo anterior a esta sesión (fases 1 y 2 y otros cambios que ya estaban sin confirmar).

**Marcas:** ✅ probado en la app · ☑️ solo pruebas automáticas o sin probar · ⚠️ limitación.

## 2. Lo que se ha construido

### 2.1 Autocompletado con IA local (FIM)
- ✅ Orden `ai_complete` sin streaming, 64 tokens, plazo de 1500 ms, cancelación real.
- ✅ Texto fantasma: `Tab` todo, `Ctrl+→` por palabras, `Esc` descarta, `Alt+\` / `Alt+º` fuerza.
- ✅ Modelo propio, plantillas FIM (Qwen, StarCoder, DeepSeek, Mellum, Codestral o a medida).
- ✅ Botón `AI` en la barra de estado (clic: activar; clic derecho: opciones).
- ☑️ Ollama y nube. La nube está apagada por defecto.
- ☑️ Pausa mientras trabaja el agente (apagada por defecto).
- Archivos: `fim.rs`, `fim-helpers.js`, `ghost-text.js`, `inline-ai.js`.

### 2.2 Conflictos, Git y Emmet
- ✅ Conflictos de merge: `Accept Current / Incoming / Both` y `Compare`.
- ✅ Marcas en el margen contra `HEAD` (añadida, modificada, eliminada).
- ✅ Emmet real en HTML, CSS y JSX.
- Archivos: `merge-helpers.js`, `merge-conflicts.js`, `git-gutter.js`, `completions/emmet.js`.

### 2.3 Servidor de lenguaje
- ✅ Apariciones del símbolo (lectura y escritura).
- ✅ Peek Definition (`Alt+F12`, menú Go y clic derecho).
- ✅ Inlay hints, con ajuste para apagarlos.
- ✅ Menú contextual propio en el editor.
- Archivo: `lsp-view.js`.

### 2.4 Ayudas visuales y codificaciones
- ✅ Guías de sangría, colores de paréntesis, barra fija de contexto; cada una apagable.
- ✅ Apertura y guardado de UTF-16 LE/BE y Windows-1252 sin cambiar bytes.
- Archivos: `editor-visuals.js`, `encoding.rs`.

### 2.5 Revisión del agente
- ✅ `Changed Files (N)`: aceptar o revertir por archivo o toda la tarea, con diff lado a lado.
- ✅ Plan comentable antes de ejecutar (siempre en `Request Review`; opcional en `Auto` y `Turbo`).
- Archivo: `review-helpers.js`.

## 3. Cómo se ha verificado

- **Pruebas automáticas:** `node --test tests/*.test.mjs` y `cargo test` en `src-tauri`.
- **App real:** `npm run app` con una carpeta de datos aparte, manejada con ratón y teclado simulados.
- **Modelos reales (LM Studio):** `lfm3-1.7b`, `lfm2.5-8b-a1b`, `qwen2.5-coder-1.5b`, `nanbeige4.3-3b`.
- **Servidor de lenguaje real:** solo `rust-analyzer`.
- **Agente en la app:** con un modelo simulado.

## 4. Mediciones de IA (RTX 3060 portátil, 6 GB)

| Modelo | Uso | Resultado |
|---|---|---|
| Qwen2.5-Coder 1.5B (Q6_K) | Autocompletado | 0,1–0,7 s en caliente, ~7 s la primera vez. Completó bien en 8 casos cortos |
| Nanbeige4.3 3B (Q4_K_M) | Agente | Usó bien las herramientas en una tarea pequeña, ~9 tok/s, 4–18 s por paso |
| LFM (los tres) | Autocompletado | No hacen FIM |

Qwen (contexto 4096) y Nanbeige (8192) a la vez ocupan 5,9 de 6 GB.

## 5. Fallos encontrados al probar en la app (todos corregidos)

Las pruebas automáticas no detectaron ninguno.

| Fallo | Causa |
|---|---|
| El autocompletado no arrancaba con el modelo sin cargar | Cortar a 1500 ms cancelaba la carga en LM Studio |
| Se sugería charla o la función entera | Modelos sin FIM |
| La línea del cursor perdía su marca de Git | El resaltado de línea la tapaba |
| `Alt+F12` fallaba nada más abrir un proyecto | `rust-analyzer` aún indexando |
| El plan comentable no aparecía | `set_plan` no recibía sus parámetros |
| Un archivo aceptado seguía pendiente | Estado mal asignado |

## 6. Riesgos y limitaciones

**Importantes**
- ⚠️ **Sin commit.** Un error borraría todo el trabajo sin vuelta atrás.
- ⚠️ Tu `settings.json` tiene `defaultPermissions: turbo`. En Turbo el agente no pide el plan salvo que actives "Review Plan First".
- ⚠️ La vista web de la app se cerró sola una vez, al enviar una tarea al agente con un `Ctrl+Enter` simulado. No se repitió y **no se encontró la causa**.
- ⚠️ El plan comentable no se ha probado con un modelo real. Un modelo que no llame a `set_plan` queda bloqueado para editar en `Request Review`.

**Menores**
- En la nube, una petición FIM en curso no se puede cortar; se descarta el resultado.
- Archivos que no son UTF-8: sin marcas de Git y fuera de la búsqueda del proyecto.
- UTF-16 sin BOM solo se reconoce en texto occidental; otras codificaciones antiguas (Shift-JIS) se leen como Windows-1252.
- Con finales de línea mezclados y sin ser UTF-8, el archivo se abre en solo lectura.
- El menú contextual de Kuro sustituye al del navegador.
- Las marcas de Git tras un commit hecho fuera se comprobaron pulsando refrescar, no solas.

## 7. Dependencias añadidas

| Paquete | Cómo entró |
|---|---|
| `emmet` 2.4.11 y 3 de `@emmetio` (MIT) | Descargados de npm con tu permiso |
| `encoding_rs` 0.8.44 | Ya estaba en la caché. Su entrada en `Cargo.lock` se añadió **a mano**, con su suma de comprobación |

Conviene revisar `Cargo.lock` la próxima vez que haya conexión (`cargo build` debería aceptarlo sin cambios).

## 8. Lo que falta

- **Editor:** minimapa, más de dos paneles, vista previa de HTML.
- **Lenguajes:** probar TypeScript, Python, C/C++, Go y demás (ningún servidor instalado). PHP, Ruby, Kotlin, Lua, Vue y Svelte no están registrados.
- **Depuración:** Node, Go y C/C++. Faltan adaptadores para probar Python y Rust.
- **Herramientas:** explorador de pruebas, linters y formateadores externos, terminales divididas.
- **Agente:** varios agentes en paralelo, cliente MCP, navegador.
- **Aplicación:** accesibilidad e idioma de la interfaz.

**Sin probar en la app:** Git push y pull, depurador, varias ventanas, arrastrar y soltar, vista dividida.

## 9. Documentación desactualizada

- `AGENTS.md` dice que no existen renombrar ni formatear, y que la fase 6 está pendiente.
- `FUNCIONES_KURO.md` marca como faltantes funciones que ya están.

## 10. Siguientes pasos recomendados

1. **Hacer commit** (o varios, por bloque).
2. Probar el agente con Nanbeige en la app, incluido el plan.
3. Recompilar (`npm run dist`) y usarlo unos días.
4. Actualizar `AGENTS.md`.
5. Decidir qué entra en la siguiente fase.
