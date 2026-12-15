// Documentos abiertos, pestañas, las dos vistas del editor y el guardado.

import { redo, undo } from '@codemirror/commands';
import { LanguageDescription } from '@codemirror/language';
import { Annotation, EditorState, Prec, Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { invoke } from '@tauri-apps/api/core';
import {
  breakpointField,
  breakpointList,
  clearBreakpointsEffect,
  compartments,
  conditionEffect,
  extensions,
  indentExtensions,
  providers,
  toggleBreakpointEffect,
} from './editor-setup.js';
import { visualExtensions } from './editor-visuals.js';
import { kuroLanguages } from './completions/index.js';
import { parseUserSnippets } from './completions/user-snippets.js';
import { isSensitive } from './agent-protocol.js';
import { hygieneChanges, parseEditorConfig, resolveEditorConfig } from './editorconfig.js';
import { $, confirmAction, dialog, el, isPanelOpen, openContextMenu, setPanel, showError, toast, updateIndicators } from './ui.js';

const MAX_UNSAVED_CHARS = 200_000;

export const settings = { tabSize: 4, wordWrap: false, fontSize: 13, theme: 'light' };
export const workspace = { roots: [] };

const docs = new Map();
let order = [];
/** Ids por orden de uso, para volver al anterior al cerrar. */
let used = [];
let currentId = null;
let splitId = null;
let primary = null;
let secondary = null;
let focused = 'primary';
let untitledCount = 0;

const listeners = [];
export const onDocumentsChange = (listener) => listeners.push(listener);
const emit = (kind) => listeners.forEach((listener) => listener(kind));

const Sync = Annotation.define();

/* ---------- Consultas ---------- */
export const allDocs = () => order.map((id) => docs.get(id));
export const currentDoc = () => docs.get(currentId) ?? null;
export const splitDoc = () => docs.get(splitId) ?? null;
export const isDirty = (doc) => !doc.readOnly && !doc.state.doc.eq(doc.saved);
export const dirtyPaths = () => new Set(allDocs().filter(isDirty).map((doc) => doc.path));
export const baseName = (path) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function relativePath(path) {
  const root = workspace.roots.find((r) => path.startsWith(r.path + '\\'));
  if (!root) return path;
  const rest = path.slice(root.path.length + 1).replaceAll('\\', '/');
  return workspace.roots.length > 1 ? `${root.name}/${rest}` : rest;
}

/** Raíz del proyecto que contiene `path` (por defecto, el archivo activo); si ninguna, la primera. */
export function rootFor(path = activeDoc()?.path) {
  const lower = path?.toLowerCase();
  const found = lower && workspace.roots.find((r) => lower.startsWith(r.path.toLowerCase() + '\\'));
  return (found || workspace.roots[0])?.path ?? null;
}

/** Vista sobre la que actúan los comandos de edición. */
export function activeView() {
  if (focused === 'secondary' && secondary && splitDoc() && isPanelOpen('split')) return secondary;
  return currentDoc() ? primary : null;
}
export const activeDoc = () => (activeView() === secondary ? splitDoc() : currentDoc());

export const docById = (id) => docs.get(id) ?? null;

let breadcrumb = () => '';
export const setBreadcrumb = (provider) => {
  breadcrumb = provider;
};

let serverLabel = () => null;
export const setServerLabel = (label) => {
  serverLabel = label;
};

/** Aplica a un documento (visible o no) lo que devuelva `spec(state)`. */
export function dispatchToDoc(id, spec) {
  const doc = docs.get(id);
  if (!doc) return;
  const target = targetFor(doc);
  const tr = target.state.update(spec(target.state));
  target.dispatch(tr);
  // Los cambios de texto ya llegan a la otra vista por `forward`; repetirlos los duplicaría.
  if (splitId === id && !tr.docChanged) secondary.dispatch(spec(secondary.state));
}

/* ---------- Sincronización entre las dos vistas ---------- */
const isShared = (effect) => effect.is(toggleBreakpointEffect) || effect.is(clearBreakpointsEffect) || effect.is(conditionEffect);

function forward(tr, target) {
  const effects = tr.effects.filter(isShared);
  if (!tr.docChanged && !effects.length) return;
  target.dispatch(target.state.update({ changes: tr.changes, effects, annotations: Sync.of(true), filter: false }));
}

/** Destino que representa a un documento esté o no visible en la vista principal. */
function targetFor(doc) {
  if (doc.id === currentId) return primary;
  return {
    get state() {
      return doc.state;
    },
    dispatch(tr) {
      doc.state = tr.state;
      if (doc.id === splitId && !tr.annotation(Sync)) forward(tr, secondary);
      afterChange(tr);
    },
  };
}

function afterChange(tr) {
  const bpChanged = tr.effects.some(isShared);
  if (tr.docChanged) emit('content');
  if (bpChanged) emit('breakpoints');
}

function dispatchPrimary(transactions) {
  const doc = currentDoc();
  primary.update(transactions);
  if (!doc) return;
  doc.state = primary.state;
  for (const tr of transactions) {
    if (!tr.annotation(Sync) && splitId === doc.id) forward(tr, secondary);
    afterChange(tr);
  }
  updateStatus();
}

function dispatchSecondary(transactions) {
  const doc = splitDoc();
  secondary.update(transactions);
  if (!doc) return;
  for (const tr of transactions) {
    if (!tr.annotation(Sync)) forward(tr, targetFor(doc));
  }
  updateStatus();
}

/* ---------- Vistas ---------- */
export function initEditors() {
  primary = new EditorView({ parent: $('editor-primary'), dispatchTransactions: dispatchPrimary });
  secondary = new EditorView({ parent: $('editor-split'), dispatchTransactions: dispatchSecondary });
  for (const [view, name] of [[primary, 'primary'], [secondary, 'secondary']]) {
    view.contentDOM.addEventListener('focus', () => {
      focused = name;
      updateStatus();
    });
  }
}

function makeState(doc, text) {
  return EditorState.create({
    doc: text,
    extensions: extensions({ readOnly: doc.readOnly, settings, language: doc.language, docId: doc.id }),
  });
}

function secondaryState(doc) {
  // El historial vive en el documento principal: deshacer aquí actúa sobre él.
  const history = (command) => () => {
    command(targetFor(doc));
    return true;
  };
  const state = EditorState.create({
    doc: doc.state.doc,
    extensions: [
      Prec.highest(
        keymap.of([
          { key: 'Mod-z', run: history(undo) },
          { key: 'Mod-y', run: history(redo) },
          { key: 'Mod-Shift-z', run: history(redo) },
        ]),
      ),
      extensions({ readOnly: doc.readOnly, settings, language: doc.language, docId: doc.id }),
    ],
  });
  const effects = [];
  const cursor = doc.state.field(breakpointField).iter();
  while (cursor.value) {
    effects.push(conditionEffect.of({ pos: cursor.from, condition: cursor.value.condition }));
    cursor.next();
  }
  return state.update({ effects }).state;
}

export const isUndoable = () => activeDoc() && !activeDoc().readOnly;
export function history(command) {
  const doc = activeDoc();
  if (doc) command(targetFor(doc));
}

function showInSplit(id) {
  splitId = id;
  const doc = splitDoc();
  secondary.setState(doc ? secondaryState(doc) : EditorState.create({}));
  $('editor-split').classList.toggle('invisible', !doc);
  $('split-name').textContent = doc ? labelFor(doc) : 'No file';
}

export function toggleSplit(force) {
  const open = setPanel('split', force);
  if (open) showInSplit(splitId ?? currentId);
  else focused = 'primary';
}

export function openToSide(id) {
  setPanel('split', true);
  showInSplit(id);
}

/* ---------- Lenguaje ---------- */
async function loadLanguage(doc) {
  const description = LanguageDescription.matchFilename(kuroLanguages, doc.name);
  doc.languageName = description?.name ?? 'Plain Text';
  updateStatus();
  if (!description) return;
  doc.language = await description.load();
  const effects = compartments.language.reconfigure(doc.language);
  emit('preview');
  const target = targetFor(doc);
  target.dispatch(target.state.update({ effects }));
  if (splitId === doc.id) secondary.dispatch({ effects });
  emit('language');
}

/* ---------- Snippets del proyecto (.kuro/snippets.json) ---------- */
const snippetCache = new Map(); // raíz → { at, value }

providers.userSnippets = async (state) => {
  const doc = docs.get(state.facet(providers.docId));
  if (!doc?.path || doc.config) return null;
  const root = workspace.roots.find((r) => doc.path.toLowerCase().startsWith(r.path.toLowerCase() + '\\'))?.path;
  if (!root) return null;
  let cached = snippetCache.get(root);
  if (!cached || Date.now() - cached.at > 3000) {
    const value = invoke('read_file', { path: `${root}\\.kuro\\snippets.json` }).then((file) => parseUserSnippets(file.text), () => null);
    cached = { at: Date.now(), value };
    snippetCache.set(root, cached);
  }
  return cached.value;
};

/* ---------- Estilo por archivo (.editorconfig) ---------- */
const indentOf = (doc) => ({ size: doc.style?.indentSize ?? settings.tabSize, tabs: doc.style?.indentStyle === 'tab' });
const indentFor = (doc) => {
  const { size, tabs } = indentOf(doc);
  return compartments.indent.reconfigure(indentExtensions(size, tabs));
};

/** Opciones que describen el archivo al servidor de lenguaje. */
export const formattingOptions = (doc) => {
  const { size, tabs } = indentOf(doc);
  return { tabSize: size, insertSpaces: !tabs };
};

/** Busca `.editorconfig` desde la carpeta del archivo hasta la raíz del proyecto. */
async function loadStyle(doc) {
  if (!doc.path || doc.config) return;
  const root = workspace.roots.find((r) => doc.path.toLowerCase().startsWith(r.path.toLowerCase() + '\\'))?.path;
  if (!root) return;
  const files = [];
  let folder = doc.path.slice(0, doc.path.lastIndexOf('\\'));
  while (folder.length >= root.length) {
    const found = await invoke('read_file', { path: `${folder}\\.editorconfig` }).catch(() => null);
    if (found) {
      const config = parseEditorConfig(found.text);
      files.push({ relative: doc.path.slice(folder.length + 1).replaceAll('\\', '/'), config });
      if (config.root) break;
    }
    folder = folder.slice(0, folder.lastIndexOf('\\'));
  }
  doc.style = resolveEditorConfig(files);
  const effects = indentFor(doc);
  const target = targetFor(doc);
  target.dispatch(target.state.update({ effects }));
  if (splitId === doc.id) secondary.dispatch({ effects });
}

/** Recorta espacios y añade el salto final según `.editorconfig` o los ajustes. */
function applyHygiene(doc, silent) {
  const skip = new Set();
  // En el autoguardado no se toca la línea donde se está escribiendo.
  if (silent) {
    const state = doc.id === currentId ? primary.state : doc.state;
    for (const range of state.selection.ranges) skip.add(state.doc.lineAt(range.head).number);
  }
  const changes = hygieneChanges(doc.state.doc.toString(), {
    trim: doc.style?.trim ?? settings.trimTrailingWhitespace,
    finalNewline: doc.style?.finalNewline ?? settings.insertFinalNewline,
    skip,
  });
  if (changes.length) dispatchToDoc(doc.id, () => ({ changes }));
  if (doc.style?.eol) doc.crlf = doc.style.eol === 'crlf';
}

/* ---------- Abrir y mostrar ---------- */
function addDoc(fields, text) {
  const doc = {
    path: null,
    config: null,
    crlf: true,
    bom: false,
    encoding: 'utf-8',
    mtime: null,
    readOnly: false,
    language: [],
    languageName: 'Plain Text',
    scroll: 0,
    ...fields,
  };
  doc.state = makeState(doc, text);
  doc.saved = doc.state.doc;
  docs.set(doc.id, doc);
  const at = order.indexOf(currentId);
  order.splice(at < 0 ? order.length : at + 1, 0, doc.id);
  loadLanguage(doc).catch(showError);
  doc.styleLoaded = loadStyle(doc).catch(showError);
  return doc;
}

/** Abre un documento con datos ya leídos, sin mostrarlo (restauración de sesión). */
export function addTab(path, data) {
  return (
    allDocs().find((d) => d.path?.toLowerCase() === path.toLowerCase()) ??
    addDoc({ id: path, path, name: baseName(path), crlf: data.crlf, bom: data.bom, encoding: data.encoding, mtime: data.mtime, readOnly: data.readonly }, data.text)
  );
}

/** Orden de las pestañas según una lista de rutas; las fijadas van delante. */
export function setTabOrder(paths) {
  const rank = new Map(paths.map((path, index) => [path.toLowerCase(), index]));
  const at = (id) => rank.get(docs.get(id).path?.toLowerCase()) ?? paths.length;
  order.sort((a, b) => at(a) - at(b));
  sortPinned();
  render();
}

export function show(id, { record = true, focus = true, landing = true } = {}) {
  const doc = docs.get(id);
  if (!doc) return;
  const previous = currentDoc();
  if (previous && previous.id !== id) {
    previous.scroll = primary.scrollDOM.scrollTop;
    if (record) recordLocation();
  }
  const changed = currentId !== id;
  currentId = id;
  used = [...used.filter((other) => other !== id), id];
  focused = 'primary';
  if (changed) {
    primary.setState(doc.state);
    requestAnimationFrame(() => {
      primary.scrollDOM.scrollTop = doc.scroll;
    });
  }
  render();
  if (changed && record && landing) recordLocation();
  if (focus) primary.focus();
  emit('active');
}

export async function openPath(path, { line, column = 0, side = false, focus = true, record = true } = {}) {
  let doc = allDocs().find((d) => d.path?.toLowerCase() === path.toLowerCase());
  if (!doc) {
    const data = await invoke('read_file', { path });
    // Otra llamada pudo abrirlo mientras se leía.
    doc =
      allDocs().find((d) => d.path === path) ??
      addDoc({ id: path, path, name: baseName(path), crlf: data.crlf, bom: data.bom, encoding: data.encoding, mtime: data.mtime, readOnly: data.readonly }, data.text);
    if (data.lossy) toast(`READ ONLY · ${doc.name.toUpperCase()} CANNOT BE SAVED WITHOUT CHANGING ITS BYTES`);
    else if (data.mixed) toast(`MIXED LINE ENDINGS · SAVING ${doc.name.toUpperCase()} WILL USE CRLF`);
  }
  // Al cambiar de archivo la salida ya queda anotada al mostrar el otro.
  const switching = doc.id !== currentId;
  if (side) openToSide(doc.id);
  else show(doc.id, { focus, record, landing: !line });
  if (line) goToLine(line, column, !switching);
}

export function newFile() {
  untitledCount += 1;
  const doc = addDoc({ id: `untitled:${untitledCount}`, name: `untitled-${untitledCount}` }, '');
  show(doc.id);
}

/** Documento que no es (todavía) un archivo: ayuda, ajustes, etc. */
export function openVirtual({ id, name, text, readOnly = false, config = null, path = null, refresh = false }) {
  const existing = docs.get(id);
  const doc = existing ?? addDoc({ id, name, readOnly, config, path, crlf: false }, text);
  if (existing && refresh) {
    replaceContent(doc, text);
    doc.saved = doc.state.doc;
  }
  show(doc.id);
}

/* ---------- Posición ---------- */
export function goToLine(line, column = 0, rememberDeparture = true) {
  const view = activeView();
  if (!view) return;
  // Recordar también desde dónde se salta dentro del mismo archivo.
  if (rememberDeparture) recordLocation();
  const info = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
  const pos = Math.min(info.from + Math.max(column, 0), info.to);
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
  view.focus();
  recordLocation();
}

const locations = [];
let locationIndex = -1;

function recordLocation() {
  const doc = currentDoc();
  if (!doc) return;
  const entry = { id: doc.id, path: doc.path, pos: primary.state.selection.main.head };
  const last = locations[locationIndex];
  if (last && last.id === entry.id && last.pos === entry.pos) return;
  locations.splice(locationIndex + 1);
  locations.push(entry);
  if (locations.length > 100) locations.shift();
  locationIndex = locations.length - 1;
}

export async function navigate(step) {
  const next = locations[locationIndex + step];
  if (!next) return;
  locationIndex += step;
  if (docs.has(next.id)) show(next.id, { record: false });
  else if (next.path) await openPath(next.path, { record: false });
  else return;
  const pos = Math.min(next.pos, primary.state.doc.length);
  primary.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
}

/* ---------- Guardar ---------- */
let formatter = null;
/** Lo pone lsp.js; decide él si ese lenguaje se formatea al guardar. */
export const setFormatter = (format) => {
  formatter = format;
};

function markSaved(doc, text) {
  doc.saved = text;
  emit('content');
}

export async function save(id = activeDoc()?.id, { silent = false } = {}) {
  const doc = docs.get(id);
  if (!doc || doc.readOnly) return false;
  if (silent && (!doc.mtime || doc.saved?.toString() === '\u0000deleted')) return false;
  if (!doc.config && doc.path) {
    await doc.styleLoaded;
    // El autoguardado no formatea: movería el texto mientras se escribe.
    if (!silent) await formatter?.(doc)?.catch(console.error);
    applyHygiene(doc, silent);
  }
  const snapshot = doc.state.doc;
  const text = snapshot.toString();
  if (doc.config) {
    await invoke('write_config', { name: doc.config, text });
    markSaved(doc, snapshot);
    emit('config');
    if (!silent) toast('SAVED · ' + doc.name.toUpperCase());
    return true;
  }
  if (!doc.path) return silent ? false : saveAs(id);
  if (doc.ensureDir) await invoke('create_entry', { path: doc.ensureDir, isDir: true }).catch(() => {});
  const request = { path: doc.path, text, crlf: doc.crlf, bom: doc.bom, encoding: doc.encoding };
  try {
    doc.mtime = await invoke('write_file', { ...request, expectedMtime: doc.mtime });
  } catch (error) {
    if (error !== 'CONFLICT') throw error;
    if (silent) {
      if (doc.warnedMtime !== 'conflict') {
        doc.warnedMtime = 'conflict';
        toast(`EXTERNAL CHANGES IN ${doc.name.toUpperCase()}`);
      }
      return false;
    }
    const overwrite = await confirmAction('File changed on disk', `${doc.name} was modified by another program. Overwrite it with your version?`, 'Overwrite');
    if (!overwrite) return false;
    doc.mtime = await invoke('write_file', { ...request, expectedMtime: null });
  }
  doc.warnedMtime = null;
  markSaved(doc, snapshot);
  emit('saved');
  if (!silent) toast('SAVED · ' + doc.name.toUpperCase());
  return true;
}

export async function saveAs(id = activeDoc()?.id) {
  const doc = docs.get(id);
  if (!doc) return false;
  const root = rootFor(doc.path);
  const suggested = doc.path ?? (root ? `${root}\\${doc.name}` : doc.name);
  const path = await invoke('pick_save_path', { suggested });
  if (!path) return false;
  const snapshot = doc.state.doc;
  doc.mtime = await invoke('write_file', { path, text: snapshot.toString(), crlf: doc.crlf, bom: doc.bom, encoding: doc.encoding, expectedMtime: null });
  Object.assign(doc, { path, name: baseName(path), config: null, readOnly: false, ensureDir: null });
  markSaved(doc, snapshot);
  await loadLanguage(doc);
  render();
  emit('saved');
  return true;
}

export async function saveAll() {
  for (const doc of allDocs().filter(isDirty)) {
    if (!(await save(doc.id))) return false;
  }
  return true;
}

let autoSaveMode = 'off';
let autoSaveDelayMs = 1500;
let autoSaveTimer = null;
let autoSaveBound = false;
let autoSaving = false;

async function runAutoSave() {
  if (autoSaving) return;
  autoSaving = true;
  try {
    for (const doc of allDocs()) {
      if (doc.path && doc.mtime && isDirty(doc)) {
        await save(doc.id, { silent: true }).catch(() => {});
      }
    }
  } finally {
    autoSaving = false;
  }
}

export function setAutoSave(mode, delaySecs = 1.5) {
  autoSaveMode = ['afterDelay', 'onFocusChange'].includes(mode) ? mode : 'off';
  const clamped = Math.max(0.5, Math.min(30, Number(delaySecs) || 1.5));
  autoSaveDelayMs = Math.round(clamped * 1000);
  clearTimeout(autoSaveTimer);
  if (!autoSaveBound) {
    autoSaveBound = true;
    onDocumentsChange(() => {
      if (autoSaveMode !== 'afterDelay') return;
      clearTimeout(autoSaveTimer);
      autoSaveTimer = setTimeout(() => { runAutoSave(); }, autoSaveDelayMs);
    });
    window.addEventListener('blur', () => {
      if (autoSaveMode !== 'onFocusChange') return;
      runAutoSave();
    });
  }
}

/* ---------- Cerrar ---------- */
function drop(id) {
  const index = order.indexOf(id);
  order.splice(index, 1);
  docs.delete(id);
  used = used.filter((other) => other !== id);
  if (splitId === id) showInSplit(null);
  if (currentId === id) {
    currentId = null;
    const next = used.at(-1) ?? order[Math.min(index, order.length - 1)];
    if (next) show(next, { record: false });
    else primary.setState(EditorState.create({}));
  }
  render();
  emit('active');
}

/** true si se puede continuar (guardado o descartado), false si el usuario cancela. */
export async function resolveUnsaved(doc) {
  if (!isDirty(doc)) return true;
  show(doc.id);
  const choice = await dialog({
    title: `Save changes to ${doc.name}?`,
    message: 'Your changes will be lost if you do not save them.',
    buttons: [
      { label: 'Cancel', value: null },
      { label: "Don't Save", value: 'discard' },
      { label: 'Save', value: 'save', primary: true },
    ],
  });
  if (choice === 'discard') return true;
  return choice === 'save' ? save(doc.id) : false;
}

export async function close(id = activeDoc()?.id) {
  const doc = docs.get(id);
  if (!doc || !(await resolveUnsaved(doc))) return false;
  drop(id);
  return true;
}

export async function closeMany(list) {
  for (const doc of list) {
    if (!(await close(doc.id))) return false;
  }
  return true;
}

/* ---------- Pestañas fijadas y orden ---------- */
function sortPinned() {
  order.sort((a, b) => Number(Boolean(docs.get(b).pinned)) - Number(Boolean(docs.get(a).pinned)));
}

export function setPinned(id, pinned) {
  const doc = docs.get(id);
  if (!doc) return;
  doc.pinned = pinned;
  sortPinned();
  render();
  emit('tabs');
}

function moveTab(id, targetId) {
  const from = order.indexOf(id);
  const to = order.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, id);
  sortPinned();
  render();
  emit('tabs');
}

