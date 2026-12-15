// Panel de vista previa de HTML, en el hueco del editor dividido.

import { invoke } from '@tauri-apps/api/core';
import * as docs from './documents.js';
import { closePreview as closeMarkdown } from './extras.js';
import { buildPreviewHtml, createRefresher, fitViewport, isHtmlName, SANDBOX, touchesPreview } from './html-preview.js';
import { $, isPanelOpen, onPanelChange, setPanel, showError, toast } from './ui.js';

const PREVIEW_URL = 'http://kuro-preview.localhost/';

let docId = null;
let rendered = null;
let assets = [];
let scroll = [0, 0];
let generation = 0;
let device = 'desktop';
let frame = null;
let onAssetsChange = () => {};

const refresher = createRefresher(() => render().catch(showError));

/** Rutas que el vigilante de disco debe mirar mientras la vista está abierta. */
export const previewAssets = () => (docId === null ? [] : assets);

export function previewFilesChanged(files) {
  if (docId !== null && touchesPreview(files, assets)) refresher.changed();
}

function place() {
  if (!frame) return;
  const stage = $('html-preview-stage');
  if (!stage.clientWidth) return;
  const box = fitViewport(device, stage.clientWidth, stage.clientHeight);
  Object.assign(frame.style, { width: `${box.width}px`, height: `${box.height}px`, left: `${box.left}px`, transform: `scale(${box.scale})` });
}

async function render() {
  const doc = docs.docById(docId);
  if (!doc) return closeHtmlPreview();
  const current = ++generation;
  rendered = doc.state.doc;
  const root = docs.workspace.roots.find((item) => doc.path?.toLowerCase().startsWith(`${item.path.toLowerCase()}\\`))?.path ?? null;
  const built = await buildPreviewHtml({
    source: rendered.toString(),
    docPath: doc.path ?? null,
    root,
    scroll,
    loadAsset: async (path) => new Uint8Array(await invoke('preview_asset', { document: doc.path, path })),
  });
  const token = await invoke('preview_set', { html: built.html });
  if (current !== generation || docId === null) return;

  const changedAssets = built.assets.join('|') !== assets.join('|');
  assets = built.assets;
  if (changedAssets) onAssetsChange();

  // Un iframe nuevo cada vez: cambiar su `src` llenaría el historial de la ventana.
  const next = document.createElement('iframe');
  next.setAttribute('sandbox', SANDBOX);
  next.setAttribute('title', `Preview of ${doc.name}`);
  next.className = 'html-frame';
  next.src = `${PREVIEW_URL}${token}`;
  frame = next;
  $('html-preview-stage').replaceChildren(next);
  place();
  $('html-preview-status').textContent = built.missing.length ? `${built.missing.length} NOT FOUND` : '';
  $('html-preview-status').title = built.missing.join('\n');
  $('split-name').textContent = `PREVIEW · ${doc.name}`;
}

export function closeHtmlPreview() {
  if (docId === null) return;
  docId = null;
  generation += 1;
  refresher.cancel();
  frame = null;
  assets = [];
  $('html-preview').classList.add('hidden');
  $('html-preview-stage').replaceChildren();
  $('editor-split').classList.remove('hidden');
  $('split-name').textContent = docs.splitDoc()?.name ?? 'No file';
  onAssetsChange();
}

export function toggleHtmlPreview() {
  if (docId !== null) return closeHtmlPreview();
  const doc = docs.activeDoc();
  if (!doc || !isHtmlName(doc.name)) return toast('OPEN AN HTML FILE FIRST');
  closeMarkdown();
  docId = doc.id;
  scroll = [0, 0];
  setPanel('split', true);
  $('editor-split').classList.add('hidden');
  $('html-preview').classList.remove('hidden');
  $('split-name').textContent = `PREVIEW · ${doc.name}`;
  refresher.now();
}

function syncButton() {
  const doc = docs.activeDoc();
  $('html-preview-btn').classList.toggle('hidden', !doc || !isHtmlName(doc.name));
}

export function initHtmlPreview({ onAssets }) {
  onAssetsChange = onAssets;
  $('html-preview-btn').addEventListener('click', toggleHtmlPreview);
  $('html-preview-reload').addEventListener('click', () => refresher.now());
  $('html-preview-auto').addEventListener('click', (event) => {
    const on = !refresher.auto;
    event.currentTarget.setAttribute('aria-pressed', String(on));
    refresher.setAuto(on);
  });
  for (const button of document.querySelectorAll('[data-viewport]')) {
    button.addEventListener('click', () => {
      device = button.dataset.viewport;
      for (const other of document.querySelectorAll('[data-viewport]')) other.setAttribute('aria-pressed', String(other === button));
      place();
    });
  }
  window.addEventListener('message', (event) => {
    if (!frame || event.source !== frame.contentWindow) return;
    const next = event.data?.kuroPreviewScroll;
    if (Array.isArray(next)) scroll = [Number(next[0]) || 0, Number(next[1]) || 0];
  });
  new ResizeObserver(place).observe($('html-preview-stage'));
  window.addEventListener('kuro:markdown-preview', closeHtmlPreview);
  $('toggle-split-btn').addEventListener('click', closeHtmlPreview);
  onPanelChange(() => {
    if (!isPanelOpen('split')) closeHtmlPreview();
  });
  docs.onDocumentsChange(() => {
    syncButton();
    if (docId === null) return;
    const doc = docs.docById(docId);
    if (!doc) closeHtmlPreview();
    else if (rendered && doc.state.doc !== rendered && !doc.state.doc.eq(rendered)) {
      rendered = doc.state.doc;
      refresher.changed();
    }
  });
  syncButton();
}
