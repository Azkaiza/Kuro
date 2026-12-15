// Cliente LSP: sincroniza documentos con los servidores instalados y pinta sus respuestas.

import { insertCompletionText, pickedCompletion, snippet } from '@codemirror/autocomplete';
import { setDiagnostics } from '@codemirror/lint';
import { mergeSources } from './linters-helpers.js';
import { Channel, invoke } from '@tauri-apps/api/core';
import * as docs from './documents.js';
import { providers, setSemanticTokens, setSignature } from './editor-setup.js';
import { $, askText, confirmAction, el, openPalette, fuzzy, showError, toast } from './ui.js';
import { applyTextEditsToString, decodeSemanticTokens, fromLspSnippet, incrementalRangeFromStrings, normalizeSymbols, planWorkspaceEdit, validateWorkspaceEditDocs } from './lsp-helpers.js';
import { renderMarkdown } from './markdown.js';
import { lspViewHooks, openPeek, peekSlice, refreshLspViews } from './lsp-view.js';

const SEMANTIC_TYPES = ['namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable', 'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment', 'string', 'number', 'regexp', 'operator', 'decorator'];

/** Los enlaces no navegan: se copian para abrirlos donde el usuario quiera. */
const copyLink = (href) => invoke('clipboard_write', { text: href }).then(() => toast('LINK COPIED'), showError);

const LANGUAGES = {
  rs: ['rust', 'rust'],
  c: ['cpp', 'c'],
  h: ['cpp', 'cpp'],
  cpp: ['cpp', 'cpp'],
  cc: ['cpp', 'cpp'],
  cxx: ['cpp', 'cpp'],
  hpp: ['cpp', 'cpp'],
  js: ['typescript', 'javascript'],
  mjs: ['typescript', 'javascript'],
  cjs: ['typescript', 'javascript'],
  jsx: ['typescript', 'javascriptreact'],
  ts: ['typescript', 'typescript'],
  tsx: ['typescript', 'typescriptreact'],
  py: ['python', 'python'],
  go: ['go', 'go'],
  java: ['java', 'java'],
  cs: ['csharp', 'csharp'],
  dart: ['dart', 'dart'],
  html: ['html', 'html'],
  css: ['css', 'css'],
  scss: ['css', 'scss'],
  less: ['css', 'less'],
  json: ['json', 'json'],
};
const REQUEST_TIMEOUT = 20000;
const COMPLETION_TYPES = { 2: 'method', 3: 'function', 4: 'function', 5: 'property', 6: 'variable', 7: 'class', 8: 'interface', 9: 'namespace', 10: 'property', 12: 'constant', 13: 'enum', 14: 'keyword', 20: 'constant', 21: 'constant', 22: 'class', 23: 'property', 24: 'keyword', 25: 'type' };

const servers = new Map(); // `${lenguaje}|${raíz}` → servidor
const diagnostics = new Map(); // ruta en minúsculas → { path, items }
// Cada linter externo tiene su mapa: ni el servidor borra sus avisos ni los recibe.
const external = { eslint: new Map(), ruff: new Map() };
const allDiagnostics = () => mergeSources([['lsp', diagnostics], ...Object.entries(external)]);
let externalFormatter = null;
let problemNotes = () => [];
export const setExternalFormatter = (format) => {
  externalFormatter = format;
};
export const setProblemNotes = (provider) => {
  problemNotes = provider;
};
const declined = new Set();
const trustPrompts = new Map();
const readyListeners = [];
/** Avisa cuando un servidor queda listo (el Outline pasa a usarlo). */
export const onServerReady = (listener) => readyListeners.push(listener);

/* ---------- Rutas y posiciones ---------- */
const toUri = (path) =>
  'file:///' +
  path
    .replaceAll('\\', '/')
    .split('/')
    .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
    .join('/');

function fromUri(uri) {
  const path = decodeURIComponent(uri.replace(/^file:\/\/\//, '')).replaceAll('/', '\\');
  return path.charAt(0).toUpperCase() + path.slice(1);
}

const toPosition = (text, offset) => {
  const line = text.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
};

function toOffset(text, position) {
  if (position.line >= text.lines) return text.length;
  const line = text.line(position.line + 1);
  return Math.min(line.from + position.character, line.to);
}

const languageOf = (doc) => LANGUAGES[doc.name.split('.').pop().toLowerCase()] ?? null;

function rootFor(path) {
  const lower = path.toLowerCase();
  return docs.workspace.roots.find((r) => lower.startsWith(r.path.toLowerCase() + '\\'))?.path ?? null;
}

/** Servidor que atiende a un documento (los externos usan uno ya abierto del mismo lenguaje). */
function serverFor(doc) {
  if (!doc?.path || doc.config) return null;
  const language = languageOf(doc);
  if (!language) return null;
  const root = rootFor(doc.path);
  if (root) return servers.get(`${language[0]}|${root}`) ?? null;
  return doc.readOnly ? ([...servers.values()].find((s) => s.language === language[0]) ?? null) : null;
}

/* ---------- Protocolo ---------- */
function post(server, message) {
  if (server.id === null) return Promise.resolve();
  return invoke('lsp_send', { id: server.id, message: JSON.stringify({ jsonrpc: '2.0', ...message }) });
}
const notify = (server, method, params) => post(server, { method, params }).catch(console.error);

function request(server, method, params) {
  const id = ++server.requestId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.pending.delete(id);
      reject(new Error(`${server.name} did not answer in time`));
    }, REQUEST_TIMEOUT);
    server.pending.set(id, { resolve, reject, timer });
    post(server, { id, method, params }).catch(reject);
  });
}

