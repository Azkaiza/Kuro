// Modal de configuración de Kuro (2 columnas): Models & Engine, Skills, Rules, Permissions e Interface.

import { invoke } from '@tauri-apps/api/core';
import { ASCII_DEFAULTS, applyAppearance, clearCustomAscii, clearWallpaperFile, loadCustomAscii, saveCustomAscii, saveWallpaperFile } from './backdrop.js';
import { setMusicOrbEnabled } from './music-orb.js';
import * as docs from './documents.js';
import { mergeExternalTools } from './linters-helpers.js';
import { installRow } from './linters.js';
import { detectTemplate, FIM_PROVIDERS, supportsFim, TEMPLATES } from './fim-helpers.js';
import { inlineConfig, saveInline } from './inline-ai.js';
import { mcpOutputLimit } from './mcp-helpers.js';
import { renderMcpTab } from './mcp-view.js';
import * as ui from './ui.js';

const { $, el, showError } = ui;

export const DEFAULT_AGENT_CONFIG = {
  lmstudioUrl: 'http://localhost:1234/v1',
  customUrl: '',
  defaultModel: '',
  enabled_models: {},
  temperature: 0.7,
  contextWindow: 32768,
  reasoningEffort: 'medium',
  defaultSkills: [],
  defaultPermissions: 'review',
  allowRunCommand: true,
  reviewPlan: false,
  commandAllowlist: ['cargo check', 'cargo test', 'npm run build', 'git status', 'git diff'],
  showTelemetry: true,
  autoAttachActiveFile: true,
  autoSave: 'off',
  autoSaveDelay: 1.5,
  showMusicOrb: true,
  mcpMaxOutputChars: 4000,
  contrast: 'default',
  uiFont: 'Inter',
  uiFontSize: 13,
  customBg: '',
  customFg: '',
  customAccent: '',
  bgType: 'none',
  bgOpacity: 0.2,
  bgBlur: 0,
  glassBlur: 12,
  asciiType: 'matrix',
  asciiLayout: 'center',
  asciiChars: '',
  asciiColor: '',
  asciiSpeed: 1,
  asciiSize: 14,
};

let activeTab = 'models';
let savedTimer = null;
let hooks = {
  getConfig: () => ({ ...DEFAULT_AGENT_CONFIG }),
  onConfigChange: () => {},
  onSkillsChanged: () => {},
  onRulesChanged: () => {},
  onModelSelected: () => {},
  onThemeChange: () => {},
};

function projectSettingsPath() {
  return docs.workspace.roots[0] ? `${docs.workspace.roots[0].path}\\.kuro\\settings.json` : null;
}

function parseJsonSafe(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function loadAgentConfig() {
  const userJson = parseJsonSafe(await invoke('read_config', { name: 'settings.json' }).catch(() => null));
  let projectJson = {};
  const projPath = projectSettingsPath();
  if (projPath) {
    const raw = await invoke('read_file', { path: projPath }).then((r) => r.text).catch(() => null);
    projectJson = parseJsonSafe(raw);
  }
  // Un repositorio ajeno no puede relajar los permisos del agente.
  for (const key of ['defaultPermissions', 'allowRunCommand', 'commandAllowlist', 'reviewPlan', 'mcpMaxOutputChars']) delete projectJson[key];
  const merged = { ...userJson, ...projectJson };
  return {
    ...DEFAULT_AGENT_CONFIG,
    lmstudioUrl: typeof merged.lmstudioUrl === 'string' && merged.lmstudioUrl.trim() ? merged.lmstudioUrl.trim() : DEFAULT_AGENT_CONFIG.lmstudioUrl,
    customUrl: typeof merged.customUrl === 'string' ? merged.customUrl.trim() : '',
    defaultModel: typeof merged.defaultModel === 'string' ? merged.defaultModel : '',
    enabled_models: merged.enabled_models && typeof merged.enabled_models === 'object' && !Array.isArray(merged.enabled_models) ? merged.enabled_models : {},
    temperature: typeof merged.temperature === 'number' ? Math.min(1.5, Math.max(0, merged.temperature)) : DEFAULT_AGENT_CONFIG.temperature,
    contextWindow: [8192, 16384, 32768, 65536, 131072].includes(merged.contextWindow) ? merged.contextWindow : DEFAULT_AGENT_CONFIG.contextWindow,
    reasoningEffort: ['off', 'low', 'medium', 'high'].includes(merged.reasoningEffort) ? merged.reasoningEffort : DEFAULT_AGENT_CONFIG.reasoningEffort,
    defaultSkills: Array.isArray(merged.defaultSkills) ? merged.defaultSkills.map(String) : [],
    defaultPermissions: ['review', 'auto', 'turbo'].includes(merged.defaultPermissions) ? merged.defaultPermissions : DEFAULT_AGENT_CONFIG.defaultPermissions,
    allowRunCommand: typeof merged.allowRunCommand === 'boolean' ? merged.allowRunCommand : true,
    reviewPlan: merged.reviewPlan === true,
    commandAllowlist: Array.isArray(merged.commandAllowlist) ? merged.commandAllowlist.map(String) : [...DEFAULT_AGENT_CONFIG.commandAllowlist],
    showTelemetry: typeof merged.showTelemetry === 'boolean' ? merged.showTelemetry : true,
    autoAttachActiveFile: typeof merged.autoAttachActiveFile === 'boolean' ? merged.autoAttachActiveFile : true,
    autoSave: ['off', 'afterDelay', 'onFocusChange'].includes(merged.autoSave) ? merged.autoSave : 'off',
    autoSaveDelay: typeof merged.autoSaveDelay === 'number' ? Math.max(0.5, Math.min(30, merged.autoSaveDelay)) : 1.5,
    showMusicOrb: typeof merged.showMusicOrb === 'boolean' ? merged.showMusicOrb : true,
    mcpMaxOutputChars: mcpOutputLimit(merged.mcpMaxOutputChars),
    contrast: merged.contrast === 'strong' ? 'strong' : 'default',
    uiFont: typeof merged.uiFont === 'string' && merged.uiFont.trim() ? merged.uiFont : 'Inter',
    uiFontSize: typeof merged.uiFontSize === 'number' ? Math.min(16, Math.max(12, merged.uiFontSize)) : 13,
    customBg: typeof merged.customBg === 'string' ? merged.customBg : '',
    customFg: typeof merged.customFg === 'string' ? merged.customFg : '',
    customAccent: typeof merged.customAccent === 'string' ? merged.customAccent : '',
    bgType: ['none', 'image', 'ascii'].includes(merged.bgType) ? merged.bgType : 'none',
    bgOpacity: typeof merged.bgOpacity === 'number' ? Math.min(0.75, Math.max(0.04, merged.bgOpacity)) : 0.2,
    bgBlur: typeof merged.bgBlur === 'number' ? Math.min(16, Math.max(0, merged.bgBlur)) : 0,
    glassBlur: typeof merged.glassBlur === 'number' ? Math.min(24, Math.max(0, merged.glassBlur)) : 12,
    asciiType: ['matrix', 'stars', 'waves', 'plasma', 'snow', 'pagoda', 'redwood', 'custom'].includes(merged.asciiType) ? merged.asciiType : 'matrix',
    asciiLayout: ['center', 'tile', 'scroll'].includes(merged.asciiLayout) ? merged.asciiLayout : 'center',
    asciiChars: typeof merged.asciiChars === 'string' ? merged.asciiChars : '',
    asciiColor: typeof merged.asciiColor === 'string' ? merged.asciiColor : '',
    asciiSpeed: typeof merged.asciiSpeed === 'number' ? Math.min(2.5, Math.max(0.2, merged.asciiSpeed)) : 1,
    asciiSize: typeof merged.asciiSize === 'number' ? Math.min(26, Math.max(10, merged.asciiSize)) : 14,
  };
}

function flashSaved() {
  const badge = $('settings-saved-badge');
  if (!badge) return;
  badge.classList.remove('opacity-0');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => badge.classList.add('opacity-0'), 1400);
}

async function persistPatch(patch) {
  const userJson = parseJsonSafe(await invoke('read_config', { name: 'settings.json' }).catch(() => null));
  const nextUser = { ...userJson, ...patch };
  await invoke('write_config', { name: 'settings.json', text: JSON.stringify(nextUser, null, 2) + '\n' });

  const projPath = projectSettingsPath();
  if (projPath) {
    const dir = `${docs.workspace.roots[0].path}\\.kuro`;
    await invoke('create_entry', { path: dir, isDir: true }).catch(() => {});
    const raw = await invoke('read_file', { path: projPath }).then((r) => r.text).catch(() => null);
    const nextProj = { ...parseJsonSafe(raw), ...patch };
    await invoke('write_file', { path: projPath, text: JSON.stringify(nextProj, null, 2) + '\n' }).catch(() => {});
  }
  flashSaved();
}

async function updateField(patch) {
  hooks.onConfigChange(patch);
  await persistPatch(patch);
}

/** Pide confirmación antes de mandar una clave sin cifrar fuera de este equipo. */
async function confirmInsecureUrl(url, hasKey) {
  const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);
  if (!/^http:\/\//i.test(url) || local || !hasKey) return true;
  return ui.confirmAction('Insecure HTTP URL', `Send API key over unencrypted HTTP to ${url}?`, 'Proceed', { safe: true });
}

/* ---------- UI Helpers ---------- */
function sectionHeader(title, subtitle) {
  const wrap = el('div', 'pb-3 border-b border-hairline-subtle');
  wrap.append(el('h3', 'font-title text-title-sm text-on-surface', title));
  if (subtitle) wrap.append(el('p', 'font-body text-body-sm text-slate-ink mt-0.5', subtitle));
  return wrap;
}

function fieldRow(label, hint, control) {
  const row = el('div', 'flex items-center justify-between gap-4 py-2');
  const left = el('div', 'min-w-0');
  left.append(el('p', 'font-label text-label-sm font-medium text-on-surface', label));
  if (hint) left.append(el('p', 'font-body text-[11px] text-slate-ink mt-0.5', hint));
  row.append(left, control);
  return row;
}