const unpinned = () => allDocs().filter((d) => !d.pinned);
export const closeAll = () => closeMany(unpinned());
export const closeOthers = (id = currentId) => closeMany(unpinned().filter((d) => d.id !== id));
export const closeToRight = (id = currentId) => closeMany(allDocs().slice(order.indexOf(id) + 1).filter((d) => !d.pinned));

export function cycle(step) {
  if (!order.length) return;
  const index = order.indexOf(currentId);
  show(order[(index + step + order.length) % order.length]);
}

/* ---------- Cambios hechos fuera del editor ---------- */
function replaceContent(doc, text) {
  const target = targetFor(doc);
  target.dispatch(target.state.update({ changes: { from: 0, to: target.state.doc.length, insert: Text.of(text.split('\n')) }, filter: false }));
  if (splitId === doc.id) secondary.setState(secondaryState(doc));
}

let checking = Promise.resolve();

/** `only` (rutas en minúsculas) limita la comprobación. Las llamadas van en fila. */
export function checkExternalChanges(only) {
  checking = checking.catch(() => {}).then(() => compareWithDisk(only));
  return checking;
}

/** Descarta lo que haya en el editor y vuelve a leer el archivo (tras restaurar una tarea). */
export async function reloadFromDisk(path) {
  const doc = allDocs().find((d) => d.path?.toLowerCase() === path.toLowerCase());
  if (!doc) return;
  const data = await invoke('read_file', { path: doc.path });
  replaceContent(doc, data.text);
  Object.assign(doc, { saved: doc.state.doc, mtime: data.mtime, crlf: data.crlf, bom: data.bom, encoding: data.encoding, warnedMtime: null });
  emit('content');
}

