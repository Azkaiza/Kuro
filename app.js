/* ==========================================================================
   Kuro — Interactive Mockup Controller
   ========================================================================== */

(function () {
  'use strict';

  const IDE_MENUS = {
    ide: [
      { label: 'About Kuro' },
      { label: 'Check for Updates' },
      { divider: true },
      { label: 'Open Settings', shortcut: 'Ctrl-,' },
      { label: 'Open Settings File', shortcut: 'Ctrl-Alt-,' },
      { label: 'Open Project Settings' },
      { label: 'Open Project Settings File' },
      { label: 'Open Default Settings' },
      { divider: true },
      { label: 'Open Keymap', shortcut: 'Ctrl-K Ctrl-S' },
      { label: 'Open Keymap File' },
      { label: 'Open Default Key Bindings' },
      { divider: true },
      { label: 'Toggle Editorial / Dark Theme', shortcut: 'Ctrl-K Ctrl-T', action: 'toggle-theme' },
      { label: 'Select Icon Theme...' },
      { divider: true },
      { label: 'Extensions', shortcut: 'Ctrl-Shift-X' },
      { divider: true },
      { label: 'Quit Kuro', shortcut: 'Ctrl-Q' }
    ],
    file: [
      { label: 'New', shortcut: 'Ctrl-N' },
      { label: 'New Window', shortcut: 'Ctrl-Shift-N' },
      { divider: true },
      { label: 'Open File...', shortcut: 'Ctrl-O' },
      { label: 'Open Folder...', shortcut: 'Ctrl-K Ctrl-O' },
      { label: 'Open Recent...', shortcut: 'Ctrl-R' },
      { label: 'Open Remote...', shortcut: 'Ctrl-Alt-Shift-O' },
      { divider: true },
      { label: 'Add Folder to Project...' },
      { divider: true },
      { label: 'Save', shortcut: 'Ctrl-S' },
      { label: 'Save As...', shortcut: 'Ctrl-Shift-S' },
      { label: 'Save All', shortcut: 'Ctrl-K S' },
      { divider: true },
      { label: 'Close Editor' },
      { label: 'Close Project' },
      { label: 'Close Window', shortcut: 'Ctrl-Shift-W' }
    ],
    edit: [
      { label: 'Undo', shortcut: 'Ctrl-Z' },
      { label: 'Redo', shortcut: 'Ctrl-Y' },
      { divider: true },
      { label: 'Cut', shortcut: 'Ctrl-X' },
      { label: 'Copy', shortcut: 'Ctrl-C' },
      { label: 'Copy and Trim' },
      { label: 'Paste', shortcut: 'Ctrl-V' },
      { divider: true },
      { label: 'Find', shortcut: 'Ctrl-F' },
      { label: 'Find in Project', shortcut: 'Ctrl-Shift-F' },
      { divider: true },
      { label: 'Toggle Line Comment', shortcut: 'Ctrl-/' }
    ],
    selection: [
      { label: 'Select All', shortcut: 'Ctrl-A' },
      { label: 'Expand Selection' },
      { label: 'Shrink Selection' },
      { label: 'Select Next Sibling' },
      { label: 'Select Previous Sibling' },
      { divider: true },
      { label: 'Add Cursor Above' },
      { label: 'Add Cursor Below' },
      { label: 'Select Next Occurrence' },
      { label: 'Select Previous Occurrence' },
      { label: 'Select All Occurrences' },
      { divider: true },
      { label: 'Move Line Up' },
      { label: 'Move Line Down' },
      { label: 'Duplicate Selection' }
    ],
    view: [
      { label: 'Zoom In', shortcut: 'Ctrl-Shift-+' },
      { label: 'Zoom Out', shortcut: 'Ctrl--' },
      { label: 'Reset Zoom', shortcut: 'Ctrl-0' },
      { divider: true },
      { label: 'Toggle Left Dock', shortcut: 'Ctrl-B', action: 'toggle-left' },
      { label: 'Toggle Right Agent Dock', shortcut: 'Ctrl-Alt-B', action: 'toggle-right' },
      { label: 'Toggle Bottom Dock', shortcut: 'Ctrl-J', action: 'toggle-bottom' },
      { label: 'Toggle Split View', action: 'toggle-split' },
      { divider: true },
      { label: 'Project Panel', shortcut: 'Ctrl-Shift-E', action: 'panel-explorer' },
      { label: 'Outline Panel', shortcut: 'Ctrl-Shift-B', action: 'panel-outline' },
      { label: 'Git Panel', shortcut: 'Ctrl-Shift-G', action: 'panel-git' },
      { label: 'Diagnostics', shortcut: 'Ctrl-Shift-M', action: 'panel-diagnostics' },
      { divider: true },
      { label: 'Terminal Panel', shortcut: 'Ctrl-Ñ', action: 'panel-terminal' },
      { label: 'Debugger Panel', shortcut: 'Ctrl-Shift-D', action: 'panel-debugger' }
    ],
    go: [
      { label: 'Back' },
      { label: 'Forward' },
      { divider: true },
      { label: 'Command Palette...', shortcut: 'Ctrl-Shift-P', action: 'palette' },
      { divider: true },
      { label: 'Go to File...', shortcut: 'Ctrl-P', action: 'palette' },
      { label: 'Go to Symbol in Editor...' },
      { label: 'Go to Line/Column...' },
      { divider: true },
      { label: 'Go to Definition' },
      { label: 'Go to Declaration' },
      { label: 'Go to Type Definition' },
      { label: 'Find All References' },
      { label: 'Show Incoming Calls' },
      { label: 'Show Outgoing Calls' },
      { divider: true },
      { label: 'Next Problem' },
      { label: 'Previous Problem' }
    ],
    run: [
      { label: 'Spawn Task', shortcut: 'Alt-Shift-T' },
      { label: 'Start Debugger', shortcut: 'F4', action: 'panel-debugger' },
      { divider: true },
      { label: 'Edit tasks.json...' },
      { label: 'Edit debug.json...' },
      { divider: true },
      { label: 'Continue' },
      { label: 'Step Over' },
      { label: 'Step Into' },
      { label: 'Step Out' },
      { divider: true },
      { label: 'Toggle Breakpoint', action: 'toggle-bp' },
      { label: 'Edit Breakpoint' },
      { label: 'Clear All Breakpoints' }
    ],
    window: [
      { label: 'Minimize' },
      { label: 'Zoom Window' },
      { label: 'Toggle Full Screen', shortcut: 'F11' },
      { divider: true },
      { label: 'Next Window' },
      { label: 'Previous Window' }
    ],
    help: [
      { label: 'Kuro Documentation' },
      { label: 'LM Studio Local Setup' },
      { label: 'Keyboard Shortcuts Reference' },
      { divider: true },
      { label: 'Release Notes' },
      { label: 'View License' }
    ]
  };

  const PALETTE_COMMANDS = [
    { group: 'THEME', label: 'Preferences: Toggle Archival Paper / Tinta Nocturna', shortcut: 'Ctrl+K Ctrl+T', action: 'toggle-theme' },
    { group: 'AGENT', label: 'Antigravity: Switch Local Model (LM Studio)', shortcut: 'Local', action: 'open-models' },
    { group: 'AGENT', label: 'Antigravity: Toggle Ask / Agent Mode', shortcut: 'Mode', action: 'toggle-mode' },
    { group: 'VIEW', label: 'View: Toggle Explorer Drawer', shortcut: 'Ctrl+B', action: 'toggle-left' },
    { group: 'VIEW', label: 'View: Toggle Split Editor', shortcut: 'Split', action: 'toggle-split' },
    { group: 'VIEW', label: 'View: Toggle Bottom Terminal / Debugger', shortcut: 'Ctrl+J', action: 'toggle-bottom' },
    { group: 'VIEW', label: 'View: Toggle Right Antigravity Workspace', shortcut: 'Ctrl+Alt+B', action: 'toggle-right' },
    { group: 'FILE', label: 'Open File: src/main.rs', shortcut: 'Rust', action: 'file-main' },
    { group: 'FILE', label: 'Open File: src/lm_client.rs', shortcut: 'Rust', action: 'file-lm' },
    { group: 'FILE', label: 'Open File: src/planner.rs', shortcut: 'Rust', action: 'file-planner' },
    { group: 'FILE', label: 'Open File: src/diff_engine.rs', shortcut: 'Rust', action: 'file-diff' },
    { group: 'RUN', label: 'Debug: Toggle Breakpoint on Line 18', shortcut: 'F9', action: 'toggle-bp' }
  ];

  const FILES = {
    'main.rs': [
      { n: 15, cls: 'text-on-surface', code: 'pub async fn run_local_loop(port: u16) -> Result<()> {' },
      { n: 16, cls: 'text-charcoal', code: '  let endpoint = format!("http://127.0.0.1:{}", port);' },
      { n: 17, cls: 'text-charcoal', code: '  let client = LmStudio::connect(&endpoint).await?;' },
      { n: 18, cls: 'text-on-surface', code: '  let mut session = StepGraph::new("agent-first");', bp: true },
      { n: 19, cls: 'text-slate-ink', code: '  // Zero cloud traffic; all tokens remain on device' },
      { n: 20, cls: 'text-charcoal', code: '  let stream = client.complete_stream(&session).await?;' },
      { n: 22, cls: 'text-vermilion', code: '  if stream.is_empty() { return Err(EmptyLocalStream); }' },
      { n: 25, cls: 'text-on-surface', code: '}' }
    ],
    'lm_client.rs': [
      { n: 1, cls: 'text-on-surface', code: 'pub struct LmStudio {' },
      { n: 2, cls: 'text-charcoal', code: '  base_url: String,' },
      { n: 3, cls: 'text-charcoal', code: '  model_id: String,' },
      { n: 4, cls: 'text-on-surface', code: '}' },
      { n: 6, cls: 'text-slate-ink', code: '// OpenAI-compatible local inference on 127.0.0.1:1234' },
      { n: 7, cls: 'text-on-surface', code: 'impl LmStudio {' },
      { n: 8, cls: 'text-charcoal', code: '  pub async fn retry_once(&self, s: &StepGraph) -> Result<()> { Ok(()) }' },
      { n: 9, cls: 'text-on-surface', code: '}' }
    ],
    'planner.rs': [
      { n: 1, cls: 'text-on-surface', code: 'pub struct StepGraph {' },
      { n: 2, cls: 'text-charcoal', code: '  mode: String,' },
      { n: 3, cls: 'text-charcoal', code: '  steps: Vec<String>,' },
      { n: 4, cls: 'text-on-surface', code: '}' },
      { n: 6, cls: 'text-on-surface', code: 'impl StepGraph {' },
      { n: 7, cls: 'text-charcoal', code: '  pub fn new(mode: &str) -> Self { Self { mode: mode.into(), steps: vec![] } }' },
      { n: 8, cls: 'text-on-surface', code: '}' }
    ],
    'diff_engine.rs': [
      { n: 1, cls: 'text-on-surface', code: 'pub fn compute_unified_diff(old: &str, new: &str) -> String {' },
      { n: 2, cls: 'text-slate-ink', code: '  // Deterministic local patch engine' },
      { n: 3, cls: 'text-charcoal', code: '  format!("- {}\\n+ {}", old, new)' },
      { n: 4, cls: 'text-on-surface', code: '}' }
    ]
  };

  // State
  let currentFile = 'main.rs';
  let openMenuKey = null;
  let currentAgentMode = 'agent';
  let activeRail = 'explorer';
  let activeBottomTab = 'terminal';
  let toastTimer = null;
  let diffApplied = false;

  // Helpers
  function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function showToast(msg) {
    const toast = document.getElementById('ui-toast');
    document.getElementById('ui-toast-text').textContent = msg;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 1900);
  }

  // Sliding Indicator Calculators
  function moveHorizontalIndicator(barEl, activeBtn, indicatorEl) {
    if (!barEl || !activeBtn || !indicatorEl) return;
    const barRect = barEl.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    indicatorEl.style.width = btnRect.width + 'px';
    indicatorEl.style.transform = `translateX(${btnRect.left - barRect.left}px)`;
  }

  function updateEditorTabIndicator() {
    const bar = document.getElementById('editor-tabs-bar');
    const active = bar.querySelector(`[data-open-file="${currentFile}"]`);
    moveHorizontalIndicator(bar, active, document.getElementById('editor-tab-indicator'));
  }

  function updateBottomTabIndicator() {
    const bar = document.getElementById('bottom-tabs-bar');
    const active = bar.querySelector(`[data-bottom-tab="${activeBottomTab}"]`);
    moveHorizontalIndicator(bar, active, document.getElementById('bottom-tab-indicator'));
  }

  function updateRailIndicator() {
    const activeBtn = document.querySelector(`.rail-btn[data-rail-tab="${activeRail}"]`);
    const indicator = document.getElementById('rail-indicator');
    if (!activeBtn || !indicator) return;
    indicator.style.transform = `translateY(${activeBtn.offsetTop + 4}px)`;
  }

  function updateModePill() {
    const track = document.getElementById('mode-switch');
    const thumb = document.getElementById('mode-pill-thumb');
    const activeBtn = track.querySelector(`[data-agent-mode="${currentAgentMode}"]`);
    if (!activeBtn || !thumb) return;
    thumb.style.width = activeBtn.offsetWidth + 'px';
    thumb.style.transform = `translateX(${activeBtn.offsetLeft - 2}px)`;

    track.querySelectorAll('[data-agent-mode]').forEach((btn) => {
      const active = btn === activeBtn;
      btn.classList.toggle('text-on-primary', active);
      btn.classList.toggle('text-slate-ink', !active);
    });
  }

  // Render Code Buffer
  function renderCode(filename, flashLineNum = null) {
    currentFile = filename;
    const container = document.getElementById('code-buffer');
    const lines = FILES[filename] || FILES['main.rs'];

    container.innerHTML = lines.map((line, idx) => `
      <div data-line-num="${line.n}" class="code-line flex items-center gap-4 rounded px-1 ${line.bp ? 'bg-surface-paper' : 'hover:bg-surface-paper/60'} ${flashLineNum === line.n ? 'is-flash' : ''}">
        <button type="button" data-bp-idx="${idx}" title="Toggle Breakpoint" class="w-7 shrink-0 flex items-center justify-end gap-1 select-none cursor-pointer">
          ${line.bp ? '<span class="bp-dot w-2 h-2 rounded-full bg-vermilion inline-block"></span>' : ''}
          <span class="font-code text-code-sm ${line.bp ? 'text-on-surface' : 'text-slate-ink'} tabular-nums">${line.n}</span>
        </button>
        <span class="${line.cls} cursor-text">${escapeHtml(line.code)}</span>
      </div>
    `).join('');

    container.querySelectorAll('[data-bp-idx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const i = Number(btn.getAttribute('data-bp-idx'));
        FILES[currentFile][i].bp = !FILES[currentFile][i].bp;
        renderCode(currentFile);
        showToast(FILES[currentFile][i].bp ? `BREAKPOINT SET · L${FILES[currentFile][i].n}` : `BREAKPOINT REMOVED · L${FILES[currentFile][i].n}`);
      });
    });

    container.querySelectorAll('.code-line').forEach((row) => {
      row.addEventListener('click', () => {
        const ln = row.getAttribute('data-line-num');
        const col = Math.floor(Math.random() * 24) + 4;
        document.getElementById('buffer-status').textContent = `RUST-ANALYZER · LN ${ln}, COL ${col}`;
        document.getElementById('status-cursor').textContent = `LN ${ln}, COL ${col}`;
      });
    });

    // Update tab & file tree styles
    document.querySelectorAll('.editor-tab').forEach((tab) => {
      const active = tab.getAttribute('data-open-file') === filename;
      tab.classList.toggle('text-on-surface', active);
      tab.classList.toggle('text-slate-ink', !active);
    });
    document.querySelectorAll('.file-tree-btn').forEach((btn) => {
      const active = btn.getAttribute('data-open-file') === filename;
      btn.classList.toggle('bg-surface', active);
      btn.classList.toggle('text-on-surface', active);
      btn.classList.toggle('border', active);
      btn.classList.toggle('border-hairline-subtle', active);
      btn.classList.toggle('text-slate-ink', !active);
    });

    requestAnimationFrame(updateEditorTabIndicator);
  }

  // Menus
  function closeMenus() {
    document.getElementById('menu-dropdown').classList.remove('is-open');
    document.querySelectorAll('.menu-btn').forEach((b) => b.classList.remove('bg-surface-subtle', 'text-on-surface'));
    openMenuKey = null;
  }

  function openMenu(key, btn) {
    const dd = document.getElementById('menu-dropdown');
    const items = IDE_MENUS[key] || [];
    const rect = btn.getBoundingClientRect();
    dd.style.left = rect.left + 'px';
    dd.style.top = (rect.bottom + 4) + 'px';
    dd.innerHTML = items.map((item) => {
      if (item.divider) return '<div class="my-1 border-t border-hairline-subtle"></div>';
      return `<button type="button" data-menu-action="${item.action || ''}" data-menu-label="${item.label}" class="btn-tactile w-full px-3 py-1.5 text-left flex items-center justify-between gap-4 hover:bg-surface-subtle text-on-surface">
        <span class="font-label text-label-sm">${item.label}</span>
        ${item.shortcut ? `<span class="font-telemetry text-telemetry text-slate-ink">${item.shortcut}</span>` : ''}
      </button>`;
    }).join('');

    dd.classList.add('is-open');
    document.querySelectorAll('.menu-btn').forEach((b) => b.classList.remove('bg-surface-subtle', 'text-on-surface'));
    btn.classList.add('bg-surface-subtle', 'text-on-surface');
    openMenuKey = key;

    dd.querySelectorAll('button').forEach((itemBtn) => {
      itemBtn.addEventListener('click', () => {
        const action = itemBtn.getAttribute('data-menu-action');
        const label = itemBtn.getAttribute('data-menu-label');
        closeMenus();
        handleAction(action, label);
      });
    });
  }

  // Panels & Toggles
  function setPanelOpen(panelId, btnId, forceState = null) {
    const panel = document.getElementById(panelId);
    const btn = document.getElementById(btnId);
    if (!panel) return false;
    const isOpen = forceState !== null ? panel.classList.toggle('is-open', forceState) : panel.classList.toggle('is-open');
    if (btn) {
      btn.setAttribute('aria-pressed', String(isOpen));
      btn.classList.toggle('bg-surface-subtle', isOpen);
      btn.classList.toggle('text-on-surface', isOpen);
      btn.classList.toggle('text-slate-ink', !isOpen);
    }
    setTimeout(() => {
      updateEditorTabIndicator();
      updateBottomTabIndicator();
      updateModePill();
    }, 250);
    return isOpen;
  }

  function openRailSection(section) {
    const leftDock = document.getElementById('left-dock');
    const wasOpen = leftDock.classList.contains('is-open');

    if (wasOpen && activeRail === section) {
      setPanelOpen('left-dock', 'toggle-left-dock', false);
      return;
    }

    activeRail = section;
    if (!wasOpen) setPanelOpen('left-dock', 'toggle-left-dock', true);

    ['explorer', 'git', 'outline', 'diagnostics'].forEach((p) => {
      document.getElementById('rail-panel-' + p).classList.toggle('hidden', p !== section);
    });
    document.getElementById('drawer-title').textContent = '01. ' + section.toUpperCase();

    document.querySelectorAll('.rail-btn').forEach((b) => {
      const active = b.getAttribute('data-rail-tab') === section;
      b.classList.toggle('is-active', active);
      b.classList.toggle('text-on-surface', active);
      b.classList.toggle('text-slate-ink', !active);
    });
    updateRailIndicator();
  }

  function switchBottomTab(target) {
    activeBottomTab = target;
    document.querySelectorAll('.bottom-tab').forEach((t) => {
      const active = t.getAttribute('data-bottom-tab') === target;
      t.classList.toggle('text-on-surface', active);
      t.classList.toggle('text-slate-ink', !active);
    });
    ['terminal', 'debugger', 'problems'].forEach((k) => {
      document.getElementById('bottom-panel-' + k).classList.toggle('hidden', k !== target);
    });
    requestAnimationFrame(updateBottomTabIndicator);
  }

  function toggleTheme() {
    const root = document.documentElement;
    const isDark = root.getAttribute('data-theme') === 'dark';
    const next = isDark ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    document.getElementById('theme-icon').textContent = next === 'dark' ? 'light_mode' : 'dark_mode';
    showToast(next === 'dark' ? 'THEME · TINTA NOCTURNA' : 'THEME · ARCHIVAL PAPER');
  }

  // Command Palette
  function openPalette() {
    const modal = document.getElementById('command-palette-modal');
    const input = document.getElementById('palette-input');
    modal.classList.add('is-open');
    input.value = '';
    renderPalette('');
    setTimeout(() => input.focus(), 40);
  }

  function closePalette() {
    document.getElementById('command-palette-modal').classList.remove('is-open');
  }

  function renderPalette(q) {
    const list = document.getElementById('palette-results');
    const filtered = PALETTE_COMMANDS.filter((c) => c.label.toLowerCase().includes(q.toLowerCase()));
    list.innerHTML = filtered.map((c) => `
      <button type="button" data-pal-action="${c.action}" data-pal-label="${c.label}" class="w-full px-4 py-2 text-left hover:bg-surface-subtle flex items-center justify-between transition-colors">
        <span class="flex items-center gap-2.5">
          <span class="font-telemetry text-telemetry text-slate-ink w-12">${c.group}</span>
          <span class="font-body text-body-sm text-on-surface">${c.label}</span>
        </span>
        <span class="font-telemetry text-telemetry text-slate-ink">${c.shortcut}</span>
      </button>
    `).join('');

    list.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        closePalette();
        handleAction(b.getAttribute('data-pal-action'), b.getAttribute('data-pal-label'));
      });
    });
  }

  function handleAction(action, label) {
    if (action === 'toggle-left') setPanelOpen('left-dock', 'toggle-left-dock');
    else if (action === 'toggle-right') setPanelOpen('right-dock', 'toggle-right-dock');
    else if (action === 'toggle-bottom') setPanelOpen('bottom-dock', 'toggle-bottom-dock');
    else if (action === 'toggle-split') setPanelOpen('split-pane', 'toggle-split-btn');
    else if (action === 'toggle-theme') toggleTheme();
    else if (action === 'panel-explorer') openRailSection('explorer');
    else if (action === 'panel-git') openRailSection('git');
    else if (action === 'panel-outline') openRailSection('outline');
    else if (action === 'panel-diagnostics') openRailSection('diagnostics');
    else if (action === 'panel-terminal' || action === 'panel-debugger') {
      setPanelOpen('bottom-dock', 'toggle-bottom-dock', true);
      switchBottomTab(action === 'panel-terminal' ? 'terminal' : 'debugger');
    } else if (action === 'palette') openPalette();
    else if (action === 'open-models') document.getElementById('model-dropdown').classList.add('is-open');
    else if (action === 'toggle-mode') {
      currentAgentMode = currentAgentMode === 'agent' ? 'ask' : 'agent';
      updateModePill();
      showToast(`MODE · ${currentAgentMode.toUpperCase()}`);
    } else if (action === 'file-main') renderCode('main.rs');
    else if (action === 'file-lm') renderCode('lm_client.rs');
    else if (action === 'file-planner') renderCode('planner.rs');
    else if (action === 'file-diff') renderCode('diff_engine.rs');
    else if (action === 'toggle-bp') {
      const target = FILES[currentFile][3] || FILES[currentFile][0];
      target.bp = !target.bp;
      renderCode(currentFile);
      showToast('BREAKPOINT TOGGLED');
    } else {
      showToast((label || 'ACTION').toUpperCase());
    }
  }

  // Diff Apply / Reject (Live Visual Mockup Feedback)
  function applyDiffVisual(apply) {
    diffApplied = apply;
    const lineIdx = FILES['main.rs'].findIndex((l) => l.n === 22);
    if (lineIdx !== -1) {
      FILES['main.rs'][lineIdx] = apply
        ? { n: 22, cls: 'text-on-surface', code: '  if stream.is_empty() { return client.retry_once(&session).await; }' }
        : { n: 22, cls: 'text-vermilion', code: '  if stream.is_empty() { return Err(EmptyLocalStream); }' };
    }
    if (currentFile === 'main.rs') renderCode('main.rs', 22);
  }

  function resetDiffButtons() {
    if (diffApplied) applyDiffVisual(false);
    document.getElementById('diff-actions').innerHTML = `
      <button id="btn-reject-diff" type="button" class="btn-tactile px-3.5 py-1 rounded-full border border-hairline text-slate-ink hover:border-primary hover:text-on-surface font-label text-label-sm">Reject</button>
      <button id="btn-apply-diff" type="button" class="btn-tactile px-3.5 py-1 rounded-full bg-primary text-on-primary hover:opacity-90 font-label text-label-sm">Apply</button>
    `;
    bindDiffButtons();
  }

  function bindDiffButtons() {
    document.getElementById('btn-apply-diff').addEventListener('click', () => {
      applyDiffVisual(true);
      document.getElementById('diff-actions').innerHTML = `
        <span class="agent-card-enter font-telemetry text-telemetry text-on-surface">APPLIED TO SRC/MAIN.RS</span>
        <button type="button" id="btn-undo-diff" class="btn-tactile font-telemetry text-telemetry text-slate-ink hover:text-on-surface underline ml-2">UNDO</button>
      `;
      document.getElementById('btn-undo-diff').addEventListener('click', () => {
        resetDiffButtons();
        showToast('DIFF REVERTED');
      });
      showToast('DIFF APPLIED TO MAIN.RS');
    });

    document.getElementById('btn-reject-diff').addEventListener('click', () => {
      document.getElementById('diff-actions').innerHTML = `
        <span class="agent-card-enter font-telemetry text-telemetry text-slate-ink">DISCARDED</span>
        <button type="button" id="btn-undo-diff" class="btn-tactile font-telemetry text-telemetry text-on-surface underline ml-2">RESTORE</button>
      `;
      document.getElementById('btn-undo-diff').addEventListener('click', () => {
        resetDiffButtons();
        showToast('DIFF RESTORED');
      });
      showToast('DIFF DISCARDED');
    });
  }

  // Simulated Agent Execution with Calm Breathing Pulse
  function executePrompt() {
    const input = document.getElementById('agent-prompt-input');
    const val = input.value.trim();
    if (!val) return;

    const dot = document.getElementById('agent-status-dot');
    const statusText = document.getElementById('status-agent-state');
    const model = document.getElementById('active-model-name').textContent;
    const thread = document.getElementById('agent-thread');

    input.value = '';
    dot.classList.add('vermilion-thinking');
    statusText.textContent = 'REASONING · LOCALHOST:1234';

    const card = document.createElement('article');
    card.className = 'agent-card-enter p-3.5 bg-surface border border-hairline rounded-lg space-y-2 shrink-0';
    card.innerHTML = `
      <div class="flex items-center justify-between">
        <span class="font-telemetry text-telemetry text-slate-ink uppercase">${currentAgentMode} · USER</span>
        <span class="font-telemetry text-telemetry text-slate-muted">${model}</span>
      </div>
      <p class="font-body text-body-sm text-on-surface">${escapeHtml(val)}</p>
      <div class="reply-slot pt-2 border-t border-hairline-subtle font-body text-body-sm text-slate-ink">
        <span class="font-telemetry text-telemetry text-vermilion mr-1.5">●</span>
        Planning local step graph for <span class="font-code text-on-surface">${currentFile}</span>…
      </div>
    `;
    thread.appendChild(card);
    card.scrollIntoView({ behavior: 'smooth', block: 'end' });

    setTimeout(() => {
      dot.classList.remove('vermilion-thinking');
      statusText.textContent = 'IDLE · 50/50 WORKSPACE';
      const slot = card.querySelector('.reply-slot');
      if (slot) {
        slot.innerHTML = `<span class="font-telemetry text-telemetry text-on-surface mr-1.5">✓</span>Mockup ready: inspected <span class="font-code text-on-surface">${currentFile}</span> with 0 cloud calls.`;
      }
    }, 750);
  }

  // Wire Events
  document.querySelectorAll('[data-menu-trigger]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = btn.getAttribute('data-menu-trigger');
      if (openMenuKey === key) closeMenus();
      else openMenu(key, btn);
    });
    btn.addEventListener('mouseenter', () => {
      if (openMenuKey && openMenuKey !== btn.getAttribute('data-menu-trigger')) {
        openMenu(btn.getAttribute('data-menu-trigger'), btn);
      }
    });
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#menu-dropdown') && !e.target.closest('[data-menu-trigger]')) closeMenus();
    if (!e.target.closest('#model-dropdown') && !e.target.closest('#model-selector-btn')) {
      document.getElementById('model-dropdown').classList.remove('is-open');
    }
    if (!e.target.closest('#file-mention-popover') && !e.target.closest('#btn-attach-file')) {
      document.getElementById('file-mention-popover').classList.remove('is-open');
    }
  });

  // Top Bar & Rail Controls
  document.getElementById('toggle-theme-btn').addEventListener('click', toggleTheme);
  document.getElementById('toggle-left-dock').addEventListener('click', () => setPanelOpen('left-dock', 'toggle-left-dock'));
  document.getElementById('toggle-split-btn').addEventListener('click', () => setPanelOpen('split-pane', 'toggle-split-btn'));
  document.getElementById('toggle-bottom-dock').addEventListener('click', () => setPanelOpen('bottom-dock', 'toggle-bottom-dock'));
  document.getElementById('toggle-right-dock').addEventListener('click', () => setPanelOpen('right-dock', 'toggle-right-dock'));
  document.getElementById('close-drawer-btn').addEventListener('click', () => setPanelOpen('left-dock', 'toggle-left-dock', false));
  document.getElementById('rail-terminal-btn').addEventListener('click', () => setPanelOpen('bottom-dock', 'toggle-bottom-dock'));

  document.querySelectorAll('[data-rail-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openRailSection(btn.getAttribute('data-rail-tab')));
  });
  document.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => renderCode(btn.getAttribute('data-open-file')));
  });
  document.querySelectorAll('.bottom-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchBottomTab(btn.getAttribute('data-bottom-tab')));
  });
  document.querySelectorAll('[data-toast]').forEach((btn) => {
    btn.addEventListener('click', () => showToast(btn.getAttribute('data-toast')));
  });

  // Command Palette
  document.getElementById('open-palette-btn').addEventListener('click', openPalette);
  document.getElementById('palette-input').addEventListener('input', (e) => renderPalette(e.target.value));
  document.getElementById('command-palette-modal').addEventListener('click', (e) => {
    if (e.target.id === 'command-palette-modal') closePalette();
  });

  // Plan Graph Smooth Accordion
  document.getElementById('plan-graph-card').addEventListener('click', function () {
    const acc = document.getElementById('plan-graph-accordion');
    const chev = document.getElementById('plan-chevron');
    const open = acc.classList.toggle('is-open');
    chev.classList.toggle('is-rotated', open);
    this.setAttribute('aria-expanded', String(open));
  });

  // Model Selector Popover
  document.getElementById('model-selector-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('model-dropdown').classList.toggle('is-open');
  });
  document.querySelectorAll('[data-select-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const model = btn.getAttribute('data-select-model');
      document.getElementById('active-model-name').textContent = model;
      document.getElementById('tok-telemetry').textContent = btn.getAttribute('data-tok');
      document.getElementById('model-dropdown').classList.remove('is-open');
      showToast('LM STUDIO · ' + model.toUpperCase());
    });
  });

  // Mode Switch & @file Mention
  document.querySelectorAll('[data-agent-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentAgentMode = btn.getAttribute('data-agent-mode');
      updateModePill();
    });
  });

  document.getElementById('btn-attach-file').addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('file-mention-popover').classList.toggle('is-open');
  });
  document.querySelectorAll('[data-mention]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById('agent-prompt-input');
      input.value = (input.value ? input.value + ' ' : '') + btn.getAttribute('data-mention') + ' ';
      document.getElementById('file-mention-popover').classList.remove('is-open');
      input.focus();
    });
  });

  document.getElementById('btn-execute-prompt').addEventListener('click', executePrompt);
  document.getElementById('agent-prompt-input').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      executePrompt();
    }
  });

  // Global Shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      openPalette();
    } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      setPanelOpen('right-dock', 'toggle-right-dock');
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      setPanelOpen('left-dock', 'toggle-left-dock');
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      setPanelOpen('bottom-dock', 'toggle-bottom-dock');
    } else if (e.key === 'Escape') {
      closeMenus();
      closePalette();
      document.getElementById('model-dropdown').classList.remove('is-open');
      document.getElementById('file-mention-popover').classList.remove('is-open');
    }
  });

  window.addEventListener('resize', () => {
    updateEditorTabIndicator();
    updateBottomTabIndicator();
    updateRailIndicator();
    updateModePill();
  });

  // Init
  bindDiffButtons();
  renderCode('main.rs');
  requestAnimationFrame(() => {
    updateRailIndicator();
    updateModePill();
    updateBottomTabIndicator();
  });
})();