function toggleSwitch(checked, onChange) {
  const btn = el('button', `w-9 h-5 rounded-full transition-colors p-0.5 shrink-0 focus:outline-none cursor-pointer ${checked ? 'bg-primary' : 'bg-hairline'}`);
  btn.type = 'button';
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-checked', String(checked));
  const thumb = el('span', `block w-4 h-4 rounded-full bg-surface shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0'}`);
  btn.append(thumb);
  let state = checked;
  btn.addEventListener('click', () => {
    state = !state;
    btn.classList.toggle('bg-primary', state);
    btn.classList.toggle('bg-hairline', !state);
    thumb.classList.toggle('translate-x-4', state);
    thumb.classList.toggle('translate-x-0', !state);
    btn.setAttribute('aria-checked', String(state));
    onChange(state);
  });
  return btn;
}

function pillGroup(options, current, onPick) {
  const group = el('div', 'inline-flex items-center rounded-lg bg-surface-paper border border-hairline p-0.5 gap-0.5 shrink-0');
  const buttons = [];
  for (const opt of options) {
    const btn = el(
      'button',
      `px-2.5 py-1 rounded-md font-label text-label-sm transition-colors focus:outline-none cursor-pointer ${
        opt.value === current ? 'bg-primary text-on-primary' : 'text-slate-ink hover:text-on-surface'
      }`,
      opt.label,
    );
    btn.type = 'button';
    btn.addEventListener('click', () => {
      for (const b of buttons) {
        const active = b.el === btn;
        b.el.className = `px-2.5 py-1 rounded-md font-label text-label-sm transition-colors focus:outline-none cursor-pointer ${
          active ? 'bg-primary text-on-primary' : 'text-slate-ink hover:text-on-surface'
        }`;
      }
      onPick(opt.value);
    });
    buttons.push({ el: btn, value: opt.value });
    group.append(btn);
  }
  return group;
}

/* ---------- Autocompletado en línea (FIM), con modelo propio ---------- */
const FIM_PROVIDER_NAMES = { lmstudio: 'LM Studio', ollama: 'Ollama', openai: 'OpenAI', custom: 'Custom' };

function inlineCompletionSection() {
  const cfg = inlineConfig();
  const wrap = el('div', 'space-y-2 pt-3 border-t border-hairline-subtle');
  const save = (patch) =>
    saveInline(patch)
      .then(flashSaved)
      .catch(showError);
  const field = 'w-56 bg-surface-paper border border-hairline rounded-lg px-3 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary';

  const model = el('select', field);
  async function loadModels() {
    const { provider, model: current } = inlineConfig();
    model.replaceChildren(el('option', '', 'Loading...'));
    const list = await invoke('ai_models', { provider }).catch(() => null);
    const names = list ?? [];
    // El elegido se conserva aunque el servidor esté apagado.
    const all = current && !names.includes(current) ? [current, ...names] : names;
    const option = (value, label) => Object.assign(el('option', '', label), { value, selected: value === current });
    model.replaceChildren(option('', list ? 'None' : 'Server not reachable'), ...all.map((name) => option(name, name)));
    hint();
  }

  const template = el('select', field);
  template.append(...['auto', ...Object.keys(TEMPLATES), 'custom'].map((name) => Object.assign(el('option', '', name), { value: name, selected: name === cfg.template })));
  const detected = el('p', 'font-body text-[11px] text-slate-ink');
  const warning = el('p', 'font-body text-[11px] text-vermilion');
  const custom = el('input', `${field} w-full`);
  custom.type = 'text';
  custom.value = cfg.customTemplate;
  custom.placeholder = '<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>';
  function hint() {
    const now = inlineConfig();
    custom.hidden = template.value !== 'custom';
    warning.textContent =
      now.model && template.value !== 'custom' && !supportsFim(now.model)
        ? 'This model is not from a family known to support FIM; expect poor suggestions. Try Qwen Coder, DeepSeek Coder, StarCoder2, Codestral or Mellum.'
        : '';
    const valid = custom.value.includes('{prefix}') && custom.value.includes('{suffix}');
    detected.textContent =
      now.provider !== 'lmstudio'
        ? 'This provider receives prefix and suffix separately; no markers are needed.'
        : template.value === 'auto'
          ? `Auto-detected markers: ${now.model ? detectTemplate(now.model) : 'pick a model first'}.`
          : template.value === 'custom' && !valid
            ? 'The template needs both {prefix} and {suffix}; auto-detection is used until then.'
            : '';
  }

  model.addEventListener('change', () => save({ model: model.value }).then(hint));
  template.addEventListener('change', () => save({ template: template.value }).then(hint));
  custom.addEventListener('change', () => save({ customTemplate: custom.value }).then(hint));

  const tokens = el('input', 'w-24 bg-surface-paper border border-hairline rounded-lg px-2 py-1 font-telemetry text-telemetry text-on-surface text-right focus:outline-none focus:border-primary');
  tokens.type = 'number';
  Object.assign(tokens, { min: 8, max: 256, step: 8, value: cfg.maxTokens });
  tokens.addEventListener('change', () => {
    tokens.value = Math.min(256, Math.max(8, Math.round(Number(tokens.value)) || 64));
    save({ maxTokens: Number(tokens.value) });
  });

  wrap.append(
    el('h4', 'font-title text-title-sm text-on-surface', 'Inline Completion (FIM)'),
    fieldRow('Suggest while typing', 'Alt+\\ asks for one even when this is off.', toggleSwitch(cfg.enabled, (on) => save({ enabled: on }))),
    fieldRow(
      'Provider',
      'LM Studio and Ollama run on this computer.',
      pillGroup(
        FIM_PROVIDERS.map((value) => ({ value, label: FIM_PROVIDER_NAMES[value] })),
        cfg.provider,
        (provider) => save({ provider, model: '' }).then(loadModels),
      ),
    ),
    fieldRow('Completion model', 'Separate from the agent model. It needs FIM support.', model),
    fieldRow('FIM markers', 'For LM Studio.', template),
    custom,
    detected,
    warning,
    fieldRow('Max tokens', 'Short answers keep it responsive.', tokens),
    fieldRow(
      'Pause while the agent works',
      'So two local models do not compete for GPU memory.',
      toggleSwitch(cfg.pauseWithAgent, (on) => save({ pauseWithAgent: on })),
    ),
    fieldRow(
      'Allow cloud completion',
      'Sends code around the cursor to OpenAI or your custom API. Also needs External & Cloud APIs.',
      toggleSwitch(cfg.allowCloud, (on) => save({ allowCloud: on })),
    ),
  );
  hint();
  loadModels();
  return wrap;
}