function onMessage(server, raw) {
  const message = JSON.parse(raw);
  if (message.method !== undefined) {
    if (message.id !== undefined) {
      if (message.method === 'workspace/configuration') {
        const items = message.params?.items ?? [];
        const result = items.map((item) => (item?.section && docs.settings?.[item.section]) ?? {});
        post(server, { id: message.id, result }).catch(console.error);
      } else if (message.method === 'workspace/applyEdit') {
        applyWorkspaceEdit(message.params?.edit)
          .then((result) => post(server, { id: message.id, result }))
          .catch((err) => post(server, { id: message.id, result: { applied: false, failureReason: String(err) } }));
      } else {
        post(server, { id: message.id, result: null }).catch(console.error);
        if (message.method === 'workspace/semanticTokens/refresh') refreshSemantic(server);
        if (message.method === 'workspace/inlayHint/refresh') refreshLspViews();
      }
    } else if (message.method === 'textDocument/publishDiagnostics') {
      publish(message.params);
    } else if (message.method === '$/progress') {
      progress(server, message.params);
    }
    return;
  }
  const waiting = server.pending.get(message.id);
  if (!waiting) return;
  server.pending.delete(message.id);
  clearTimeout(waiting.timer);
  if (message.error) waiting.reject(new Error(message.error.message));
  else waiting.resolve(message.result);
}

function progress(server, { token, value }) {
  if (value.kind === 'end') server.progress.delete(token);
  else {
    const previous = server.progress.get(token);
    server.progress.set(token, { title: value.title ?? previous?.title ?? '', percentage: value.percentage });
  }
  const current = [...server.progress.values()].pop();
  // Al terminar de indexar el servidor sabe más: volver a pedir los colores.
  if (server.busy && !current) {
    refreshSemantic(server);
    refreshLspViews();
  }
  server.busy = Boolean(current);
  const percent = current?.percentage === undefined ? '' : ` ${current.percentage}%`;
  $('status-message').textContent = current ? `${server.name.toUpperCase()} · ${current.title.toUpperCase()}${percent}` : 'IDLE';
  renderProblems();
}

/* ---------- Arranque y parada ---------- */
/** Una sola pregunta por carpeta, la haga el servidor de lenguaje o el depurador. */
export function askTrust(root, name, title = 'Run language servers in this folder?', detail = `${name} may execute code from the project (build scripts, macros, plugins).`) {
  if (!trustPrompts.has(root)) {
    trustPrompts.set(
      root,
      confirmAction(
        title,
        `${detail} Only allow it for folders you trust: ${root}`,
        'Trust and Run',
        { safe: true },
      ).then(async (yes) => {
        if (yes) {
          await invoke('lsp_trust', { root });
          window.dispatchEvent(new Event('kuro:trust'));
        } else declined.add(root);
        trustPrompts.delete(root);
        return yes;
      }),
    );
  }
  return trustPrompts.get(root);
}

async function start(server) {
  const onData = new Channel();
  onData.onmessage = (raw) => onMessage(server, raw);
  const onExit = new Channel();
  onExit.onmessage = (stderr) => {
    if (server.stopped) return;
    server.status = 'failed';
    server.detail = stderr.split('\n').slice(-3).join(' ').slice(0, 300);
    for (const waiting of server.pending.values()) waiting.reject(new Error(`${server.name} stopped`));
    server.pending.clear();
    server.progress.clear();
    renderProblems();
    docs.updateStatus();
  };
  let started;
  try {
    started = await invoke('lsp_start', { root: server.root, language: server.language, onMessage: onData, onExit });
  } catch (error) {
    const text = String(error);
    if (text.startsWith('UNTRUSTED:')) {
      server.name = text.slice(10);
      server.status = 'declined';
      renderProblems();
      if (!declined.has(server.root) && (await askTrust(server.root, server.name))) await start(server);
      return;
    }
    if (text.startsWith('MISSING:')) {
      const [name, hint] = text.slice(8).split('|');
      Object.assign(server, { name, hint, status: 'missing' });
    } else {
      Object.assign(server, { status: 'failed', detail: text });
    }
    renderProblems();
    return;
  }
  if (server.stopped) {
    invoke('lsp_stop', { id: started.id }).catch(() => {});
    return;
  }
  Object.assign(server, { id: started.id, name: started.name, status: 'starting' });
  renderProblems();
  const uri = toUri(server.root);
  const result = await request(server, 'initialize', {
    processId: null,
    rootUri: uri,
    workspaceFolders: [{ uri, name: docs.baseName(server.root) }],
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      window: { workDoneProgress: true },
      workspace: { configuration: true, workspaceFolders: true, applyEdit: true, symbol: {}, semanticTokens: { refreshSupport: true }, inlayHint: { refreshSupport: true } },
      textDocument: {
        synchronization: { didSave: true },
        completion: { contextSupport: true, completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], resolveSupport: { properties: ['documentation', 'detail'] } } },
        signatureHelp: { signatureInformation: { parameterInformation: { labelOffsetSupport: true } } },
        semanticTokens: { requests: { full: true }, tokenTypes: SEMANTIC_TYPES, tokenModifiers: [], formats: ['relative'] },
        hover: { contentFormat: ['markdown', 'plaintext'] },
        publishDiagnostics: {},
        documentHighlight: {},
        inlayHint: {},
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        definition: { linkSupport: true },
        declaration: { linkSupport: true },
        typeDefinition: { linkSupport: true },
        references: {},
        callHierarchy: {},
        formatting: {},
        rename: { prepareSupport: false },
        codeAction: {},
      },
    },
  });
  server.capabilities = result.capabilities;
  const syncCapability = result.capabilities.textDocumentSync;
  server.syncKind = typeof syncCapability === 'number' ? syncCapability : (syncCapability?.change ?? 1);
  await notify(server, 'initialized', {});
  server.status = 'ready';
  renderProblems();
  docs.updateStatus();
  sync();
  refreshLspViews();
  readyListeners.forEach((listener) => listener());
}

