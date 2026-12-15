// Lo que el servidor de lenguaje dibuja en el editor: apariciones del símbolo, pistas en línea
// y «peek» de definición. Sin Tauri: las peticiones las pone lsp.js.

import { Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from '@codemirror/view';

export const lspViewHooks = {
  /** (state, position) → Promise con el resultado de documentHighlight, o null. */
  highlights: null,
  /** (state, range) → Promise con el resultado de inlayHint, o null. */
  inlayHints: null,
  inlayEnabled: () => true,
};

/* ---------- Posiciones ---------- */
const offsetOf = (doc, position) => {
  if (position.line >= doc.lines) return doc.length;
  const line = doc.line(position.line + 1);
  return Math.min(line.from + position.character, line.to);
};
const positionOf = (doc, offset) => {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
};

/** `kind` de LSP: 2 lectura, 3 escritura; 1 o nada, texto. */
export function parseHighlights(result, doc) {
  return (Array.isArray(result) ? result : [])
    .filter((item) => item?.range)
    .map(({ range, kind }) => ({ from: offsetOf(doc, range.start), to: offsetOf(doc, range.end), kind: kind === 3 ? 'write' : 'read' }))
    .filter((item) => item.to > item.from)
    .sort((a, b) => a.from - b.from);
}

/** `kind` 2 es un nombre de parámetro: va antes del argumento, con el cursor detrás de la pista. */
export function parseInlayHints(result, doc) {
  return (Array.isArray(result) ? result : [])
    .filter((hint) => hint?.position && hint.position.line < doc.lines)
    .map((hint) => {
      const label = (Array.isArray(hint.label) ? hint.label.map((part) => part.value).join('') : String(hint.label ?? '')).trim();
      return {
        pos: offsetOf(doc, hint.position),
        label: label.length > 40 ? `${label.slice(0, 39)}…` : label,
        side: hint.kind === 2 ? -1 : 1,
        padLeft: hint.paddingLeft === true,
        padRight: hint.paddingRight === true,
      };
    })
    .filter((hint) => hint.label)
    .sort((a, b) => a.pos - b.pos || a.side - b.side);
}

/* ---------- Apariciones ---------- */
export const setOccurrences = StateEffect.define();
const marks = { read: Decoration.mark({ class: 'cm-occurrence' }), write: Decoration.mark({ class: 'cm-occurrence cm-occurrence-write' }) };

export const occurrenceField = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setOccurrences)) return Decoration.set(effect.value.map((item) => marks[item.kind].range(item.from, item.to)), true);
    }
    let next = set.map(tr.changes);
    // Si el cursor sale de las apariciones, se quitan sin esperar al servidor.
    if (tr.selection && next.size) {
      const { head } = tr.state.selection.main;
      let inside = false;
      next.between(head, head, () => {
        inside = true;
      });
      if (!inside) next = Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/* ---------- Pistas en línea ---------- */
class HintWidget extends WidgetType {
  constructor(hint) {
    super();
    this.hint = hint;
  }
  eq(other) {
    return other.hint.label === this.hint.label && other.hint.padLeft === this.hint.padLeft && other.hint.padRight === this.hint.padRight;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = `cm-inlay${this.hint.padLeft ? ' cm-inlay-left' : ''}${this.hint.padRight ? ' cm-inlay-right' : ''}`;
    span.textContent = this.hint.label;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  // El clic sobre la pista coloca el cursor como si fuera el texto de al lado.
  ignoreEvent() {
    return false;
  }
}

export const setInlayHints = StateEffect.define();
export const inlayField = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setInlayHints)) {
        return Decoration.set(effect.value.map((hint) => Decoration.widget({ widget: new HintWidget(hint), side: hint.side }).range(hint.pos)), true);
      }
    }
    return set.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/* ---------- Peticiones ---------- */
const live = new Set();
/** Servidor listo, fin de indexado o cambio de ajuste. */
export const refreshLspViews = () => live.forEach((plugin) => plugin.refresh());

const requester = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.timers = {};
      this.seq = { highlight: 0, inlay: 0 };
      live.add(this);
      this.refresh();
    }
    update(update) {
      if (update.docChanged || update.selectionSet) this.later('highlight', 200);
      if (update.docChanged || update.viewportChanged) this.later('inlay', 300);
    }
    refresh() {
      this.later('highlight', 200);
      this.later('inlay', 100);
    }
    later(kind, wait) {
      clearTimeout(this.timers[kind]);
      this.seq[kind] += 1;
      this.timers[kind] = setTimeout(() => this[kind]().catch(() => {}), wait);
    }
    async highlight() {
      const seq = this.seq.highlight;
      const { state } = this.view;
      const { main } = state.selection;
      const result = main.empty && state.wordAt(main.head) ? await lspViewHooks.highlights?.(state, positionOf(state.doc, main.head)) : null;
      if (seq !== this.seq.highlight) return;
      const found = parseHighlights(result, state.doc);
      if (found.length || this.view.state.field(occurrenceField).size) this.view.dispatch({ effects: setOccurrences.of(found) });
    }
    async inlay() {
      const seq = this.seq.inlay;
      const { state, viewport } = this.view;
      // Solo lo que está a la vista.
      const range = { start: positionOf(state.doc, viewport.from), end: positionOf(state.doc, viewport.to) };
      const result = lspViewHooks.inlayEnabled() ? await lspViewHooks.inlayHints?.(state, range) : [];
      // Sin respuesta (indexando, error) se conservan las que había.
      if (seq !== this.seq.inlay || result == null) return;
      const found = parseInlayHints(result, state.doc);
      if (found.length || this.view.state.field(inlayField).size) this.view.dispatch({ effects: setInlayHints.of(found) });
    }
    destroy() {
      for (const kind of Object.keys(this.timers)) clearTimeout(this.timers[kind]);
      this.seq = { highlight: -1, inlay: -1 };
      live.delete(this);
    }
  },
);