/* ---------- 1. Models & Engine ---------- */
async function renderModelsTab(container) {
  const cfg = hooks.getConfig();
  container.append(sectionHeader('Models & Engine', 'Local OpenAI-compatible server connection and inference parameters.'));

  // Server URL + Test Connection
  const urlBlock = el('div', 'space-y-2');
  urlBlock.append(el('label', 'font-label text-label-sm font-medium text-on-surface block', 'Local Server URL'));
  const urlRow = el('div', 'flex items-center gap-2');
  const urlInput = el('input', 'flex-1 bg-surface-paper border border-hairline rounded-lg px-3 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
  urlInput.type = 'text';
  urlInput.value = cfg.lmstudioUrl;
  urlInput.placeholder = 'http://localhost:1234/v1';

  const statusPill = el('span', 'inline-flex items-center gap-1.5 font-telemetry text-telemetry text-slate-ink px-2 py-1 rounded-md bg-surface-paper border border-hairline shrink-0');
  const statusDot = el('span', 'w-2 h-2 rounded-full bg-hairline inline-block');
  const statusText = el('span', '', 'UNTESTED');
  statusPill.append(statusDot, statusText);

  const testBtn = el('button', 'btn-tactile px-3 py-1.5 rounded-lg border border-hairline hover:border-primary font-label text-label-sm text-on-surface shrink-0 focus:outline-none cursor-pointer', 'Test Connection');
  testBtn.type = 'button';

  const modelSelect = el('select', 'w-full bg-surface-paper border border-hairline rounded-lg px-3 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');

  async function refreshModels(showTesting = false) {
    if (showTesting) {
      statusDot.className = 'w-2 h-2 rounded-full bg-vermilion inline-block';
      statusText.textContent = 'TESTING...';
    }
    try {
      const models = await invoke('ai_models', { provider: 'lmstudio' });
      statusDot.className = 'w-2 h-2 rounded-full bg-emerald-500 inline-block';
      statusText.textContent = `CONNECTED (${models.length})`;
      const current = hooks.getConfig().defaultModel;
      modelSelect.replaceChildren(
        el('option', '', 'Auto (first loaded model)'),
        ...models.map((m) => {
          const opt = el('option', '', m);
          opt.value = m;
          if (m === current) opt.selected = true;
          return opt;
        }),
      );
      modelSelect.firstElementChild.value = '';
    } catch {
      statusDot.className = 'w-2 h-2 rounded-full bg-vermilion inline-block';
      statusText.textContent = 'DISCONNECTED';
      modelSelect.replaceChildren(el('option', '', 'Server not reachable'));
      modelSelect.firstElementChild.value = '';
    }
  }

  urlInput.addEventListener('change', async () => {
    await updateField({ lmstudioUrl: urlInput.value.trim() || DEFAULT_AGENT_CONFIG.lmstudioUrl });
    await refreshModels(true);
  });
  testBtn.addEventListener('click', async () => {
    await updateField({ lmstudioUrl: urlInput.value.trim() || DEFAULT_AGENT_CONFIG.lmstudioUrl });
    await refreshModels(true);
  });
  urlRow.append(urlInput, testBtn);
  urlBlock.append(urlRow, statusPill);
  container.append(urlBlock);

  // Default Model
  const modelBlock = el('div', 'space-y-1.5');
  modelBlock.append(el('label', 'font-label text-label-sm font-medium text-on-surface block', 'Default Model'), modelSelect);
  modelSelect.addEventListener('change', async () => {
    const val = modelSelect.value;
    await updateField({ defaultModel: val });
    if (val) hooks.onModelSelected('lmstudio', val);
  });
  container.append(modelBlock);

  // Temperature slider
  const tempWrap = el('div', 'flex items-center gap-3 shrink-0');
  const tempSlider = el('input', 'w-36 accent-primary cursor-pointer');
  tempSlider.type = 'range';
  tempSlider.min = '0';
  tempSlider.max = '1.5';
  tempSlider.step = '0.05';
  tempSlider.value = String(cfg.temperature);
  const tempVal = el('span', 'font-code text-code-sm text-on-surface w-9 text-right tabular-nums', cfg.temperature.toFixed(2));
  tempSlider.addEventListener('input', () => {
    tempVal.textContent = Number(tempSlider.value).toFixed(2);
  });
  tempSlider.addEventListener('change', () => updateField({ temperature: Number(tempSlider.value) }));
  tempWrap.append(tempSlider, tempVal);
  container.append(fieldRow('Temperature', '0.0 deterministic — 1.5 creative.', tempWrap));

  // Context Window
  container.append(
    fieldRow(
      'Context Window',
      'Token budget displayed in the context ring.',
      pillGroup(
        [
          { label: '8K', value: 8192 },
          { label: '16K', value: 16384 },
          { label: '32K', value: 32768 },
          { label: '64K', value: 65536 },
          { label: '128K', value: 131072 },
        ],
        cfg.contextWindow,
        (value) => updateField({ contextWindow: value }),
      ),
    ),
  );

  // Reasoning Effort
  container.append(
    fieldRow(
      'Reasoning Effort',
      'Sent as reasoning_effort when supported by the model.',
      pillGroup(
        [
          { label: 'Off', value: 'off' },
          { label: 'Low', value: 'low' },
          { label: 'Medium', value: 'medium' },
          { label: 'High', value: 'high' },
        ],
        cfg.reasoningEffort,
        (value) => updateField({ reasoningEffort: value }),
      ),
    ),
  );

  container.append(inlineCompletionSection());

  // External & Cloud APIs (Google AI Studio, OpenAI, Anthropic, Custom / Antigravity)
  const aiSettings = await invoke('ai_settings').catch(() => ({ cloud: false, google_key: false, openai_key: false, anthropic_key: false, custom_key: false }));
  const cloudWrap = el('div', 'space-y-3 pt-3 border-t border-hairline-subtle');
  cloudWrap.append(
    fieldRow(
      'External & Cloud APIs',
      'Connect Google AI Studio, OpenAI, Anthropic or any OpenAI-compatible endpoint.',
      toggleSwitch(aiSettings.cloud, async (on) => {
        await invoke('ai_set_cloud', { enabled: on });
        flashSaved();
      }),
    ),
  );

  const makeApiCard = (provider, title, placeholder, { withUrl = false } = {}) => {
    const card = el('div', 'p-3 bg-surface-paper border border-hairline rounded-lg space-y-2');
    const head = el('div', 'flex items-center justify-between gap-2');
    const badge = el(
      'span',
      `font-telemetry text-telemetry ${aiSettings[`${provider}_key`] ? 'text-emerald-600' : 'text-slate-ink'}`,
      aiSettings[`${provider}_key`] ? 'KEY SAVED' : 'NOT SET',
    );
    head.append(el('span', 'font-label text-label-sm font-medium text-on-surface', title), badge);
    card.append(head);

    let urlIn = null;
    if (withUrl) {
      urlIn = el('input', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
      urlIn.type = 'text';
      urlIn.placeholder = 'Base URL (e.g. https://api.example.com/v1)';
      urlIn.value = hooks.getConfig().customUrl || '';
      card.append(urlIn);
    }

    const row = el('div', 'flex items-center gap-2');
    const keyIn = el('input', 'flex-1 bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
    keyIn.type = 'password';
    keyIn.placeholder = aiSettings[`${provider}_key`] ? '•••••••••••• (leave empty to keep or clear)' : placeholder;

    const btn = el('button', 'btn-tactile px-3 py-1.5 rounded-md border border-hairline hover:border-primary font-label text-label-sm text-on-surface shrink-0 focus:outline-none cursor-pointer', 'Save & Test');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      const wasCloudEnabled = Boolean(aiSettings.cloud);
      try {
        if (urlIn) {
          const rawUrl = urlIn.value.trim();
          const hasKey = Boolean(keyIn.value.trim() || aiSettings[`${provider}_key`]);
          if (!(await confirmInsecureUrl(rawUrl, hasKey))) return;
          await updateField({ customUrl: rawUrl });
        }
        badge.className = 'font-telemetry text-telemetry text-vermilion';
        badge.textContent = 'TESTING...';
        if (!wasCloudEnabled) await invoke('ai_set_cloud', { enabled: true });
        if (keyIn.value.trim()) {
          await invoke('ai_set_key', { provider, key: keyIn.value.trim() });
          keyIn.value = '';
          keyIn.placeholder = '•••••••••••• (saved)';
        }
        const models = await invoke('ai_models', { provider });
        badge.className = 'font-telemetry text-telemetry text-emerald-600';
        badge.textContent = `CONNECTED (${models.length})`;
        flashSaved();
      } catch (err) {
        const msg = String(err);
        badge.className = 'font-telemetry text-telemetry text-vermilion break-words max-w-[240px] text-right';
        badge.title = msg;
        badge.textContent = msg;
      } finally {
        if (!wasCloudEnabled) await invoke('ai_set_cloud', { enabled: false }).catch(() => {});
      }
    });
    row.append(keyIn, btn);
    card.append(row);
    return card;
  };

  cloudWrap.append(
    makeApiCard('google', 'Google AI Studio (Gemini)', 'Paste AIza... API key'),
    makeApiCard('custom', 'External / Custom API (Antigravity / OpenAI-compatible)', 'Optional Bearer API key', { withUrl: true }),
    makeApiCard('openai', 'OpenAI', 'Paste sk-... API key'),
    makeApiCard('anthropic', 'Anthropic', 'Paste sk-ant-... API key'),
  );
  container.append(cloudWrap);

  // Gestionar modelos (Cabecera, buscador, acordeón por proveedor y switches individuales)
  const manageWrap = el('div', 'space-y-3 pt-4 border-t border-hairline-subtle');
  const manageHead = el('div', 'flex items-start justify-between gap-3');
  const manageTitle = el('div');
  manageTitle.append(
    el('h4', 'font-title text-title-sm text-on-surface', 'Gestionar modelos'),
    el('p', 'font-body text-body-sm text-slate-ink mt-0.5', 'Personalizar qué modelos aparecen en el selector de modelos.'),
  );
  const addProvBtn = el('button', 'btn-tactile px-3 py-1.5 rounded-full bg-primary text-on-primary hover:opacity-90 font-label text-label-sm shrink-0 focus:outline-none cursor-pointer', '+ Conectar proveedor');
  addProvBtn.type = 'button';
  manageHead.append(manageTitle, addProvBtn);

  const connectHost = el('div');
  const searchIn = el('input', 'w-full bg-surface-paper border border-hairline rounded-lg px-3 py-1.5 font-body text-body-sm text-on-surface placeholder:text-slate-ink focus:outline-none focus:border-primary');
  searchIn.type = 'search';
  searchIn.placeholder = 'Buscar proveedor o modelo...';

  const providersHost = el('div', 'space-y-2');
  manageWrap.append(manageHead, connectHost, searchIn, providersHost);
  container.append(manageWrap);

  const PROVIDER_META = [
    { id: 'lmstudio', name: 'LM Studio', icon: 'memory', needsKey: false, needsUrl: true, urlKey: 'lmstudioUrl', defaultUrl: 'http://localhost:1234/v1' },
    { id: 'ollama', name: 'Ollama', icon: 'terminal', needsKey: false, needsUrl: false },
    { id: 'google', name: 'Google AI Studio', icon: 'cloud', needsKey: true, needsUrl: false },
    { id: 'openai', name: 'OpenAI', icon: 'cloud', needsKey: true, needsUrl: false },
    { id: 'anthropic', name: 'Anthropic', icon: 'cloud', needsKey: true, needsUrl: false },
    { id: 'custom', name: 'OpenRouter / Custom API', icon: 'hub', needsKey: true, needsUrl: true, urlKey: 'customUrl', defaultUrl: 'https://openrouter.ai/api/v1' },
  ];

  const expandedProviders = new Set(['lmstudio']);
  const cachedModels = new Map();

  function showConnectForm(presetId = 'custom') {
    const meta = PROVIDER_META.find((p) => p.id === presetId) ?? PROVIDER_META[5];
    const form = el('div', 'p-3.5 bg-surface-paper border border-hairline rounded-lg space-y-2.5');
    form.append(el('p', 'font-label text-label-sm font-semibold text-on-surface', 'Conectar proveedor'));

    const sel = el('select', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
    for (const p of PROVIDER_META) {
      const opt = el('option', '', p.name);
      opt.value = p.id;
      if (p.id === meta.id) opt.selected = true;
      sel.append(opt);
    }

    const urlField = el('input', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
    urlField.type = 'text';
    const keyField = el('input', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
    keyField.type = 'password';

    const syncFields = async () => {
      const m = PROVIDER_META.find((p) => p.id === sel.value);
      // Si va a encender la nube, el botón lo dice.
      const cloud = (await invoke('ai_settings').catch(() => ({}))).cloud;
      save.textContent = m.needsKey && !cloud ? 'Conectar y activar nube' : 'Conectar';
      urlField.classList.toggle('hidden', !m.needsUrl);
      if (m.needsUrl) {
        urlField.placeholder = m.defaultUrl;
        urlField.value = hooks.getConfig()[m.urlKey] || m.defaultUrl;
      }
      keyField.classList.toggle('hidden', !m.needsKey);
      keyField.placeholder = m.id === 'custom' ? 'API Key (opcional)' : 'API Key';
      keyField.value = '';
    };
    sel.addEventListener('change', syncFields);

    const actions = el('div', 'flex items-center justify-end gap-2');
    const cancel = el('button', 'px-3 py-1 rounded-full border border-hairline font-label text-label-sm text-slate-ink hover:text-on-surface cursor-pointer', 'Cancelar');
    cancel.type = 'button';
    cancel.addEventListener('click', () => connectHost.replaceChildren());
    const save = el('button', 'px-3.5 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm hover:opacity-90 cursor-pointer', 'Conectar');
    save.type = 'button';
    save.addEventListener('click', async () => {
      const m = PROVIDER_META.find((p) => p.id === sel.value);
      try {
        const url = urlField.value.trim() || m.defaultUrl;
        if (m.needsUrl && !(await confirmInsecureUrl(url, m.needsKey && (Boolean(keyField.value.trim()) || (await invoke('ai_settings'))[`${m.id}_key`])))) return;
        const prevCloud = (await invoke('ai_settings')).cloud_enabled;
        if (m.needsUrl) await updateField({ [m.urlKey]: url });
        if (m.needsKey && keyField.value.trim()) await invoke('ai_set_key', { provider: m.id, key: keyField.value.trim() });
        expandedProviders.add(m.id);
        cachedModels.delete(m.id);
        connectHost.replaceChildren();
        if (m.needsKey && !prevCloud) await invoke('ai_set_cloud', { enabled: true });
        try {
          await renderProviders();
        } finally {
          if (m.needsKey && !prevCloud) await invoke('ai_set_cloud', { enabled: false }).catch(() => {});
        }
      } catch (err) {
        showError(err);
      }
    });
    actions.append(cancel, save);
    syncFields();
    form.append(sel, urlField, keyField, actions);
    connectHost.replaceChildren(form);
  }

  addProvBtn.addEventListener('click', () => {
    if (connectHost.childElementCount) connectHost.replaceChildren();
    else showConnectForm('custom');
  });

  async function fetchProviderModels(id) {
    try {
      const list = await invoke('ai_models', { provider: id });
      cachedModels.set(id, { ok: true, models: list });
    } catch (err) {
      cachedModels.set(id, { ok: false, models: [], error: String(err) });
    }
  }

  async function renderProviders() {
    const q = searchIn.value.trim().toLowerCase();
    const ai = await invoke('ai_settings').catch(() => ({ cloud: false }));
    const cfgNow = hooks.getConfig();
    const activeProviders = PROVIDER_META.filter((p) => {
      if (p.id === 'lmstudio') return true;
      if (p.id === 'ollama') return cachedModels.get('ollama')?.ok;
      if (p.id === 'custom') return Boolean(cfgNow.customUrl) || Boolean(ai.custom_key);
      return Boolean(ai[`${p.id}_key`]);
    });

    await Promise.all(activeProviders.filter((p) => !cachedModels.has(p.id)).map((p) => fetchProviderModels(p.id)));

    const cards = [];
    for (const p of activeProviders) {
      const state = cachedModels.get(p.id) ?? { ok: false, models: [] };
      const provMatch = !q || p.name.toLowerCase().includes(q);
      const filteredModels = q && !provMatch ? state.models.filter((m) => m.toLowerCase().includes(q)) : state.models;
      if (q && !provMatch && !filteredModels.length) continue;

      const isOpen = expandedProviders.has(p.id) || (Boolean(q) && filteredModels.length > 0);
      const card = el('div', 'bg-surface-paper border border-hairline rounded-lg overflow-hidden');

      const header = el('div', 'px-3 py-2.5 flex items-center justify-between gap-2 select-none');
      const toggleBtn = el('button', 'flex items-center gap-2 min-w-0 flex-1 text-left focus:outline-none cursor-pointer');
      toggleBtn.type = 'button';
      toggleBtn.append(
        el('span', 'material-symbols-outlined text-[16px] text-slate-ink shrink-0', p.icon),
        el('span', 'font-label text-label-sm font-medium text-on-surface truncate', p.name),
        el('span', 'font-telemetry text-telemetry text-slate-muted shrink-0', state.ok ? `${state.models.length}` : 'OFF'),
      );

      const rightControls = el('div', 'flex items-center gap-1 shrink-0 relative');
      const menuBtn = el('button', 'icon-btn w-6 h-6 rounded flex items-center justify-center text-slate-ink hover:text-on-surface hover:bg-surface-subtle focus:outline-none cursor-pointer');
      menuBtn.type = 'button';
      menuBtn.append(el('span', 'material-symbols-outlined text-[15px]', 'more_vert'));

      const menu = el('div', 'hidden absolute right-0 top-full mt-1 w-44 bg-surface border border-hairline rounded-lg shadow-lg py-1 z-20');
      const addMenuAction = (label, run) => {
        const b = el('button', 'w-full text-left px-3 py-1.5 hover:bg-surface-subtle font-body text-[12px] text-on-surface cursor-pointer', label);
        b.type = 'button';
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          menu.classList.add('hidden');
          run();
        });
        menu.append(b);
      };
      addMenuAction('Actualizar modelos', async () => {
        cachedModels.delete(p.id);
        await renderProviders();
      });
      addMenuAction('Configurar URL / API Key', () => showConnectForm(p.id));
      if (p.id !== 'lmstudio') {
        addMenuAction('Desconectar', async () => {
          if (p.needsKey) await invoke('ai_set_key', { provider: p.id, key: '' }).catch(() => {});
          if (p.id === 'custom') await updateField({ customUrl: '' });
          cachedModels.delete(p.id);
          await renderProviders();
        });
      }
      menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.classList.toggle('hidden');
      });

      const chevron = el('span', 'material-symbols-outlined text-[16px] text-slate-ink cursor-pointer', isOpen ? 'expand_more' : 'chevron_right');
      toggleBtn.addEventListener('click', () => {
        if (expandedProviders.has(p.id)) expandedProviders.delete(p.id);
        else expandedProviders.add(p.id);
        renderProviders();
      });
      chevron.addEventListener('click', () => toggleBtn.click());

      rightControls.append(menuBtn, chevron, menu);
      header.append(toggleBtn, rightControls);
      card.append(header);

      if (isOpen) {
        const body = el('div', 'border-t border-hairline-subtle divide-y divide-hairline-subtle bg-surface');
        if (!state.ok) {
          body.append(el('p', 'px-3 py-2 font-body text-[12px] text-slate-ink', 'Servidor no conectado o sin modelos disponibles.'));
        } else if (!filteredModels.length) {
          body.append(el('p', 'px-3 py-2 font-body text-[12px] text-slate-ink', 'Sin coincidencias.'));
        } else {
          const enabledMap = hooks.getConfig().enabled_models ?? {};
          const allowedList = Array.isArray(enabledMap[p.id]) ? enabledMap[p.id] : null;
          for (const modelId of filteredModels) {
            const isOn = allowedList === null || allowedList.includes(modelId);
            const row = el('div', 'px-3 py-2 flex items-center justify-between gap-3');
            row.append(el('span', 'font-code text-code-sm text-on-surface truncate', modelId));
            const sw = toggleSwitch(isOn, async (checked) => {
              const currentMap = { ...(hooks.getConfig().enabled_models ?? {}) };
              const baseList = Array.isArray(currentMap[p.id]) ? [...currentMap[p.id]] : [...state.models];
              const nextSet = new Set(baseList);
              if (checked) nextSet.add(modelId);
              else nextSet.delete(modelId);
              currentMap[p.id] = [...nextSet];
              await updateField({ enabled_models: currentMap });
            });
            row.append(sw);
            body.append(row);
          }
        }
        card.append(body);
      }

      cards.push(card);
    }

    providersHost.replaceChildren(...(cards.length ? cards : [el('p', 'empty-state py-3 text-center', 'No se encontraron proveedores o modelos.')]));
  }

  searchIn.addEventListener('input', () => renderProviders());
  renderProviders();

  refreshModels(false);
}

