// Ayudas visuales opcionales: guías de sangría, colores de paréntesis y barra de contexto fija.
// Apagada en los ajustes, ninguna llega a cargarse en el editor.

import { getIndentUnit, syntaxTree } from '@codemirror/language';
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';

/* ---------- Guías de sangría ---------- */
const columnsOf = (text, tabSize) => {
  let columns = 0;
  for (const char of text) {
    if (char === ' ') columns += 1;
    else if (char === '\t') columns += tabSize - (columns % tabSize);
    else return columns;
  }
  return null; // línea en blanco
};

/** Guías de la línea `number` (desde 1). Una línea en blanco sigue las de su bloque. */
export function guideCount(doc, number, unit, tabSize) {
  let columns = columnsOf(doc.line(number).text, tabSize);
  if (columns === null) {
    const near = (step) => {
      for (let at = number + step, seen = 0; at >= 1 && at <= doc.lines && seen < 100; at += step, seen += 1) {
        const found = columnsOf(doc.line(at).text, tabSize);
        if (found !== null) return found;
      }
      return 0;
    };
    columns = Math.min(near(-1), near(1));
  }
  return Math.ceil(columns / unit);
}

function guides(view) {
  const builder = new RangeSetBuilder();
  const { state } = view;
  const unit = getIndentUnit(state);
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      const count = guideCount(state.doc, line.number, unit, state.tabSize);
      if (count) {
        builder.add(line.from, line.from, Decoration.line({ class: 'cm-guides', attributes: { style: `--guide-unit:${unit}ch;--guide-width:${count * unit}ch` } }));
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

/* ---------- Colores de paréntesis ---------- */
const BRACKETS = new Set(['(', ')', '[', ']', '{', '}']);
const holdsBracket = (node) => Boolean(node.getChild('(') || node.getChild('[') || node.getChild('{'));

/** Paréntesis de `from`…`to` con su profundidad según el árbol (los de cadenas y comentarios no salen). */
export function bracketDepths(state, from = 0, to = state.doc.length) {
  const found = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(ref) {
      if (!BRACKETS.has(ref.name)) return;
      let depth = 0;
      for (let node = ref.node.parent?.parent; node; node = node.parent) if (holdsBracket(node)) depth += 1;
      found.push({ from: ref.from, to: ref.to, depth });
    },
  });
  return found;
}

const colors = [0, 1, 2].map((index) => Decoration.mark({ class: `cm-bracket-${index}` }));

function brackets(view) {
  const builder = new RangeSetBuilder();
  for (const { from, to } of view.visibleRanges) {
    for (const bracket of bracketDepths(view.state, from, to)) builder.add(bracket.from, bracket.to, colors[bracket.depth % colors.length]);
  }
  return builder.finish();
}

