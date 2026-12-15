// Registro de comandos: de aquí salen los menús, la paleta y los atajos.

import { DEFAULT_INLINE } from './fim-helpers.js';
import { triggerInline } from './ghost-text.js';
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  moveLineDown,
  moveLineUp,
  redo,
  selectAll,
  selectParentSyntax,
  toggleComment,
  undo,
} from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { openSearchPanel, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import { EditorSelection } from '@codemirror/state';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { continueRun, DEBUG_TEMPLATE, editBreakpoint, pause, reportDebugError, restartDebugging, startDebugging, stepInto, stepOut, stepOver, stopDebugging } from './debug.js';
import * as docs from './documents.js';
import { openSettingsModal } from './settings-modal.js';
import { addRoot, closeProject, focusSearch, symbols, toggleIgnored } from './explorer.js';
import { applyStash, newBranch, showBlame, stashChanges } from './git.js';
import { openChatHistory, openRestorePoints } from './agent.js';
import { togglePreview } from './extras.js';
import { toggleHtmlPreview } from './html-preview-view.js';
import { showLinterStatus } from './linters.js';
import * as lsp from './lsp.js';
import { findReferences, goToDeclaration, goToDefinition, goToTypeDefinition, nextProblem, peekDefinition, restartServers, showCalls } from './lsp.js';
import { readTasks } from './tasks.js';
import { closeActivePane, focusNextPane, newTerminal, pickDefaultProfile, runInTerminal, splitTerminal } from './terminal.js';
import { isValidChord, normalizeChord } from './keybind-helpers.js';
import { parseSettings } from './settings-helpers.js';
import { DEFAULT_EXTERNAL_TOOLS, mergeExternalTools } from './linters-helpers.js';
import { askText, dialog, isDarkTheme, openBottomTab, openPalette, openRail, refreshPalette, setPanel, setTheme, showError, theme, toast, fuzzy } from './ui.js';

const DEFAULT_SETTINGS = {
  fontSize: 13,
  lineHeight: 1.7,
  tabSize: 4,
  wordWrap: false,
  ruler: 0,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  terminalShell: 'auto',
  terminalProfile: true,
  terminalScrollback: 50000,
  'editor.externalTools': DEFAULT_EXTERNAL_TOOLS,
  'editor.formatOnSave': false,
  'editor.inlayHints.enabled': true,
  'editor.indentGuides': true,
  'editor.bracketColors': true,
  'editor.stickyScroll': true,
  aiInlineCompletion: { ...DEFAULT_INLINE },
};

export const app = { zoom: 1, persist: () => {} };

/* ---------- Ajustes ---------- */
const settingsJson = () => JSON.stringify(DEFAULT_SETTINGS, null, 2) + '\n';

function readSettings(text, where, options) {
  try {
    return parseSettings(text, options);
  } catch (error) {
    toast(`INVALID JSON IN ${where}`);
    console.error(error);
    return {};
  }
}

const projectSettingsPath = () => (docs.workspace.roots[0] ? `${docs.workspace.roots[0].path}\\.kuro\\settings.json` : null);

export async function loadSettings() {
  const user = readSettings(await invoke('read_config', { name: 'settings.json' }), 'SETTINGS');
  const path = projectSettingsPath();
  const project = path ? await invoke('read_file', { path }).then((f) => readSettings(f.text, 'PROJECT SETTINGS', { project: true }), () => ({})) : {};
  // Las secciones de servidor de un proyecto anterior no deben quedarse.
  for (const key of Object.keys(docs.settings)) if (!(key in DEFAULT_SETTINGS) && key !== 'theme') delete docs.settings[key];
  const formatOnSaveByLanguage = { ...user.formatOnSaveByLanguage, ...project.formatOnSaveByLanguage };
  const externalTools = mergeExternalTools(user['editor.externalTools'], project['editor.externalTools']);
  docs.applySettings({ ...DEFAULT_SETTINGS, ...user, ...project, formatOnSaveByLanguage, 'editor.externalTools': externalTools });
}

async function openConfig(name, fallback) {
  const text = (await invoke('read_config', { name })) ?? fallback;
  docs.openVirtual({ id: `config:${name}`, name, text, config: name });
}

/** Archivo de .kuro/ del proyecto: no se crea en disco hasta que se guarda. */
async function openProjectFile(name, fallback) {
  const root = docs.workspace.roots[0];
  if (!root) return toast('OPEN A FOLDER FIRST');
  const path = `${root.path}\\.kuro\\${name}`;
  try {
    await docs.openPath(path);
  } catch {
    docs.openVirtual({ id: path, name, text: fallback, path });
    docs.currentDoc().ensureDir = `${root.path}\\.kuro`;
  }
}

const openProjectSettings = () => openProjectFile('settings.json', settingsJson());

/** Se guarda en el settings.json del usuario: si no, la siguiente recarga de ajustes lo desharía. */
async function toggleInlayHints() {
  const key = 'editor.inlayHints.enabled';
  const enabled = docs.settings[key] === false;
  const raw = await invoke('read_config', { name: 'settings.json' });
  let user = {};
  try {
    if (raw) user = JSON.parse(raw);
  } catch {
    return toast('INVALID JSON IN SETTINGS');
  }
  await invoke('write_config', { name: 'settings.json', text: JSON.stringify({ ...user, [key]: enabled }, null, 2) + '\n' });
  docs.applySettings({ [key]: enabled });
  toast(`INLAY HINTS ${enabled ? 'ON' : 'OFF'}`);
}

/* ---------- Tareas ---------- */
const TASKS_TEMPLATE = JSON.stringify({ tasks: [{ label: 'Build', command: 'cargo build' }] }, null, 2) + '\n';

async function spawnTask() {
  const roots = docs.workspace.roots;
  if (!roots.length) return toast('OPEN A FOLDER FIRST');
  const tasks = [];
  for (const root of roots) {
    try {
      for (const task of await readTasks(root.path)) {
        tasks.push({ ...task, root: root.path, label: roots.length > 1 ? `${root.name} · ${task.label}` : task.label });
      }
    } catch {
      toast(`INVALID JSON IN TASKS · ${root.name.toUpperCase()}`);
    }
  }
  // La orden se muestra antes de ejecutarla: el archivo viene con el proyecto.
  openPalette({
    placeholder: 'Run a task...',
    items: (query) => [
      ...tasks
        .filter((t) => fuzzy(t.label, query) !== null)
        .map((t) => ({ group: 'TASK', label: t.label, hint: t.command, run: () => runInTerminal(t.command, t.root).catch(showError) })),
      { group: 'EDIT', label: 'Edit tasks.json...', run: () => run('run.tasksJson') },
    ],
  });
}

/* ---------- Texto de ayuda ---------- */
const HELP = {
  documentation: `# Kuro

Editor ligero escrito en Rust (Tauri) sobre el WebView2 de Windows.

- Open a folder with Ctrl+K Ctrl+O.
- Right-click the tree to create, rename or send files to the Recycle Bin.
- Ctrl+Shift+P opens the command palette, Ctrl+P finds files.
- Click the gutter left of the line numbers to set a breakpoint, F5 to debug (Python or Rust).
- Ctrl+T finds symbols in the whole project; F2 renames, Shift+Alt+F formats, Ctrl+. fixes.
- Drop files or folders onto the window to open them (onto the agent panel to attach them).

## Requirements

Kuro needs the Microsoft Edge WebView2 Runtime (included in Windows 11). If the
window does not appear on another machine, install WebView2 from Microsoft first.

Each window is its own process, so opening the same folder in two windows starts
its language servers twice.

## Language server settings

Sections such as "rust-analyzer" or "pyright" in settings.json are passed to the
server. Keys that choose executables are ignored in project settings.

Kuro never downloads extensions, servers or updates, and sends no telemetry.
`,
  lmStudio: `# LM Studio local setup

Open LM Studio, load a model and start the local server on 127.0.0.1:1234
(Developer tab). Then pick the model in card "02. Local Model".

Ollama works the same way on 127.0.0.1:11434.
Models with tool support can read, search and propose changes.
`,
  releaseNotes: `# Release notes

## 0.7.0
- MCP servers over stdio for the agent, with their own folder trust and confirmations (Settings, MCP Servers).

## 0.6.0
- Portable folder: settings and session travel next to the program.

## 0.5.0
- Debugger (DAP) with already installed adapters: debugpy and codelldb or lldb-dap.
- Breakpoints with conditions, call stack, variables and evaluation.

## 0.4.0
- Agent panel connected to LM Studio, Ollama and, optionally, cloud models.
- It reads and searches the project and proposes changes that you approve.

## 0.3.0
- Language servers (already installed ones): errors, completion, hover.
- Go to definition, references, call hierarchy and problem list.

## 0.2.0
- Integrated PowerShell terminals.
- Git: status, diff, stage, commit, branches, pull and push.
- Project tasks in .kuro/tasks.json.

## 0.1.0
- Real file editing, folders, tabs and split view.
- Find in file and in project.
- Menus, shortcuts and command palette.
- Not yet available: debugger.
`,
};

const openHelp = (key, name) => docs.openVirtual({ id: `help:${key}`, name, text: HELP[key], readOnly: true });

/* ---------- Edición ---------- */
const withView = (action) => () => {
  const view = docs.activeView();
  if (!view) return toast('NO FILE OPEN');
  action(view);
  view.focus();
};
const cm = (command) => withView((view) => command(view));

function selectedText(view) {
  const { state } = view;
  const ranges = state.selection.ranges.filter((r) => !r.empty);
  if (ranges.length) return { text: ranges.map((r) => state.sliceDoc(r.from, r.to)).join('\n'), ranges };
  const line = state.doc.lineAt(state.selection.main.head);
  return { text: line.text + '\n', ranges: [{ from: line.from, to: Math.min(line.to + 1, state.doc.length) }] };
}

async function copy(view, { cut = false, trim = false } = {}) {
  const { text, ranges } = selectedText(view);
  await invoke('clipboard_write', { text: trim ? text.split('\n').map((l) => l.trim()).join('\n') : text });
  if (cut && !view.state.readOnly) view.dispatch({ changes: ranges.map(({ from, to }) => ({ from, to })), userEvent: 'delete.cut' });
}

async function paste(view) {
  const text = (await invoke('clipboard_read')).replaceAll('\r\n', '\n');
  if (text && !view.state.readOnly) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
}

const expansions = new WeakMap();

const expandSelection = withView((view) => {
  const stack = expansions.get(view) ?? [];
  const before = view.state.selection;
  if (selectParentSyntax(view)) expansions.set(view, [...stack, before]);
});

const shrinkSelection = withView((view) => {
  const previous = expansions.get(view)?.pop();
  if (previous && previous.ranges.every((r) => r.to <= view.state.doc.length)) view.dispatch({ selection: previous });
});

const selectSibling = (direction) =>
  withView((view) => {
    const { from, to } = view.state.selection.main;
    let node = syntaxTree(view.state).resolveInner(from, 1);
    while (node.parent && (node.from > from || node.to < to)) node = node.parent;
    const named = (n) => /^[A-Za-z]/.test(n.name);
    while (node.parent) {
      let sibling = node[direction];
      while (sibling && !named(sibling)) sibling = sibling[direction];
      if (sibling) {
        view.dispatch({ selection: { anchor: sibling.from, head: sibling.to }, scrollIntoView: true });
        return;
      }
      node = node.parent;
    }
  });

const selectPreviousOccurrence = withView((view) => {
  const { state } = view;
  const main = state.selection.main;
  if (main.empty) {
    const word = state.wordAt(main.head);
    if (word) view.dispatch({ selection: word });
    return;
  }
  const query = state.sliceDoc(main.from, main.to);
  const text = state.doc.toString();
  const first = Math.min(...state.selection.ranges.map((r) => r.from));
  let at = text.lastIndexOf(query, first - query.length);
  if (at < 0 || first === 0) at = text.lastIndexOf(query);
  if (state.selection.ranges.some((r) => r.from === at)) return;
  view.dispatch({
    selection: EditorSelection.create([...state.selection.ranges, EditorSelection.range(at, at + query.length)]),
    scrollIntoView: true,
  });
});

/* ---------- Abrir ---------- */
export async function openFolder() {
  const path = await invoke('pick_folder');
  if (path) await addRoot(path, { replace: true });
}

async function addFolder() {
  const path = await invoke('pick_folder');
  if (path) await addRoot(path);
}

async function openFiles() {
  for (const path of await invoke('pick_files')) await docs.openPath(path);
}

async function openRecent() {
  const entries = await invoke('recent');
  openPalette({
    placeholder: 'Open recent folder or file...',
    items: (query) =>
      entries
        .map((entry) => ({ entry, score: fuzzy(entry.path, query) }))
        .filter((x) => x.score !== null)
        .map(({ entry }) => ({
          group: entry.is_dir ? 'FOLDER' : 'FILE',
          label: entry.name,
          hint: entry.path,
          run: () =>
            invoke('reopen', { path: entry.path })
              .then((found) => (found.is_dir ? addRoot(found.path, { replace: true }) : docs.openPath(found.path)))
              .catch(showError),
        })),
  });
}

async function goToFile() {
  const roots = docs.workspace.roots.map((r) => r.path);
  const files = roots.length ? await invoke('list_files', { roots }) : [];
  const paths = [...new Set([...docs.allDocs().filter((d) => d.path).map((d) => d.path), ...files])];
  openPalette({
    placeholder: roots.length ? 'Go to file...' : 'Open a folder to search its files...',
    items: (query) =>
      paths
        .map((path) => ({ path, label: docs.relativePath(path) }))
        .map((item) => ({ ...item, score: fuzzy(item.label, query) }))
        .filter((item) => item.score !== null)
        .sort((a, b) => (query ? a.score - b.score : 0))
        .map((item) => ({ group: 'FILE', label: item.label, run: () => docs.openPath(item.path).catch(showError) })),
  });
}

function goToSymbol() {
  const found = symbols();
  if (!found.length) return toast('NO SYMBOLS IN THIS FILE');
  openPalette({
    placeholder: 'Go to symbol in editor...',
    items: (query) =>
      found
        .filter((s) => fuzzy(s.name, query) !== null)
        .map((s) => ({ group: s.kind.toUpperCase(), label: s.name, hint: `L${s.line}`, run: () => docs.goToLine(s.line) })),
  });
}

function goToWorkspaceSymbol() {
  if (!lsp.hasWorkspaceSymbols()) return toast('NO LANGUAGE SERVER READY · OPEN A SOURCE FILE FIRST');
  let asked = null;
  let found = [];
  let timer = null;
  openPalette({
    placeholder: 'Go to symbol in workspace...',
    items: (query) => {
      if (query !== asked) {
        asked = query;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const result = await lsp.workspaceSymbols(query);
          if (query !== asked) return;
          found = result;
          refreshPalette();
        }, 250);
      }
      return found.map((s) => ({
        group: 'SYMBOL',
        label: s.container ? `${s.name} · ${s.container}` : s.name,
        hint: `${docs.relativePath(s.path)}:${s.line}`,
        run: () => docs.openPath(s.path, { line: s.line, column: s.column }).catch(showError),
      }));
    },
  });
}