/* ---------- 2. Skills ---------- */
async function renderSkillsTab(container) {
  const headerRow = el('div', 'pb-3 border-b border-hairline-subtle flex items-center justify-between gap-2');
  const titleWrap = el('div');
  titleWrap.append(
    el('h3', 'font-title text-title-sm text-on-surface', 'Skills'),
    el('p', 'font-body text-body-sm text-slate-ink mt-0.5', 'Markdown instructions loaded from .kuro/skills/ and injected into the system prompt.'),
  );
  const createBtn = el('button', 'btn-tactile px-3 py-1.5 rounded-full bg-primary text-on-primary hover:opacity-90 font-label text-label-sm shrink-0 focus:outline-none cursor-pointer', '+ Create Skill');
  createBtn.type = 'button';
  headerRow.append(titleWrap, createBtn);
  container.append(headerRow);

  const editorHost = el('div', 'space-y-2');
  const listHost = el('div', 'space-y-2');
  container.append(editorHost, listHost);

  function showSkillForm(existing = null) {
    const form = el('div', 'p-3.5 bg-surface-paper border border-hairline rounded-lg space-y-2.5');
    form.append(el('p', 'font-label text-label-sm font-semibold text-on-surface', existing ? `Edit Skill: ${existing.name}` : 'New Skill (.kuro/skills/)'));
    const nameIn = el('input', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
    nameIn.placeholder = 'Skill name (e.g. rust-reviewer)';
    nameIn.value = existing?.name ?? '';

    const descIn = el('input', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-body text-body-sm text-on-surface focus:outline-none focus:border-primary');
    descIn.placeholder = 'Short description';
    descIn.value = existing?.description ?? '';

    const bodyIn = el('textarea', 'w-full bg-surface border border-hairline rounded-md px-2.5 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary resize-y');
    bodyIn.rows = 5;
    bodyIn.placeholder = 'Markdown instructions for the agent...';
    bodyIn.value = existing?.instructions ?? '';

    const actions = el('div', 'flex items-center justify-end gap-2');
    const cancelBtn = el('button', 'px-3 py-1 rounded-full border border-hairline font-label text-label-sm text-slate-ink hover:text-on-surface focus:outline-none cursor-pointer', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => editorHost.replaceChildren());

    const saveBtn = el('button', 'px-3.5 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm hover:opacity-90 focus:outline-none cursor-pointer', 'Save Skill');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', async () => {
      try {
        const roots = docs.workspace.roots.map((r) => r.path);
        await invoke('agent_save_skill', {
          roots,
          existingPath: existing?.path ?? null,
          name: nameIn.value,
          description: descIn.value,
          instructions: bodyIn.value,
        });
        editorHost.replaceChildren();
        flashSaved();
        await hooks.onSkillsChanged();
        await loadSkillsList();
      } catch (err) {
        showError(err);
      }
    });
    actions.append(cancelBtn, saveBtn);
    form.append(nameIn, descIn, bodyIn, actions);
    editorHost.replaceChildren(form);
    nameIn.focus();
  }

  createBtn.addEventListener('click', () => showSkillForm(null));

  async function loadSkillsList() {
    const roots = docs.workspace.roots.map((r) => r.path);
    const skills = await invoke('agent_list_skills', { roots }).catch(() => []);
    const defaults = new Set(hooks.getConfig().defaultSkills);
    if (!skills.length) {
      listHost.replaceChildren(el('p', 'empty-state py-4 text-center', 'No skills found in .kuro/skills/. Click "+ Create Skill" to add one.'));
      return;
    }
    listHost.replaceChildren(
      ...skills.map((skill) => {
        const card = el('div', 'p-3 bg-surface-paper border border-hairline rounded-lg flex items-center justify-between gap-3');
        const info = el('div', 'min-w-0');
        const titleLine = el('div', 'flex items-center gap-2');
        titleLine.append(
          el('span', 'font-code text-code-sm text-on-surface font-medium truncate', `/${skill.name}`),
          el('span', 'font-telemetry text-telemetry text-slate-muted px-1.5 py-0.5 rounded bg-surface border border-hairline', skill.source),
        );
        info.append(titleLine, el('p', 'font-body text-[11px] text-slate-ink truncate mt-0.5', skill.description));

        const controls = el('div', 'flex items-center gap-2 shrink-0');
        const editBtn = el('button', 'icon-btn w-6 h-6 rounded flex items-center justify-center text-slate-ink hover:text-on-surface hover:bg-surface-subtle focus:outline-none cursor-pointer');
        editBtn.type = 'button';
        editBtn.title = 'Edit skill';
        editBtn.append(el('span', 'material-symbols-outlined text-[15px]', 'edit'));
        editBtn.addEventListener('click', () => showSkillForm(skill));

        const delBtn = el('button', 'icon-btn w-6 h-6 rounded flex items-center justify-center text-slate-ink hover:text-vermilion hover:bg-surface-subtle focus:outline-none cursor-pointer');
        delBtn.type = 'button';
        delBtn.title = 'Delete skill';
        delBtn.append(el('span', 'material-symbols-outlined text-[15px]', 'delete'));
        delBtn.addEventListener('click', async () => {
          const ok = await ui.confirmAction(`Delete skill "${skill.name}"?`, skill.path, 'Delete');
          if (!ok) return;
          await invoke('agent_delete_skill', { roots: docs.workspace.roots.map((r) => r.path), path: skill.path });
          const nextDefaults = hooks.getConfig().defaultSkills.filter((id) => id !== skill.id);
          await updateField({ defaultSkills: nextDefaults });
          await hooks.onSkillsChanged();
          await loadSkillsList();
        });

        const sw = toggleSwitch(defaults.has(skill.id), async (on) => {
          const set = new Set(hooks.getConfig().defaultSkills);
          if (on) set.add(skill.id);
          else set.delete(skill.id);
          await updateField({ defaultSkills: [...set] });
          await hooks.onSkillsChanged();
        });
        sw.title = 'Enable by default in new sessions';

        controls.append(editBtn, delBtn, sw);
        card.append(info, controls);
        return card;
      }),
    );
  }

  await loadSkillsList();
}