/** Cierra un documento sin preguntar: su archivo se acaba de retirar a propósito. */
export function discard(path) {
  const doc = allDocs().find((d) => d.path?.toLowerCase() === path.toLowerCase());
  if (doc) drop(doc.id);
}

async function compareWithDisk(only) {
  const wanted = only && new Set(only);
  const tracked = allDocs().filter((d) => d.path && d.mtime && (!wanted || wanted.has(d.path.toLowerCase())));
  if (!tracked.length) return;
  const times = await invoke('stat_files', { paths: tracked.map((d) => d.path) });
  for (const [index, doc] of tracked.entries()) {
    const time = times[index];
    if (time === doc.mtime) continue;
    if (!time) {
      doc.mtime = null;
      doc.saved = Text.of(['\u0000deleted']);
      toast(`${doc.name.toUpperCase()} WAS DELETED ON DISK`);
    } else if (!isDirty(doc)) {
      const data = await invoke('read_file', { path: doc.path });
      replaceContent(doc, data.text);
      Object.assign(doc, { saved: doc.state.doc, mtime: data.mtime, crlf: data.crlf, bom: data.bom, encoding: data.encoding, warnedMtime: null });
    } else if (doc.warnedMtime !== time) {
      doc.warnedMtime = time;
      toast(`EXTERNAL CHANGES IN ${doc.name.toUpperCase()}`);
    }
    emit('content');
  }
}