async function goToLine() {
  if (!docs.activeView()) return toast('NO FILE OPEN');
  const value = await askText('Go to line', '', 'line or line:column');
  const match = value?.match(/^(\d+)(?::(\d+))?$/);
  if (match) docs.goToLine(Number(match[1]), Number(match[2] ?? 1) - 1);
}

/* ---------- Ventana ---------- */
export async function setZoom(value) {
  app.zoom = Math.min(Math.max(Math.round(value * 10) / 10, 0.6), 2);
  await getCurrentWebview().setZoom(app.zoom);
  app.persist();
}

async function toggleFullScreen() {
  const win = getCurrentWindow();
  await win.setFullscreen(!(await win.isFullscreen()));
}

export function toggleTheme() {
  const dark = isDarkTheme();
  setTheme(dark ? 'light' : 'dark');
  toast(dark ? 'THEME · ARCHIVAL PAPER' : 'THEME · CYANOTYPE NEGATIVE');
  app.persist();
}

/* ---------- Registro ---------- */
export const commands = new Map();

/** keys: atajos que gestiona la app. hint: atajo que ya gestiona el editor. */
function add(id, group, label, run, { keys = [], hint, phase } = {}) {
  commands.set(id, { id, group, label, run, keys, hint, phase });
}
const later = (id, group, label, phase, hint) => add(id, group, label, () => toast(`${label.toUpperCase()} · PHASE ${phase}`), { phase, hint });

