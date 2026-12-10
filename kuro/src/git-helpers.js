// Partir un diff en bloques que se puedan preparar por separado. Sin DOM.

/** Cada elemento es { label, patch }: la cabecera del archivo más un solo bloque. */
export function splitHunks(diff) {
  const lines = String(diff).split('\n');
  const first = lines.findIndex((line) => line.startsWith('@@'));
  if (first < 0) return [];
  const header = lines.slice(0, first);
  // Un renombrado llevaría su cabecera en cada bloque y no se podría repetir.
  if (header.some((line) => line.startsWith('rename '))) return [];
  const hunks = [];
  for (const line of lines.slice(first)) {
    if (line.startsWith('@@')) hunks.push([line]);
    else if (line.startsWith('diff --git')) break;
    else hunks.at(-1).push(line);
  }
  return hunks.map((body) => {
    while (body.at(-1) === '') body.pop();
    const changed = body.slice(1).find((line) => /^[+-]/.test(line)) ?? '';
    return { label: `${body[0].match(/^@@[^@]*@@/)?.[0] ?? body[0]}  ${changed}`, patch: [...header, ...body].join('\n') + '\n' };
  });
}
