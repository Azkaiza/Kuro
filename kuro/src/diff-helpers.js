// Diferencia por líneas (Myers) y alineación para verla en paralelo. Sin DOM.

const MAX_DISTANCE = 2000;

const lines = (text) => (text ? text.replace(/\n$/, '').split('\n') : []);

/** Operaciones sobre el tramo central: '=' común, '-' solo en a, '+' solo en b. */
function myers(a, b) {
  const max = Math.min(a.length + b.length, MAX_DISTANCE);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      v[offset + k] = x;
      if (x >= a.length && x - k >= b.length) return backtrack(trace, a.length, b.length);
    }
  }
  // Demasiado distintos: se muestra como bloque sustituido.
  return [...a.map(() => '-'), ...b.map(() => '+')];
}

function backtrack(trace, n, m) {
  const ops = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const v = trace[d];
    const at = (k) => v[k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > (down ? prevX : prevX + 1) && y > (down ? prevY + 1 : prevY)) {
      ops.push('=');
      x -= 1;
      y -= 1;
    }
    ops.push(down ? '+' : '-');
    x = prevX;
    y = prevY;
  }
  while (x > 0) {
    ops.push('=');
    x -= 1;
  }
  return ops.reverse();
}

/**
 * Filas alineadas: `left[i]` y `right[i]` van a la misma altura. `type` es 'same', 'del', 'add'
 * o 'gap' (relleno). `changes` marca la primera fila de cada bloque distinto.
 */
export function alignRows(before, after) {
  const a = lines(before);
  const b = lines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const ops = [...Array(head).fill('='), ...myers(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...Array(tail).fill('=')];

  const left = [];
  const right = [];
  const changes = [];
  let i = 0;
  let j = 0;
  let removed = [];
  let added = [];
  const flush = () => {
    if (!removed.length && !added.length) return;
    changes.push(left.length);
    for (let row = 0; row < Math.max(removed.length, added.length); row += 1) {
      left.push(removed[row] ?? { n: null, text: '', type: 'gap' });
      right.push(added[row] ?? { n: null, text: '', type: 'gap' });
    }
    removed = [];
    added = [];
  };
  for (const op of ops) {
    if (op === '-') removed.push({ n: i + 1, text: a[i++], type: 'del' });
    else if (op === '+') added.push({ n: j + 1, text: b[j++], type: 'add' });
    else {
      flush();
      left.push({ n: i + 1, text: a[i++], type: 'same' });
      right.push({ n: j + 1, text: b[j++], type: 'same' });
    }
  }
  flush();
  return { left, right, changes };
}

/**
 * Líneas de `after` que difieren de `before`: número (desde 1) → 'added', 'modified' o
 * 'deleted' (algo se borró justo encima; al final del archivo, en la última línea).
 */
export function lineMarks(before, after) {
  const marks = new Map();
  const { left, right, changes } = alignRows(before, after);
  const total = right.reduce((count, row) => (row.n === null ? count : row.n), 0);
  for (const start of changes) {
    let gone = 0;
    let row = start;
    for (; row < right.length && left[row].type !== 'same'; row += 1) {
      if (right[row].type === 'add') marks.set(right[row].n, left[row].type === 'del' ? 'modified' : 'added');
      else gone += 1;
    }
    if (!gone || (right[start].type === 'add')) continue;
    const next = right[row]?.n ?? total;
    if (next) marks.set(next, 'deleted');
  }
  return marks;
}