/* ---------- Peek de definición ---------- */
const BEFORE = 3;
const AFTER = 12;

/** Trozo del archivo alrededor de la línea `target` (desde 1). */
export function peekSlice(text, target) {
  const all = text.split(/\r?\n/);
  const line = Math.min(Math.max(target, 1), all.length);
  const first = Math.max(1, line - BEFORE);
  return { first, target: line, lines: all.slice(first - 1, line + AFTER) };
}

export const setPeek = StateEffect.define();

export function closePeek(view) {
  if (!view.state.field(peekField, false)) return false;
  view.dispatch({ effects: setPeek.of(null) });
  view.focus?.();
  return true;
}

class PeekWidget extends WidgetType {
  constructor(peek) {
    super();
    this.peek = peek;
  }
  eq(other) {
    return other.peek.id === this.peek.id;
  }
  toDOM(view) {
    const { title, first, target, lines, open } = this.peek;
    const box = document.createElement('div');
    box.className = 'cm-peek';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', `Definition in ${title}`);
    const head = document.createElement('div');
    head.className = 'cm-peek-head';
    const name = document.createElement('span');
    name.textContent = title;
    const button = (label, run) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.textContent = label;
      node.addEventListener('click', run);
      return node;
    };
    head.append(
      name,
      button('Open File', () => {
        closePeek(view);
        open?.();
      }),
      button('Close (Esc)', () => closePeek(view)),
    );
    const code = document.createElement('div');
    code.className = 'cm-peek-code';
    code.tabIndex = 0;
    lines.forEach((text, index) => {
      const row = document.createElement('div');
      row.className = first + index === target ? 'cm-peek-line cm-peek-target' : 'cm-peek-line';
      const number = document.createElement('span');
      number.className = 'cm-peek-number';
      number.textContent = String(first + index);
      row.append(number, document.createTextNode(text));
      code.append(row);
    });
    box.append(head, code);
    // El editor ignora las teclas del widget: Esc se atiende aquí.
    box.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closePeek(view);
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

let peekId = 0;
export const peekField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPeek)) return effect.value && { ...effect.value, id: (peekId += 1) };
    }
    return value && { ...value, pos: tr.changes.mapPos(value.pos, 1) };
  },
  provide: (field) =>
    EditorView.decorations.from(field, (peek) =>
      peek ? Decoration.set([Decoration.widget({ widget: new PeekWidget(peek), block: true, side: 1 }).range(peek.pos)]) : Decoration.none,
    ),
});

/** Abre el recuadro bajo la línea de `at`. */
export function openPeek(view, at, peek) {
  view.dispatch({ effects: setPeek.of({ ...peek, pos: view.state.doc.lineAt(at).to }) });
}

const theme = EditorView.baseTheme({
  '.cm-occurrence': { backgroundColor: 'color-mix(in srgb, #3b82d6 14%, transparent)', borderRadius: '2px' },
  '.cm-occurrence-write': { backgroundColor: 'color-mix(in srgb, #d6913b 22%, transparent)', textDecoration: 'underline', textUnderlineOffset: '3px' },
  '.cm-inlay': { color: 'var(--text-muted)', backgroundColor: 'var(--bg-subtle)', borderRadius: '3px', padding: '0 3px', fontSize: '0.85em', userSelect: 'none' },
  '.cm-inlay-left': { marginLeft: '4px' },
  '.cm-inlay-right': { marginRight: '4px' },
  '.cm-peek': { border: '1px solid var(--border-hairline)', borderLeft: '3px solid #3b82d6', borderRadius: '4px', margin: '4px 8px 4px 0', backgroundColor: 'var(--bg-surface)', whiteSpace: 'normal' },
  '.cm-peek-head': { display: 'flex', gap: '12px', alignItems: 'center', padding: '4px 10px', borderBottom: '1px solid var(--border-hairline)', fontFamily: 'Inter, sans-serif', fontSize: '11px' },
  '.cm-peek-head span': { marginRight: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  '.cm-peek-head button': { background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', color: 'var(--text-secondary)' },
  '.cm-peek-code': { maxHeight: '260px', overflow: 'auto', padding: '4px 0', userSelect: 'text' },
  '.cm-peek-line': { whiteSpace: 'pre', padding: '0 10px' },
  '.cm-peek-target': { backgroundColor: 'var(--bg-subtle)' },
  '.cm-peek-number': { display: 'inline-block', width: '40px', color: 'var(--text-secondary)', userSelect: 'none' },
});

export const lspView = [occurrenceField, inlayField, peekField, requester, Prec.high(keymap.of([{ key: 'Escape', run: closePeek }])), theme];
