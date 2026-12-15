// Pestaña "MCP Servers" de Settings: estado, activar/desactivar, confianza y stderr.

import { invoke } from '@tauri-apps/api/core';
import * as docs from './documents.js';
import { mcpOutputLimit } from './mcp-helpers.js';
import * as ui from './ui.js';

const { el, showError } = ui;

const STATUS_COLOR = { Running: 'text-primary', Stopped: 'text-slate-muted', Error: 'text-vermilion', 'Not Found': 'text-vermilion', Untrusted: 'text-vermilion' };
const BUTTON = 'btn-tactile px-3 py-1 rounded-full border border-hairline hover:border-primary font-label text-label-sm text-on-surface cursor-pointer';
const CODE = 'font-code text-code-sm bg-surface-paper p-2.5 rounded overflow-auto max-h-48 whitespace-pre-wrap break-all select-text text-on-surface';

function button(label, run) {
  const node = el('button', BUTTON, label);
  node.type = 'button';
  node.addEventListener('click', () => run(node).catch(showError));
  return node;
}

export function renderMcpTab(container, { sectionHeader, fieldRow, toggleSwitch, limit, onLimit }) {
  const root = () => docs.workspace.roots[0]?.path ?? null;
  const body = el('div', 'space-y-3');

  const input = el('input', 'w-24 bg-surface-paper border border-hairline rounded-lg px-2 py-1 font-code text-code-sm text-on-surface focus:outline-none focus:border-primary');
  input.type = 'number';
  input.min = '500';
  input.max = '20000';
  input.step = '500';
  input.value = String(mcpOutputLimit(limit));
  input.setAttribute('aria-label', 'Tool output limit in characters');
  input.addEventListener('change', () => {
    const value = mcpOutputLimit(Number(input.value));
    input.value = String(value);
    onLimit(value);
  });

  container.append(
    sectionHeader('MCP Servers', 'Local tool servers over stdio. Kuro runs commands you already have; it never installs them.'),
    fieldRow('Tool output limit', 'Characters of each result sent to the model. The rest is cut with a notice.', input),
    body,
  );

  async function act(command, args) {
    render(await invoke(command, { root: root(), ...args }));
  }

  function serverCard(server) {
    const card = el('div', 'p-3 rounded-lg border border-hairline bg-surface-paper space-y-2');
    const head = el('div', 'flex items-center justify-between gap-3');
    const title = el('div', 'min-w-0 flex items-baseline gap-2 flex-wrap');
    title.append(
      el('span', 'font-label text-label-sm font-semibold text-on-surface break-all', server.name),
      el('span', 'font-telemetry text-telemetry text-slate-ink uppercase', server.source),
      el('span', `font-telemetry text-telemetry uppercase ${STATUS_COLOR[server.status] ?? ''}`, server.status),
      el('span', 'font-telemetry text-telemetry text-slate-muted', `${server.tools} ${server.tools === 1 ? 'tool' : 'tools'}`),
    );
    const toggle = toggleSwitch(server.enabled, (enabled) => act('mcp_toggle_server', { id: server.id, enabled }).catch(showError));
    toggle.setAttribute('aria-label', `Enable ${server.name}`);
    head.append(title, toggle);
    card.append(head, el('p', 'font-code text-code-sm text-slate-ink break-all', server.commandLine));
    if (server.detail) card.append(el('p', 'font-body text-[11px] text-vermilion break-words', server.detail));

    const logs = el('pre', `${CODE} hidden`);
    const actions = el('div', 'flex items-center gap-2');
    actions.append(
      button('Restart', async (node) => {
        node.disabled = true;
        await act('mcp_restart_server', { id: server.id });
      }),
      button('stderr', async () => {
        if (logs.classList.toggle('hidden')) return;
        logs.textContent = (await invoke('mcp_get_logs', { id: server.id })) || '(empty)';
        logs.scrollTop = logs.scrollHeight;
      }),
    );
    card.append(actions, logs);
    return card;
  }

  function trustCard(listing) {
    const card = el('div', 'p-3 rounded-lg border border-vermilion space-y-2');
    const commands = listing.servers.filter((s) => s.source === 'Workspace').map((s) => `${s.name}: ${s.commandLine}`);
    card.append(
      el('p', 'font-label text-label-sm font-semibold text-on-surface', 'Workspace servers are blocked'),
      el('p', 'font-body text-[11px] text-slate-ink', '.kuro/mcp.json runs programs on this computer. Read it before trusting it.'),
      el('pre', CODE, listing.projectConfig),
      button('Trust and Run', async () => {
        const project = root();
        const yes = await ui.confirmAction(
          'Run the MCP servers of this folder?',
          `${commands.join(' · ')} — Only allow it for folders you trust: ${project}`,
          'Trust and Run',
          { safe: true },
        );
        if (!yes) return;
        await invoke('mcp_trust', { root: project, seen: listing.projectConfig });
        await load();
      }),
    );
    return card;
  }

  function render(listing) {
    const nodes = listing.errors.map((error) => el('p', 'font-body text-body-sm text-vermilion break-words', error));
    if (listing.projectConfig && !listing.projectTrusted) nodes.push(trustCard(listing));
    nodes.push(...listing.servers.map(serverCard));
    if (!listing.servers.length) {
      nodes.push(el('p', 'font-body text-body-sm text-slate-ink', 'No servers configured. Add them under "mcpServers" in one of these files:'));
    }
    nodes.push(el('p', 'font-code text-code-sm text-slate-muted break-all select-text', `${listing.userConfigPath} · <folder>\\.kuro\\mcp.json`));
    body.replaceChildren(...nodes);
  }

  /** Primero muestra lo que hay; después arranca los activados y refresca. */
  async function load() {
    render(await invoke('mcp_list_servers', { root: root() }));
    await invoke('mcp_list_tools', { root: root() });
    render(await invoke('mcp_list_servers', { root: root() }));
  }

  body.append(el('p', 'font-body text-body-sm text-slate-ink', 'Loading…'));
  load().catch(showError);
}