const decorator = (build) =>
  ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = build(view);
      }
      update(update) {
        if (update.docChanged || update.viewportChanged || update.geometryChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );

/* ---------- Barra de contexto fija ---------- */
const SCOPE = /^(Function|Method|Class|Struct|Enum|Trait|Impl|Interface|Namespace|Mod)(Declaration|Definition|Item|Specifier)$|^(ArrowFunction|RuleSet|Element)$|^(If|For|While|Switch|Try|With)Statement$|^(If|For|While|Loop|Match)Expression$/;
const MAX_ROWS = 3;

/** Encabezados, de fuera adentro, de los bloques que contienen la línea de `pos` y empiezan antes. */
export function stickyScopes(state, pos) {
  const line = state.doc.lineAt(pos);
  const start = line.from + /^\s*/.exec(line.text)[0].length;
  const rows = new Map();
  for (let node = syntaxTree(state).resolveInner(start, 1); node; node = node.parent) {
    if (!SCOPE.test(node.name)) continue;
    const head = state.doc.lineAt(node.from);
    if (head.number < line.number) rows.set(head.number, { number: head.number, from: head.from, text: head.text });
  }
  return [...rows.values()].sort((a, b) => a.number - b.number).slice(-MAX_ROWS);
}

const stickyScroll = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.shown = '';
      this.dom = document.createElement('div');
      this.dom.className = 'cm-sticky';
      this.dom.hidden = true;
      view.dom.append(this.dom);
      this.onScroll = () => this.measure();
      view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true });
      this.measure();
    }
    update(update) {
      if (update.docChanged || update.geometryChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.measure();
    }
    measure() {
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          const height = view.scrollDOM.scrollTop - view.documentPadding.top;
          const rows = height > 0 ? stickyScopes(view.state, view.lineBlockAtHeight(height).from) : [];
          const gutters = view.dom.querySelector('.cm-gutters');
          return { rows, top: view.scrollDOM.offsetTop, gutter: gutters?.offsetWidth ?? 0 };
        },
        write: ({ rows, top, gutter }) => this.draw(rows, top, gutter),
      });
    }
    draw(rows, top, gutter) {
      this.dom.style.top = `${top}px`;
      this.dom.hidden = !rows.length;
      const key = `${gutter}|${rows.map((row) => `${row.number}:${row.text}`).join('\n')}`;
      if (key === this.shown) return;
      this.shown = key;
      this.dom.replaceChildren(
        ...rows.map((row) => {
          const node = document.createElement('button');
          node.type = 'button';
          node.className = 'cm-sticky-row';
          const number = document.createElement('span');
          number.style.width = `${gutter}px`;
          number.textContent = String(row.number);
          node.append(number, document.createTextNode(row.text));
          node.addEventListener('click', () => {
            this.view.dispatch({ selection: { anchor: row.from }, effects: EditorView.scrollIntoView(row.from, { y: 'start' }) });
            this.view.focus();
          });
          return node;
        }),
      );
    }
    destroy() {
      this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
      this.dom.remove();
    }
  },
  // Sin este margen, al subir con el cursor quedaría escondido detrás de la barra.
  { provide: (plugin) => EditorView.scrollMargins.of((view) => ({ top: view.plugin(plugin)?.dom.offsetHeight ?? 0 })) },
);

const theme = EditorView.baseTheme({
  '.cm-guides': {
    backgroundImage: 'repeating-linear-gradient(to right, var(--border-hairline) 0 1px, transparent 1px var(--guide-unit))',
    backgroundSize: 'var(--guide-width) 100%',
    backgroundRepeat: 'no-repeat',
    backgroundPosition: '6px 0',
  },
  '.cm-bracket-0': { color: '#3b82d6' },
  '.cm-bracket-1': { color: '#b4781f' },
  '.cm-bracket-2': { color: '#9b6bd6' },
  '.cm-sticky': {
    position: 'absolute',
    left: '0',
    right: '0',
    zIndex: '250',
    backgroundColor: 'var(--bg-surface)',
    borderBottom: '1px solid var(--border-hairline)',
    fontFamily: "'Source Code Pro', monospace",
    lineHeight: 'var(--editor-line-height, 1.7)',
  },
  '.cm-sticky-row': { display: 'block', width: '100%', textAlign: 'left', whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis', background: 'none', border: 'none', padding: '0', cursor: 'pointer', color: 'var(--text-code)', font: 'inherit' },
  '.cm-sticky-row:hover': { backgroundColor: 'var(--bg-subtle)' },
  '.cm-sticky-row span': { display: 'inline-block', textAlign: 'right', paddingRight: '14px', marginRight: '6px', boxSizing: 'border-box', color: 'var(--text-secondary)', fontSize: '11px' },
});

export const VISUAL_SETTINGS = ['editor.indentGuides', 'editor.bracketColors', 'editor.stickyScroll'];

// Cada plugin se crea una sola vez: reconfigurar el compartimento no los recrea.
const PLUGINS = [decorator(guides), decorator(brackets), stickyScroll];

/** Solo las activadas; sin ajuste cuentan como activadas. */
export function visualExtensions(settings) {
  const enabled = PLUGINS.filter((_, index) => settings[VISUAL_SETTINGS[index]] !== false);
  return enabled.length ? [theme, ...enabled] : [];
}