function ensureServer(language, root) {
  const key = `${language}|${root}`;
  if (servers.has(key)) return servers.get(key);
  const server = { language, root, id: null, name: language, status: 'starting', requestId: 0, pending: new Map(), open: new Map(), progress: new Map() };
  servers.set(key, server);
  start(server).catch((error) => {
    Object.assign(server, { status: 'failed', detail: String(error.message ?? error) });
    renderProblems();
  });
  return server;
}

function stop(key) {
  const server = servers.get(key);
  server.stopped = true;
  servers.delete(key);
  if (server.id !== null) invoke('lsp_stop', { id: server.id }).catch(() => {});
}

/** Vuelve a intentar los servidores que no arrancaron (tras instalar o dar permiso). */
export function restartServers() {
  declined.clear();
  for (const [key, server] of [...servers]) {
    if (server.status !== 'ready') stop(key);
  }
  sync();
}

/* ---------- Sincronización ---------- */
let syncTimer = null;
export function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 250);
}

function sync() {
  clearTimeout(syncTimer);
  const roots = new Set(docs.workspace.roots.map((r) => r.path));
  for (const [key, server] of [...servers]) {
    if (roots.has(server.root)) continue;
    stop(key);
    for (const lower of diagnostics.keys()) {
      if (lower.startsWith(server.root.toLowerCase() + '\\')) diagnostics.delete(lower);
    }
  }
  const wanted = new Map(); // servidor → ids de sus documentos
  for (const doc of docs.allDocs()) {
    const language = doc.path && !doc.config ? languageOf(doc) : null;
    if (!language) continue;
    const root = rootFor(doc.path);
    const server = root ? ensureServer(language[0], root) : serverFor(doc);
    if (!server || server.status !== 'ready') continue;
    if (!wanted.has(server)) wanted.set(server, new Set());
    wanted.get(server).add(doc.id);
    syncDoc(server, doc, language[1]);
  }
  for (const server of servers.values()) {
    for (const [id, entry] of server.open) {
      if (wanted.get(server)?.has(id)) continue;
      notify(server, 'textDocument/didClose', { textDocument: { uri: entry.uri } });
      server.open.delete(id);
    }
  }
  renderProblems();
  docs.updateStatus();
}

const toChanges = (text, edits) => edits.map((e) => ({ from: toOffset(text, e.range.start), to: toOffset(text, e.range.end), insert: e.newText ?? '' }));

/** Todo o nada: primero se lee y comprueba cada destino; después se escribe. */
async function applyWorkspaceEdit(edit) {
  const fail = (failureReason) => ({ applied: false, failureReason });
  if (!edit) return fail('Empty edit');
  const { byUri, unsupported } = planWorkspaceEdit(edit);
  if (unsupported.length) return fail(`Kuro does not apply file operations (${[...new Set(unsupported)].join(', ')}); nothing was changed`);
  if (!byUri.size) return { applied: true };

  sync();
  const open = [];
  const closed = [];
  const targets = [];
  for (const [uri, edits] of byUri) {
    const path = fromUri(uri);
    const doc = docs.allDocs().find((d) => d.path?.toLowerCase() === path.toLowerCase());
    if (doc) {
      const srv = serverFor(doc);
      const entry = srv?.open.get(doc.id);
      const synced = Boolean(srv && srv.status === 'ready' && entry && entry.text === doc.state.doc);
      targets.push({ name: docs.baseName(doc.path), isDirty: docs.isDirty(doc), synced });
      if (doc.readOnly) return fail(`${doc.name} is read only`);
      open.push({ doc, edits, text: doc.state.doc });
    } else {
      const file = await invoke('read_file', { path });
      if (file.readonly) return fail(`${docs.baseName(path)} is outside the project`);
      closed.push({ path, file, updated: applyTextEditsToString(file.text, edits) });
    }
  }
  const check = validateWorkspaceEditDocs(targets);
  if (!check.ok) return fail(check.failureReason);
  const times = closed.length ? await invoke('stat_files', { paths: closed.map((c) => c.path) }) : [];
  const stale = closed.find((c, i) => times[i] !== c.file.mtime);
  if (stale) return fail(`External changes in ${docs.baseName(stale.path)}`);
  if (open.some((o) => o.doc.state.doc !== o.text)) return fail('The document changed while preparing the edit');

  for (const { path, file, updated } of closed) {
    try {
      await invoke('write_file', { path, text: updated, crlf: file.crlf, bom: file.bom, encoding: file.encoding, expectedMtime: file.mtime });
    } catch (error) {
      if (error === 'CONFLICT') return fail(`External changes in ${docs.baseName(path)}`);
      throw error;
    }
  }
  for (const { doc, edits } of open) docs.dispatchToDoc(doc.id, (state) => ({ changes: toChanges(state.doc, edits) }));
  return { applied: true };
}