/** Tras renombrar un archivo o carpeta, los documentos abiertos siguen la ruta nueva. */
export function pathRenamed(from, to) {
  for (const doc of allDocs()) {
    if (!doc.path || (doc.path !== from && !doc.path.startsWith(from + '\\'))) continue;
    doc.path = to + doc.path.slice(from.length);
    doc.name = baseName(doc.path);
    loadLanguage(doc).catch(showError);
  }
  render();
}

/** Los documentos de algo enviado a la papelera se cierran si no tienen cambios. */
export function pathRemoved(path) {
  for (const doc of allDocs()) {
    if (!doc.path || (doc.path !== path && !doc.path.startsWith(path + '\\'))) continue;
    if (isDirty(doc)) doc.mtime = null;
    else drop(doc.id);
  }
  render();
}

/** Sustituye el texto de un documento abierto (se puede deshacer). */
export function setContent(id, text) {
  const doc = docs.get(id);
  if (doc) replaceContent(doc, text);
}

/* ---------- Puntos de interrupción ---------- */
export function toggleBreakpoint() {
  const view = activeView();
  if (view) view.dispatch({ effects: toggleBreakpointEffect.of(view.state.selection.main.head) });
}

export function clearBreakpoints() {
  for (const doc of allDocs()) {
    const target = targetFor(doc);
    target.dispatch(target.state.update({ effects: clearBreakpointsEffect.of(null) }));
  }
  toast('BREAKPOINTS CLEARED');
}