add('app.about', 'Kuro', 'About Kuro', async () =>
  dialog({ title: `Kuro ${await getVersion()}`, message: 'Lightweight local IDE built with Rust and Tauri. No telemetry, no automatic downloads.', buttons: [{ label: 'Close', value: null, primary: true }] }),
);
add('app.settings', 'Kuro', 'Open Settings', () => openSettingsModal(), { keys: ['Ctrl-,'] });
add('app.settingsFile', 'Kuro', 'Open Settings File', () => openConfig('settings.json', settingsJson()), { keys: ['Ctrl-Alt-,'] });
add('app.projectSettings', 'Kuro', 'Open Project Settings', openProjectSettings);
add('app.projectSettingsFile', 'Kuro', 'Open Project Settings File', openProjectSettings);
add('app.defaultSettings', 'Kuro', 'Open Default Settings', () => docs.openVirtual({ id: 'default:settings', name: 'default-settings.json', text: settingsJson(), readOnly: true }));
add('app.keymap', 'Kuro', 'Open Keymap', () => shortcutsReference(), { keys: ['Ctrl-K Ctrl-S'] });
add('app.keymapFile', 'Kuro', 'Open Keymap File', () => openConfig('keymap.json', '{\n  "view.toggleSplit": "Ctrl-Alt-S"\n}\n'));
add('app.defaultKeymap', 'Kuro', 'Open Default Key Bindings', () => {
  const map = Object.fromEntries([...defaultKeys].filter(([, keys]) => keys.length).map(([id, keys]) => [id, keys[0]]));
  docs.openVirtual({ id: 'default:keymap', name: 'default-keymap.json', text: JSON.stringify(map, null, 2) + '\n', readOnly: true });
});
add('app.theme', 'Kuro', 'Toggle Editorial / Dark Theme', toggleTheme, { keys: ['Ctrl-K Ctrl-T'] });
add('app.quit', 'Kuro', 'Quit Kuro', () => getCurrentWindow().close(), { keys: ['Ctrl-Q'] });

