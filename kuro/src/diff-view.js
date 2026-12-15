// Vista de diferencias en paralelo, compartida por Git, «Reemplazar» y el agente.

import { LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { EditorState, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, lineNumbers } from '@codemirror/view';
import { kuroLanguages } from './completions/index.js';
import { alignRows } from './diff-helpers.js';
import { highlight } from './editor-setup.js';
import { el, showError } from './ui.js';

let current = null;

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--text-code)', fontSize: 'var(--editor-font-size, 13px)' },
  '.cm-scroller': { fontFamily: "'Source Code Pro', monospace", lineHeight: '1.6', overflow: 'auto' },
  '.cm-gutters': { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: 'none', fontSize: '11px' },
});

function side(parent, rows, language, label) {
  const builder = new RangeSetBuilder();
  const state = EditorState.create({ doc: rows.map((row) => row.text).join('\n') });
  rows.forEach((row, index) => {
    if (row.type === 'same') return;
    const { from } = state.doc.line(index + 1);
    builder.add(from, from, Decoration.line({ class: `kuro-diff-${row.type}` }));
  });
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: state.doc,
      extensions: [
        lineNumbers({ formatNumber: (number) => String(rows[number - 1]?.n ?? '') }),
        EditorView.decorations.of(builder.finish()),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ 'aria-label': label, tabindex: '0' }),
        syntaxHighlighting(highlight),
        theme,
        language,
      ],
    }),
  });
}

function button(label, primary, run) {
  const node = el(
    'button',
    primary
      ? 'btn-tactile px-3.5 py-1 rounded-full bg-primary text-on-primary hover:opacity-90 font-label text-label-sm'
      : 'btn-tactile px-3.5 py-1 rounded-full border border-hairline text-slate-ink hover:border-primary hover:text-on-surface font-label text-label-sm',
    label,
  );
  node.type = 'button';
  node.addEventListener('click', () => Promise.resolve(run()).catch(showError));
  return node;
}

export const isDiffOpen = () => current !== null;

export function closeDiff() {
  if (!current) return;
  current.views.forEach((view) => view.destroy());
  current.overlay.remove();
  const { restore } = current;
  current = null;
  restore?.focus?.();
}

/**
 * `files`: [{ label, name, before, after }] o con `load()` que devuelve { before, after }.
 * `actions` (globales) y `file.actions`: [{ label, primary, run }]; la vista se cierra al
 * ejecutarlas salvo que devuelvan false.
 */
export function openDiff({ title, note = '', files, actions = [] }) {
  closeDiff();
  if (!files.length) return;
  const overlay = el('div', 'kuro-diff-overlay');
  const box = el('div', 'kuro-diff-box bg-surface-paper border border-hairline rounded-lg');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', title);
  const header = el('div', 'flex items-center gap-3 px-4 py-2 border-b border-hairline-subtle');
  const heading = el('div', 'min-w-0 flex-1');
  heading.append(el('p', 'font-title text-title-sm text-on-surface truncate', title));
  if (note) heading.append(el('p', 'font-telemetry text-telemetry text-slate-ink', note));
  const fileActions = el('div', 'flex items-center gap-2');
  const body = el('div', 'flex-1 min-h-0 flex');
  const list = el('div', 'kuro-diff-files border-r border-hairline-subtle');
  const panes = el('div', 'flex-1 min-w-0 flex');
  const before = el('div', 'flex-1 min-w-0 min-h-0 border-r border-hairline');
  const after = el('div', 'flex-1 min-w-0 min-h-0');
  panes.append(before, after);
  if (files.length > 1) body.append(list);
  body.append(panes);

  const open = { overlay, views: [], restore: document.activeElement, changes: [], at: -1, version: 0 };
  current = open;

  const jump = (step) => {
    if (!open.changes.length) return;
    open.at = (open.at + step + open.changes.length) % open.changes.length;
    for (const view of open.views) {
      const pos = view.state.doc.line(open.changes[open.at] + 1).from;
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    }
  };

  const wrap = (action) => async () => {
    if ((await action.run()) !== false && current === open) closeDiff();
  };

  async function show(file) {
    const version = ++open.version;
    const content = file.load ? await file.load() : file;
    const description = LanguageDescription.matchFilename(kuroLanguages, file.name ?? file.label);
    const language = description ? await description.load() : [];
    if (current !== open || version !== open.version) return;
    open.views.forEach((view) => view.destroy());
    before.replaceChildren();
    after.replaceChildren();
    const rows = alignRows(content.before ?? '', content.after ?? '');
    open.views = [side(before, rows.left, language, 'Before'), side(after, rows.right, language, 'After')];
    open.changes = rows.changes;
    open.at = -1;
    const [a, b] = open.views.map((view) => view.scrollDOM);
    for (const [from, to] of [[a, b], [b, a]]) {
      from.addEventListener('scroll', () => {
        to.scrollTop = from.scrollTop;
        to.scrollLeft = from.scrollLeft;
      });
    }
    fileActions.replaceChildren(...(file.actions ?? []).map((action) => button(action.label, action.primary, wrap(action))));
    for (const node of list.children) node.classList.toggle('is-active', node.kuroFile === file);
    jump(1);
  }

  for (const file of files) {
    const item = button(file.label, false, () => show(file));
    item.className = 'kuro-diff-file font-code text-code-sm';
    item.title = file.label;
    item.kuroFile = file;
    list.append(item);
  }

  header.append(
    heading,
    button('↑ Prev', false, () => jump(-1)),
    button('↓ Next', false, () => jump(1)),
    fileActions,
    ...actions.map((action) => button(action.label, action.primary, wrap(action))),
    button('Close', false, closeDiff),
  );
  box.append(header, body);
  overlay.append(box);
  overlay.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDiff();
    }
  });
  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay) closeDiff();
  });
  document.body.append(overlay);
  header.lastElementChild.focus();
  show(files[0]).catch(showError);
}
