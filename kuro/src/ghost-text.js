// Texto fantasma: estado, dibujo, atajos y el ViewPlugin que pide el completado.

import { language } from '@codemirror/language';
import { EditorState, Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view';
import { advanceGhost, buildRequest, cleanCompletion, contextWindow, createFimCache, debounceFor, nextWord, preamble, PREFIX_CHARS, SUFFIX_CHARS } from './fim-helpers.js';

/** Lo rellena inline-ai.js. Sin él no se pide nada a ningún modelo. */
export const inlineProvider = {
  /** (docId, lenguajeBajoElCursor, manual) → configuración, o null si no toca pedir. */
  config: null,
  /** (state) → id del documento de ese estado. */
  docId: null,
  /** (docId) → { language, related: [{ name, text }] } */
  document: null,
  request: null,
  cancel: null,
  status: () => {},
  /** Aviso visible; solo para el disparo manual. */
  notify: () => {},
};

export const setGhost = StateEffect.define();

export const ghostField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGhost)) return effect.value;
    }
    if (!value) return null;
    if (tr.docChanged) {
      const changes = [];
      tr.changes.iterChanges((from, to, _a, _b, inserted) => changes.push({ from, to, inserted: inserted.toString() }));
      const [change] = changes;
      return changes.length === 1 ? advanceGhost(value, change.from, change.to, change.inserted) : null;
    }
    return tr.selection && tr.state.selection.main.head !== value.pos ? null : value;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) =>
      value ? Decoration.set([Decoration.widget({ widget: new GhostWidget(value.text), side: 1 }).range(value.pos)]) : Decoration.none,
    ),
});

class GhostWidget extends WidgetType {
  constructor(text) {
    super();
    this.text = text;
  }
  eq(other) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-ghost';
    span.textContent = this.text;
    span.style.cssText = 'opacity:0.45;font-style:italic;pointer-events:none;white-space:pre;';
    return span;
  }
}

function insert(view, ghost, text) {
  const rest = ghost.text.slice(text.length);
  view.dispatch({
    changes: { from: ghost.pos, insert: text },
    selection: { anchor: ghost.pos + text.length },
    effects: setGhost.of(rest ? { pos: ghost.pos + text.length, text: rest } : null),
    userEvent: 'input.complete',
    scrollIntoView: true,
  });
  return true;
}

export function acceptGhost(view) {
  const ghost = view.state.field(ghostField, false);
  return ghost ? insert(view, ghost, ghost.text) : false;
}

export function acceptGhostWord(view) {
  const ghost = view.state.field(ghostField, false);
  return ghost ? insert(view, ghost, nextWord(ghost.text)) : false;
}

export function dismissGhost(view) {
  if (!view.state.field(ghostField, false)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  return true;
}

/** Lenguaje del nodo bajo el cursor (HTML con <script>, Markdown con bloques…). */
export function cursorLanguage(state, pos, fallback = '') {
  const source = state.languageDataAt('autocomplete', pos).find((s) => s.kuroSnippets);
  return source?.kuroSnippets ?? fallback.toLowerCase();
}

const requester = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.timer = null;
      this.seq = 0;
      this.pending = false;
      this.cache = createFimCache();
    }

    update(update) {
      if (update.startState.field(ghostField) && !update.state.field(ghostField)) inlineProvider.status('inactive');
      if (!update.docChanged && !update.selectionSet) return;
      const typed = update.transactions.some((tr) => tr.isUserEvent('input') || tr.isUserEvent('delete'));
      this.stop();
      // Aceptar por palabras o teclear lo que ya se sugería no pide nada nuevo.
      if (!typed || update.state.field(ghostField) || update.transactions.some((tr) => tr.isUserEvent('input.complete'))) return;
      const head = update.state.selection.main.head;
      const wait = debounceFor(update.state.sliceDoc(Math.max(0, head - 1), head));
      this.timer = setTimeout(() => this.run(false), wait);
    }

    /** Cancela la espera y la petición en vuelo. */
    stop() {
      clearTimeout(this.timer);
      this.seq += 1;
      if (!this.pending) return;
      this.pending = false;
      inlineProvider.cancel?.();
      inlineProvider.status('inactive');
    }

    async run(manual) {
      const { state } = this.view;
      const { main, ranges } = state.selection;
      const head = main.head;
      if (state.facet(EditorState.readOnly) || ranges.length > 1 || !main.empty) return;
      const docId = inlineProvider.docId?.(state);
      const info = inlineProvider.document?.(docId) ?? { language: state.facet(language)?.name ?? '', related: [] };
      const target = cursorLanguage(state, head, info.language);
      const cfg = inlineProvider.config?.(docId, target, manual);
      if (!cfg) return;

      const { prefix, suffix } = contextWindow(state.sliceDoc(Math.max(0, head - PREFIX_CHARS - 1), head), state.sliceDoc(head, head + SUFFIX_CHARS));
      if (!prefix.trim()) return;
      const key = `${docId}\u0000${target}\u0000${cfg.provider}\u0000${cfg.model}`;
      const slice = (from, to) => state.sliceDoc(from, to);
      const cached = manual ? null : this.cache.get(key, head, slice);
      if (cached) return this.show(head, cached);

      const comment = state.languageDataAt('commentTokens', head)[0];
      const { body, stop } = buildRequest(cfg, { prefix, suffix, header: preamble(info.related, comment) });
      const seq = (this.seq += 1);
      this.pending = true;
      inlineProvider.status('thinking');
      let raw;
      try {
        raw = await inlineProvider.request(cfg.provider, body);
      } catch (error) {
        if (seq !== this.seq) return;
        this.pending = false;
        // 'cancelled': lo cortó otro (el agente empezó); el estado ya está puesto.
        if (String(error) === 'cancelled') return;
        // 'loading': el backend está cargando el modelo; no es un fallo.
        if (String(error) === 'loading') inlineProvider.status('loading', 'The model is loading; suggestions start when it is ready');
        else inlineProvider.status('error', String(error));
        return;
      }
      if (seq !== this.seq || this.view.state.doc !== state.doc || this.view.state.selection.main.head !== head) return;
      this.pending = false;
      const text = cleanCompletion(raw, { prefix, suffix, language: target, stop });
      if (!text) {
        inlineProvider.status('inactive', 'The last reply was discarded: it was not usable code for this position');
        if (manual) inlineProvider.notify('AI COMPLETION · NO USABLE SUGGESTION');
        return;
      }
      this.cache.put(key, head, state.sliceDoc(Math.max(0, head - 200), head), state.sliceDoc(head, head + 100), text);
      this.show(head, text);
    }

    show(pos, text) {
      this.view.dispatch({ effects: setGhost.of({ pos, text }) });
      inlineProvider.status('ready');
    }

    destroy() {
      this.stop();
    }
  },
);

/** `Alt+\`: borra lo que hubiera y pide de nuevo, sin espera ni caché. */
export function triggerInline(view) {
  const plugin = view.plugin(requester);
  if (!plugin) return false;
  plugin.stop();
  plugin.cache.clear();
  dismissGhost(view);
  plugin.run(true);
  return true;
}

export const inlineCompletion = [
  ghostField,
  requester,
  Prec.high(
    keymap.of([
      { key: 'Escape', run: dismissGhost },
      { key: 'Ctrl-ArrowRight', run: acceptGhostWord },
    ]),
  ),
];