add('file.new', 'File', 'New', docs.newFile, { keys: ['Ctrl-N'] });
add('file.newWindow', 'File', 'New Window', () => invoke('new_window'), { keys: ['Ctrl-Shift-N'] });
add('file.open', 'File', 'Open File...', openFiles, { keys: ['Ctrl-O'] });
add('file.openFolder', 'File', 'Open Folder...', openFolder, { keys: ['Ctrl-K Ctrl-O'] });
add('file.recent', 'File', 'Open Recent...', openRecent, { keys: ['Ctrl-R'] });
add('file.addFolder', 'File', 'Add Folder to Project...', addFolder);
add('file.save', 'File', 'Save', () => docs.save(), { keys: ['Ctrl-S'] });
add('file.saveAs', 'File', 'Save As...', () => docs.saveAs(), { keys: ['Ctrl-Shift-S'] });
add('file.saveAll', 'File', 'Save All', () => docs.saveAll(), { keys: ['Ctrl-K S'] });
add('file.close', 'File', 'Close Editor', () => docs.close(), { keys: ['Ctrl-W'] });
add('file.closeAll', 'File', 'Close All Editors', () => docs.closeAll());
add('file.closeOthers', 'File', 'Close Other Editors', () => docs.closeOthers());
add('file.pin', 'File', 'Pin / Unpin Editor', () => {
  const doc = docs.currentDoc();
  if (doc) docs.setPinned(doc.id, !doc.pinned);
});
add('file.closeProject', 'File', 'Close Project', async () => {
  if (await docs.closeMany(docs.allDocs())) await closeProject();
});
add('file.closeWindow', 'File', 'Close Window', () => getCurrentWindow().close(), { keys: ['Ctrl-Shift-W'] });

