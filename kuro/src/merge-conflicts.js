// Conflictos de merge en el editor: colores por lado y acciones encima de cada bloque.

import { EditorState, RangeSetBuilder, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { conflictSide, parseConflicts, resolveConflict } from './merge-helpers.js';

/** Lo rellena git.js, que sí puede abrir la vista de diferencias. */
export const mergeHooks = { compare: null };

const linesOf = (doc) => doc.toString().split('\n');

/** Cambio que deja el conflicto `index` resuelto, o null si ya no existe. */
export function resolveChange(state, index, choice) {
  const lines = linesOf(state.doc);
  const conflict = parseConflicts(lines)[index];
  if (!conflict) return null;
  const kept = resolveConflict(lines, conflict, choice);
  const from = state.doc.line(conflict.start + 1).from;
  const end = state.doc.line(conflict.end + 1).to;
  // Se lleva también el salto de línea final; si no queda nada en la última línea, el anterior.
  if (end < state.doc.length) return { from, to: end + 1, insert: kept.length ? `${kept.join('\n')}\n` : '' };
  return { from: !kept.length && from > 0 ? from - 1 : from, to: end, insert: kept.join('\n') };
}

function accept(view, index, choice) {
  const change = resolveChange(view.state, index, choice);
  // `merge.resolve`, no `input`: resolver no debe pedir un autocompletado.
  if (change) view.dispatch({ changes: change, userEvent: 'merge.resolve', scrollIntoView: true });
}

function compare(view, index) {
  const lines = linesOf(view.state.doc);
  const conflict = parseConflicts(lines)[index];
  if (!conflict) return;
  mergeHooks.compare?.(view.state, {
    before: conflictSide(lines, conflict, 'current'),
    after: conflictSide(lines, conflict, 'incoming'),
  });
}

const ACTIONS = [
  ['Accept Current', (view, index) => accept(view, index, 'current')],
  ['Accept Incoming', (view, index) => accept(view, index, 'incoming')],
  ['Accept Both', (view, index) => accept(view, index, 'both')],
  ['Compare', compare],
];

class ConflictActions extends WidgetType {
  constructor(index, readOnly) {
    super();
    this.index = index;
    this.readOnly = readOnly;
  }
  eq(other) {
    return other.index === this.index && other.readOnly === this.readOnly;
  }
  toDOM(view) {
    const bar = document.createElement('div');
    bar.className = 'cm-merge-actions';
    for (const [label, run] of ACTIONS) {
      if (this.readOnly && label !== 'Compare') continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      // Sin esto el editor movería el cursor antes del clic.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => run(view, this.index));
      bar.append(button);
    }
    return bar;
  }
  ignoreEvent() {
    return true;
  }
}

const line = (name) => Decoration.line({ class: `cm-merge-${name}` });
const marker = line('marker');
const current = line('current');
const base = line('base');
const incoming = line('incoming');

function decorate(state) {
  if (state.doc.length > 2_000_000) return Decoration.none;
  const conflicts = parseConflicts(state.doc.iterLines());
  const builder = new RangeSetBuilder();
  conflicts.forEach((conflict, index) => {
    for (let at = conflict.start; at <= conflict.end; at += 1) {
      const { from } = state.doc.line(at + 1);
      if (at === conflict.start) {
        builder.add(from, from, Decoration.widget({ widget: new ConflictActions(index, state.facet(EditorState.readOnly)), block: true, side: -1 }));
      }
      const isMarker = at === conflict.start || at === conflict.base || at === conflict.middle || at === conflict.end;
      const side = at > conflict.middle ? incoming : conflict.base !== null && at > conflict.base ? base : current;
      builder.add(from, from, isMarker ? marker : side);
    }
  });
  return builder.finish();
}

const conflictField = StateField.define({
  create: decorate,
  update: (value, tr) => (tr.docChanged ? decorate(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});

const theme = EditorView.baseTheme({
  '.cm-merge-current': { backgroundColor: 'color-mix(in srgb, #2e9e6b 16%, transparent)' },
  '.cm-merge-incoming': { backgroundColor: 'color-mix(in srgb, #3b82d6 16%, transparent)' },
  '.cm-merge-base': { backgroundColor: 'var(--bg-subtle)' },
  '.cm-merge-marker': { color: 'var(--text-secondary)', backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 70%, transparent)' },
  '.cm-merge-actions': { display: 'flex', gap: '12px', padding: '2px 0', fontFamily: 'Inter, sans-serif', fontSize: '11px' },
  '.cm-merge-actions button': { color: 'var(--text-secondary)', cursor: 'pointer', textDecoration: 'underline', background: 'none', border: 'none', padding: '0' },
  '.cm-merge-actions button:hover': { color: 'var(--text-primary)' },
});

export const mergeConflicts = [conflictField, theme];
