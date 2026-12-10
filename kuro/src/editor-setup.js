// Configuración de CodeMirror con la estética editorial de la maqueta.

import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Facet, RangeSet, StateEffect, StateField } from '@codemirror/state';
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  gutter,
  GutterMarker,
  hoverTooltip,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
  showTooltip,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';

/* ---------- Enganches del servidor de lenguaje (los rellena lsp.js) ---------- */
export const providers = {
  docId: Facet.define({ combine: (values) => values[0] }),
  complete: null,
  hover: null,
  definitionClick: null,
  signature: null,
};

/* ---------- Ayuda de parámetros ---------- */
export const setSignature = StateEffect.define();
const signatureField = StateField.define({
  create: () => null,
  update(value, tr) {
    let next = value && { ...value, pos: tr.changes.mapPos(value.pos) };
    // Se cierra al cambiar de línea.
    if (next && tr.selection && tr.state.doc.lineAt(next.pos).number !== tr.state.doc.lineAt(tr.state.selection.main.head).number) next = null;
    for (const effect of tr.effects) if (effect.is(setSignature)) next = effect.value;
    return next;
  },
  provide: (field) =>
    showTooltip.from(
      field,
      (value) =>
        value && {
          pos: value.pos,
          above: true,
          create: () => {
            const dom = document.createElement('div');
            dom.className = 'cm-lsp-hover';
            const active = document.createElement('strong');
            active.textContent = value.active;
            dom.append(value.before, active, value.after);
            return { dom };
          },
        },
    ),
});
const signatureTrigger = EditorView.updateListener.of((update) => {
  if (!update.transactions.some((tr) => tr.isUserEvent('input.type'))) return;
  const head = update.state.selection.main.head;
  const typed = update.state.sliceDoc(Math.max(0, head - 1), head);
  if (typed === '(' || typed === ',') providers.signature?.(update.view);
  else if (typed === ')') setTimeout(() => update.view.dispatch({ effects: setSignature.of(null) }));
});
const closeSignature = (view) => {
  if (!view.state.field(signatureField, false)) return false;
  view.dispatch({ effects: setSignature.of(null) });
  return true;
};

/* ---------- Resaltado semántico del servidor ---------- */
export const setSemanticTokens = StateEffect.define();
const semanticField = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setSemanticTokens)) continue;
      next = Decoration.set(
        effect.value.map((t) => Decoration.mark({ class: `cm-sem cm-sem-${t.type}` }).range(t.from, t.to)),
        true,
      );
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const HTML5_BOILERPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Document</title>
</head>
<body>
  
