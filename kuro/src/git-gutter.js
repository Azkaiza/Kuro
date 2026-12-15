// Marcas de Git en el margen: líneas añadidas, modificadas y eliminadas respecto a HEAD.

import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { EditorView, gutter, GutterMarker, ViewPlugin } from '@codemirror/view';
import { lineMarks } from './diff-helpers.js';

const WAIT = 300;
const MAX_CHARS = 1_000_000;

/** Lo rellena git.js: (state) → Promise con el texto de HEAD, o null si no hay que marcar nada. */
export const gitGutterHooks = { base: null };

class ChangeMarker extends GutterMarker {
  constructor(type) {
    super();
    this.type = type;
  }
  eq(other) {
    return other.type === this.type;
  }
  // Elemento propio: el fondo de la línea activa taparía un color puesto en la celda del margen.
  toDOM() {
    const bar = document.createElement('div');
    bar.className = `cm-git-${this.type}`;
    return bar;
  }
}
const MARKERS = { added: new ChangeMarker('added'), modified: new ChangeMarker('modified'), deleted: new ChangeMarker('deleted') };

const setMarks = StateEffect.define();
const marksField = StateField.define({
  create: () => RangeSet.empty,
  update(set, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setMarks)) return effect.value;
    }
    // Mientras se recalcula, las marcas siguen a su línea.
    return set.map(tr.changes);
  },
});

export function markSet(doc, marks) {
  const ranges = [...marks]
    .filter(([number]) => number >= 1 && number <= doc.lines)
    .map(([number, type]) => MARKERS[type].range(doc.line(number).from));
  return RangeSet.of(ranges, true);
}

const live = new Set();
/** Tras un commit, checkout, stash… hay que volver a leer HEAD. */
export const refreshGitGutters = () => live.forEach((plugin) => plugin.schedule(0));

const watcher = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.timer = null;
      this.seq = 0;
      live.add(this);
      this.schedule(WAIT);
    }
    update(update) {
      if (update.docChanged) this.schedule(WAIT);
    }
    schedule(wait) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run().catch(() => {}), wait);
    }
    async run() {
      const seq = (this.seq += 1);
      const before = await gitGutterHooks.base?.(this.view.state);
      if (seq !== this.seq) return;
      // El documento se lee después de la espera: es el de ahora.
      const { doc } = this.view.state;
      const marks = before == null || doc.length > MAX_CHARS ? new Map() : lineMarks(before, doc.toString());
      this.view.dispatch({ effects: setMarks.of(markSet(doc, marks)) });
    }
    destroy() {
      clearTimeout(this.timer);
      this.seq += 1;
      live.delete(this);
    }
  },
);

const theme = EditorView.baseTheme({
  '.cm-git-gutter': { width: '4px', marginLeft: '2px' },
  '.cm-git-added': { height: '100%', backgroundColor: '#2e9e6b' },
  '.cm-git-modified': { height: '100%', backgroundColor: '#3b82d6' },
  // Una línea borrada no tiene hueco propio: un trazo corto arriba de la siguiente.
  '.cm-git-deleted': { height: '3px', backgroundColor: 'var(--accent-vermilion)' },
});

export const gitGutter = [marksField, watcher, gutter({ class: 'cm-git-gutter', markers: (view) => view.state.field(marksField) }), theme];