add('edit.undo', 'Edit', 'Undo', () => docs.history(undo), { hint: 'Ctrl-Z' });
add('edit.redo', 'Edit', 'Redo', () => docs.history(redo), { hint: 'Ctrl-Y' });
add('edit.cut', 'Edit', 'Cut', withView((view) => copy(view, { cut: true }).catch(showError)), { hint: 'Ctrl-X' });
add('edit.copy', 'Edit', 'Copy', withView((view) => copy(view).catch(showError)), { hint: 'Ctrl-C' });
add('edit.copyTrim', 'Edit', 'Copy and Trim', withView((view) => copy(view, { trim: true }).catch(showError)));
add('edit.paste', 'Edit', 'Paste', withView((view) => paste(view).catch(showError)), { hint: 'Ctrl-V' });
add('edit.find', 'Edit', 'Find', withView((view) => setTimeout(() => openSearchPanel(view), 0)), { keys: ['Ctrl-F'] });
add('edit.findInProject', 'Edit', 'Find in Project', focusSearch, { keys: ['Ctrl-Shift-F'] });
add('edit.comment', 'Edit', 'Toggle Line Comment', cm(toggleComment), { keys: ['Ctrl-/'] });

add('selection.all', 'Selection', 'Select All', cm(selectAll), { hint: 'Ctrl-A' });
add('selection.expand', 'Selection', 'Expand Selection', expandSelection);
add('selection.shrink', 'Selection', 'Shrink Selection', shrinkSelection);
add('selection.nextSibling', 'Selection', 'Select Next Sibling', selectSibling('nextSibling'));
add('selection.prevSibling', 'Selection', 'Select Previous Sibling', selectSibling('prevSibling'));
add('selection.cursorAbove', 'Selection', 'Add Cursor Above', cm(addCursorAbove), { hint: 'Ctrl-Alt-Up' });
add('selection.cursorBelow', 'Selection', 'Add Cursor Below', cm(addCursorBelow), { hint: 'Ctrl-Alt-Down' });
add('selection.nextMatch', 'Selection', 'Select Next Occurrence', cm(selectNextOccurrence), { hint: 'Ctrl-D' });
add('selection.prevMatch', 'Selection', 'Select Previous Occurrence', selectPreviousOccurrence);
add('selection.allMatches', 'Selection', 'Select All Occurrences', withView((view) => {
  if (view.state.selection.main.empty) selectNextOccurrence(view);
  selectSelectionMatches(view);
}));
add('selection.lineUp', 'Selection', 'Move Line Up', cm(moveLineUp), { hint: 'Alt-Up' });
add('selection.lineDown', 'Selection', 'Move Line Down', cm(moveLineDown), { hint: 'Alt-Down' });
add('selection.duplicate', 'Selection', 'Duplicate Selection', cm(copyLineDown), { hint: 'Shift-Alt-Down' });