</body>
</html>`;

// Catálogo local de autocompletado (funciona incluso sin LSP activo).
const BASE_CATALOG = [
  { label: 'html', type: 'keyword', detail: 'Emmet HTML5', info: 'Plantilla inicial HTML5', apply: HTML5_BOILERPLATE },
  { label: 'html:5', type: 'keyword', detail: 'Emmet HTML5', info: 'Plantilla inicial HTML5', apply: HTML5_BOILERPLATE },
  { label: '!', type: 'keyword', detail: 'Emmet HTML5', info: 'Plantilla inicial HTML5', apply: HTML5_BOILERPLATE },
  { label: 'script', type: 'keyword', detail: 'Emmet', apply: '<script src=""></script>' },
  { label: 'link:css', type: 'keyword', detail: 'Emmet', apply: '<link rel="stylesheet" href="styles.css">' },
  { label: 'style', type: 'keyword', detail: 'Emmet', apply: '<style>\n  \n</style>' },
  { label: 'div', type: 'keyword', detail: 'Emmet', apply: '<div></div>' },
  { label: 'main:py', type: 'keyword', detail: 'Python', apply: "if __name__ == '__main__':\n    " },
  { label: 'def', type: 'keyword', detail: 'Python', apply: 'def nombre():\n    pass' },
  { label: 'main:rs', type: 'keyword', detail: 'Rust', apply: 'fn main() {\n    \n}' },
  { label: 'fn', type: 'keyword', detail: 'Rust', apply: 'fn nombre() {\n    \n}' },
  { label: 'test:rs', type: 'keyword', detail: 'Rust', apply: '#[test]\nfn test_nombre() {\n    \n}' },
  { label: 'main:c', type: 'keyword', detail: 'C/C++', apply: '#include <stdio.h>\n\nint main() {\n    return 0;\n}' },
  { label: 'clg', type: 'function', detail: 'JS/TS', apply: 'console.log();' },
  { label: 'arrow', type: 'keyword', detail: 'JS/TS', apply: 'const nombre = () => {\n  \n};' },
  { label: 'flex', type: 'keyword', detail: 'CSS', apply: 'display: flex;\nalign-items: center;\njustify-content: center;' },
  { label: 'grid', type: 'keyword', detail: 'CSS', apply: 'display: grid;\ngrid-template-columns: repeat(auto-fit, minmax(200px, 1fr));\ngap: 1rem;' },
  { label: 'print', type: 'function', info: 'Imprime en consola (Python)', apply: 'print()' },
  { label: 'println!', type: 'function', info: 'Imprime con salto de línea (Rust)', apply: 'println!("");' },
  { label: 'console.log', type: 'function', info: 'Imprime en consola (JS/TS)', apply: 'console.log();' },
  { label: 'function', type: 'keyword', info: 'Declaración de función' },
  { label: 'async', type: 'keyword', info: 'Función asíncrona' },
  { label: 'await', type: 'keyword', info: 'Esperar promesa' },
  { label: 'return', type: 'keyword', info: 'Retornar valor' },
  { label: 'import', type: 'keyword', info: 'Importar módulo' },
  { label: 'export', type: 'keyword', info: 'Exportar símbolo' },
  { label: 'const', type: 'keyword', info: 'Constante' },
  { label: 'let', type: 'keyword', info: 'Variable local' },
  { label: 'def', type: 'keyword', info: 'Definir función (Python)' },
  { label: 'class', type: 'keyword', info: 'Definir clase' },
  { label: 'struct', type: 'keyword', info: 'Definir estructura (Rust)' },
  { label: 'impl', type: 'keyword', info: 'Implementación (Rust)' },
  { label: 'match', type: 'keyword', info: 'Pattern matching (Rust)' },
  { label: 'for', type: 'keyword', info: 'Bucle for' },
  { label: 'while', type: 'keyword', info: 'Bucle while' },
  { label: 'if', type: 'keyword', info: 'Condicional if' },
  { label: 'else', type: 'keyword', info: 'Rama else' },
  { label: 'try', type: 'keyword', info: 'Bloque try' },
  { label: 'catch', type: 'keyword', info: 'Captura de error' },
];

function localCompletion(context) {
  const word = context.matchBefore(/[\w.!:]+/);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  const text = context.state.doc.toString();
  const seen = new Set(BASE_CATALOG.map((c) => c.label));
  const docWords = [];
  for (const m of text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g)) {
    const w = m[0];
    if (!seen.has(w) && w !== word.text) {
      seen.add(w);
      docWords.push({ label: w, type: 'text' });
    }
    if (docWords.length >= 80) break;
  }
  return {
    from: word.from,
    options: [...BASE_CATALOG, ...docWords],
    validFor: /^[\w.!:]*$/,
  };
}

// La fuente debe ser siempre la misma función: CodeMirror la identifica por referencia.
const serverCompletion = [
  { autocomplete: (context) => providers.complete?.(context) ?? null },
  { autocomplete: localCompletion },
];

const languageClient = [
  signatureField,
  signatureTrigger,
  semanticField,
  keymap.of([{ key: 'Escape', run: closeSignature }]),
  EditorState.languageData.of(() => serverCompletion),
  hoverTooltip((view, position) => providers.hover?.(view, position) ?? null),
  EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!event.ctrlKey || event.button !== 0) return false;
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (position === null || !providers.definitionClick?.(view, position)) return false;
      event.preventDefault();
      return true;
    },
  }),
];

/* ---------- Puntos de interrupción ---------- */
class BreakpointMarker extends GutterMarker {
  constructor(condition = '') {
    super();
    this.condition = condition;
  }
  eq(other) {
    return other.condition === this.condition;
  }
  toDOM() {
    const dot = document.createElement('span');
    dot.className = 'bp-dot cm-bp-dot';
    if (this.condition) {
      dot.classList.add('is-conditional');
      dot.title = `Pauses when: ${this.condition}`;
    }
    return dot;
  }
}
const marker = new BreakpointMarker();

export const toggleBreakpointEffect = StateEffect.define({ map: (pos, changes) => changes.mapPos(pos) });
export const clearBreakpointsEffect = StateEffect.define();
/** Crea (o cambia) el punto de una línea con una condición, que puede ser vacía. */
export const conditionEffect = StateEffect.define({ map: ({ pos, condition }, changes) => ({ pos: changes.mapPos(pos), condition }) });

export const breakpointField = StateField.define({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(clearBreakpointsEffect)) next = RangeSet.empty;
      if (effect.is(conditionEffect)) {
        const target = tr.state.doc.lineAt(effect.value.pos);
        next = next.update({
          filter: (from) => from < target.from || from > target.to,
          add: [new BreakpointMarker(effect.value.condition).range(target.from)],
        });
      }
      if (!effect.is(toggleBreakpointEffect)) continue;
      const line = tr.state.doc.lineAt(effect.value);
      let found = false;
      next.between(line.from, line.to, () => {
        found = true;
      });
      next = found
        ? next.update({ filter: (from) => from < line.from || from > line.to })
        : next.update({ add: [marker.range(line.from)] });
    }
    return next;
  },
});

export function breakpointList(state) {
  const lines = new Map();
  const cursor = state.field(breakpointField).iter();
  while (cursor.value) {
    const line = state.doc.lineAt(cursor.from).number;
    lines.set(line, { line, condition: cursor.value.condition });
    cursor.next();
  }
  return [...lines.values()];
}

/* ---------- Línea en la que está parado el depurador ---------- */
export const setExecutionLine = StateEffect.define({ map: (pos, changes) => (pos === null ? null : changes.mapPos(pos)) });
const executionDecoration = Decoration.line({ class: 'cm-exec-line' });
const executionField = StateField.define({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setExecutionLine)) continue;
      next = effect.value === null ? Decoration.none : Decoration.set([executionDecoration.range(tr.state.doc.lineAt(effect.value).from)]);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function toggleFromGutter(view, block) {
  view.dispatch({ effects: toggleBreakpointEffect.of(block.from) });
  return true;
}

/* ---------- Tema: usa las variables de la maqueta, así sigue claro/oscuro solo ---------- */
const editorTheme = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: 'var(--text-code)', fontSize: 'var(--editor-font-size, 13px)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: "'Source Code Pro', monospace", lineHeight: 'var(--editor-line-height, 1.7)', paddingTop: '12px' },
  '.cm-content': { caretColor: 'var(--text-primary)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text-primary)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'var(--focus-ring)' },
  '.cm-gutters': { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: 'none', paddingLeft: '8px', fontSize: '11px' },
  '.cm-lineNumbers .cm-gutterElement': { cursor: 'pointer', minWidth: '26px' },
  '.cm-breakpoints': { width: '12px', cursor: 'pointer' },
  '.cm-breakpoints .cm-gutterElement': { display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-bp-dot': { display: 'inline-block', width: '8px', height: '8px', borderRadius: '9999px', background: 'var(--accent-vermilion)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 55%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--bg-paper)', color: 'var(--text-primary)' },
  '.cm-selectionMatch, .cm-searchMatch': { backgroundColor: 'var(--bg-subtle)', outline: '1px solid var(--border-hairline)' },
  '.cm-searchMatch-selected': { backgroundColor: 'var(--focus-ring)', outline: '1px solid var(--accent-vermilion)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--bg-subtle)', outline: '1px solid var(--border-hairline)' },
  '.cm-panels': { backgroundColor: 'var(--bg-paper)', color: 'var(--text-primary)', fontFamily: 'Inter, sans-serif' },
  '.cm-panels-top': { borderBottom: '1px solid var(--border-hairline)' },
  '.cm-panel.cm-search label': { fontSize: '11px' },
  '.cm-textfield': { backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)', borderRadius: '4px', fontSize: '12px' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)', borderRadius: '9999px', fontSize: '11px' },
  '.cm-tooltip': { backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-hairline)', borderRadius: '6px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--accent-vermilion)', textUnderlineOffset: '3px' },
  '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline wavy var(--text-muted)', textUnderlineOffset: '3px' },
  '.cm-diagnostic': { fontFamily: 'Inter, sans-serif', fontSize: '12px', maxWidth: '520px' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--accent-vermilion)' },
  '.cm-lsp-hover': { padding: '6px 10px', maxWidth: '520px', maxHeight: '280px', overflow: 'auto', whiteSpace: 'pre-wrap', font: "400 11px/16px 'Source Code Pro', monospace", color: 'var(--text-primary)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--bg-subtle)', border: 'none', color: 'var(--text-secondary)' },
});

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--text-primary)', fontWeight: '500' },
  { tag: [tags.comment, tags.meta], color: 'var(--text-secondary)', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--text-secondary)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: 'var(--accent-vermilion)' },
  { tag: [tags.function(tags.definition(tags.variableName)), tags.definition(tags.typeName), tags.heading], color: 'var(--text-primary)', fontWeight: '500' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--text-primary)' },
  { tag: tags.link, textDecoration: 'underline' },
  { tag: tags.invalid, color: 'var(--accent-vermilion)' },
  { tag: tags.inserted, color: 'var(--text-primary)', backgroundColor: 'var(--bg-subtle)' },
  { tag: tags.deleted, color: 'var(--accent-vermilion)' },
]);

/* ---------- Extensiones ---------- */
const setGhostEffect = StateEffect.define();

class GhostWidget extends WidgetType {
  constructor(text) { super(); this.text = text; }
  toDOM() {
    const span = document.createElement('span');
    span.textContent = this.text;
    span.style.cssText = 'opacity:0.45;font-style:italic;pointer-events:none;white-space:pre;';
    return span;
  }
}

const ghostField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setGhostEffect)) return e.value;
    }
    if (tr.docChanged || tr.selection) return null;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => (v
    ? Decoration.set([Decoration.widget({ widget: new GhostWidget(v.text), side: 1 }).range(v.pos)])
    : Decoration.none)),
});

let aiTimer = null;
let aiSeq = 0;
const aiAutoComplete = [
  ghostField,
  keymap.of([
    {
      key: 'Tab',
      run(view) {
        const ghost = view.state.field(ghostField, false);
        if (!ghost) return false;
        view.dispatch({
          changes: { from: ghost.pos, to: ghost.pos, insert: ghost.text },
          selection: { anchor: ghost.pos + ghost.text.length },
          effects: setGhostEffect.of(null),
        });
        return true;
      },
    },
    {
      key: 'Escape',
      run(view) {
        if (!view.state.field(ghostField, false)) return false;
        view.dispatch({ effects: setGhostEffect.of(null) });
        return true;
      },
    },
  ]),
  EditorView.updateListener.of((update) => {
    if (!update.docChanged || !providers.aiInline) return;
    clearTimeout(aiTimer);
    const seq = ++aiSeq;
    const view = update.view;
    aiTimer = setTimeout(async () => {
      const pos = view.state.selection.main.head;
      const line = view.state.doc.lineAt(pos);
      if (line.text.trim().length < 3) return;
      const suggestion = await providers.aiInline(view, pos).catch(() => null);
      if (!suggestion || seq !== aiSeq || view.state.selection.main.head !== pos) return;
      view.dispatch({ effects: setGhostEffect.of({ pos, text: suggestion }) });
    }, 900);
  }),
];

export const compartments = {
  language: new Compartment(),
  wrap: new Compartment(),
  indent: new Compartment(),
};

export const indentExtensions = (size, tabs = false) => [EditorState.tabSize.of(size), indentUnit.of(tabs ? '\t' : ' '.repeat(size))];

export function extensions({ readOnly, settings, language = [], docId }) {
  return [
    providers.docId.of(docId),
    languageClient,
    aiAutoComplete,
    breakpointField,
    executionField,
    gutter({
      class: 'cm-breakpoints',
      markers: (view) => view.state.field(breakpointField),
      initialSpacer: () => marker,
      domEventHandlers: { mousedown: toggleFromGutter },
    }),
    lineNumbers({
      formatNumber: (number) => String(number).padStart(2, '0'),
    }),
    foldGutter(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    history(),
    drawSelection(),
    dropCursor(),
    rectangularSelection(),
    crosshairCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
    syntaxHighlighting(highlight),
    editorTheme,
    EditorState.readOnly.of(readOnly),
    compartments.language.of(language),
    compartments.wrap.of(settings.wordWrap ? EditorView.lineWrapping : []),
    compartments.indent.of(indentExtensions(settings.tabSize)),
  ];
}
