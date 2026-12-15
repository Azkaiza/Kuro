// Funciones sueltas del editor: vista previa de Markdown, reemplazar en el
// proyecto y archivos arrastrados a la ventana.

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { attachPath } from './agent.js';
import { openDiff } from './diff-view.js';
import * as docs from './documents.js';
import { addRoot } from './explorer.js';
import { renderMarkdown } from './markdown.js';
import { $, confirmAction, setPanel, showError, toast } from './ui.js';

/* ---------- Vista previa de Markdown ---------- */
let previewId = null;
let timer = null;

function paintPreview() {
  const doc = docs.docById(previewId);
  if (!doc) return closePreview();
  const copy = (href) => invoke('clipboard_write', { text: href }).then(() => toast('LINK COPIED'), showError);
  const box = $('md-preview');
  const top = box.scrollTop;
  box.replaceChildren(renderMarkdown(doc.state.doc.toString(), copy));
  box.scrollTop = top;
  $('split-name').textContent = `PREVIEW · ${doc.name}`;
}

export function closePreview() {
  if (previewId === null) return;
  previewId = null;
  $('md-preview').classList.add('hidden');
  $('editor-split').classList.remove('hidden');
  const split = docs.splitDoc();
  $('split-name').textContent = split ? split.name : 'No file';
}

export function togglePreview() {
  if (previewId !== null) return closePreview();
  const doc = docs.activeDoc();
  if (!doc || !/\.(md|markdown)$/i.test(doc.name)) return toast('OPEN A MARKDOWN FILE FIRST');
  window.dispatchEvent(new Event('kuro:markdown-preview'));
  previewId = doc.id;
  setPanel('split', true);
  $('editor-split').classList.add('hidden');
  $('md-preview').classList.remove('hidden');
  paintPreview();
}

/* ---------- Reemplazar en el proyecto ---------- */
const searchOptions = () => ({
  query: $('search-input').value,
  caseSensitive: $('search-case').getAttribute('aria-pressed') === 'true',
  useRegex: $('search-regex').getAttribute('aria-pressed') === 'true',
});

async function replaceAll() {
  const roots = docs.workspace.roots.map((r) => r.path);
  const options = searchOptions();
  if (!roots.length || !options.query) return toast('SEARCH FOR SOMETHING FIRST');
  const replacement = $('replace-input').value;
  const unsaved = () => docs.allDocs().filter((d) => d.path && docs.isDirty(d)).map((d) => d.path);
  const preview = await invoke('preview_replace', { roots, ...options, replacement, skip: unsaved() });
  if (!preview.total) return toast(preview.skipped ? 'ONLY FILES WITH UNSAVED CHANGES MATCH' : 'NO MATCHES');
  const run = async () => {
    const done = await invoke('replace_files', { roots, ...options, replacement, skip: unsaved() });
    await docs.checkExternalChanges();
    $('search-input').dispatchEvent(new Event('input'));
    toast(`REPLACED ${done.matches} IN ${done.files} FILES` + (done.skipped ? ` · ${done.skipped} SKIPPED (UNSAVED)` : ''));
  };
  const hidden = preview.total - preview.files.length;
  openDiff({
    title: `Replace "${options.query}" → "${replacement}" · ${preview.matches} matches in ${preview.total} files`,
    note: [
      'Nothing is written until you press Replace All. It cannot be undone from Kuro.',
      hidden ? `${hidden} more files are not shown but will be replaced too.` : '',
      preview.skipped ? `${preview.skipped} files with unsaved changes are skipped.` : '',
    ].filter(Boolean).join(' '),
    files: preview.files.map((file) => ({ label: docs.relativePath(file.path), name: docs.baseName(file.path), before: file.before, after: file.after })),
    actions: [{ label: 'Replace All', primary: true, run }],
  });
}

/* ---------- Arrastrar y soltar ---------- */
async function dropped([items, x, y]) {
  const scale = window.devicePixelRatio || 1;
  const toAgent = Boolean(document.elementFromPoint(x / scale, y / scale)?.closest('#right-dock'));
  for (const item of items) {
    if (item.is_dir) {
      await addRoot(item.path);
      continue;
    }
    await docs.openPath(item.path, { focus: !toAgent });
    if (toAgent) attachPath(docs.relativePath(item.path));
  }
}

export function initExtras() {
  $('replace-all').addEventListener('click', () => replaceAll().catch(showError));
  listen('kuro://dropped', (event) => dropped(event.payload).catch(showError));
  $('toggle-split-btn').addEventListener('click', closePreview);
  docs.onDocumentsChange((kind) => {
    if (previewId === null) return;
    if (kind !== 'content' && kind !== 'preview' && kind !== 'active') return;
    clearTimeout(timer);
    timer = setTimeout(paintPreview, 200);
  });
}
