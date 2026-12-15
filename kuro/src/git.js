// Panel de control de versiones sobre el git instalado.

import { invoke } from '@tauri-apps/api/core';
import { activeDoc, allDocs, checkExternalChanges, docById, isDirty, openPath, openVirtual, rootFor, workspace } from './documents.js';
import { providers } from './editor-setup.js';
import { gitGutterHooks, refreshGitGutters } from './git-gutter.js';
import { mergeHooks } from './merge-conflicts.js';
import { openDiff } from './diff-view.js';
import { splitHunks } from './git-helpers.js';
import { newTerminal } from './terminal.js';
import { $, askText, confirmAction, dialog, el, openPalette, fuzzy, showError, toast } from './ui.js';

let status = null;
let version = 0;
let busy = false;

const listeners = [];
export const onGitChange = (listener) => listeners.push(listener);

let chosenRoot = null;
/** El repositorio elegido en el selector; si no, el del archivo activo. */
const root = () => (workspace.roots.some((r) => r.path === chosenRoot) ? chosenRoot : rootFor());
const fullPath = (path) => `${status.top}\\${path.replaceAll('/', '\\')}`;

/** Ruta completa en minúsculas → letra, para marcar el árbol. */
export function gitMarks() {
  const marks = new Map();
  if (!status?.repo || status.untrusted) return marks;
  for (const change of status.changes) {
    marks.set(fullPath(change.path).toLowerCase(), change.conflict ? '!' : change.unstaged || change.staged);
  }
  return marks;
}

export async function refreshGit() {
  const current = ++version;
  const dir = root();
  let next = null;
  try {
    if (dir) next = await invoke('git_status', { root: dir });
  } catch (error) {
    next = { repo: true, error: String(error), changes: [] };
  }
  if (current !== version) return;
  status = next;
  // Un commit, checkout o stash cambia HEAD.
  headCache.clear();
  refreshGitGutters();
  render();
  listeners.forEach((listener) => listener(status));
}

async function act(action, success) {
  if (busy) return;
  busy = true;
  $('git-actions-state').textContent = 'WORKING...';
  try {
    await action();
    if (success) toast(success);
  } catch (error) {
    await explain(String(error));
  } finally {
    busy = false;
    $('git-actions-state').textContent = '';
    await refreshGit();
  }
}

const git = (command, args = {}) => invoke(command, { root: root(), ...args });