/* ---------- 3. Rules ---------- */
async function renderRulesTab(container) {
  container.append(sectionHeader('Rules', 'Project rules (AGENTS.md) and global user rules injected into every system prompt.'));
  const roots = docs.workspace.roots.map((r) => r.path);
  const rules = await invoke('agent_read_rules', { roots }).catch(() => ({ has_project: false, project_rules: '', global_rules: '' }));

  let debounce = null;
  const saveRules = (proj, glob) => {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      try {
        await invoke('agent_write_rules', {
          roots,
          projectRules: rules.has_project ? proj : null,
          globalRules: glob,
        });
        flashSaved();
        await hooks.onRulesChanged();
      } catch (err) {
        showError(err);
      }
    }, 350);
  };

  const projWrap = el('div', 'space-y-1.5');
  projWrap.append(
    el('label', 'font-label text-label-sm font-medium text-on-surface block', rules.has_project ? 'Project Rules (AGENTS.md)' : 'Project Rules (Open a folder to edit AGENTS.md)'),
  );
  const projArea = el('textarea', 'w-full bg-surface-paper border border-hairline rounded-lg p-3 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary resize-y');
  projArea.rows = 6;
  projArea.value = rules.project_rules;
  projArea.disabled = !rules.has_project;
  projArea.placeholder = rules.has_project ? 'Instructions specific to this repository...' : 'No project folder open.';
  projWrap.append(projArea);

  const globWrap = el('div', 'space-y-1.5');
  globWrap.append(el('label', 'font-label text-label-sm font-medium text-on-surface block', 'Global User Rules (rules.md)'));
  const globArea = el('textarea', 'w-full bg-surface-paper border border-hairline rounded-lg p-3 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary resize-y');
  globArea.rows = 5;
  globArea.value = rules.global_rules;
  globArea.placeholder = 'Global preferences applied across all projects...';
  globWrap.append(globArea);

  projArea.addEventListener('input', () => saveRules(projArea.value, globArea.value));
  globArea.addEventListener('input', () => saveRules(projArea.value, globArea.value));

  container.append(projWrap, globWrap);
}

/* ---------- 4. Permissions ---------- */
function renderPermissionsTab(container) {
  const cfg = hooks.getConfig();
  container.append(sectionHeader('Permissions', 'Default safety level for file edits and shell commands.'));

  const modes = [
    { value: 'review', title: 'Request Review', desc: 'Ejecuta en sandbox; pide permiso antes de editar o correr comandos.' },
    { value: 'auto', title: 'Auto', desc: 'Decide automáticamente si las acciones son seguras.' },
    { value: 'turbo', title: 'Turbo', desc: 'Ejecuta ediciones y comandos sin pedir confirmación.' },
  ];

  const cardsWrap = el('div', 'space-y-2');
  const cardEls = [];
  for (const m of modes) {
    const active = cfg.defaultPermissions === m.value;
    const card = el(
      'button',
      `w-full text-left p-3 rounded-lg border transition-colors flex items-start justify-between gap-3 focus:outline-none cursor-pointer ${
        active ? 'bg-surface-subtle border-primary' : 'bg-surface-paper border-hairline hover:border-slate-ink'
      }`,
    );
    card.type = 'button';
    const info = el('div');
    info.append(el('p', 'font-label text-label-sm font-semibold text-on-surface', m.title), el('p', 'font-body text-[11px] text-slate-ink mt-0.5', m.desc));
    const check = el('span', `font-code text-code-sm text-primary shrink-0 ${active ? '' : 'hidden'}`, '✓');
    card.append(info, check);
    card.addEventListener('click', () => {
      for (const c of cardEls) {
        const isCurrent = c.value === m.value;
        c.card.className = `w-full text-left p-3 rounded-lg border transition-colors flex items-start justify-between gap-3 focus:outline-none cursor-pointer ${
          isCurrent ? 'bg-surface-subtle border-primary' : 'bg-surface-paper border-hairline hover:border-slate-ink'
        }`;
        c.check.classList.toggle('hidden', !isCurrent);
      }
      updateField({ defaultPermissions: m.value });
    });
    cardEls.push({ value: m.value, card, check });
    cardsWrap.append(card);
  }
  container.append(cardsWrap);

  container.append(
    fieldRow(
      'Review Plan First',
      'In Auto and Turbo too, approve the plan before the agent edits. Request Review always asks.',
      toggleSwitch(cfg.reviewPlan, (on) => updateField({ reviewPlan: on })),
    ),
  );
  container.append(
    fieldRow(
      'Enable run_command Tool',
      'Allow the agent to run PowerShell commands in the project directory.',
      toggleSwitch(cfg.allowRunCommand, (on) => updateField({ allowRunCommand: on })),
    ),
  );

  // Command Allowlist
  const allowWrap = el('div', 'space-y-2 pt-2 border-t border-hairline-subtle');
  allowWrap.append(
    el('p', 'font-label text-label-sm font-medium text-on-surface', 'Auto Mode Command Allowlist'),
    el('p', 'font-body text-[11px] text-slate-ink', 'Commands starting with these prefixes run automatically in Auto mode.'),
  );
  const chipList = el('div', 'flex flex-wrap gap-1.5');
  const renderChips = () => {
    const list = hooks.getConfig().commandAllowlist;
    chipList.replaceChildren(
      ...list.map((cmd) => {
        const chip = el('span', 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-surface-paper border border-hairline font-code text-code-sm text-on-surface');
        const rm = el('button', 'text-slate-ink hover:text-vermilion leading-none focus:outline-none cursor-pointer', '×');
        rm.type = 'button';
        rm.addEventListener('click', () => {
          updateField({ commandAllowlist: hooks.getConfig().commandAllowlist.filter((c) => c !== cmd) });
          renderChips();
        });
        chip.append(el('span', '', cmd), rm);
        return chip;
      }),
    );
  };
  renderChips();

  const addRow = el('div', 'flex items-center gap-2');
  const addIn = el('input', 'flex-1 bg-surface-paper border border-hairline rounded-lg px-3 py-1.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
  addIn.placeholder = 'Add command prefix (e.g. pytest, npm test)...';
  const addBtn = el('button', 'btn-tactile px-3 py-1.5 rounded-lg border border-hairline hover:border-primary font-label text-label-sm text-on-surface focus:outline-none cursor-pointer', 'Add');
  addBtn.type = 'button';
  const addCmd = () => {
    const val = addIn.value.trim();
    if (!val) return;
    const current = hooks.getConfig().commandAllowlist;
    if (!current.includes(val)) {
      updateField({ commandAllowlist: [...current, val] });
      renderChips();
    }
    addIn.value = '';
  };
  addBtn.addEventListener('click', addCmd);
  addIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCmd();
    }
  });
  addRow.append(addIn, addBtn);
  allowWrap.append(chipList, addRow);
  container.append(allowWrap);
}

/* ---------- 5. Interface / Appearance ---------- */
const THEME_CATALOG = [
  { id: 'light', name: 'Archival Paper', kind: 'Light', bg: '#FFFFFF', fg: '#111111', accent: '#B91C1C' },
  { id: 'washi', name: 'Washi', kind: 'Light', bg: '#FAF6EE', fg: '#1F1B16', accent: '#B53424' },
  { id: 'blueprint', name: 'Blueprint', kind: 'Light', bg: '#F7FAFC', fg: '#0F172A', accent: '#132A4A' },
  { id: 'eink', name: 'E-Ink', kind: 'Light', bg: '#EDEDEA', fg: '#121211', accent: '#3D3D3A' },
  { id: 'dark', name: 'Cyanotype Negative', kind: 'Dark', bg: '#0D0D0F', fg: '#E4E4E7', accent: '#B91C1C' },
  { id: 'amber-charcoal', name: 'Amber Charcoal', kind: 'Dark', bg: '#141210', fg: '#EDE6DC', accent: '#D98A2B' },
  { id: 'midnight-nord', name: 'Midnight Nord', kind: 'Dark', bg: '#11151C', fg: '#E2E8F0', accent: '#88A9C3' },
  { id: 'forest-olive', name: 'Forest Olive', kind: 'Dark', bg: '#101512', fg: '#E3E8E3', accent: '#96B098' },
];