/** Puntos de los archivos abiertos, para el depurador. */
export const breakpointsByPath = () =>
  allDocs()
    .filter((d) => d.path && !d.config)
    .map((d) => ({ path: d.path, items: breakpointList(d.state) }))
    .filter((entry) => entry.items.length);

export function breakpointAtCursor() {
  const view = activeView();
  if (!view) return null;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const found = breakpointList(view.state).find((point) => point.line === line.number);
  return { pos: line.from, line: line.number, condition: found?.condition ?? '' };
}

export function setBreakpointCondition(pos, condition) {
  activeView()?.dispatch({ effects: conditionEffect.of({ pos, condition }) });
}

/** Acepta el formato de sesión: número de línea o { line, condition }. */
export function restoreBreakpoints(path, points) {
  const doc = allDocs().find((d) => d.path === path);
  if (!doc || !points?.length) return;
  const effects = points
    .map((point) => (typeof point === 'number' ? { line: point, condition: '' } : point))
    .filter(({ line }) => line >= 1 && line <= doc.state.doc.lines)
    .map(({ line, condition }) => conditionEffect.of({ pos: doc.state.doc.line(line).from, condition }));
  const target = targetFor(doc);
  target.dispatch(target.state.update({ effects }));
}

/** `unsaved` guarda el texto pendiente para recuperarlo tras un cierre brusco. */
export const sessionTabs = ({ unsaved = true } = {}) =>
  allDocs()
    .filter((d) => d.path && d.mtime && !d.config && !d.readOnly)
    .map((d) => ({
      path: d.path,
      breakpoints: breakpointList(d.state).map((p) => (p.condition ? p : p.line)),
      cursor: d.state.selection.main.head,
      pinned: d.pinned || undefined,
      ...(unsaved && isDirty(d) && d.state.doc.length <= MAX_UNSAVED_CHARS && !isSensitive(d.path) ? { unsaved: d.state.doc.toString(), base: d.mtime } : {}),
    }));

