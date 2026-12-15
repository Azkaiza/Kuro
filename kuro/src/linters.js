// ESLint, Prettier y Ruff instalados en el equipo (linters.rs). Sus avisos se suman a
// los del servidor de lenguaje; si no están disponibles, todo queda como sin ellos.

import { EditorSelection } from '@codemirror/state';
import { invoke } from '@tauri-apps/api/core';
import * as docs from './documents.js';
import { formatOutcome, formatterChain, lintTool, mapCursor, shiftDiagnostics, toDiagnostics } from './linters-helpers.js';
import { refreshProblems, setExternalDiagnostics, setExternalFormatter, setProblemNotes } from './lsp.js';
import { debounce } from './terminal-layout.js';
import { confirmAction, el, showError, toast } from './ui.js';

const LINT_DELAY = 400;

// ruta en minúsculas → { tool, status, path, items, linted, placed, … }. `linted` es el
// texto analizado; `placed`, el texto sobre el que están colocados ahora los avisos.
const reports = new Map();
const timers = new Map();
let settingsKey = '';

const tools = () => docs.settings['editor.externalTools'];
const keyOf = (doc) => doc.path.toLowerCase();
const contentOf = (doc) => {
  const text = doc.state.doc.toString();
  // Se envía como está en disco: si no, una regla de finales de línea daría falsos avisos.
  return doc.crlf ? text.replaceAll('\n', '\r\n') : text;
};

function forget(key) {
  const report = reports.get(key);
  if (!report) return;
  reports.delete(key);
  setExternalDiagnostics(report.tool, report.path, []);
}

const forgetAll = () => [...reports.keys()].forEach(forget);

async function lint(id) {
  const doc = docs.docById(id);
  if (!doc?.path || doc.config) return;
  const key = keyOf(doc);
  const tool = lintTool(doc.name, tools());
  if (!tool) return forget(key);
  const linted = doc.state.doc;
  const result = await invoke('linter_run', { path: doc.path, content: contentOf(doc) });
  const current = docs.docById(id)?.state.doc;
  if (result.status === 'cancelled' || !current) return;
  let items = result.status === 'ok' ? toDiagnostics(result.diagnostics, tool, linted.toString()) : [];
  // Se siguió escribiendo mientras tanto: los avisos se recolocan.
  if (current !== linted) items = shiftDiagnostics(items, linted.toString(), current.toString());
  reports.set(key, { ...result, tool, path: doc.path, items, linted, placed: current });
  setExternalDiagnostics(tool, doc.path, items);
}

function schedule(doc) {
  if (!doc?.path || !lintTool(doc.name, tools())) return refreshProblems();
  let timer = timers.get(doc.id);
  if (!timer) {
    // Un archivo fuera de lo permitido o ya cerrado no es un fallo que mostrar.
    timer = debounce(() => lint(doc.id).catch(console.error), LINT_DELAY);
    timers.set(doc.id, timer);
  }
  timer();
}

/** Lint al abrir y al guardar; al escribir solo si se activa. */
function onDocuments(kind) {
  const open = docs.allDocs().filter((doc) => doc.path);
  const paths = new Set(open.map(keyOf));
  for (const key of [...reports.keys()]) if (!paths.has(key)) forget(key);
  // Un archivo de configuración guardado puede cambiar el resultado de los demás.
  if (kind === 'config') forgetAll();

  const active = docs.activeDoc();
  for (const doc of open) {
    const report = reports.get(keyOf(doc));
    if (!report) {
      if (doc === active) schedule(doc);
      continue;
    }
    const text = doc.state.doc;
    if (report.placed !== text) {
      report.items = shiftDiagnostics(report.items, report.placed.toString(), text.toString());
      report.placed = text;
      setExternalDiagnostics(report.tool, doc.path, report.items);
    }
    // Sin cambios pendientes y con otro texto: se acaba de guardar o de releer del disco.
    if (!text.eq(report.linted) && (!docs.isDirty(doc) || tools().lintOnType)) schedule(doc);
  }
  if (kind === 'saved') schedule(active);
  if (kind === 'active') refreshProblems();
}

function applyFormat(doc, sent, change) {
  docs.dispatchToDoc(doc.id, (state) => {
    const before = sent.toString();
    const after = before.slice(0, change.from) + change.insert + before.slice(change.to);
    const move = (position) => mapCursor(before, after, position, change);
    const { ranges, mainIndex } = state.selection;
    return {
      changes: change,
      selection: EditorSelection.create(ranges.map((range) => EditorSelection.range(move(range.anchor), move(range.head))), mainIndex),
    };
  });
}

