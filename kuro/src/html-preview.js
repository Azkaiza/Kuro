// Vista previa de HTML: resuelve los recursos locales y los incrusta como `data:`,
// para no necesitar servidor ni red. Sin DOM, para poder probarlo.

export const SANDBOX = 'allow-scripts allow-forms allow-modals';
export const REFRESH_DEBOUNCE = 300;
export const VIEWPORTS = { desktop: 1280, tablet: 768, mobile: 375 };
const MAX_IMPORT_DEPTH = 5;

const TYPES = {
  css: 'text/css;charset=utf-8', js: 'text/javascript;charset=utf-8', mjs: 'text/javascript;charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};

export const isHtmlName = (name) => /\.html?$/i.test(name ?? '');

/** Relativa o desde la raíz del proyecto; nada con esquema (`https:`, `data:`, `C:`) ni `//`. */
export const isLocalRef = (href) => Boolean(href) && !/^\s*([a-z][a-z0-9+.-]*:|\/\/|\\\\|#|\?)/i.test(href);

const dirOf = (path) => path.slice(0, path.lastIndexOf('\\'));

/** Ruta de Windows del recurso, o `null` si no es local. Rust vuelve a comprobar el acceso. */
export function resolveRef(fromFile, href, root = null) {
  if (!fromFile || !isLocalRef(href)) return null;
  let clean = href.trim().replace(/[?#].*$/, '');
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Un `%` suelto se deja tal cual.
  }
  const fromRoot = /^[\\/]/.test(clean);
  const parts = (fromRoot ? (root ?? dirOf(fromFile)) : dirOf(fromFile)).split('\\');
  for (const part of clean.split(/[\\/]+/)) {
    if (part === '..') {
      if (parts.length > 1) parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  const path = parts.join('\\');
  return /^[a-z]:\\/i.test(path) ? path : null;
}

function toDataUrl(path, bytes) {
  const type = TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
  if (!type) return null;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

async function replaceAsync(text, pattern, replace) {
  const matches = [...text.matchAll(pattern)];
  const results = await Promise.all(matches.map((match) => replace(match)));
  let out = '';
  let last = 0;
  matches.forEach((match, i) => {
    out += text.slice(last, match.index) + results[i];
    last = match.index + match[0].length;
  });
  return out + text.slice(last);
}

const CSS_REF = /\/\*[\s\S]*?\*\/|(@import\s+)(?:url\(\s*)?(["']?)([^"')\s;]+)\2\s*\)?|url\(\s*(["']?)([^"')]+)\4\s*\)/gi;
const TOKEN = /<!--[\s\S]*?-->|<script\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/script\s*>|<style\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/style\s*>|<(?:link|img|source|video|audio)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const OPEN_TAG = /^<([a-z]+)\b(?:"[^"]*"|'[^']*'|[^'">])*>/i;

const attribute = (name) => new RegExp(`(\\s${name}\\s*=\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
const valueOf = (match) => (match?.[2] ?? match?.[3] ?? match?.[4] ?? '').replaceAll('&amp;', '&');

/** Teclas que recargarían la app entera y posición de la página entre recargas. */
function guard([x, y]) {
  return `<script>(()=>{addEventListener('keydown',(e)=>{const k=e.key.toLowerCase();if(k==='f5'||k==='f7'||k==='f3'||((e.ctrlKey||e.metaKey)&&'rpsfguhj'.includes(k)))e.preventDefault()},true);addEventListener('load',()=>{scrollTo(${Number(x) || 0},${Number(y) || 0});addEventListener('scroll',()=>parent.postMessage({kuroPreviewScroll:[scrollX,scrollY]},'*'),{passive:true})})})()</script>`;
}

/** Detrás de `<head>` (o del doctype) para no dejar la página en modo quirks. */
function inject(html, snippet) {
  const at = [/<head(\s[^>]*)?>/i, /<html(\s[^>]*)?>/i, /<!doctype[^>]*>/i].map((pattern) => pattern.exec(html)).find(Boolean);
  const cut = at ? at.index + at[0].length : 0;
  return html.slice(0, cut) + snippet + html.slice(cut);
}

/**
 * `loadAsset(ruta)` devuelve los bytes. `assets` son todas las rutas locales citadas,
 * existan o no, para vigilarlas; `missing`, las que no se pudieron leer.
 */
export async function buildPreviewHtml({ source, docPath = null, root = null, loadAsset, scroll = [0, 0] }) {
  const assets = new Set();
  const missing = new Set();
  const cache = new Map();
  const load = (path) => {
    if (!cache.has(path)) cache.set(path, loadAsset(path));
    return cache.get(path);
  };

  async function dataUrl(href, from, depth = 0) {
    const path = resolveRef(from, href, root);
    if (!path) return null;
    assets.add(path);
    try {
      let bytes = await load(path);
      if (/\.css$/i.test(path) && depth < MAX_IMPORT_DEPTH) {
        const css = await rewriteCss(new TextDecoder().decode(bytes), path, depth + 1);
        bytes = new TextEncoder().encode(css);
      }
      return toDataUrl(path, bytes);
    } catch {
      missing.add(href);
      return null;
    }
  }

  const rewriteCss = (css, from, depth) =>
    replaceAsync(css, CSS_REF, async ([all, atImport, , imported, , url]) => {
      const href = imported ?? url;
      if (!href) return all;
      const data = await dataUrl(href, from, depth);
      if (!data) return all;
      return `${atImport ?? ''}url("${data}")`;
    });

  async function rewriteAttribute(tag, name) {
    const pattern = attribute(name);
    const match = pattern.exec(tag);
    if (!match) return tag;
    const data = await dataUrl(valueOf(match), docPath);
    return data ? tag.replace(pattern, () => `${match[1]}"${data}"`) : tag;
  }

  const html = await replaceAsync(source, TOKEN, async ([token]) => {
    if (token.startsWith('<!--')) return token;
    const open = OPEN_TAG.exec(token);
    const tag = open[1].toLowerCase();
    const rest = token.slice(open[0].length);
    if (tag === 'style') {
      const end = rest.lastIndexOf('</');
      return open[0] + (await rewriteCss(rest.slice(0, end), docPath, 0)) + rest.slice(end);
    }
    if (tag === 'link') {
      return /\b(stylesheet|icon)\b/i.test(valueOf(attribute('rel').exec(token))) ? rewriteAttribute(token, 'href') : token;
    }
    return (await rewriteAttribute(await rewriteAttribute(open[0], 'src'), 'poster')) + rest;
  });

  return { html: inject(html, guard(scroll)), assets: [...assets], missing: [...missing] };
}

/** `changed` son las rutas en minúsculas que manda el vigilante de disco. */
export function touchesPreview(changed, assets) {
  const known = new Set(assets.map((path) => path.toLowerCase()));
  return changed.some((path) => known.has(path.toLowerCase()));
}

/** El iframe mide lo que el dispositivo y se reduce si no cabe en el panel. */
export function fitViewport(device, width, height) {
  const target = VIEWPORTS[device] ?? VIEWPORTS.desktop;
  const scale = width > 0 ? Math.min(1, width / target) : 1;
  return { width: target, height: height / scale, scale, left: Math.max(0, (width - target * scale) / 2) };
}

/** Recarga agrupada: `changed` respeta el interruptor de auto-recarga; `now` no. */
export function createRefresher(render, wait = REFRESH_DEBOUNCE) {
  let timer = null;
  let auto = true;
  let stale = false;
  const cancel = () => clearTimeout(timer);
  const now = () => {
    cancel();
    stale = false;
    render();
  };
  return {
    now,
    cancel,
    changed() {
      stale = true;
      cancel();
      if (auto) timer = setTimeout(now, wait);
    },
    setAuto(value) {
      auto = value;
      if (!auto) cancel();
      else if (stale) now();
    },
    get auto() {
      return auto;
    },
  };
}
