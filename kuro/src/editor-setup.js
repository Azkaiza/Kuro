// Configuración de CodeMirror con la estética editorial de la maqueta.

import {
  acceptCompletion,
  autocompletion,
  clearSnippet,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  completionStatus,
  nextSnippetField,
  prevSnippetField,
  snippetKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Facet, Prec, RangeSet, StateEffect, StateField } from '@codemirror/state';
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
import { createCompletionSource, languageCompletions } from './completions/index.js';
import { tabChain } from './fim-helpers.js';
import { acceptGhost, inlineCompletion, inlineProvider } from './ghost-text.js';
import { gitGutter } from './git-gutter.js';
import { lspView } from './lsp-view.js';
import { visualExtensions } from './editor-visuals.js';
import { mergeConflicts } from './merge-conflicts.js';

/* ---------- Enganches del servidor de lenguaje (los rellena lsp.js) ---------- */
export const providers = {
  docId: Facet.define({ combine: (values) => values[0] }),
  complete: null,
  userSnippets: null,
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

// Un solo origen de sugerencias; el lenguaje lo decide la posición del cursor (ver completions/).
const completionSource = createCompletionSource({
  lsp: (context) => providers.complete?.(context) ?? null,
  userSnippets: (state) => providers.userSnippets?.(state) ?? null,
});

const languageClient = [
  signatureField,
  signatureTrigger,
  semanticField,
  keymap.of([{ key: 'Escape', run: closeSignature }]),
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

export const highlight = HighlightStyle.define([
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
// Orden único de Tab: sugerencia abierta → texto fantasma de IA → campo del snippet → sangría.
export const runTab = tabChain({
  popupOpen: (view) => completionStatus(view.state) === 'active',
  completion: acceptCompletion,
  ghost: acceptGhost,
  snippet: nextSnippetField,
  indent: indentMore,
});
const tabKeymap = [
  // El salto de campo por defecto de CodeMirror iría por delante: se le quita Tab.
  snippetKeymap.of([{ key: 'Escape', run: clearSnippet }]),
  Prec.highest(keymap.of([{ key: 'Tab', run: runTab, shift: (view) => prevSnippetField(view) || indentLess(view) }])),
];

inlineProvider.docId = (state) => state.facet(providers.docId);

export const compartments = {
  language: new Compartment(),
  wrap: new Compartment(),
  indent: new Compartment(),
  visuals: new Compartment(),
};

export const indentExtensions = (size, tabs = false) => [EditorState.tabSize.of(size), indentUnit.of(tabs ? '\t' : ' '.repeat(size))];

export function extensions({ readOnly, settings, language = [], docId }) {
  return [
    providers.docId.of(docId),
    languageClient,
    inlineCompletion,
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
    gitGutter,
    foldGutter(),
    mergeConflicts,
    lspView,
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
    autocompletion({ override: [completionSource] }),
    languageCompletions,
    tabKeymap,
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap]),
    syntaxHighlighting(highlight),
    editorTheme,
    EditorState.readOnly.of(readOnly),
    compartments.language.of(language),
    compartments.visuals.of(visualExtensions(settings)),
    compartments.wrap.of(settings.wordWrap ? EditorView.lineWrapping : []),
    compartments.indent.of(indentExtensions(settings.tabSize)),
  ];
}