/**
 * Recorre la cadena de formateadores del lenguaje. `lsp` formatea con el servidor y
 * dice si pudo. Devuelve `true` si alguien se ocupó; si no, `false` o el motivo.
 */
async function format(doc, { manual, lsp }) {
  if (!doc?.path || doc.config || doc.readOnly) return false;
  const chain = formatterChain(doc.name, tools());
  if (chain.every((step) => step === 'lsp')) return false;
  let hint = false;
  for (const step of chain) {
    if (step === 'lsp') {
      if (await lsp()) return true;
      continue;
    }
    const sent = doc.state.doc;
    const result = await invoke('formatter_run', { path: doc.path, content: contentOf(doc) });
    const outcome = formatOutcome(result, sent.toString());
    if (!outcome.handled) {
      hint = outcome.hint ?? hint;
      continue;
    }
    if (outcome.error) {
      if (manual) showError(outcome.error);
      else toast(`NOT FORMATTED · ${step.toUpperCase()} FAILED`);
    } else if (outcome.change) {
      if (doc.state.doc !== sent) toast('FILE CHANGED · FORMAT AGAIN');
      else applyFormat(doc, sent, outcome.change);
    }
    return true;
  }
  return hint;
}

async function trust(root) {
  const yes = await confirmAction(
    'Run linters in this folder?',
    `ESLint, Prettier and Ruff load configuration and plugins that are code. Trusting the folder also allows its language servers and debugger. Only allow it for folders you trust: ${root}`,
    'Trust and Run',
    { safe: true },
  );
  if (!yes) return;
  await invoke('lsp_trust', { root });
  window.dispatchEvent(new Event('kuro:trust'));
}

/** Comando de instalación con su botón de copiar. Kuro nunca lo ejecuta. */
export function installRow(command) {
  const row = el('div', 'flex items-center gap-2 mt-1');
  const copy = el('button', 'html-tool font-label text-label-sm shrink-0', 'Copy');
  copy.type = 'button';
  copy.setAttribute('aria-label', `Copy: ${command}`);
  copy.addEventListener('click', () => invoke('clipboard_write', { text: command }).then(() => toast('COMMAND COPIED'), showError));
  row.append(el('code', 'font-code text-code-sm break-all select-text min-w-0', command), copy);
  return row;
}

/** Aviso del archivo activo para el panel Problems. */
function notes() {
  const doc = docs.activeDoc();
  const report = doc?.path ? reports.get(keyOf(doc)) : null;
  if (!report || report.status === 'ok' || report.status === 'unsupported') return [];
  const box = el('div', 'empty-state mb-2');
  const label = { untrusted: 'blocked · untrusted folder', 'not-found': 'not found', error: 'failed' }[report.status];
  box.append(el('p', 'text-on-surface', `${report.tool} · ${label}`), ...(report.install ?? []).map(installRow));
  if (report.message) box.append(el('p', 'break-words select-text', report.message));
  if (report.status === 'untrusted') {
    const button = el('button', 'welcome-action', 'Trust Folder...');
    button.type = 'button';
    button.addEventListener('click', () => trust(report.root).catch(showError));
    box.append(button);
  }
  return [box];
}

export async function showLinterStatus() {
  const root = docs.workspace.roots[0];
  if (!root) return toast('OPEN A FOLDER FIRST');
  const found = await invoke('linter_detect_all', { root: root.path });
  const lines = found.map((tool) => {
    const detail = tool.status === 'ready' ? `${tool.source === 'project' ? 'project' : 'PATH'} · ${tool.path}` : tool.status === 'untrusted' ? 'folder not trusted' : `install: ${tool.install.join('  or  ')}`;
    return `${tool.name.padEnd(10)} ${tool.status.padEnd(11)} ${detail}`;
  });
  docs.openVirtual({ id: 'help:linters', name: 'linters.txt', text: `${root.path}\n\n${lines.join('\n')}\n`, readOnly: true, refresh: true });
}

/** Vuelve a analizar el archivo activo desde cero. */
const restart = () => {
  forgetAll();
  schedule(docs.activeDoc());
};

export function initLinters() {
  setExternalFormatter(format);
  setProblemNotes(notes);
  docs.onDocumentsChange(onDocuments);
  window.addEventListener('kuro:trust', restart);
  // Al volver de una terminal puede haberse instalado lo que faltaba.
  window.addEventListener('focus', () => {
    const doc = docs.activeDoc();
    if (doc?.path && reports.get(keyOf(doc))?.status !== 'ok') schedule(doc);
  });
  window.addEventListener('kuro:settings', () => {
    const next = JSON.stringify(tools() ?? null);
    if (next === settingsKey) return;
    settingsKey = next;
    restart();
  });
}
