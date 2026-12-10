// Pure keybinding validation & normalization helpers (handles Ctrl-- and multi-chord sequences).

const MODS = new Set(['ctrl', 'alt', 'shift', 'meta', 'cmd', 'win']);

export function isValidChord(chord) {
  return (
    typeof chord === 'string' &&
    chord.trim().length > 0 &&
    !/\s{2,}/.test(chord) &&
    !/^-/.test(chord.trim())
  );
}

function normalizeSingle(single) {
  const s = single.trim();
  const mods = [];
  let rest = s;
  while (true) {
    const idx = rest.indexOf('-');
    if (idx <= 0) break;
    const head = rest.slice(0, idx).toLowerCase();
    if (!MODS.has(head)) break;
    mods.push(head === 'cmd' || head === 'win' ? 'meta' : head);
    rest = rest.slice(idx + 1);
  }
  const uniqueMods = [...new Set(mods)].sort();
  return [...uniqueMods, rest.toLowerCase()].join('-');
}

export function normalizeChord(chord) {
  return chord
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(normalizeSingle)
    .join(' ');
}
