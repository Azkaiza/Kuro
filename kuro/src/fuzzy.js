// Puntuación de la paleta y de «ir a archivo». Menor = mejor; null si no coincide.

const isWordStart = (text, i) => i === 0 || /[\s/\\._:-]/.test(text[i - 1]) || (/[a-z0-9]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));

/** ¿Quedan `rest` en orden a partir de `from`? */
function follows(haystack, rest, from) {
  for (const char of rest) {
    const at = haystack.indexOf(char, from);
    if (at < 0) return false;
    from = at + 1;
  }
  return true;
}

export function fuzzy(text, query) {
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase().replaceAll(' ', '');
  const length = haystack.length / 1000;
  if (!needle) return length;
  const exact = haystack.indexOf(needle);
  if (exact >= 0) return -1000 - (isWordStart(text, exact) ? 100 : 0) + exact / 100 + length;

  let from = 0;
  let score = 0;
  for (let i = 0; i < needle.length; i += 1) {
    let at = haystack.indexOf(needle[i], from);
    if (at < 0) return null;
    // Si la letra no es contigua, mejor un principio de palabra que deje sitio al resto.
    if (!(i && at === from)) {
      for (let next = at; next >= 0; next = haystack.indexOf(needle[i], next + 1)) {
        if (isWordStart(text, next) && follows(haystack, needle.slice(i + 1), next + 1)) {
          at = next;
          break;
        }
      }
    }
    if (i && at === from) score -= 4;
    else score += Math.min(at - from, 10);
    if (isWordStart(text, at)) score -= 6;
    from = at + 1;
  }
  return score + length;
}