function syncDoc(server, doc, languageId) {
  const uri = toUri(doc.path);
  let entry = server.open.get(doc.id);
  if (entry && entry.uri !== uri) {
    notify(server, 'textDocument/didClose', { textDocument: { uri: entry.uri } });
    entry = null;
  }
  const text = doc.state.doc;
  if (!entry) {
    server.open.set(doc.id, { uri, text, saved: doc.saved, version: 1 });
    notify(server, 'textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text: text.toString() } });
    paint(doc);
    scheduleSemantic(server, doc.id);
    return;
  }
  if (entry.text !== text) {
    const prevText = entry.text;
    entry.text = text;
    entry.version += 1;
    let contentChanges = [{ text: text.toString() }];
    if (server.syncKind === 2) {
      try {
        const inc = incrementalRangeFromStrings(prevText.toString(), text.toString());
        if (inc.length) contentChanges = inc;
      } catch {
        contentChanges = [{ text: text.toString() }];
      }
    }
    notify(server, 'textDocument/didChange', { textDocument: { uri, version: entry.version }, contentChanges });
    scheduleSemantic(server, doc.id);
  }
  if (entry.saved !== doc.saved) {
    entry.saved = doc.saved;
    notify(server, 'textDocument/didSave', { textDocument: { uri } });
  }
}

/* ---------- Diagnósticos ---------- */
const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' };

function publish({ uri, diagnostics: items }) {
  const path = fromUri(uri);
  const lower = path.toLowerCase();
  if (items.length) diagnostics.set(lower, { path, items });
  else diagnostics.delete(lower);
  const doc = docs.allDocs().find((d) => d.path?.toLowerCase() === lower);
  if (doc) paint(doc);
  renderProblems();
}

export function setExternalDiagnostics(tool, path, items) {
  const lower = path.toLowerCase();
  if (items.length) external[tool].set(lower, { path, items });
  else external[tool].delete(lower);
  const doc = docs.allDocs().find((d) => d.path?.toLowerCase() === lower);
  if (doc) paint(doc);
  renderProblems();
}

function paint(doc) {
  const items = allDiagnostics().get(doc.path.toLowerCase())?.items ?? [];
  docs.dispatchToDoc(doc.id, (state) => {
    const marks = items
      .map((item) => {
        const from = toOffset(state.doc, item.range.start);
        const to = Math.max(toOffset(state.doc, item.range.end), from);
        return { from, to, severity: SEVERITY[item.severity] ?? 'error', message: item.message, source: item.origin };
      })
      .sort((a, b) => a.from - b.from);
    return setDiagnostics(state, marks);
  });
}

/** Errores y avisos ordenados por archivo y línea. */
export function problems() {
  return [...allDiagnostics().values()]
    .filter((entry) => rootFor(entry.path))
    .sort((a, b) => a.path.localeCompare(b.path))
    .flatMap((entry) =>
      entry.items
        .filter((item) => (item.severity ?? 1) <= 2)
        .map((item) => ({ path: entry.path, severity: item.severity ?? 1, message: item.message.split('\n')[0], line: item.range.start.line + 1, column: item.range.start.character, origin: item.origin }))
        .sort((a, b) => a.line - b.line),
    );
}

function problemRow(problem) {
  const row = el('button', 'problem-row');
  row.type = 'button';
  row.title = problem.message;
  row.append(
    el('span', `problem-dot${problem.severity === 1 ? ' is-error' : ''}`),
    el('span', 'text-on-surface shrink-0', `${docs.relativePath(problem.path)}:${problem.line}`),
    el('span', 'problem-origin', problem.origin),
    el('span', 'truncate', problem.message),
  );
  row.addEventListener('click', () => docs.openPath(problem.path, { line: problem.line, column: problem.column }).catch(showError));
  return row;
}

const STATUS_LABELS = { starting: 'starting...', missing: 'not installed', declined: 'not allowed in this folder', failed: 'stopped' };

function serverNote(server) {
  const box = el('div', 'empty-state mb-2');
  const label = STATUS_LABELS[server.status] ?? (server.busy ? 'indexing...' : 'ready');
  box.append(el('p', 'text-on-surface', `${server.name} · ${label}`));
  if (server.status === 'missing') box.append(el('p', 'font-code text-code-sm break-words select-text', server.hint));
  if (server.status === 'failed' && server.detail) box.append(el('p', 'break-words', server.detail));
  if (server.status !== 'ready' && server.status !== 'starting') {
    const retry = el('button', 'welcome-action', server.status === 'declined' ? 'Allow...' : 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', restartServers);
    box.append(retry);
  }
  return box;
}

let renderTimer = null;
export const refreshProblems = () => renderProblems();
function renderProblems() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    const list = problems().slice(0, 300);
    const running = [...servers.values()];
    const empty = () => el('p', 'empty-state', running.length ? 'No problems reported.' : 'Open a source file to start its language server.');
    $('problems-list').replaceChildren(...problemNotes(), ...(list.length ? list.map(problemRow) : [empty()]));
    $('diagnostics-list').replaceChildren(...running.map(serverNote), ...problemNotes(), ...(list.length ? list.map(problemRow) : [empty()]));
    const count = `${list.length} NOTICE${list.length === 1 ? '' : 'S'}`;
    $('diagnostics-title').textContent = running.length ? `LSP · ${count}` : list.length ? `LINT · ${count}` : 'LSP · NOT RUNNING';
    document.querySelector('[data-bottom-tab="problems"]').textContent = list.length ? `Problems (${list.length})` : 'Problems';
    $('diagnostics-dot').classList.toggle('hidden', !list.some((p) => p.severity === 1));
  }, 100);
}

