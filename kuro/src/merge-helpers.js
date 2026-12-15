// Conflictos de merge: parseo y resolución sobre una lista de líneas. Sin DOM.

const START = /^<{7}(?: |$)/;
const BASE = /^\|{7}(?: |$)/; // estilo diff3
const MIDDLE = /^={7}$/;
const END = /^>{7}(?: |$)/;

/**
 * Cada conflicto: { start, base, middle, end } con índices de línea (desde 0) de los marcadores;
 * `base` es null sin estilo diff3. Un bloque incompleto se ignora.
 */
export function parseConflicts(lines) {
  const found = [];
  let open = null;
  let index = 0;
  for (const line of lines) {
    if (START.test(line)) open = { start: index, base: null, middle: null, end: null };
    else if (open && open.middle === null && BASE.test(line)) open.base = index;
    else if (open && open.middle === null && MIDDLE.test(line)) open.middle = index;
    else if (open && open.middle !== null && END.test(line)) {
      open.end = index;
      found.push(open);
      open = null;
    }
    index += 1;
  }
  return found;
}

/** `choice`: 'current', 'incoming' o 'both'. Devuelve las líneas que sustituyen al bloque entero. */
export function resolveConflict(lines, conflict, choice) {
  const current = lines.slice(conflict.start + 1, conflict.base ?? conflict.middle);
  const incoming = lines.slice(conflict.middle + 1, conflict.end);
  if (choice === 'current') return current;
  if (choice === 'incoming') return incoming;
  return [...current, ...incoming];
}

/** El archivo entero con un lado de ese conflicto, para compararlos en paralelo. */
export function conflictSide(lines, conflict, choice) {
  return [...lines.slice(0, conflict.start), ...resolveConflict(lines, conflict, choice), ...lines.slice(conflict.end + 1)].join('\n');
}
