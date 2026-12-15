// Orquestador único del autocompletado. Prioridad: (1) servidor de lenguaje, (2) completado del
// paquete del lenguaje, (3) snippets, (4) palabras del documento solo si 1 y 2 no dan nada.

import { completeFromList, insertCompletionText, pickedCompletion } from '@codemirror/autocomplete';
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import c from './c.js';
import cssSnippets from './css.js';
import csharp, { csharpSupport } from './csharp.js';
import emmet from './emmet.js';
import html from './html.js';
import javascript from './javascript.js';
import python from './python.js';
import rust from './rust.js';
import sql from './sql.js';
import { inStringOrComment } from './shared.js';

export const languageCompletions = [c, cssSnippets, csharp, html, javascript, python, rust, sql, emmet];

/** Catálogo de lenguajes de Kuro: el de CodeMirror con C# propio y Markdown que analiza sus bloques. */
export const kuroLanguages = languages.map((description) => {
  const { name, alias, extensions, filename } = description;
  const replace = (load) => LanguageDescription.of({ name, alias, extensions, filename, load });
  if (name === 'C#') return replace(async () => csharpSupport);
  if (name === 'Markdown') return replace(() => import('@codemirror/lang-markdown').then((m) => m.markdown({ codeLanguages: kuroLanguages })));
  return description;
});

const LSP_WAIT = 2000;
const WORD = /[\p{L}\p{N}_$]*$/u;
const WINDOW = 50_000;

const startsWith = (option, typed) => option.label.toLowerCase().startsWith(typed.toLowerCase());

function documentWords(context) {
  const match = context.matchBefore(WORD);
  const from = match ? match.from : context.pos;
  if (from === context.pos && !context.explicit) return null;
  const start = Math.max(0, context.pos - WINDOW);
  const text = context.state.sliceDoc(start, Math.min(context.state.doc.length, context.pos + WINDOW));
  const found = new Set();
  for (const m of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu)) {
    const at = start + m.index;
    if (at <= context.pos && at + m[0].length >= context.pos) continue; // la que se está escribiendo
    found.add(m[0]);
    if (found.size >= 100) break;
  }
  return { from, options: [...found].map((label) => ({ label, type: 'text' })), validFor: /^[\p{L}\p{N}_$]*$/u };
}

/** Lleva una opción cuyo resultado empieza más adelante al inicio común de la lista. */
function rebase(option, prefix, boost) {
  if (!prefix) return { ...option, boost };
  const { apply } = option;
  const shift = prefix.length;
  return {
    ...option,
    boost,
    label: prefix + option.label,
    displayLabel: option.displayLabel ?? option.label,
    apply: (view, completion, from, to) => {
      if (typeof apply === 'function') return apply(view, option, from + shift, to);
      view.dispatch({ ...insertCompletionText(view.state, apply ?? option.label, from + shift, to), annotations: pickedCompletion.of(completion) });
    },
  };
}

const BOOST = {
  lsp: (b) => 50 + b / 2,
  native: (b) => 10 + b / 10,
  snippet: () => -10,
  word: () => -50,
};

const isValid = (validFor, text, from, to, state) => {
  if (typeof validFor === 'function') return validFor(text, from, to, state);
  return new RegExp(`^(?:${validFor.source})$`, validFor.flags).test(text);
};

function merge(context, parts) {
  const from = Math.min(...parts.map((p) => p.result.from));
  const seen = new Set();
  const options = [];
  for (const { tier, result } of parts) {
    const prefix = context.state.sliceDoc(from, result.from);
    for (const option of result.options) {
      // Se recorre por prioridad: el primero que llega se queda.
      const key = `${option.displayLabel ?? option.label}\u0000${option.type ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push(rebase(option, prefix, BOOST[tier](option.boost ?? 0)));
    }
  }
  return { from, options };
}

/**
 * `lsp(context)` devuelve el resultado del servidor o null; `userSnippets(state)` los del proyecto
 * por lenguaje.
 */
export function createCompletionSource({ lsp, userSnippets } = {}) {
  return async function kuroCompletion(context) {
    const { state, pos } = context;
    const sources = [...new Set(state.languageDataAt('autocomplete', pos))];
    const nativeSources = sources.filter((s) => !s.kuroSnippets);
    const run = (source) => Promise.resolve((Array.isArray(source) ? completeFromList(source) : source)(context)).catch(() => null);
    const usable = (result) => (result?.options.length ? result : null);

    let timer;
    const fromServer = lsp
      ? await Promise.race([
          Promise.resolve(lsp(context)).catch(() => null),
          new Promise((resolve) => {
            timer = setTimeout(resolve, LSP_WAIT, null);
          }),
        ])
      : null;
    clearTimeout(timer);

    const parts = [];
    if (usable(fromServer)) parts.push({ tier: 'lsp', result: fromServer });
    for (const result of await Promise.all(nativeSources.map(run))) {
      if (usable(result)) parts.push({ tier: 'native', result });
    }

    const plain = !inStringOrComment(state, pos);
    let withheld = null;
    if (plain) {
      // Las palabras solo entran si ni el servidor ni el paquete ofrecen algo para lo escrito.
      const matching = parts.flatMap((p) => p.result.options.filter((o) => startsWith(o, state.sliceDoc(p.result.from, pos))).map((o) => ({ option: o, from: p.result.from })));

      for (const source of sources.filter((s) => s.kuroSnippets)) {
        const result = await run(source);
        if (!result) continue;
        if (usable(result)) parts.push({ tier: 'snippet', result });
        const own = userSnippets && !source.kuroEmmet ? (await userSnippets(state))?.[source.kuroSnippets] : null;
        if (own?.length) parts.push({ tier: 'snippet', result: { ...result, options: own } });
      }

      if (matching.length) withheld = matching;
      else {
        const words = documentWords(context);
        if (usable(words)) parts.push({ tier: 'word', result: words });
      }
    }
    if (context.aborted || !parts.length) return null;

    const merged = merge(context, parts);
    if (parts.every((p) => p.result.validFor)) {
      merged.validFor = (text, from, to, current) =>
        parts.every((p) => isValid(p.result.validFor, text.slice(p.result.from - merged.from), p.result.from, to, current)) &&
        // Si ya nada de lo anterior coincide, se vuelve a preguntar para ofrecer las palabras.
        (!withheld || withheld.some((w) => startsWith(w.option, text.slice(w.from - merged.from))));
    }
    return merged;
  };
}