/* ---------- Peticiones desde el cursor ---------- */
function cursorContext(position) {
  const view = docs.activeView();
  const doc = docs.activeDoc();
  const server = serverFor(doc);
  if (!view || !server) {
    toast('NO LANGUAGE SERVER FOR THIS FILE');
    return null;
  }
  if (server.status !== 'ready') {
    toast(`${server.name.toUpperCase()} · ${(STATUS_LABELS[server.status] ?? server.status).toUpperCase()}`);
    return null;
  }
  sync();
  const offset = position ?? view.state.selection.main.head;
  return { view, doc, server, params: { textDocument: { uri: toUri(doc.path) }, position: toPosition(view.state.doc, offset) } };
}

const openLocation = (location) => docs.openPath(location.path, { line: location.line, column: location.column });

function pickLocations(title, locations) {
  if (!locations.length) return toast(`NO ${title.toUpperCase()} FOUND`);
  if (locations.length === 1) return openLocation(locations[0]);
  openPalette({
    placeholder: `${locations.length} ${title}...`,
    items: (query) =>
      locations
        .filter((l) => fuzzy(`${l.name ?? ''} ${docs.relativePath(l.path)}`, query) !== null)
        .map((l) => ({
          group: `L${l.line}`,
          label: l.name ?? docs.relativePath(l.path),
          hint: l.name ? docs.relativePath(l.path) : '',
          run: () => openLocation(l).catch(showError),
        })),
  });
}

function asLocation(item) {
  const range = item.targetSelectionRange ?? item.selectionRange ?? item.range;
  return { path: fromUri(item.targetUri ?? item.uri), line: range.start.line + 1, column: range.start.character };
}

async function locate(method, title, position) {
  const context = cursorContext(position);
  if (!context) return;
  const params = method === 'references' ? { ...context.params, context: { includeDeclaration: true } } : context.params;
  const result = await request(context.server, `textDocument/${method}`, params);
  await pickLocations(title, [result ?? []].flat().map(asLocation));
}

export const goToDefinition = () => locate('definition', 'definitions');

/** Mientras indexa, rust-analyzer descarta peticiones con «content modified»: se insiste un poco. */
async function requestSettled(server, method, params, tries = 4) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await request(server, method, params);
    } catch (error) {
      if (!/content modified/i.test(error.message)) throw error;
      if (attempt >= tries) throw new Error(`${server.name} is still loading; try again in a moment`);
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
}

/** La definición bajo la línea actual, sin salir del archivo. */
export async function peekDefinition() {
  const context = cursorContext();
  if (!context) return;
  const { view, server, params } = context;
  const at = view.state.selection.main.head;
  const sent = view.state.doc;
  const result = await requestSettled(server, 'textDocument/definition', params);
  const locations = [result ?? []].flat().map(asLocation);
  // A medio indexar, «no hay definición» no significa que no la haya.
  if (!locations.length) return toast(server.busy ? `${server.name.toUpperCase()} · STILL INDEXING, TRY AGAIN` : 'NO DEFINITIONS FOUND');
  const [target] = locations;
  // Si está abierto se enseña lo que hay en el editor, con sus cambios sin guardar.
  const open = docs.allDocs().find((d) => d.path?.toLowerCase() === target.path.toLowerCase());
  const text = open ? open.state.doc.toString() : (await invoke('read_file', { path: target.path })).text;
  if (view.state.doc !== sent) return;
  const more = locations.length > 1 ? ` · 1 of ${locations.length}` : '';
  openPeek(view, at, {
    ...peekSlice(text, target.line),
    title: `${docs.relativePath(target.path)}:${target.line}${more}`,
    open: () => openLocation(target).catch(showError),
  });
}