/** Devuelve true si había cambios sin guardar distintos de lo que hay en disco. */
export function restoreUnsaved(path, text, base) {
  const doc = allDocs().find((d) => d.path === path);
  if (!doc || typeof text !== 'string' || doc.state.doc.toString() === text) return false;
  replaceContent(doc, text);
  // Si el disco cambió desde entonces, guardar avisará del conflicto.
  doc.mtime = base || doc.mtime;
  return true;
}

export function restoreCursor(path, pos) {
  const doc = allDocs().find((d) => d.path === path);
  if (!doc) return;
  const target = targetFor(doc);
  target.dispatch(target.state.update({ selection: { anchor: Math.min(pos, doc.state.doc.length) }, scrollIntoView: true }));
}

/* ---------- Ajustes ---------- */
export function applySettings(next) {
  Object.assign(settings, next);
  const root = document.documentElement;
  root.style.setProperty('--editor-font-size', `${settings.fontSize}px`);
  root.style.setProperty('--editor-line-height', String(settings.lineHeight ?? 1.7));
  root.style.setProperty('--editor-ruler', `${settings.ruler || 0}ch`);
  root.toggleAttribute('data-ruler', Boolean(settings.ruler));
  const effectsFor = (doc) => [compartments.wrap.reconfigure(settings.wordWrap ? EditorView.lineWrapping : []), indentFor(doc), compartments.visuals.reconfigure(visualExtensions(settings))];
  for (const doc of allDocs()) {
    const target = targetFor(doc);
    target.dispatch(target.state.update({ effects: effectsFor(doc) }));
  }
  if (splitDoc()) secondary.dispatch({ effects: effectsFor(splitDoc()) });
  window.dispatchEvent(new Event('kuro:settings'));
}

