// Panel izquierdo: árbol de archivos, búsqueda en el proyecto y símbolos.

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { invoke } from '@tauri-apps/api/core';
import {
  activeDoc,
  activeView,
  baseName,
  currentDoc,
  dirtyPaths,
  goToLine,
  openPath,
  pathRemoved,
  pathRenamed,
  relativePath,
  setBreadcrumb,
  workspace,
} from './documents.js';
import { gitMarks } from './git.js';
import { documentSymbols } from './lsp.js';
import { $, askText, confirmAction, el, openContextMenu, openRail, showError, toast } from './ui.js';

const expanded = new Set();
export const expandedDirs = () => [...expanded];
let treeRendered = () => {};
export const onTreeRendered = (listener) => {
  treeRendered = listener;
};
let hideIgnored = localStorage.getItem('kuro.hideIgnored') === 'true';
let focusedPath = null;

export function toggleIgnored() {
  hideIgnored = !hideIgnored;
  localStorage.setItem('kuro.hideIgnored', String(hideIgnored));
  toast(hideIgnored ? 'IGNORED FILES HIDDEN' : 'IGNORED FILES SHOWN');
  return renderTree();
}
const listeners = [];
export const onWorkspaceChange = (listener) => listeners.push(listener);
const emit = () => listeners.forEach((listener) => listener());

const join = (dir, name) => `${dir}\\${name}`;
const parentOf = (path) => path.slice(0, path.lastIndexOf('\\'));
const icon = (name) => {
  const node = el('span', 'material-symbols-outlined', name);
  node.setAttribute('aria-hidden', 'true');
  return node;
};

/* ---------- Carpetas del proyecto ---------- */
export async function addRoot(path, { replace = false } = {}) {
  if (replace) {
    workspace.roots = [];
    expanded.clear();
  }
  if (!workspace.roots.some((root) => root.path === path)) {
    workspace.roots.push({ path, name: baseName(path) });
    expanded.add(path);
  }
  openRail('explorer');
  await renderTree();
  emit();
}

export async function closeProject() {
  workspace.roots = [];
  expanded.clear();
  await renderTree();
  emit();
}

/* ---------- Árbol ---------- */
let renderVersion = 0;

export async function renderTree() {
  const version = ++renderVersion;
  const container = document.createDocumentFragment();
  if (!workspace.roots.length) {
    const empty = el('div', 'empty-state px-2 py-1');
    empty.append(el('p', 'text-on-surface', 'No folder open'));
    const button = el('button', 'welcome-action', 'Open Folder...');
    button.type = 'button';
    button.dataset.command = 'file.openFolder';
    empty.append(button);
    container.append(empty);
  }
  const dirty = dirtyPaths();
  for (const root of workspace.roots) {
    container.append(row({ path: root.path, name: root.name, is_dir: true }, 0, dirty, true));
    if (expanded.has(root.path)) await appendChildren(container, root.path, 1, dirty);
  }
  // Si mientras tanto empezó otro pintado, este ya está obsoleto.
  if (version !== renderVersion) return;
  const tree = $('file-tree');
  const hadFocus = tree.contains(document.activeElement);
  tree.setAttribute('role', 'tree');
  tree.replaceChildren(container);
  // Una sola fila entra en el orden de tabulación; el resto, con las flechas.
  const rows = treeRows();
  const current = rows.find((r) => r.dataset.path === focusedPath) ?? rows.find((r) => r.classList.contains('is-active')) ?? rows[0];
  if (current) current.tabIndex = 0;
  if (hadFocus) current?.focus();
  treeRendered();
}

const treeRows = () => [...$('file-tree').querySelectorAll('.tree-row')];

function focusRow(node) {
  if (!node) return;
  for (const other of treeRows()) other.tabIndex = -1;
  node.tabIndex = 0;
  focusedPath = node.dataset.path;
  node.focus();
}