add('view.zoomIn', 'View', 'Zoom In', () => setZoom(app.zoom + 0.1), { keys: ['Ctrl-+', 'Ctrl-='] });
add('view.zoomOut', 'View', 'Zoom Out', () => setZoom(app.zoom - 0.1), { keys: ['Ctrl--'] });
add('view.zoomReset', 'View', 'Reset Zoom', () => setZoom(1), { keys: ['Ctrl-0'] });
add('view.toggleLeft', 'View', 'Toggle Left Dock', () => setPanel('left'), { keys: ['Ctrl-B'] });
add('view.toggleRight', 'View', 'Toggle Right Agent Dock', () => setPanel('right'), { keys: ['Ctrl-Alt-B'] });
add('view.toggleBottom', 'View', 'Toggle Bottom Dock', () => setPanel('bottom'), { keys: ['Ctrl-J'] });
add('view.toggleSplit', 'View', 'Toggle Split View', () => docs.toggleSplit());
add('view.explorer', 'View', 'Project Panel', () => openRail('explorer'), { keys: ['Ctrl-Shift-E'] });
add('view.outline', 'View', 'Outline Panel', () => openRail('outline'), { keys: ['Ctrl-Shift-B'] });
add('view.git', 'View', 'Git Panel', () => openRail('git'), { keys: ['Ctrl-Shift-G'] });
add('view.diagnostics', 'View', 'Diagnostics', () => openRail('diagnostics'), { keys: ['Ctrl-Shift-M'] });
add('view.terminal', 'View', 'Terminal Panel', () => openBottomTab('terminal'), { keys: ['Ctrl-Ñ'] });
add('view.debugger', 'View', 'Debugger Panel', () => openBottomTab('debugger'), { keys: ['Ctrl-Shift-D'] });
add('view.newTerminal', 'View', 'New Terminal', () => newTerminal(), { keys: ['Ctrl-Shift-T'] });
add('view.splitTerminal', 'View', 'Split Terminal', () => splitTerminal(), { keys: ['Ctrl-%'] });
add('view.closeTerminalPane', 'View', 'Close Terminal Pane', () => closeActivePane());
add('view.focusTerminalPane', 'View', 'Focus Next Terminal Pane', () => focusNextPane());
add('view.defaultTerminal', 'View', 'Set Default Terminal Profile...', () => pickDefaultProfile());
add('view.newBranch', 'View', 'New Git Branch...', newBranch);
add('git.blame', 'Git', 'Blame Current File', () => showBlame());
add('git.stash', 'Git', 'Stash Changes', () => stashChanges());
add('git.stashPop', 'Git', 'Apply Latest Stash', () => applyStash());
add('view.mdPreview', 'View', 'Toggle Markdown Preview', () => togglePreview());
add('view.htmlPreview', 'View', 'Preview HTML', () => toggleHtmlPreview());
add('view.chatHistory', 'View', 'Agent Chat History...', () => openChatHistory());
add('view.restorePoints', 'View', 'Agent Restore Points...', () => openRestorePoints().catch(showError));
add('view.toggleIgnored', 'View', 'Toggle Ignored Files in Tree', () => toggleIgnored());
add('view.wordWrap', 'View', 'Toggle Word Wrap', () => docs.applySettings({ wordWrap: !docs.settings.wordWrap }), { keys: ['Alt-Z'] });

add('view.inlayHints', 'View', 'Toggle Inlay Hints', toggleInlayHints);