const AUTH_FAILURE = /Authentication failed|could not read (Username|Password)|Permission denied \(publickey|terminal prompts disabled/i;

async function explain(error) {
  if (!AUTH_FAILURE.test(error)) {
    await dialog({ title: 'Git', message: error.slice(0, 800), buttons: [{ label: 'Close', value: null, primary: true }] });
    return;
  }
  const choice = await dialog({
    title: 'Git could not sign in',
    message: 'The remote asked for credentials and Kuro does not handle them. Run the command once in a terminal to sign in, or set up a credential helper or an SSH key; after that this button will work.',
    buttons: [
      { label: 'Close', value: null },
      { label: 'Open Terminal', value: 'terminal', primary: true },
    ],
  });
  if (choice === 'terminal') await newTerminal({ cwd: root() });
}

/** Prepara o retira un solo bloque de las diferencias de un archivo. */
async function chooseHunk(change, staged) {
  const diff = await git('git_diff', { path: change.path, orig: change.orig, staged });
  const hunks = splitHunks(diff);
  if (!hunks.length) return toast('NO BLOCKS TO CHOOSE FROM');
  openPalette({
    placeholder: staged ? 'Unstage a block...' : 'Stage a block...',
    items: (query) =>
      hunks
        .filter((hunk) => fuzzy(hunk.label, query) !== null)
        .map((hunk) => ({
          group: staged ? 'UNSTAGE' : 'STAGE',
          label: hunk.label,
          run: () => act(() => git('git_apply_hunk', { patch: hunk.patch, reverse: staged })),
        })),
  });
}

export async function showBlame() {
  const path = activeDoc()?.path;
  if (!path) return toast('NO FILE OPEN');
  const text = await invoke('git_blame', { root: rootFor(path), path }).catch((error) => {
    throw new Error(String(error) === 'UNTRUSTED' ? 'TRUST THE FOLDER IN THE GIT PANEL FIRST' : String(error));
  });
  openVirtual({ id: `blame:${path}`, name: `${path.split('\\').pop()}.blame`, text, readOnly: true, refresh: true });
}

export const stashChanges = () => act(() => git('git_stash', { action: 'push' }), 'CHANGES STASHED').then(() => checkExternalChanges());

export async function applyStash() {
  const list = await git('git_stash', { action: 'list' });
  if (!list.trim()) return toast('NO STASH');
  const dirty = allDocs().some((d) => d.path && isDirty(d));
  const latest = list.split('\n')[0];
  const warning = dirty ? ' You have unsaved changes in the editor; save them first if they touch the same files.' : '';
  if (!(await confirmAction('Apply the latest stash?', `${latest}.${warning}`, 'Apply', { safe: dirty }))) return;
  await act(() => git('git_stash', { action: 'pop' }), 'STASH APPLIED');
  await checkExternalChanges();
}

/* ---------- Margen del editor y conflictos ---------- */
const headCache = new Map(); // ruta → Promise con el texto de HEAD o null

async function readHead(path) {
  const dir = rootFor(path);
  const repo = dir && (await invoke('git_status', { root: dir }));
  if (!repo?.repo || repo.untrusted || !repo.top) return null;
  const top = repo.top.replaceAll('/', '\\');
  if (!path.toLowerCase().startsWith(`${top.toLowerCase()}\\`)) return null;
  const relative = path.slice(top.length + 1).replaceAll('\\', '/');
  // Con `staged`, «antes» es HEAD y «después» el índice.
  const sides = await invoke('git_file_versions', { root: dir, path: relative, orig: null, staged: true });
  // Ni en HEAD ni en el índice: sin seguimiento (o ignorado), no se marca.
  if (!sides.before && !sides.after) return null;
  return sides.before.replace(/^\uFEFF/, '');
}

gitGutterHooks.base = (state) => {
  const doc = docById(state.facet(providers.docId));
  // HEAD se lee como UTF-8: en otra codificación todo parecería cambiado.
  if (!doc?.path || doc.config || doc.readOnly || doc.encoding !== 'utf-8') return Promise.resolve(null);
  if (!headCache.has(doc.path)) headCache.set(doc.path, readHead(doc.path).catch(() => null));
  return headCache.get(doc.path);
};

mergeHooks.compare = (state, sides) => {
  const doc = docById(state.facet(providers.docId));
  const name = doc?.name ?? 'conflict';
  openDiff({ title: `Current ↔ Incoming · ${name}`, files: [{ label: name, name, ...sides }] });
};

/* ---------- Diferencias ---------- */
async function showDiff(change, staged) {
  const name = change.path.split('/').pop();
  try {
    const sides = await git('git_file_versions', { path: change.path, orig: change.orig, staged });
    openDiff({ title: `${staged ? 'Staged' : 'Changes'} · ${change.path}`, files: [{ label: change.path, name, ...sides }] });
    return;
  } catch (error) {
    // Binarios o archivos enormes: se enseña el parche de siempre.
    if (String(error) !== 'BINARY') throw error;
  }
  const text = await git('git_diff', { path: change.path, orig: change.orig, staged });
  openVirtual({
    id: `diff:${staged ? 'staged' : 'work'}:${change.path}`,
    name: `${name}.diff`,
    text: text || 'No textual changes (binary file or only permissions).\n',
    readOnly: true,
    refresh: true,
  });
}

/** Con varias carpetas, un selector decide de qué repositorio se habla. */
function renderRootPicker() {
  let picker = $('git-root');
  if (workspace.roots.length < 2) {
    picker?.remove();
    return;
  }
  if (!picker) {
    picker = el('select', 'w-full bg-surface border border-hairline rounded px-2 py-1 mb-2 font-code text-code-sm text-on-surface');
    picker.id = 'git-root';
    picker.setAttribute('aria-label', 'Repository folder');
    picker.addEventListener('change', () => {
      chosenRoot = picker.value;
      refreshGit().catch(showError);
    });
    $('git-list').parentElement.prepend(picker);
  }
  picker.replaceChildren(
    ...workspace.roots.map((r) => {
      const option = el('option', '', r.name);
      option.value = r.path;
      option.selected = r.path === root();
      return option;
    }),
  );
}

/* ---------- Pintado ---------- */
function iconButton(symbol, label, run) {
  const button = el('button', 'git-action', symbol);
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    run();
  });
  return button;
}