function onTreeKey(event) {
  const rows = treeRows();
  const index = rows.indexOf(event.target.closest?.('.tree-row'));
  if (index < 0 || event.ctrlKey || event.altKey || event.metaKey) return;
  const row = rows[index];
  const level = Number(row.getAttribute('aria-level'));
  const open = row.getAttribute('aria-expanded');
  const moves = {
    ArrowDown: () => focusRow(rows[index + 1]),
    ArrowUp: () => focusRow(rows[index - 1]),
    Home: () => focusRow(rows[0]),
    End: () => focusRow(rows.at(-1)),
    ArrowRight: () => {
      if (open === 'false') row.click();
      else if (open === 'true') focusRow(rows[index + 1]);
    },
    ArrowLeft: () => {
      if (open === 'true') row.click();
      else focusRow(rows.slice(0, index).findLast((r) => Number(r.getAttribute('aria-level')) < level));
    },
  };
  if (!moves[event.key]) return;
  event.preventDefault();
  moves[event.key]();
}

async function appendChildren(container, dir, depth, dirty) {
  let entries = [];
  try {
    entries = await invoke('list_dir', { path: dir, hideIgnored });
  } catch (error) {
    expanded.delete(dir);
    showError(error);
  }
  for (const entry of entries) {
    container.append(row(entry, depth, dirty, false));
    if (entry.is_dir && expanded.has(entry.path)) await appendChildren(container, entry.path, depth + 1, dirty);
  }
}

function row(entry, depth, dirty, isRoot) {
  const open = expanded.has(entry.path);
  const node = el('button', 'tree-row' + (isRoot ? ' tree-root' : ''));
  node.type = 'button';
  node.title = entry.path;
  node.dataset.path = entry.path;
  node.tabIndex = -1;
  node.setAttribute('role', 'treeitem');
  node.setAttribute('aria-level', String(depth + 1));
  if (entry.is_dir) node.setAttribute('aria-expanded', String(open));
  node.addEventListener('focus', () => {
    focusedPath = entry.path;
  });
  node.style.paddingLeft = `${6 + depth * 10}px`;
  node.append(icon(entry.is_dir ? (open ? 'keyboard_arrow_down' : 'keyboard_arrow_right') : 'description'), el('span', '', entry.name));
  if (dirty.has(entry.path)) node.append(el('span', 'tree-dirty'));
  const mark = gitMarks().get(entry.path.toLowerCase());
  if (mark) node.append(el('span', 'tree-git', mark));
  if (entry.path === currentDoc()?.path) node.classList.add('is-active');
  node.addEventListener('click', () => {
    if (!entry.is_dir) {
      openPath(entry.path).catch(showError);
      return;
    }
    if (!expanded.delete(entry.path)) expanded.add(entry.path);
    renderTree();
  });
  node.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(event.clientX, event.clientY, menuFor(entry, isRoot));
  });
  return node;
}

/** Marca el archivo activo y los modificados sin volver a leer el disco. */
export function decorateTree() {
  const dirty = dirtyPaths();
  const active = currentDoc()?.path;
  $('file-tree')
    .querySelectorAll('.tree-row')
    .forEach((node) => {
      node.classList.toggle('is-active', node.dataset.path === active);
      const dot = node.querySelector('.tree-dirty');
      if (dirty.has(node.dataset.path) && !dot) node.append(el('span', 'tree-dirty'));
      else if (!dirty.has(node.dataset.path)) dot?.remove();
    });
}

function validName(name) {
  const hasControlChar = [...(name ?? '')].some((char) => char.charCodeAt(0) < 32);
  if (!name || hasControlChar || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
    if (name) toast('INVALID NAME');
    return false;
  }
  return true;
}

export async function createIn(dir, isDir) {
  const name = await askText(isDir ? 'New folder' : 'New file', '', relativePath(dir));
  if (!validName(name)) return;
  const path = await invoke('create_entry', { path: join(dir, name), isDir });
  expanded.add(dir);
  await renderTree();
  emit();
  if (!isDir) await openPath(path);
}

async function rename(entry) {
  const name = await askText('Rename', entry.name);
  if (!validName(name) || name === entry.name) return;
  const to = await invoke('rename_entry', { from: entry.path, to: join(parentOf(entry.path), name) });
  if (expanded.delete(entry.path)) expanded.add(to);
  pathRenamed(entry.path, to);
  await renderTree();
  emit();
}

async function remove(entry) {
  const confirmed = await confirmAction('Move to Recycle Bin?', `${entry.name} can be restored from the Windows Recycle Bin.`, 'Move to Bin');
  if (!confirmed) return;
  await invoke('trash_entry', { path: entry.path });
  pathRemoved(entry.path);
  await renderTree();
  emit();
}