/* ---------- Pintado ---------- */
function labelFor(doc) {
  return doc.path && !doc.config ? relativePath(doc.path) : doc.name;
}

function tabNode(doc) {
  const current = doc.id === currentId;
  const tab = el('div', `editor-tab shrink-0 pb-2.5 font-code text-code-sm flex items-center gap-1.5 cursor-pointer ${current ? 'is-current text-on-surface' : 'text-slate-ink hover:text-on-surface'}`);
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', String(current));
  tab.tabIndex = 0;
  tab.title = doc.path ?? doc.name;
  tab.dataset.id = doc.id;
  if (doc.pinned) tab.append(el('span', 'material-symbols-outlined tab-pin', 'keep'));
  // Solo la ruta relativa de la activa; el resto, el nombre, para que quepan más.
  tab.append(el('span', '', current ? labelFor(doc) : doc.name));
  if (isDirty(doc)) tab.append(el('span', 'w-1.5 h-1.5 rounded-full bg-vermilion'));
  const closeButton = el('button', 'editor-tab-close', '×');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', `Close ${doc.name}`);
  closeButton.addEventListener('click', (event) => {
    event.stopPropagation();
    close(doc.id).catch(showError);
  });
  tab.append(closeButton);
  tab.addEventListener('click', () => show(doc.id));
  tab.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') show(doc.id);
  });
  tab.addEventListener('auxclick', (event) => {
    if (event.button === 1 && !doc.pinned) close(doc.id).catch(showError);
  });
  tab.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const item = (label, action) => ({ label, run: () => Promise.resolve(action()).catch(showError) });
    openContextMenu(event.clientX, event.clientY, [
      item(doc.pinned ? 'Unpin Tab' : 'Pin Tab', () => setPinned(doc.id, !doc.pinned)),
      { divider: true },
      item('Close', () => close(doc.id)),
      item('Close Others', () => closeOthers(doc.id)),
      item('Close to the Right', () => closeToRight(doc.id)),
      item('Close All', closeAll),
    ]);
  });
  tab.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('.editor-tab-close')) return;
    const startX = event.clientX;
    const finish = (up) => {
      window.removeEventListener('pointerup', finish);
      // Solo cuenta como arrastre si el puntero se movió y acabó sobre otra pestaña.
      const over = document.elementFromPoint(up.clientX, up.clientY)?.closest('.editor-tab');
      if (over && Math.abs(up.clientX - startX) > 8) moveTab(doc.id, over.dataset.id);
    };
    window.addEventListener('pointerup', finish);
  });
  return tab;
}