add('go.back', 'Go', 'Back', () => docs.navigate(-1), { keys: ['Alt-ArrowLeft'] });
add('go.forward', 'Go', 'Forward', () => docs.navigate(1), { keys: ['Alt-ArrowRight'] });
add('go.palette', 'Go', 'Command Palette...', () => commandPalette(), { keys: ['Ctrl-Shift-P'] });
add('go.file', 'Go', 'Go to File...', goToFile, { keys: ['Ctrl-P'] });
add('go.symbol', 'Go', 'Go to Symbol in Editor...', goToSymbol, { keys: ['Ctrl-Shift-O'] });
add('go.workspaceSymbol', 'Go', 'Go to Symbol in Workspace...', goToWorkspaceSymbol, { keys: ['Ctrl-T'] });
add('go.line', 'Go', 'Go to Line/Column...', goToLine, { keys: ['Ctrl-G'] });
add('go.definition', 'Go', 'Go to Definition', goToDefinition, { keys: ['F12'] });
add('go.peek', 'Go', 'Peek Definition', peekDefinition, { keys: ['Alt-F12'] });
add('go.declaration', 'Go', 'Go to Declaration', goToDeclaration);
add('go.typeDefinition', 'Go', 'Go to Type Definition', goToTypeDefinition);
add('go.references', 'Go', 'Find All References', findReferences, { keys: ['Shift-F12'] });
add('edit.format', 'Edit', 'Format Document', () => lsp.formatDocument().catch(showError), { keys: ['Alt-Shift-F'] });
add('edit.aiComplete', 'Edit', 'Complete with AI', () => {
  const view = docs.activeView();
  if (view) triggerInline(view);
  // En teclado español, Alt más la tecla de la barra invertida llega como Alt-º.
}, { keys: ['Alt-\\', 'Alt-º'] });
add('edit.rename', 'Edit', 'Rename Symbol', () => lsp.renameSymbol().catch(showError), { keys: ['F2'] });
add('edit.codeAction', 'Edit', 'Quick Fix / Code Action...', () => lsp.codeAction().catch(showError), { keys: ['Ctrl-.'] });
add('go.incoming', 'Go', 'Show Incoming Calls', () => showCalls('incoming'));
add('go.outgoing', 'Go', 'Show Outgoing Calls', () => showCalls('outgoing'));
add('go.nextProblem', 'Go', 'Next Problem', () => nextProblem(1), { keys: ['F8'] });
add('go.prevProblem', 'Go', 'Previous Problem', () => nextProblem(-1), { keys: ['Shift-F8'] });
add('go.restartServers', 'Go', 'Retry Language Servers', restartServers);
add('go.nextEditor', 'Go', 'Next Editor', () => docs.cycle(1), { keys: ['Ctrl-Tab'] });
add('go.prevEditor', 'Go', 'Previous Editor', () => docs.cycle(-1), { keys: ['Ctrl-Shift-Tab'] });

add('run.task', 'Run', 'Spawn Task', spawnTask, { keys: ['Alt-Shift-T'] });
const debugCommand = (action) => () => action()?.catch?.(reportDebugError);
add('run.start', 'Run', 'Start Debugger', debugCommand(startDebugging), { keys: ['F5'] });
add('run.linterStatus', 'Run', 'Linter and Formatter Status', () => showLinterStatus());
add('run.tasksJson', 'Run', 'Edit tasks.json...', () => openProjectFile('tasks.json', TASKS_TEMPLATE));
add('run.debugJson', 'Run', 'Edit debug.json...', () => openProjectFile('debug.json', DEBUG_TEMPLATE));
add('run.continue', 'Run', 'Continue', debugCommand(continueRun));
add('run.pause', 'Run', 'Pause', debugCommand(pause));
add('run.stepOver', 'Run', 'Step Over', debugCommand(stepOver), { keys: ['F10'] });
add('run.stepInto', 'Run', 'Step Into', debugCommand(stepInto), { keys: ['Ctrl-F11'] });
add('run.stepOut', 'Run', 'Step Out', debugCommand(stepOut), { keys: ['Shift-F11'] });
add('run.restart', 'Run', 'Restart Debugger', debugCommand(restartDebugging));
add('run.stop', 'Run', 'Stop Debugger', debugCommand(stopDebugging), { keys: ['Shift-F5'] });
add('run.breakpoint', 'Run', 'Toggle Breakpoint', docs.toggleBreakpoint, { keys: ['F9'] });
add('run.editBreakpoint', 'Run', 'Edit Breakpoint...', debugCommand(editBreakpoint));
add('run.clearBreakpoints', 'Run', 'Clear All Breakpoints', docs.clearBreakpoints);

add('window.minimize', 'Window', 'Minimize', () => getCurrentWindow().minimize());
add('window.zoom', 'Window', 'Zoom Window', () => getCurrentWindow().toggleMaximize());
add('window.fullScreen', 'Window', 'Toggle Full Screen', toggleFullScreen, { keys: ['F11'] });
add('window.next', 'Window', 'Next Window', () => invoke('focus_window', { forward: true }));
add('window.prev', 'Window', 'Previous Window', () => invoke('focus_window', { forward: false }));

add('help.docs', 'Help', 'Kuro Documentation', () => openHelp('documentation', 'documentation.md'));
add('help.lmStudio', 'Help', 'LM Studio Local Setup', () => openHelp('lmStudio', 'lm-studio.md'));
add('help.shortcuts', 'Help', 'Keyboard Shortcuts Reference', () => shortcutsReference());
add('help.releaseNotes', 'Help', 'Release Notes', () => openHelp('releaseNotes', 'release-notes.md'));

const defaultKeys = new Map([...commands].map(([id, command]) => [id, command.keys]));

export const showKeys = (command) => (command.keys[0] ?? command.hint ?? '').replace(/(?<=\w)-/g, '+').replace('Ctrl--', 'Ctrl+-').replace(/^(Ctrl)-/, '$1+');