const ASCII_MODES = [
  { id: 'matrix', label: 'Matrix Rain' },
  { id: 'stars', label: 'Starfield' },
  { id: 'waves', label: 'Sine Waves' },
  { id: 'plasma', label: 'Plasma Grid' },
  { id: 'snow', label: 'Soft Snow' },
  { id: 'pagoda', label: 'Autumn Pagoda Maples' },
  { id: 'redwood', label: 'Redwood Forest Light' },
  { id: 'custom', label: 'Custom ASCII (File / Text)' },
];

function groupCard(title) {
  const wrap = el('div', 'space-y-1.5');
  if (title) wrap.append(el('p', 'font-label text-label-sm font-semibold text-on-surface', title));
  const box = el('div', 'bg-surface-paper border border-hairline rounded-xl divide-y divide-hairline-subtle overflow-hidden');
  wrap.append(box);
  return { wrap, box };
}

function cardRow(label, control, subtitle = '') {
  const row = el('div', 'px-3.5 py-2.5 flex items-center justify-between gap-4');
  const left = el('div', 'min-w-0');
  left.append(el('p', 'font-label text-label-sm text-on-surface', label));
  if (subtitle) left.append(el('p', 'font-body text-[11px] text-slate-ink mt-0.5', subtitle));
  row.append(left, control);
  return row;
}

function colorPillControl(initialHex, fallbackHex, onChange) {
  const pill = el('div', 'inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-surface border border-hairline');
  const picker = el('input', 'w-4 h-4 rounded border-0 bg-transparent p-0 cursor-pointer');
  picker.type = 'color';
  picker.value = /^#[0-9a-fA-F]{6}$/.test(initialHex) ? initialHex : fallbackHex;
  const hexIn = el('input', 'w-20 bg-transparent border-0 p-0 font-code text-code-sm text-on-surface uppercase focus:outline-none');
  hexIn.type = 'text';
  hexIn.value = picker.value.toUpperCase();
  picker.addEventListener('input', () => {
    hexIn.value = picker.value.toUpperCase();
    onChange(picker.value);
  });
  hexIn.addEventListener('change', () => {
    const val = hexIn.value.trim().startsWith('#') ? hexIn.value.trim() : '#' + hexIn.value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(val)) {
      picker.value = val;
      hexIn.value = val.toUpperCase();
      onChange(val);
    } else {
      hexIn.value = picker.value.toUpperCase();
    }
  });
  pill.append(picker, hexIn);
  return { pill, setHex: (h) => { picker.value = h; hexIn.value = h.toUpperCase(); } };
}

