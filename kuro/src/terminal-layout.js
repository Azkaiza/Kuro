// Paneles de una pestaña de terminal y perfil por defecto. Sin DOM, para poder probarlo.

export const MAX_PANES = 3;
export const MIN_SHARE = 0.15;
export const RESIZE_DEBOUNCE = 50;

/** `sizes` son fracciones del ancho y suman 1. Cada operación devuelve un estado nuevo. */
export const createLayout = (pane) => ({ panes: [pane], sizes: [1], focus: 0 });

export const focusedPane = (layout) => layout.panes[layout.focus] ?? null;

export function splitPane(layout, pane) {
  if (layout.panes.length >= MAX_PANES) return layout;
  const at = layout.focus + 1;
  const panes = [...layout.panes.slice(0, at), pane, ...layout.panes.slice(at)];
  return { panes, sizes: panes.map(() => 1 / panes.length), focus: at };
}

/** El hueco pasa al vecino. Devuelve `null` si no queda ningún panel. */
export function removePane(layout, pane) {
  const index = layout.panes.indexOf(pane);
  if (index < 0) return layout;
  const panes = layout.panes.filter((_, i) => i !== index);
  if (!panes.length) return null;
  const heir = index ? index - 1 : 0;
  const sizes = layout.sizes.filter((_, i) => i !== index).map((size, i) => (i === heir ? size + layout.sizes[index] : size));
  const focus = index === layout.focus ? heir : layout.focus - (index < layout.focus ? 1 : 0);
  return { panes, sizes, focus };
}

export function focusPane(layout, pane) {
  const focus = layout.panes.indexOf(pane);
  return focus < 0 || focus === layout.focus ? layout : { ...layout, focus };
}

export function focusStep(layout, delta) {
  const count = layout.panes.length;
  return { ...layout, focus: (((layout.focus + delta) % count) + count) % count };
}

/** Mueve el divisor que hay a la derecha del panel `divider`; ninguno baja de `min`. */
export function resizeDivider(layout, divider, delta, min = MIN_SHARE) {
  if (divider < 0 || divider >= layout.panes.length - 1 || !Number.isFinite(delta)) return layout;
  const left = layout.sizes[divider];
  const total = left + layout.sizes[divider + 1];
  const floor = Math.min(min, total / 2);
  const next = Math.min(Math.max(left + delta, floor), total - floor);
  const sizes = layout.sizes.map((size, i) => (i === divider ? next : i === divider + 1 ? total - next : size));
  return { ...layout, sizes };
}

/**
 * `terminal.defaultProfile`, o el antiguo `terminalShell`, si siguen existiendo;
 * si no, PowerShell 7, Windows PowerShell o lo primero que haya.
 */
export function resolveDefaultProfile(profiles, settings = {}) {
  const has = (id) => Boolean(id) && profiles.some((profile) => profile.id === id);
  const found = [settings['terminal.defaultProfile'], settings.terminalShell, 'pwsh', 'powershell'].find(has);
  return found ?? profiles[0]?.id ?? 'auto';
}

export function debounce(fn, wait) {
  let timer = null;
  const later = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  later.cancel = () => clearTimeout(timer);
  return later;
}