function menuFor(entry, isRoot) {
  const guard = (action) => () => action().catch(showError);
  const dir = entry.is_dir ? entry.path : parentOf(entry.path);
  const items = [
    { label: 'New File...', run: guard(() => createIn(dir, false)) },
    { label: 'New Folder...', run: guard(() => createIn(dir, true)) },
    { divider: true },
  ];
  if (!entry.is_dir) items.push({ label: 'Open to the Side', run: guard(() => openPath(entry.path, { side: true })) });
  items.push({ label: 'Copy Path', run: guard(() => invoke('clipboard_write', { text: entry.path })) });
  items.push({ label: hideIgnored ? 'Show Ignored Files' : 'Hide Ignored Files', run: guard(toggleIgnored) });
  if (isRoot) {
    items.push({
      label: 'Remove from Project',
      run: guard(async () => {
        workspace.roots = workspace.roots.filter((root) => root.path !== entry.path);
        await renderTree();
        emit();
      }),
    });
  } else {
    items.push({ label: 'Rename...', run: guard(() => rename(entry)) }, { label: 'Move to Recycle Bin', run: guard(() => remove(entry)) });
  }
  return items;
}

export function treeBackgroundMenu(event) {
  const root = workspace.roots[0];
  if (!root || event.target.closest('.tree-row')) return;
  event.preventDefault();
  openContextMenu(event.clientX, event.clientY, menuFor({ path: root.path, name: root.name, is_dir: true }, true));
}

/* ---------- Búsqueda en el proyecto ---------- */
let searchTimer = null;
let searchVersion = 0;

async function runSearch() {
  const version = ++searchVersion;
  const query = $('search-input').value;
  const results = $('search-results');
  const summary = $('search-summary');
  if (!query || !workspace.roots.length) {
    results.replaceChildren();
    summary.textContent = query ? 'NO FOLDER' : '';
    return;
  }
  summary.textContent = '...';
  let response;
  try {
    response = await invoke('search_files', {
      roots: workspace.roots.map((root) => root.path),
      query,
      caseSensitive: $('search-case').getAttribute('aria-pressed') === 'true',
      useRegex: $('search-regex').getAttribute('aria-pressed') === 'true',
    });
  } catch (error) {
    if (version === searchVersion) {
      summary.textContent = 'INVALID';
      results.replaceChildren(el('p', 'empty-state whitespace-pre-wrap break-words', String(error)));
    }
    return;
  }
  if (version !== searchVersion) return;
  const nodes = [];
  let file = null;
  const grouped = [];
  for (const match of response.matches) {
    const prev = grouped[grouped.length - 1];
    if (prev && prev.path === match.path && prev.line === match.line) {
      prev.columns.push(match.column + 1);
    } else {
      grouped.push({ ...match, columns: [match.column + 1] });
    }
  }
  for (const match of grouped) {
    if (match.path !== file) {
      file = match.path;
      const header = el('p', 'search-file', relativePath(file));
      header.title = file;
      nodes.push(header);
    }
    const cols = match.columns.length > 1 ? ` (col ${match.columns.join(', ')})` : '';
    const hit = el('button', 'search-hit', `${match.line}${cols}: ${match.text.trim()}`);
    hit.type = 'button';
    hit.addEventListener('click', () => openPath(match.path, { line: match.line, column: match.column }).catch(showError));
    nodes.push(hit);
  }
  results.replaceChildren(...nodes);
  summary.textContent = `${response.matches.length}${response.truncated ? '+' : ''} RESULTS`;
}

export function focusSearch() {
  openRail('search');
  const selection = activeView();
  if (selection) {
    const { from, to } = selection.state.selection.main;
    const text = selection.state.sliceDoc(from, to);
    if (text && !text.includes('\n')) $('search-input').value = text;
  }
  setTimeout(() => {
    $('search-input').focus();
    $('search-input').select();
  }, 260);
  runSearch();
}

export function initSearch() {
  setBreadcrumb(breadcrumbAt);
  $('file-tree').addEventListener('keydown', onTreeKey);
  $('search-input').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 250);
  });
  for (const id of ['search-case', 'search-regex']) {
    $(id).addEventListener('click', () => {
      $(id).setAttribute('aria-pressed', String($(id).getAttribute('aria-pressed') !== 'true'));
      runSearch();
    });
  }
}