function renderInterfaceTab(container) {
  const cfg = hooks.getConfig();
  container.append(sectionHeader('Appearance', 'Configure theme presets, custom colors, typography, and background animations.'));

  const currentThemeId = ui.theme() || 'light';
  const currentMeta = THEME_CATALOG.find((t) => t.id === currentThemeId) ?? THEME_CATALOG[0];

  // 1. Appearance Card (Contrast, Font, Font size)
  const appCard = groupCard('Appearance');
  appCard.box.append(
    cardRow(
      'Contrast',
      pillGroup(
        [
          { label: 'Default', value: 'default' },
          { label: 'Strong', value: 'strong' },
        ],
        cfg.contrast,
        (value) => updateField({ contrast: value }),
      ),
    ),
  );

  const fontSelect = el('select', 'bg-surface border border-hairline rounded-full px-3 py-1 font-label text-label-sm text-on-surface focus:outline-none cursor-pointer');
  for (const f of ['Inter', 'Source Code Pro', 'system-ui', 'Georgia']) {
    const opt = el('option', '', f);
    opt.value = f;
    if (f === cfg.uiFont) opt.selected = true;
    fontSelect.append(opt);
  }
  fontSelect.addEventListener('change', () => updateField({ uiFont: fontSelect.value }));
  appCard.box.append(cardRow('Font', fontSelect));

  const sizeSelect = el('select', 'bg-surface border border-hairline rounded-full px-3 py-1 font-code text-code-sm text-on-surface focus:outline-none cursor-pointer');
  for (const s of [12, 13, 14, 15, 16]) {
    const opt = el('option', '', `${s}px`);
    opt.value = String(s);
    if (s === cfg.uiFontSize) opt.selected = true;
    sizeSelect.append(opt);
  }
  sizeSelect.addEventListener('change', () => updateField({ uiFontSize: Number(sizeSelect.value) }));
  appCard.box.append(cardRow('Font size', sizeSelect));
  container.append(appCard.wrap);

  // 2. Theme & Custom Colors Card (Preset, Background, Foreground, Accent, Code Preview)
  const themeCard = groupCard('Theme & Colors');
  const presetSelect = el('select', 'bg-surface border border-hairline rounded-full px-3 py-1 font-label text-label-sm text-on-surface focus:outline-none cursor-pointer');
  for (const t of THEME_CATALOG) {
    const opt = el('option', '', `${t.name} (${t.kind})`);
    opt.value = t.id;
    if (t.id === currentThemeId) opt.selected = true;
    presetSelect.append(opt);
  }
  themeCard.box.append(cardRow('Preset', presetSelect));

  const bgCtl = colorPillControl(cfg.customBg, currentMeta.bg, (val) => updateField({ customBg: val }));
  const fgCtl = colorPillControl(cfg.customFg, currentMeta.fg, (val) => updateField({ customFg: val }));
  const acCtl = colorPillControl(cfg.customAccent, currentMeta.accent, (val) => updateField({ customAccent: val }));

  presetSelect.addEventListener('change', async () => {
    const t = THEME_CATALOG.find((x) => x.id === presetSelect.value) ?? THEME_CATALOG[0];
    hooks.onThemeChange(t.id);
    bgCtl.setHex(t.bg);
    fgCtl.setHex(t.fg);
    acCtl.setHex(t.accent);
    await updateField({ customBg: '', customFg: '', customAccent: '' });
    await persistPatch({ theme: t.id });
  });

  themeCard.box.append(cardRow('Background', bgCtl.pill), cardRow('Foreground', fgCtl.pill), cardRow('Accent', acCtl.pill));

  // Code Preview collapsible + Reset Colors
  const previewWrap = el('div', 'px-3.5 py-2.5 space-y-2');
  const previewBar = el('div', 'flex items-center justify-between');
  const previewToggle = el('button', 'font-label text-label-sm text-slate-ink hover:text-on-surface focus:outline-none cursor-pointer', 'Code Preview ▸');
  previewToggle.type = 'button';
  const resetColors = el('button', 'font-telemetry text-telemetry text-slate-ink hover:text-vermilion focus:outline-none cursor-pointer', 'RESET COLORS');
  resetColors.type = 'button';
  const previewBox = el('pre', 'hidden p-3 rounded-lg bg-surface border border-hairline font-code text-code-sm text-on-surface overflow-x-auto leading-relaxed');
  previewBox.innerHTML = `<span style="color:var(--accent-vermilion)">async function</span> kuroInit(model) {\n  <span style="color:var(--text-secondary)">// Live theme preview</span>\n  <span style="color:var(--accent-vermilion)">return</span> { theme: <span style="color:var(--text-secondary)">"${currentMeta.name}"</span>, ready: <span style="color:var(--accent-vermilion)">true</span> };\n}`;
  previewToggle.addEventListener('click', () => {
    const hidden = previewBox.classList.toggle('hidden');
    previewToggle.textContent = hidden ? 'Code Preview ▸' : 'Code Preview ▾';
  });
  resetColors.addEventListener('click', async () => {
    const t = THEME_CATALOG.find((x) => x.id === presetSelect.value) ?? THEME_CATALOG[0];
    bgCtl.setHex(t.bg);
    fgCtl.setHex(t.fg);
    acCtl.setHex(t.accent);
    await updateField({ customBg: '', customFg: '', customAccent: '' });
  });
  previewBar.append(previewToggle, resetColors);
  previewWrap.append(previewBar, previewBox);
  themeCard.box.append(previewWrap);
  container.append(themeCard.wrap);

  // 3. Background Media & 5 ASCII Animations Card
  const bgCard = groupCard('Background & ASCII Animations');
  const bgDetails = el('div', 'divide-y divide-hairline-subtle');

  const renderBgDetails = () => {
    const c = hooks.getConfig();
    bgDetails.replaceChildren();

    if (c.bgType === 'image') {
      const fileIn = el('input', 'hidden');
      fileIn.type = 'file';
      fileIn.accept = 'image/*,.gif,.webp';
      const btns = el('div', 'flex items-center gap-2');
      const uploadBtn = el('button', 'btn-tactile px-3 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm hover:opacity-90 cursor-pointer', 'Choose Image / GIF');
      uploadBtn.type = 'button';
      const clearBtn = el('button', 'btn-tactile px-2.5 py-1 rounded-full border border-hairline font-label text-label-sm text-slate-ink hover:text-vermilion cursor-pointer', 'Clear');
      clearBtn.type = 'button';
      uploadBtn.addEventListener('click', () => fileIn.click());
      fileIn.addEventListener('change', async () => {
        const file = fileIn.files?.[0];
        if (!file) return;
        await saveWallpaperFile(file);
        await updateField({ bgType: 'image' });
        await applyAppearance(hooks.getConfig());
      });
      clearBtn.addEventListener('click', async () => {
        await clearWallpaperFile();
        await updateField({ bgType: 'none' });
        renderBgDetails();
      });
      btns.append(fileIn, uploadBtn, clearBtn);
      bgDetails.append(cardRow('Wallpaper File', btns, 'Supports PNG, JPG, WebP and animated GIFs (stored locally).'));

      const opWrap = el('div', 'flex items-center gap-2');
      const opSl = el('input', 'w-28 accent-primary cursor-pointer');
      opSl.type = 'range';
      opSl.min = '0.05';
      opSl.max = '0.65';
      opSl.step = '0.02';
      opSl.value = String(c.bgOpacity);
      const opLbl = el('span', 'font-code text-code-sm text-on-surface w-9 text-right', `${Math.round(c.bgOpacity * 100)}%`);
      opSl.addEventListener('input', () => {
        opLbl.textContent = `${Math.round(Number(opSl.value) * 100)}%`;
        updateField({ bgOpacity: Number(opSl.value) });
      });
      opWrap.append(opSl, opLbl);
      bgDetails.append(cardRow('Opacity', opWrap));

      const blWrap = el('div', 'flex items-center gap-2');
      const blSl = el('input', 'w-28 accent-primary cursor-pointer');
      blSl.type = 'range';
      blSl.min = '0';
      blSl.max = '12';
      blSl.step = '1';
      blSl.value = String(c.bgBlur);
      const blLbl = el('span', 'font-code text-code-sm text-on-surface w-9 text-right', `${c.bgBlur}px`);
      blSl.addEventListener('input', () => {
        blLbl.textContent = `${blSl.value}px`;
        updateField({ bgBlur: Number(blSl.value) });
      });
      blWrap.append(blSl, blLbl);
      bgDetails.append(cardRow('Blur', blWrap));
    }

    if (c.bgType === 'ascii') {
      const animSel = el('select', 'bg-surface border border-hairline rounded-full px-3 py-1 font-label text-label-sm text-on-surface focus:outline-none cursor-pointer');
      for (const m of ASCII_MODES) {
        const opt = el('option', '', m.label);
        opt.value = m.id;
        if (m.id === c.asciiType) opt.selected = true;
        animSel.append(opt);
      }

      const charsWrap = el('div', 'flex items-center gap-1.5');
      const charsIn = el('input', 'w-44 bg-surface border border-hairline rounded-md px-2.5 py-1 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
      charsIn.type = 'text';
      charsIn.value = c.asciiChars || ASCII_DEFAULTS[c.asciiType];
      const resetChars = el('button', 'font-telemetry text-telemetry text-slate-ink hover:text-on-surface px-1.5 cursor-pointer', '↺');
      resetChars.type = 'button';
      resetChars.title = 'Reset default characters';
      charsIn.addEventListener('input', () => updateField({ asciiChars: charsIn.value }));
      resetChars.addEventListener('click', () => {
        const def = ASCII_DEFAULTS[hooks.getConfig().asciiType];
        charsIn.value = def;
        updateField({ asciiChars: '' });
      });
      charsWrap.append(charsIn, resetChars);

      animSel.addEventListener('change', () => {
        const nextType = animSel.value;
        updateField({ asciiType: nextType, asciiChars: '' });
        renderBgDetails();
      });

      const asciiColorCtl = colorPillControl(c.asciiColor, currentMeta.accent, (val) => updateField({ asciiColor: val }));

      const opWrap = el('div', 'flex items-center gap-2');
      const opSl = el('input', 'w-28 accent-primary cursor-pointer');
      opSl.type = 'range';
      opSl.min = '0.05';
      opSl.max = '0.65';
      opSl.step = '0.02';
      opSl.value = String(c.bgOpacity);
      const opLbl = el('span', 'font-code text-code-sm text-on-surface w-9 text-right', `${Math.round(c.bgOpacity * 100)}%`);
      opSl.addEventListener('input', () => {
        opLbl.textContent = `${Math.round(Number(opSl.value) * 100)}%`;
        updateField({ bgOpacity: Number(opSl.value) });
      });
      opWrap.append(opSl, opLbl);

      const spWrap = el('div', 'flex items-center gap-2');
      const spSl = el('input', 'w-28 accent-primary cursor-pointer');
      spSl.type = 'range';
      spSl.min = '0.2';
      spSl.max = '2.5';
      spSl.step = '0.1';
      spSl.value = String(c.asciiSpeed);
      const spLbl = el('span', 'font-code text-code-sm text-on-surface w-9 text-right', `${c.asciiSpeed.toFixed(1)}x`);
      spSl.addEventListener('input', () => {
        spLbl.textContent = `${Number(spSl.value).toFixed(1)}x`;
        updateField({ asciiSpeed: Number(spSl.value) });
      });
      spWrap.append(spSl, spLbl);

      const szWrap = el('div', 'flex items-center gap-2');
      const szSl = el('input', 'w-28 accent-primary cursor-pointer');
      szSl.type = 'range';
      szSl.min = '10';
      szSl.max = '24';
      szSl.step = '1';
      szSl.value = String(c.asciiSize);
      const szLbl = el('span', 'font-code text-code-sm text-on-surface w-9 text-right', `${c.asciiSize}px`);
      szSl.addEventListener('input', () => {
        szLbl.textContent = `${szSl.value}px`;
        updateField({ asciiSize: Number(szSl.value) });
      });
      szWrap.append(szSl, szLbl);

      const gbWrap = el('div', 'flex items-center gap-2');
      const gbSl = el('input', 'w-28 accent-primary cursor-pointer');
      gbSl.type = 'range';
      gbSl.min = '0';
      gbSl.max = '24';
      gbSl.step = '1';
      gbSl.value = String(c.glassBlur ?? 12);
      const gbLbl = el('span', 'font-code text-code-sm text-on-surface w-9 text-right', `${c.glassBlur ?? 12}px`);
      gbSl.addEventListener('input', () => {
        gbLbl.textContent = `${gbSl.value}px`;
        updateField({ glassBlur: Number(gbSl.value) });
      });
      gbWrap.append(gbSl, gbLbl);

      bgDetails.append(cardRow('Animation Style', animSel, '5 built-in animations + your own ASCII art/animation files.'));
      bgDetails.append(cardRow('Glass Blur', gbWrap, 'Blur behind panels (0px = crisp ASCII characters).'));

      if (c.asciiType === 'custom') {
        const asciiFileIn = el('input', 'hidden');
        asciiFileIn.type = 'file';
        asciiFileIn.accept = '.txt,.ascii,.ans,.nfo,.json';
        const fileBtns = el('div', 'flex items-center gap-2');
        const upBtn = el('button', 'btn-tactile px-3 py-1 rounded-full bg-primary text-on-primary font-label text-label-sm hover:opacity-90 cursor-pointer', 'Upload ASCII File');
        upBtn.type = 'button';
        const clrBtn = el('button', 'btn-tactile px-2.5 py-1 rounded-full border border-hairline font-label text-label-sm text-slate-ink hover:text-vermilion cursor-pointer', 'Reset');
        clrBtn.type = 'button';
        fileBtns.append(asciiFileIn, upBtn, clrBtn);

        const editorWrap = el('div', 'px-3.5 py-2.5 space-y-1.5');
        editorWrap.append(el('p', 'font-body text-[11px] text-slate-ink', 'Paste ASCII art or animation frames separated by "---" on its own line (or upload .txt / .json):'));
        const asciiArea = el('textarea', 'w-full bg-surface border border-hairline rounded-lg p-2.5 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary resize-y whitespace-pre');
        asciiArea.rows = 5;
        asciiArea.spellcheck = false;
        loadCustomAscii().then((data) => {
          asciiArea.value = data?.raw ?? ASCII_DEFAULTS.custom;
        });

        let asciiTimer = null;
        asciiArea.addEventListener('input', () => {
          clearTimeout(asciiTimer);
          asciiTimer = setTimeout(async () => {
            await saveCustomAscii(asciiArea.value);
            await applyAppearance(hooks.getConfig());
            flashSaved();
          }, 250);
        });

        upBtn.addEventListener('click', () => asciiFileIn.click());
        asciiFileIn.addEventListener('change', async () => {
          const file = asciiFileIn.files?.[0];
          if (!file) return;
          const text = await file.text();
          const saved = await saveCustomAscii(text);
          asciiArea.value = saved.raw;
          await applyAppearance(hooks.getConfig());
          flashSaved();
        });
        clrBtn.addEventListener('click', async () => {
          await clearCustomAscii();
          asciiArea.value = ASCII_DEFAULTS.custom;
          await applyAppearance(hooks.getConfig());
          flashSaved();
        });

        editorWrap.append(asciiArea);
        bgDetails.append(
          cardRow('ASCII File (.txt / .json)', fileBtns, 'Load multi-frame animations or static ASCII art.'),
          editorWrap,
          cardRow(
            'Layout',
            pillGroup(
              [
                { label: 'Center', value: 'center' },
                { label: 'Tile', value: 'tile' },
                { label: 'Scroll', value: 'scroll' },
              ],
              c.asciiLayout,
              (val) => updateField({ asciiLayout: val }),
            ),
          ),
        );
      } else {
        bgDetails.append(cardRow('Characters', charsWrap, 'Customize the symbols drawn on the canvas.'));
      }

      bgDetails.append(
        cardRow('ASCII Color', asciiColorCtl.pill),
        cardRow('Opacity', opWrap),
        cardRow('Speed', spWrap),
        cardRow('Character Size', szWrap),
      );
    }
  };

  bgCard.box.append(
    cardRow(
      'Background Mode',
      pillGroup(
        [
          { label: 'None', value: 'none' },
          { label: 'Image / GIF', value: 'image' },
          { label: 'ASCII', value: 'ascii' },
        ],
        cfg.bgType,
        async (val) => {
          await updateField({ bgType: val });
          renderBgDetails();
        },
      ),
    ),
    bgDetails,
  );
  renderBgDetails();
  container.append(bgCard.wrap);

  container.append(editorCard(), externalToolsCard());

  // 4. Workspace toggles
  const wsCard = groupCard('Workspace');
  wsCard.box.append(
    cardRow('Live Engine Telemetry', toggleSwitch(cfg.showTelemetry, (on) => updateField({ showTelemetry: on })), 'Show tokens/sec (t/s) and TTFT metrics in the agent panel.'),
    cardRow('Auto-attach Active File', toggleSwitch(cfg.autoAttachActiveFile, (on) => updateField({ autoAttachActiveFile: on })), 'Include the open editor file and selection in the agent context.'),
    cardRow(
      'Auto Save',
      pillGroup(
        [
          { label: 'Off', value: 'off' },
          { label: 'After Delay', value: 'afterDelay' },
          { label: 'On Blur', value: 'onFocusChange' },
        ],
        cfg.autoSave,
        (val) => updateField({ autoSave: val }),
      ),
      'Automatically save dirty files with a path.',
    ),
    cardRow(
      'Auto Save Delay (s)',
      (() => {
        const inp = el('input', 'w-20 bg-surface border border-hairline rounded px-2 py-1 font-telemetry text-telemetry text-on-surface text-right focus:outline-none focus:border-primary');
        inp.type = 'number';
        inp.min = '0.5';
        inp.max = '30';
        inp.step = '0.5';
        inp.value = String(cfg.autoSaveDelay ?? 1.5);
        inp.addEventListener('change', () => updateField({ autoSaveDelay: Math.max(0.5, Math.min(30, Number(inp.value) || 1.5)) }));
        return inp;
      })(),
      'Seconds to wait before auto-saving in After Delay mode.',
    ),
    cardRow('Apple Music Bar', toggleSwitch(cfg.showMusicOrb, (on) => {
      setMusicOrbEnabled(on);
      updateField({ showMusicOrb: on });
    }), 'Show integrated Apple Music / Windows media controls in the top bar.'),
  );
  container.append(wsCard.wrap);
}

/* ---------- Editor y terminal (settings.json) ---------- */
async function updateEditor(patch) {
  docs.applySettings(patch);
  await persistPatch(patch);
}

/** Estado de ESLint, Prettier y Ruff, con interruptor y comando de instalación. */
function externalToolsCard() {
  const card = groupCard('External Linters & Formatters');
  const current = () => mergeExternalTools(docs.settings['editor.externalTools']);
  const set = (key, value) => updateEditor({ 'editor.externalTools': { ...current(), [key]: value } }).catch(showError);
  const root = docs.workspace.roots[0]?.path;
  const LABELS = { eslint: 'ESLint', prettier: 'Prettier', ruff: 'Ruff' };
  const STATUS = { ready: 'Active', 'not-found': 'Not Found', untrusted: 'Untrusted' };
  const rows = Object.entries(LABELS).map(([name, label]) => {
    const on = current()[name];
    const status = el('span', 'font-telemetry text-telemetry text-slate-ink', root ? '…' : 'Open a folder');
    const control = el('div', 'flex items-center gap-3 shrink-0');
    let found = null;
    const paint = () => {
      if (found) status.textContent = current()[name] ? STATUS[found.status] : 'Off';
    };
    control.append(status, toggleSwitch(on, (value) => {
      set(name, value);
      paint();
    }));
    const row = cardRow(label, control);
    card.box.append(row);
    return { name, row, status, show: (tool) => {
      found = tool;
      paint();
      if (tool.path) status.title = tool.path;
      if (tool.status === 'not-found') row.firstChild.append(...tool.install.map(installRow));
    } };
  });
  card.box.append(cardRow('Lint While Typing', toggleSwitch(current().lintOnType, (value) => set('lintOnType', value)), 'Off: lint when a file is opened and saved.'));
  if (root) {
    invoke('linter_detect_all', { root }).then((tools) => {
      for (const row of rows) row.show(tools.find((tool) => tool.name === row.name));
    }, showError);
  }
  return card.wrap;
}

function editorCard() {
  const current = docs.settings;
  const card = groupCard('Editor & Terminal');
  const number = (key, min, max, step = 1) => {
    const input = el('input', 'w-24 bg-surface border border-hairline rounded px-2 py-1 font-telemetry text-telemetry text-on-surface text-right focus:outline-none focus:border-primary');
    input.type = 'number';
    Object.assign(input, { min, max, step, value: current[key] });
    input.addEventListener('change', () => {
      const value = Math.min(max, Math.max(min, Number(input.value) || min));
      input.value = value;
      updateEditor({ [key]: value }).catch(showError);
    });
    return input;
  };
  const toggle = (key, fallback = false) => toggleSwitch(current[key] ?? fallback, (on) => updateEditor({ [key]: on }).catch(showError));
  const shell = pillGroup(
    [
      { label: 'Auto', value: 'auto' },
      { label: 'Windows PS', value: 'powershell' },
      { label: 'cmd', value: 'cmd' },
    ],
    current.terminalShell ?? 'auto',
    (value) => updateEditor({ terminalShell: value, 'terminal.defaultProfile': '' }).catch(showError),
  );
  card.box.append(
    cardRow('Font Size', number('fontSize', 8, 32)),
    cardRow('Line Height', number('lineHeight', 1.2, 2.4, 0.1)),
    cardRow('Tab Size', number('tabSize', 1, 8), 'A project .editorconfig takes precedence.'),
    cardRow('Ruler Column', number('ruler', 0, 200), '0 hides it.'),
    cardRow('Word Wrap', toggle('wordWrap')),
    cardRow('Indent Guides', toggle('editor.indentGuides', true)),
    cardRow('Bracket Colors', toggle('editor.bracketColors', true)),
    cardRow('Sticky Scroll', toggle('editor.stickyScroll', true), 'Keeps the enclosing function or class on top.'),
    cardRow('Inlay Hints', toggle('editor.inlayHints.enabled', true), 'Types and parameter names from the language server.'),
    cardRow('Trim Trailing Whitespace', toggle('trimTrailingWhitespace'), 'On save.'),
    cardRow('Insert Final Newline', toggle('insertFinalNewline'), 'On save.'),
    cardRow('Terminal Shell', shell, 'For new terminals. Other shells: ▾ next to + in the terminal bar. Tasks always use PowerShell.'),
    cardRow('Load PowerShell Profile', toggle('terminalProfile', true)),
    cardRow('Terminal Scrollback', number('terminalScrollback', 1000, 200000, 1000), 'Lines kept.'),
  );
  return card.wrap;
}

/* ---------- Restablecer, exportar e importar (sin claves) ---------- */
const APPEARANCE_KEYS = ['contrast', 'uiFont', 'uiFontSize', 'customBg', 'customFg', 'customAccent', 'bgType', 'bgOpacity', 'bgBlur', 'glassBlur', 'asciiType', 'asciiLayout', 'asciiChars', 'asciiColor', 'asciiSpeed', 'asciiSize'];

async function resetAgent() {
  const yes = await ui.confirmAction('Reset agent defaults?', 'Models, engine and permissions go back to their defaults. API keys and appearance are not touched.', 'Reset', { safe: true });
  if (!yes) return;
  const patch = Object.fromEntries(Object.entries(DEFAULT_AGENT_CONFIG).filter(([key]) => !APPEARANCE_KEYS.includes(key)));
  await updateField(patch);
  await renderTab(activeTab);
}

async function exportConfig() {
  const path = await invoke('pick_save_path', { suggested: 'kuro-agent-config.json' });
  if (!path) return;
  const config = hooks.getConfig();
  const data = Object.fromEntries(Object.keys(DEFAULT_AGENT_CONFIG).map((key) => [key, config[key]]));
  await invoke('write_file', { path, text: JSON.stringify(data, null, 2) + '\n', crlf: false, bom: false, expectedMtime: null });
  ui.toast('EXPORTED · API KEYS ARE NOT INCLUDED');
}

async function importConfig() {
  const [path] = await invoke('pick_files');
  if (!path) return;
  const raw = parseJsonSafe((await invoke('read_file', { path })).text);
  const sameKind = (value, fallback) => typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback);
  const patch = Object.fromEntries(Object.entries(DEFAULT_AGENT_CONFIG).filter(([key, fallback]) => key in raw && sameKind(raw[key], fallback)).map(([key]) => [key, raw[key]]));
  if (!Object.keys(patch).length) return ui.toast('NOTHING TO IMPORT');
  // Lo que cambia a dónde van las claves o qué puede ejecutarse se muestra antes.
  const notes = [
    patch.customUrl && `External API URL: ${patch.customUrl}`,
    patch.defaultPermissions && `Default permissions: ${patch.defaultPermissions}`,
    patch.commandAllowlist && `Allowed commands: ${patch.commandAllowlist.join(', ')}`,
  ].filter(Boolean);
  const yes = await ui.confirmAction('Import this configuration?', [`${Object.keys(patch).length} settings.`, ...notes].join(' '), 'Import', { safe: true });
  if (!yes) return;
  await updateField(patch);
  await renderTab(activeTab);
}