/* Apariciones y pistas: sin servidor o sin soporte se devuelve null y no se dibuja nada. */
async function askServer(state, method, capability, extra) {
  const doc = docOf(state);
  const server = serverFor(doc);
  if (!server || server.status !== 'ready' || !server.capabilities?.[capability]) return null;
  sync();
  return request(server, method, { textDocument: { uri: toUri(doc.path) }, ...extra }).catch(() => null);
}
export const goToDeclaration = () => locate('declaration', 'declarations');
export const goToTypeDefinition = () => locate('typeDefinition', 'type definitions');
export const findReferences = () => locate('references', 'references');

export async function showCalls(direction) {
  const context = cursorContext();
  if (!context) return;
  const items = await request(context.server, 'textDocument/prepareCallHierarchy', context.params);
  if (!items?.length) return toast('NO FUNCTION AT CURSOR');
  const calls = (await request(context.server, `callHierarchy/${direction}Calls`, { item: items[0] })) ?? [];
  const locations = calls.map((call) => {
    const other = direction === 'incoming' ? call.from : call.to;
    return { ...asLocation(other), name: other.name };
  });
  await pickLocations(`${direction} calls`, locations);
}

export function nextProblem(step) {
  const list = problems();
  if (!list.length) return toast('NO PROBLEMS');
  const view = docs.activeView();
  const path = (docs.activeDoc()?.path ?? '').toLowerCase();
  const line = view ? view.state.doc.lineAt(view.state.selection.main.head).number : 0;
  const compare = (p) => p.path.toLowerCase().localeCompare(path) || p.line - line;
  const target = step > 0 ? (list.find((p) => compare(p) > 0) ?? list[0]) : (list.findLast((p) => compare(p) < 0) ?? list[list.length - 1]);
  docs.openPath(target.path, { line: target.line, column: target.column }).catch(showError);
}

/* ---------- Autocompletado y ayuda flotante ---------- */
const docOf = (state) => docs.docById(state.facet(providers.docId));

async function complete(context) {
  const doc = docOf(context.state);
  const server = serverFor(doc);
  if (!server || server.status !== 'ready') return null;
  const word = context.matchBefore(/[\p{L}\p{N}_$]*/u);
  const previous = context.state.sliceDoc(Math.max(0, word.from - 2), word.from);
  const member = /(\.|::|->)$/.test(previous);
  // Además de `.`, `::` y `->`, valen los caracteres que anuncie el servidor (`<`, `:`, `/`...).
  const typed = context.state.sliceDoc(Math.max(0, context.pos - 1), context.pos);
  const trigger = server.capabilities?.completionProvider?.triggerCharacters?.includes(typed) ? typed : null;
  if (!context.explicit && word.from === word.to && !member && !trigger) return null;
  sync();
  const result = await request(server, 'textDocument/completion', {
    textDocument: { uri: toUri(doc.path) },
    position: toPosition(context.state.doc, context.pos),
    context: trigger ? { triggerKind: 2, triggerCharacter: trigger } : { triggerKind: 1 },
  }).catch(() => null);
  if (!result || context.aborted) return null;
  const items = (Array.isArray(result) ? result : result.items).slice();
  items.sort((a, b) => (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label));
  const text = context.state.doc;
  const documentation = async (item) => {
    const full = server.capabilities?.completionProvider?.resolveProvider ? await request(server, 'completionItem/resolve', item).catch(() => item) : item;
    const content = typeof full.documentation === 'string' ? full.documentation : full.documentation?.value;
    const text = [full.detail && '```\n' + full.detail + '\n```', content].filter(Boolean).join('\n\n');
    return text ? renderMarkdown(text, copyLink) : null;
  };
  const options = items.slice(0, 500).map((item, index) => {
    const edit = item.textEdit;
    const range = edit?.range ?? edit?.insert;
    const insert = edit?.newText ?? item.insertText ?? item.label;
    const start = range ? toOffset(text, range.start) : null;
    return {
      label: item.filterText ?? item.label,
      displayLabel: item.label,
      detail: item.detail?.split('\n')[0].slice(0, 80),
      type: COMPLETION_TYPES[item.kind] ?? 'text',
      boost: Math.max(-99, 99 - index),
      info: () => documentation(item),
      apply: (view, completion, from, to) => {
        // insertTextFormat 2: snippet, con campos que se recorren con Tab.
        if (item.insertTextFormat === 2) snippet(fromLspSnippet(insert))(view, completion, start ?? from, to);
        else view.dispatch({ ...insertCompletionText(view.state, insert, start ?? from, to), annotations: pickedCompletion.of(completion) });
        const extra = item.additionalTextEdits?.map((e) => ({ from: toOffset(view.state.doc, e.range.start), to: toOffset(view.state.doc, e.range.end), insert: e.newText }));
        if (extra?.length) view.dispatch({ changes: extra });
      },
    };
  });
  // Si la lista está incompleta hay que volver a preguntar al seguir escribiendo.
  return { from: word.from, options, validFor: result.isIncomplete ? undefined : /^[\p{L}\p{N}_$]*$/u };
}

async function hover(view, position) {
  const doc = docOf(view.state);
  const server = serverFor(doc);
  if (!server || server.status !== 'ready') return null;
  sync();
  const result = await request(server, 'textDocument/hover', {
    textDocument: { uri: toUri(doc.path) },
    position: toPosition(view.state.doc, position),
  }).catch(() => null);
  const text = [result?.contents ?? []]
    .flat()
    .map((part) => (typeof part === 'string' ? part : part.value))
    .join('\n\n')
    .trim();
  if (!text) return null;
  return {
    pos: position,
    above: true,
    create: () => {
      const dom = el('div', 'cm-lsp-hover');
      dom.append(renderMarkdown(text, copyLink));
      return { dom };
    },
  };
}