/* ---------- Símbolos (árbol sintáctico de CodeMirror, sin servidor de lenguaje) ---------- */
const SYMBOL_NODES = {
  FunctionItem: 'fn',
  StructItem: 'struct',
  EnumItem: 'enum',
  TraitItem: 'trait',
  ImplItem: 'impl',
  ModItem: 'mod',
  FunctionDeclaration: 'function',
  FunctionDefinition: 'fn',
  MethodDeclaration: 'method',
  ClassDeclaration: 'class',
  ClassDefinition: 'class',
  ClassSpecifier: 'class',
  StructSpecifier: 'struct',
  InterfaceDeclaration: 'interface',
  TypeAliasDeclaration: 'type',
  EnumDeclaration: 'enum',
  RuleSet: 'rule',
  ATXHeading1: '#',
  ATXHeading2: '##',
  ATXHeading3: '###',
};
const NAME_NODES = /^(BoundIdentifier|VariableDefinition|PropertyDefinition|TypeIdentifier|Identifier|VariableName|TypeName|Definition|FieldIdentifier|DestructorName|OperatorName)$/;
const BODY_NODES = /(Block|Body|List)$/;
const MAX_SYMBOLS = 500;

function symbolName(node, state) {
  if (node.name === 'RuleSet' || node.name.startsWith('ATXHeading')) {
    return state.doc.lineAt(node.from).text.replace(/^#+\s*|\s*\{.*$/g, '');
  }
  const queue = [node];
  while (queue.length) {
    const next = queue.shift();
    for (let child = next.firstChild; child; child = child.nextSibling) {
      if (NAME_NODES.test(child.name)) return state.sliceDoc(child.from, child.to);
      if (!BODY_NODES.test(child.name) && child.name !== 'ParamList' && child.name !== 'ParameterList') queue.push(child);
    }
  }
  return null;
}

export function symbols() {
  const view = activeView();
  if (!view) return [];
  const { state } = view;
  const tree = ensureSyntaxTree(state, state.doc.length, 150);
  if (!tree) return [];
  const found = [];
  tree.iterate({
    enter: (ref) => {
      const kind = SYMBOL_NODES[ref.name];
      if (!kind || found.length >= MAX_SYMBOLS) return;
      const name = symbolName(ref.node, state);
      if (name) found.push({ kind, name, line: state.doc.lineAt(ref.from).number });
    },
  });
  return found;
}

/** Símbolos que contienen el cursor, de fuera hacia dentro. */
function breadcrumbAt(state) {
  const trail = [];
  let node = syntaxTree(state).resolveInner(state.selection.main.head, -1);
  for (; node; node = node.parent) {
    if (!SYMBOL_NODES[node.name] || node.name.startsWith('ATXHeading')) continue;
    const name = symbolName(node, state);
    if (name) trail.unshift(name);
  }
  return trail.slice(-3).join(' › ');
}

let outlineVersion = 0;

/** Símbolos del servidor con su jerarquía; sin servidor, los del árbol sintáctico. */
export async function renderOutline() {
  if ($('rail-panel-outline').classList.contains('hidden')) return;
  const version = ++outlineVersion;
  const doc = activeDoc();
  const fromServer = doc ? await documentSymbols(doc) : null;
  if (version !== outlineVersion || doc !== activeDoc()) return;
  $('outline-title').textContent = doc ? `SYMBOLS · ${doc.name.toUpperCase()}` : 'SYMBOLS';
  const found = [];
  const walk = (nodes, depth) => {
    for (const symbol of nodes) {
      if (found.length >= MAX_SYMBOLS) return;
      found.push({ ...symbol, depth });
      walk(symbol.children ?? [], depth + 1);
    }
  };
  walk(fromServer?.length ? fromServer : symbols(), 0);
  const list = $('outline-list');
  if (!found.length) {
    list.replaceChildren(el('p', 'empty-state', doc ? 'No symbols found for this file.' : 'Open a file to see its symbols.'));
    return;
  }
  list.replaceChildren(
    ...found.map((symbol) => {
      const item = el('button', 'flex justify-between gap-2 text-slate-ink hover:text-on-surface text-left');
      item.type = 'button';
      item.style.paddingLeft = `${symbol.depth * 12}px`;
      item.append(el('span', 'truncate', `${symbol.kind} ${symbol.name}`), el('span', 'text-slate-ink shrink-0', `L${symbol.line}`));
      item.addEventListener('click', () => goToLine(symbol.line, symbol.column ?? 0));
      return item;
    }),
  );
}