export async function loadKeymap() {
  let user = {};
  try {
    user = JSON.parse((await invoke('read_config', { name: 'keymap.json' })) ?? '{}');
  } catch {
    toast('INVALID JSON IN KEYMAP');
  }
  const seen = new Map();
  const conflicts = [];
  const invalids = [];
  for (const [id, command] of commands) {
    const raw = user[id];
    let keys = defaultKeys.get(id);
    if (typeof raw === 'string') {
      if (isValidChord(raw)) keys = [raw.trim()];
      else invalids.push(id);
    } else if (Array.isArray(raw)) {
      const valid = raw.filter(isValidChord).map((k) => k.trim());
      if (valid.length) keys = valid;
      else if (raw.length) invalids.push(id);
    }
    command.keys = keys;
    for (const k of keys) {
      const norm = normalizeChord(k);
      if (seen.has(norm)) conflicts.push(`${k} (${seen.get(norm)} & ${id})`);
      else seen.set(norm, id);
    }
  }
  if (invalids.length) toast(`INVALID KEYBINDINGS: ${invalids.slice(0, 3).join(', ')}`);
  if (conflicts.length) toast(`KEYMAP CONFLICT: ${conflicts[0]}${conflicts.length > 1 ? ` (+${conflicts.length - 1})` : ''}`);
}

function shortcutsReference() {
  const rows = [...commands.values()]
    .filter((c) => showKeys(c))
    .map((c) => `${showKeys(c).padEnd(18)} ${c.group}: ${c.label}`);
  docs.openVirtual({ id: 'help:shortcuts', name: 'shortcuts.txt', text: rows.join('\n') + '\n', readOnly: true });
}

export function run(id) {
  const command = commands.get(id);
  if (!command) return;
  Promise.resolve()
    .then(command.run)
    .catch(showError);
}

export function commandPalette() {
  openPalette({
    placeholder: 'Type a command...',
    items: (query) =>
      [...commands.values()]
        .filter((c) => c.phase === undefined && c.id !== 'go.palette')
        .map((c) => ({ c, score: fuzzy(`${c.group}: ${c.label}`, query) }))
        .filter((x) => x.score !== null)
        .sort((a, b) => (query ? a.score - b.score : 0))
        .map(({ c }) => ({ group: c.group.toUpperCase(), label: `${c.group}: ${c.label}`, hint: showKeys(c), run: () => run(c.id) })),
  });
}

/* ---------- Menús (mismo orden que la maqueta) ---------- */
const MENUS = {
  ide: 'app.about - app.settings app.settingsFile app.projectSettings app.projectSettingsFile app.defaultSettings - app.keymap app.keymapFile app.defaultKeymap - app.theme - app.quit',
  file: 'file.new file.newWindow - file.open file.openFolder file.recent - file.addFolder - file.save file.saveAs file.saveAll - file.pin file.close file.closeOthers file.closeAll file.closeProject file.closeWindow',
  edit: 'edit.undo edit.redo - edit.cut edit.copy edit.copyTrim edit.paste - edit.find edit.findInProject - edit.comment edit.format edit.rename edit.codeAction',
  selection: 'selection.all selection.expand selection.shrink selection.nextSibling selection.prevSibling - selection.cursorAbove selection.cursorBelow selection.nextMatch selection.prevMatch selection.allMatches - selection.lineUp selection.lineDown selection.duplicate',
  view: 'view.zoomIn view.zoomOut view.zoomReset - view.toggleLeft view.toggleRight view.toggleBottom view.toggleSplit view.mdPreview view.htmlPreview view.wordWrap view.inlayHints view.toggleIgnored - view.chatHistory - view.explorer view.outline view.git view.diagnostics - view.terminal view.newTerminal view.splitTerminal view.debugger',
  go: 'go.back go.forward - go.palette - go.file go.symbol go.workspaceSymbol go.line - go.definition go.peek go.declaration go.typeDefinition go.references go.incoming go.outgoing - go.nextProblem go.prevProblem',
  run: 'run.task run.start - run.tasksJson run.debugJson - run.continue run.pause run.stepOver run.stepInto run.stepOut run.restart run.stop - run.breakpoint run.editBreakpoint run.clearBreakpoints',
  window: 'window.minimize window.zoom window.fullScreen - window.next window.prev',
  help: 'help.docs help.lmStudio help.shortcuts - help.releaseNotes',
};

export const menuItems = (key) =>
  MENUS[key].split(' ').map((id) => {
    if (id === '-') return { divider: true };
    const command = commands.get(id);
    const hint = command.phase ? `PHASE ${command.phase}` : showKeys(command);
    return { label: command.label, hint, disabled: command.phase !== undefined, run: () => run(id) };
  });