/* ---------- Ayuda de parámetros ---------- */
async function signature(view) {
  const doc = docOf(view.state);
  const server = serverFor(doc);
  if (!server || server.status !== 'ready' || !server.capabilities?.signatureHelpProvider) return;
  sync();
  const pos = view.state.selection.main.head;
  const result = await request(server, 'textDocument/signatureHelp', {
    textDocument: { uri: toUri(doc.path) },
    position: toPosition(view.state.doc, pos),
  }).catch(() => null);
  if (view.state.selection.main.head !== pos) return;
  const help = result?.signatures?.[result.activeSignature ?? 0];
  if (!help) return view.dispatch({ effects: setSignature.of(null) });
  const label = help.parameters?.[help.activeParameter ?? result.activeParameter ?? 0]?.label;
  let from = 0;
  let to = 0;
  if (Array.isArray(label)) [from, to] = label;
  else if (label && help.label.includes(label)) {
    from = help.label.indexOf(label);
    to = from + label.length;
  }
  view.dispatch({ effects: setSignature.of({ pos, before: help.label.slice(0, from), active: help.label.slice(from, to), after: help.label.slice(to) }) });
}

/* ---------- Colores semánticos ---------- */
const semanticTimers = new Map();

function scheduleSemantic(server, id) {
  if (!server.capabilities?.semanticTokensProvider?.full) return;
  clearTimeout(semanticTimers.get(id));
  semanticTimers.set(id, setTimeout(() => paintSemantic(server, id).catch(() => {}), 500));
}

function refreshSemantic(server) {
  for (const id of server.open.keys()) scheduleSemantic(server, id);
}

async function paintSemantic(server, id) {
  const entry = server.open.get(id);
  if (!entry) return;
  const sent = entry.text;
  const result = await request(server, 'textDocument/semanticTokens/full', { textDocument: { uri: entry.uri } });
  if (!result?.data || docs.docById(id)?.state.doc !== sent) return;
  const types = server.capabilities.semanticTokensProvider.legend.tokenTypes;
  const marks = decodeSemanticTokens(result.data, types)
    .map((t) => {
      const from = toOffset(sent, { line: t.line, character: t.character });
      return { from, to: Math.min(from + t.length, sent.length), type: t.type };
    })
    .filter((t) => t.to > t.from);
  docs.dispatchToDoc(id, () => ({ effects: setSemanticTokens.of(marks) }));
}

/* ---------- Símbolos de todo el proyecto ---------- */
const symbolServers = () => [...servers.values()].filter((s) => s.status === 'ready' && s.capabilities?.workspaceSymbolProvider);

export const hasWorkspaceSymbols = () => symbolServers().length > 0;

export async function workspaceSymbols(query) {
  const found = await Promise.all(symbolServers().map((server) => request(server, 'workspace/symbol', { query }).catch(() => [])));
  return found
    .flatMap((list) => list ?? [])
    .filter((item) => item.location?.range)
    .slice(0, 200)
    .map((item) => ({ ...asLocation(item.location), name: item.name, container: item.containerName ?? '' }));
}

export function serverLabel(doc) {
  const server = serverFor(doc);
  return server?.status === 'ready' ? server.name : null;
}

const canFormat = (server) => server?.status === 'ready' && Boolean(server.capabilities?.documentFormattingProvider);

export async function formatDocument() {
  const doc = docs.activeDoc();
  if (!doc?.path || doc.readOnly) return;
  const handled = await externalFormatter?.(doc, {
    manual: true,
    lsp: async () => canFormat(serverFor(doc)) && (await formatWithServer(doc, serverFor(doc)), true),
  });
  if (handled === true) return;
  const server = serverFor(doc);
  if (!server || server.status !== 'ready') {
    showError(handled || 'No language server is running for this file.');
    return;
  }
  if (!server.capabilities?.documentFormattingProvider) {
    showError(`${server.name} does not support document formatting.`);
    return;
  }
  await formatWithServer(doc, server);
}

async function formatWithServer(doc, server) {
  sync();
  const sent = doc.state.doc;
  const edits = await request(server, 'textDocument/formatting', {
    textDocument: { uri: toUri(doc.path) },
    options: docs.formattingOptions(doc),
  });
  if (!Array.isArray(edits) || !edits.length) return;
  if (doc.state.doc !== sent) return toast('FILE CHANGED · FORMAT AGAIN');
  docs.dispatchToDoc(doc.id, (state) => ({ changes: toChanges(state.doc, edits) }));
}

const FORMAT_WAIT = 3000;

/** Formatea antes de guardar si el ajuste lo pide. Nunca retrasa el guardado más de unos segundos. */
export async function formatOnSave(doc) {
  const language = languageOf(doc)?.[1];
  const wanted = docs.settings.formatOnSaveByLanguage?.[language] ?? docs.settings['editor.formatOnSave'];
  if (!wanted || doc.readOnly) return;
  const server = serverFor(doc);
  const handled = await externalFormatter?.(doc, {
    manual: false,
    lsp: async () => canFormat(server) && (await formatOnSaveWithServer(doc, server), true),
  });
  if (handled === true || !canFormat(server)) return;
  await formatOnSaveWithServer(doc, server);
}