function changeRow(change, staged) {
  const row = el('div', 'git-row');
  const code = staged ? change.staged : change.unstaged;
  const name = el('button', 'git-name', '\u200E' + change.path);
  name.type = 'button';
  name.title = change.orig ? `${change.orig} → ${change.path}` : change.path;
  name.addEventListener('click', () => {
    // Un archivo nuevo o en conflicto se abre tal cual; el resto, como diferencia.
    const open = code === 'U' || change.conflict ? openPath(fullPath(change.path)) : showDiff(change, staged);
    open.catch(showError);
  });
  row.append(name);
  if (!change.conflict && code === 'M') row.append(iconButton('≡', staged ? 'Unstage blocks…' : 'Stage blocks…', () => chooseHunk(change, staged).catch(showError)));
  if (staged) {
    row.append(iconButton('−', 'Unstage', () => act(() => git('git_unstage', { paths: [change.path] }))));
  } else {
    if (!change.conflict) {
      row.append(
        iconButton('↺', 'Discard changes', async () => {
          const untracked = code === 'U';
          const message = untracked
            ? `${change.path} will be moved to the Recycle Bin.`
            : `${change.path} goes back to its last committed version. Your current copy is moved to the Recycle Bin.`;
          if (!(await confirmAction('Discard changes?', message, 'Discard'))) return;
          act(() => git('git_discard', { path: change.path, untracked }));
        }),
      );
    }
    row.append(iconButton('+', 'Stage', () => act(() => git('git_stage', { paths: [change.path] }))));
  }
  row.append(el('span', `git-code${code === 'M' || change.conflict ? ' text-vermilion' : ''}`, change.conflict ? '!' : code));
  return row;
}

function section(title, rows, action) {
  const header = el('div', 'git-section');
  header.append(el('span', '', `${title} · ${rows.length}`));
  if (action) header.append(action);
  return [header, ...rows];
}

function note(title, text, label, run) {
  const box = el('div', 'empty-state');
  box.append(el('p', 'text-on-surface', title), el('p', 'break-words', text));
  if (label) {
    const button = el('button', 'welcome-action', label);
    button.type = 'button';
    button.addEventListener('click', run);
    box.append(button);
  }
  return box;
}