export function render() {
  const bar = $('editor-tabs-bar');
  bar.querySelectorAll('.editor-tab').forEach((node) => node.remove());
  bar.prepend(...allDocs().map(tabNode));
  bar.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('welcome').classList.toggle('hidden', Boolean(currentDoc()));
  $('editor-primary').classList.toggle('hidden', !currentDoc());
  if (splitDoc()) $('split-name').textContent = labelFor(splitDoc());
  requestAnimationFrame(updateIndicators);
  updateStatus();
}

export function updateStatus() {
  const view = activeView();
  const doc = activeDoc();
  if (!view || !doc) {
    $('buffer-status').textContent = 'NO FILE';
    $('status-cursor').textContent = 'LN 1, COL 1';
    $('status-language').textContent = 'PLAIN TEXT';
    $('status-encoding').textContent = 'UTF-8';
    return;
  }
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const count = view.state.selection.ranges.length;
  const position = `LN ${line.number}, COL ${head - line.from + 1}` + (count > 1 ? ` · ${count} CURSORS` : '');
  $('status-cursor').textContent = position;
  const crumbs = breadcrumb(view.state);
  $('buffer-status').textContent = `${(serverLabel(doc) ?? doc.languageName).toUpperCase()} · ${position}` + (doc.readOnly ? ' · READ ONLY' : '') + (crumbs ? ` · ${crumbs}` : '');
  $('status-language').textContent = doc.languageName.toUpperCase();
  $('status-encoding').textContent = `${doc.encoding.toUpperCase()}${doc.bom ? ' BOM' : ''} · ${doc.crlf ? 'CRLF' : 'LF'}`;
}