async function formatOnSaveWithServer(doc, server) {
  sync();
  const sent = doc.state.doc;
  let timer;
  const edits = await Promise.race([
    request(server, 'textDocument/formatting', { textDocument: { uri: toUri(doc.path) }, options: docs.formattingOptions(doc) }),
    new Promise((resolve) => {
      timer = setTimeout(resolve, FORMAT_WAIT, null);
    }),
  ]);
  clearTimeout(timer);
  if (!Array.isArray(edits) || !edits.length || doc.state.doc !== sent) return;
  docs.dispatchToDoc(doc.id, (state) => ({ changes: toChanges(state.doc, edits) }));
}

/** Árbol de símbolos del servidor; null si no hay ninguno que lo ofrezca. */
export async function documentSymbols(doc) {
  const server = serverFor(doc);
  if (server?.status !== 'ready' || !server.capabilities?.documentSymbolProvider) return null;
  sync();
  const result = await request(server, 'textDocument/documentSymbol', { textDocument: { uri: toUri(doc.path) } }).catch(() => null);
  return result ? normalizeSymbols(result) : null;
}

export async function renameSymbol() {
  const doc = docs.activeDoc();
  const view = docs.activeView();
  if (!view || !doc?.path) return;
  const server = serverFor(doc);
  if (!server || server.status !== 'ready') {
    showError('No language server is running for this file.');
    return;
  }
  if (!server.capabilities?.renameProvider) {
    showError(`${server.name} does not support symbol renaming.`);
    return;
  }
  const head = view.state.selection.main.head;
  const word = view.state.wordAt(head);
  const currentName = word ? view.state.sliceDoc(word.from, word.to) : '';
  const newName = await askText('Rename Symbol', currentName, 'New symbol name');
  if (!newName || newName === currentName) return;
  sync();
  const edit = await request(server, 'textDocument/rename', {
    textDocument: { uri: toUri(doc.path) },
    position: toPosition(view.state.doc, head),
    newName,
  });
  if (edit) {
    const res = await applyWorkspaceEdit(edit);
    if (!res.applied && res.failureReason) showError(res.failureReason);
  }
}

export async function codeAction() {
  const doc = docs.activeDoc();
  const view = docs.activeView();
  if (!view || !doc?.path) return;
  const server = serverFor(doc);
  if (!server || server.status !== 'ready' || !server.capabilities?.codeActionProvider) {
    showError('No code actions available for this file.');
    return;
  }
  sync();
  const sel = view.state.selection.main;
  const start = toPosition(view.state.doc, sel.from);
  const end = toPosition(view.state.doc, sel.to);
  const fileDiags = diagnostics.get(doc.path.toLowerCase())?.items ?? [];
  const lineDiags = fileDiags.filter((d) => d.range.start.line <= end.line && d.range.end.line >= start.line);
  const actions = await request(server, 'textDocument/codeAction', {
    textDocument: { uri: toUri(doc.path) },
    range: { start, end },
    context: { diagnostics: lineDiags },
  }).catch(() => []);
  if (!Array.isArray(actions) || !actions.length) {
    showError('No code actions at cursor.');
    return;
  }
  openPalette({
    placeholder: 'Choose a code action...',
    items: (query) =>
      actions
        .filter((a) => fuzzy(a.title ?? 'Action', query) !== null)
        .map((action) => ({
          group: (action.kind ?? 'ACTION').toUpperCase(),
          label: action.title ?? 'Action',
          run: async () => {
            if (action?.edit) {
              const res = await applyWorkspaceEdit(action.edit);
              if (!res.applied && res.failureReason) showError(res.failureReason);
            }
            const cmdObj = typeof action?.command === 'string'
              ? { command: action.command, arguments: action.arguments ?? [] }
              : action?.command && typeof action.command === 'object'
                ? { command: action.command.command, arguments: action.command.arguments ?? [] }
                : null;
            if (cmdObj?.command) {
              await request(server, 'workspace/executeCommand', cmdObj).catch(showError);
            }
          },
        })),
  });
}

export function initLsp() {
  lspViewHooks.highlights = (state, position) => askServer(state, 'textDocument/documentHighlight', 'documentHighlightProvider', { position });
  lspViewHooks.inlayHints = (state, range) => askServer(state, 'textDocument/inlayHint', 'inlayHintProvider', { range });
  lspViewHooks.inlayEnabled = () => docs.settings['editor.inlayHints.enabled'] !== false;
  window.addEventListener('kuro:settings', refreshLspViews);
  providers.complete = complete;
  docs.setFormatter(formatOnSave);
  providers.hover = hover;
  providers.signature = (view) => signature(view).catch(() => {});
  providers.definitionClick = (view, position) => {
    if (serverFor(docOf(view.state))?.status !== 'ready') return false;
    locate('definition', 'definitions', position).catch(showError);
    return true;
  };
  docs.setServerLabel(serverLabel);
  renderProblems();
}