function render() {
  renderRootPicker();
  const ready = status?.repo && !status.untrusted && !status.error;
  $('git-controls').classList.toggle('hidden', !ready);
  const list = $('git-list');
  if (!status) {
    $('git-branch').textContent = 'NO FOLDER';
    list.replaceChildren(note('Source control', 'Open a folder to see its changes.'));
    return;
  }
  if (!status.repo) {
    $('git-branch').textContent = 'NO REPOSITORY';
    list.replaceChildren(
      note('Not a Git repository', 'Initialize one to start tracking changes.', 'Initialize Repository', () => act(() => git('git_init'), 'REPOSITORY CREATED')),
    );
    return;
  }
  if (status.untrusted) {
    $('git-branch').textContent = 'NOT TRUSTED';
    list.replaceChildren(
      note(
        'Git is paused for this folder',
        'Its .git/config can run programs (hooks, filters or similar). Trust it only if you know where the folder came from.',
        'Trust This Folder',
        async () => {
          if (await confirmAction('Trust this folder?', 'Git will run with the settings stored inside it.', 'Trust', { safe: true })) act(() => git('git_trust'));
        },
      ),
    );
    return;
  }
  if (status.error) {
    $('git-branch').textContent = 'GIT ERROR';
    list.replaceChildren(note('Git failed', status.error));
    return;
  }

  $('git-branch').textContent = `BRANCH · ${status.branch.toUpperCase()}`;
  $('git-pull').textContent = status.behind ? `↓ ${status.behind}` : '↓';
  $('git-push').textContent = status.ahead ? `↑ ${status.ahead}` : '↑';

  const staged = status.changes.filter((c) => c.staged && !c.conflict);
  const unstaged = status.changes.filter((c) => c.unstaged || c.conflict);
  const nodes = [];
  if (staged.length) {
    nodes.push(...section('STAGED', staged.map((c) => changeRow(c, true)), iconButton('−', 'Unstage all', () => act(() => git('git_unstage', { paths: staged.map((c) => c.path) })))));
  }
  if (unstaged.length) {
    nodes.push(...section('CHANGES', unstaged.map((c) => changeRow(c, false)), iconButton('+', 'Stage all', () => act(() => git('git_stage', { paths: unstaged.map((c) => c.path) })))));
  }
  if (!nodes.length) nodes.push(note('Working tree clean', 'Nothing to commit.'));
  list.replaceChildren(...nodes);
}

/* ---------- Acciones ---------- */
async function commit() {
  const box = $('git-message');
  if (!box.value.trim()) return toast('WRITE A COMMIT MESSAGE');
  if (!status.changes.some((c) => c.staged)) return toast('STAGE SOMETHING FIRST');
  await act(async () => {
    await git('git_commit', { message: box.value });
    box.value = '';
  }, 'COMMITTED');
}

async function chooseBranch() {
  const branches = await git('git_branches');
  openPalette({
    placeholder: 'Switch to a branch, or type a new name...',
    items: (query) => {
      const items = branches
        .filter((name) => fuzzy(name, query) !== null)
        .map((name) => ({
          group: name === status.branch ? 'CURRENT' : 'BRANCH',
          label: name,
          run: () => act(() => git('git_switch', { name, create: false })),
        }));
      const name = query.trim();
      if (name && !branches.includes(name)) {
        items.push({ group: 'NEW', label: `Create branch "${name}"`, run: () => act(() => git('git_switch', { name, create: true })) });
      }
      return items;
    },
  });
}

async function showHistory() {
  const text = await git('git_log');
  openVirtual({ id: 'git:history', name: 'history.log', text: text ? text.replaceAll('\t', '  ') + '\n' : 'No commits yet.\n', readOnly: true, refresh: true });
}

async function sync(push) {
  if (push) {
    const target = status.upstream ?? 'the remote';
    if (!(await confirmAction('Push commits?', `This sends your commits on ${status.branch} to ${target}.`, 'Push'))) return;
  }
  await act(() => git('git_sync', { push }), push ? 'PUSHED' : 'PULLED');
}

export async function newBranch() {
  if (!status?.repo || status.untrusted) return toast('NO REPOSITORY');
  const name = await askText('New branch', '');
  if (name) await act(() => git('git_switch', { name, create: true }));
}

export function initGit() {
  $('git-commit').addEventListener('click', () => commit().catch(showError));
  $('git-message').addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key === 'Enter') commit().catch(showError);
  });
  $('git-branch').addEventListener('click', () => {
    if (status?.repo && !status.untrusted) chooseBranch().catch(showError);
  });
  $('git-history').addEventListener('click', () => showHistory().catch(showError));
  $('git-refresh').addEventListener('click', () => refreshGit().catch(showError));
  $('git-pull').addEventListener('click', () => sync(false).catch(showError));
  $('git-push').addEventListener('click', () => sync(true).catch(showError));
  render();
}