function configButtons() {
  const row = el('div', 'flex items-center justify-end gap-2 pt-4 border-t border-hairline-subtle');
  for (const [label, run] of [['Reset agent defaults', resetAgent], ['Export config', exportConfig], ['Import config', importConfig]]) {
    const button = el('button', 'btn-tactile px-3 py-1.5 rounded-full border border-hairline hover:border-primary font-label text-label-sm text-on-surface cursor-pointer', label);
    button.type = 'button';
    button.addEventListener('click', () => run().catch(showError));
    row.append(button);
  }
  return row;
}

/* ---------- Modal Lifecycle ---------- */
async function renderTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.settings-nav-btn').forEach((btn) => {
    const active = btn.dataset.settingsTab === tab;
    btn.className = `settings-nav-btn w-full text-left px-3 py-2 rounded-lg font-label text-label-sm flex items-center gap-2 focus:outline-none cursor-pointer ${
      active ? 'text-on-surface bg-surface-subtle font-medium' : 'text-slate-ink hover:text-on-surface hover:bg-surface-subtle'
    }`;
  });
  const content = $('settings-content');
  if (!content) return;
  content.replaceChildren();
  if (tab === 'models') {
    await renderModelsTab(content);
    content.append(configButtons());
  }
  else if (tab === 'skills') await renderSkillsTab(content);
  else if (tab === 'rules') await renderRulesTab(content);
  else if (tab === 'permissions') renderPermissionsTab(content);
  else if (tab === 'mcp') {
    renderMcpTab(content, {
      sectionHeader,
      fieldRow,
      toggleSwitch,
      limit: hooks.getConfig().mcpMaxOutputChars,
      onLimit: (mcpMaxOutputChars) => updateField({ mcpMaxOutputChars }).catch(showError),
    });
  }
  else if (tab === 'interface') renderInterfaceTab(content);
}

export const isSettingsModalOpen = () => Boolean($('settings-modal')?.classList.contains('is-open'));

export async function openSettingsModal(tab = activeTab) {
  $('settings-modal')?.classList.add('is-open');
  await renderTab(tab);
}

export function closeSettingsModal() {
  $('settings-modal')?.classList.remove('is-open');
}

export function initSettingsModal(callbacks) {
  hooks = { ...hooks, ...callbacks };
  $('btn-open-settings')?.addEventListener('click', () => openSettingsModal('models').catch(showError));
  $('btn-close-settings')?.addEventListener('click', closeSettingsModal);
  $('settings-modal')?.addEventListener('click', (event) => {
    if (event.target === $('settings-modal')) closeSettingsModal();
  });
  document.querySelectorAll('.settings-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => renderTab(btn.dataset.settingsTab).catch(showError));
  });
}
