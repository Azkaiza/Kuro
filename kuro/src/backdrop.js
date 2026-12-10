// Motor de apariencia avanzada: colores personalizados, contraste, tipografía,
// imágenes/GIFs de fondo (guardados en IndexedDB) y 5 animaciones ASCII en canvas.

const DB_NAME = 'kuro-media';
const STORE = 'wallpapers';
const WALLPAPER_KEY = 'current';
const ASCII_KEY = 'custom_ascii';

export const ASCII_DEFAULTS = {
  matrix: '01アイウエオカキクケコ#@*+:',
  stars: '.*+·•✦✧',
  waves: ' .:-=+*#%@',
  plasma: ' .,:;i1tfLCG08@',
  snow: '*·•❄.+°',
  pagoda: '.*~+v\'',
  redwood: '|/\\:.·',
  custom: '  _  __                 \n | |/ /_   _ _ __ ___  \n | \' /| | | | \'__/ _ \\ \n | . \\| |_| | | | (_) |\n |_|\\_\\\\__,_|_|  \\___/ ',
};

let rafId = null;
let resizeHandler = null;
let currentUrl = null;
let activeCfg = null;

/* ---------- IndexedDB para Imágenes y GIFs ---------- */
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDelete(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbGet(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveWallpaperFile(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  await dbPut(WALLPAPER_KEY, dataUrl);
}
export const clearWallpaperFile = () => dbDelete(WALLPAPER_KEY);
const loadWallpaperData = () => dbGet(WALLPAPER_KEY);

export function parseAsciiAnimation(rawText) {
  const text = String(rawText ?? '').replaceAll('\r\n', '\n');
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.frames) ? parsed.frames : null;
      if (list?.length) {
        const frames = list.map((f) => String(f)).filter((f) => f.trim().length > 0);
        if (frames.length) {
          return { frames, fps: Number(parsed?.fps) || 8, raw: frames.join('\n---\n') };
        }
      }
    } catch {
      // Fallback a texto plano
    }
  }
  const parts = text
    .split(/\n(?:---+|===+|FRAME(?:\s+\d+)?)\n/i)
    .map((s) => s.replace(/^\n+|\n+$/g, ''))
    .filter((s) => s.length > 0);
  const frames = parts.length ? parts : [ASCII_DEFAULTS.custom];
  return { frames, fps: 8, raw: frames.join('\n---\n') };
}

export async function saveCustomAscii(rawText) {
  const data = parseAsciiAnimation(rawText);
  await dbPut(ASCII_KEY, data);
  return data;
}

export const clearCustomAscii = () => dbDelete(ASCII_KEY);
export const loadCustomAscii = () => dbGet(ASCII_KEY);

/* ---------- Aplicación de colores, contraste y fuente ---------- */
function applyColorOverrides(cfg) {
  const root = document.documentElement;
  const setOrClear = (varName, val) => {
    if (val && /^#[0-9a-fA-F]{6}$/.test(val.trim())) root.style.setProperty(varName, val.trim());
    else root.style.removeProperty(varName);
  };
  setOrClear('--bg-surface', cfg.customBg);
  setOrClear('--bg-paper', cfg.customBg);
  setOrClear('--text-primary', cfg.customFg);
  setOrClear('--text-code', cfg.customFg);
  setOrClear('--btn-primary-bg', cfg.customAccent);
  setOrClear('--accent-vermilion', cfg.customAccent);

  root.setAttribute('data-contrast', cfg.contrast === 'strong' ? 'strong' : 'default');
  if (cfg.uiFont && cfg.uiFont !== 'Inter') root.style.setProperty('--ui-font', cfg.uiFont);
  else root.style.removeProperty('--ui-font');

  if (cfg.uiFontSize && cfg.uiFontSize !== 13) root.style.setProperty('--ui-font-size', `${cfg.uiFontSize}px`);
  else root.style.removeProperty('--ui-font-size');
}

/* ---------- 5 Animaciones ASCII ---------- */
function stopAscii() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler);
    resizeHandler = null;
  }
  const canvas = document.getElementById('kuro-bg-canvas');
  if (canvas) {
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.classList.add('hidden');
  }
}

async function startAscii(cfg) {
  stopAscii();
  const canvas = document.getElementById('kuro-bg-canvas');
  if (!canvas) return;
  canvas.classList.remove('hidden');
  const ctx = canvas.getContext('2d');

  const style = cfg.asciiType || 'matrix';
  const customData = style === 'custom' ? (await loadCustomAscii()) ?? parseAsciiAnimation(ASCII_DEFAULTS.custom) : null;
  if (activeCfg !== cfg) return;
  const chars = (cfg.asciiChars && cfg.asciiChars.length ? cfg.asciiChars : ASCII_DEFAULTS[style] || ASCII_DEFAULTS.matrix);
  const fontSize = Math.max(10, Math.min(26, Number(cfg.asciiSize) || 14));
  const speed = Math.max(0.2, Math.min(2.5, Number(cfg.asciiSpeed) || 1));
  const opacity = Math.max(0.04, Math.min(0.75, Number(cfg.bgOpacity) || 0.18));
  const color = cfg.asciiColor && /^#[0-9a-fA-F]{6}$/.test(cfg.asciiColor)
    ? cfg.asciiColor
    : getComputedStyle(document.documentElement).getPropertyValue('--accent-vermilion').trim() || '#88A9C3';

  canvas.style.opacity = String(opacity);

  let cols = 0;
  let rows = 0;
  let drops = [];
  let particles = [];

  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    cols = Math.max(1, Math.ceil(canvas.width / fontSize));
    rows = Math.max(1, Math.ceil(canvas.height / fontSize));
    drops = Array.from({ length: cols }, () => Math.random() * rows);
    particles = Array.from({ length: Math.min(180, Math.floor((cols * rows) / 14)) }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.8,
      vy: 0.4 + Math.random() * 1.4,
      z: 0.3 + Math.random() * 0.9,
      ch: chars[Math.floor(Math.random() * chars.length)],
    }));
  };
  resize();
  resizeHandler = resize;
  window.addEventListener('resize', resize);

  let t = 0;
  let lastFrame = 0;

  const draw = (now) => {
    rafId = requestAnimationFrame(draw);
    if (document.hidden) return;
    if (now - lastFrame < 33) return; // ~30 fps suave y bajo consumo
    const dt = Math.min(0.08, (now - lastFrame) / 1000 || 0.033);
    lastFrame = now;
    t += dt * speed;

    ctx.font = `${fontSize}px "Source Code Pro", ui-monospace, monospace`;
    ctx.textBaseline = 'top';

    if (style === 'matrix') {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.09)';
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = color;
      for (let i = 0; i < cols; i += 1) {
        const ch = chars[Math.floor(Math.random() * chars.length)];
        ctx.fillText(ch, i * fontSize, drops[i] * fontSize);
        drops[i] += 0.45 * speed;
        if (drops[i] * fontSize > canvas.height && Math.random() > 0.97) drops[i] = 0;
      }
      return;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;

    if (style === 'stars') {
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      for (const p of particles) {
        const dx = (p.x - cx) * (1 + 0.012 * speed * p.z);
        const dy = (p.y - cy) * (1 + 0.012 * speed * p.z);
        p.x = cx + dx;
        p.y = cy + dy;
        if (p.x < 0 || p.x > canvas.width || p.y < 0 || p.y > canvas.height) {
          p.x = cx + (Math.random() - 0.5) * canvas.width * 0.4;
          p.y = cy + (Math.random() - 0.5) * canvas.height * 0.4;
        }
        ctx.globalAlpha = Math.min(1, 0.35 + p.z * 0.65);
        ctx.fillText(p.ch, p.x, p.y);
      }
      ctx.globalAlpha = 1;
      return;
    }

    if (style === 'waves') {
      const stepX = fontSize * 1.1;
      const stepY = fontSize * 1.25;
      for (let y = 0; y < canvas.height; y += stepY) {
        for (let x = 0; x < canvas.width; x += stepX) {
          const v = Math.sin(x * 0.014 + t * 1.8) + Math.cos(y * 0.02 - t * 1.2);
          const idx = Math.floor(((v + 2) / 4) * (chars.length - 1));
          const ch = chars[Math.max(0, Math.min(chars.length - 1, idx))];
          if (ch !== ' ') ctx.fillText(ch, x, y);
        }
      }
      return;
    }

    if (style === 'plasma') {
      const stepX = fontSize * 1.2;
      const stepY = fontSize * 1.3;
      for (let y = 0; y < canvas.height; y += stepY) {
        for (let x = 0; x < canvas.width; x += stepX) {
          const nx = x / 110;
          const ny = y / 110;
          const v = Math.sin(nx + t) + Math.sin(ny - t * 0.7) + Math.sin((nx + ny) * 0.7 + t * 0.5) + Math.cos(Math.hypot(nx - 3, ny - 2) - t);
          const norm = (v + 4) / 8;
          const idx = Math.floor(norm * (chars.length - 1));
          const ch = chars[Math.max(0, Math.min(chars.length - 1, idx))];
          if (ch !== ' ') ctx.fillText(ch, x, y);
        }
      }
      return;
    }

    if (style === 'custom' && customData) {
      const frames = customData.frames;
      const fps = (customData.fps || 8) * speed;
      const frameIdx = Math.floor(t * (fps / speed)) % frames.length;
      const lines = frames[frameIdx].split('\n');
      const lineHeight = fontSize * 1.25;
      const maxChars = Math.max(1, ...lines.map((l) => l.length));
      const blockW = maxChars * fontSize * 0.62;
      const blockH = lines.length * lineHeight;
      const layout = cfg.asciiLayout || 'center';

      if (layout === 'tile') {
        const gapX = blockW + fontSize * 3;
        const gapY = blockH + fontSize * 2;
        for (let oy = fontSize; oy < canvas.height; oy += gapY) {
          for (let ox = fontSize; ox < canvas.width; ox += gapX) {
            lines.forEach((line, i) => ctx.fillText(line, ox, oy + i * lineHeight));
          }
        }
      } else if (layout === 'scroll') {
        const offsetX = ((t * 45) % (canvas.width + blockW)) - blockW;
        const y0 = Math.max(fontSize, (canvas.height - blockH) / 2);
        lines.forEach((line, i) => ctx.fillText(line, offsetX, y0 + i * lineHeight));
      } else {
        const x0 = Math.max(fontSize, (canvas.width - blockW) / 2);
        const y0 = Math.max(fontSize, (canvas.height - blockH) / 2);
        lines.forEach((line, i) => ctx.fillText(line, x0, y0 + i * lineHeight));
      }
      return;
    }

    if (style === 'pagoda') {
      const pagoda = [
        '        /\\        ',
        '       /  \\       ',
        '     _/____\\_     ',
        '    /________\\    ',
        '      |    |      ',
        '   __/______\\__   ',
        '  /____________\\  ',
        '     |  []  |     ',
        '  ___|______|___  ',
        ' /______________\\ ',
        '   |   ____   |   ',
        ' __|__|____|__|__ ',
      ];
      const lh = fontSize * 1.15;
      const pw = 18 * fontSize * 0.62;
      const px = Math.max(fontSize, canvas.width - pw - fontSize * 3);
      const py = Math.max(fontSize, canvas.height - pagoda.length * lh - fontSize * 2);
      ctx.globalAlpha = 0.85;
      pagoda.forEach((line, i) => ctx.fillText(line, px, py + i * lh));

      // Hojas de arce cayendo con brisa
      for (const p of particles) {
        p.y += p.vy * speed * 1.1;
        p.x += Math.sin(t * 1.2 + p.y * 0.02) * 0.9 * speed + 0.25 * speed;
        if (p.y > canvas.height) {
          p.y = -fontSize;
          p.x = Math.random() * canvas.width;
        }
        if (p.x > canvas.width + fontSize) p.x = -fontSize;
        ctx.globalAlpha = 0.35 + p.z * 0.65;
        ctx.fillText(p.ch, p.x, p.y);
      }
      ctx.globalAlpha = 1;
      return;
    }

    if (style === 'redwood') {
      const stepX = fontSize * 1.15;
      const stepY = fontSize * 1.25;
      const colsCount = Math.ceil(canvas.width / stepX);
      for (let c = 0; c < colsCount; c += 1) {
        const isTrunk = c % 9 === 2 || c % 9 === 3 || c % 14 === 8;
        const isCanopy = !isTrunk && (c % 5 === 0 || c % 7 === 1);
        for (let r = 0; r * stepY < canvas.height; r += 1) {
          const x = c * stepX;
          const y = r * stepY;
          if (isTrunk && r > 2) {
            ctx.globalAlpha = 0.65;
            ctx.fillText(r % 2 === 0 ? '|' : '#', x, y);
          } else if (isCanopy && r < 5) {
            ctx.globalAlpha = 0.55;
            ctx.fillText(r % 2 === 0 ? '^' : '*', x, y);
          } else {
            // Rayos de luz diagonales filtrándose entre los árboles
            const beam = Math.sin((c * 0.45 - r * 0.22) + t * 0.8);
            if (beam > 0.68) {
              ctx.globalAlpha = 0.25 + (beam - 0.68) * 1.8;
              ctx.fillText(beam > 0.86 ? '\\' : ':', x, y);
            }
          }
        }
      }
      ctx.globalAlpha = 1;
      return;
    }

    // snow
    for (const p of particles) {
      p.y += p.vy * speed * 1.4;
      p.x += Math.sin(t + p.y * 0.015) * 0.6 * speed + p.vx * 0.3;
      if (p.y > canvas.height) {
        p.y = -fontSize;
        p.x = Math.random() * canvas.width;
      }
      if (p.x < -fontSize) p.x = canvas.width;
      if (p.x > canvas.width + fontSize) p.x = -fontSize;
      ctx.globalAlpha = 0.4 + p.z * 0.6;
      ctx.fillText(p.ch, p.x, p.y);
    }
    ctx.globalAlpha = 1;
  };

  rafId = requestAnimationFrame(draw);
}

/* ---------- Entrada principal ---------- */
export async function applyAppearance(cfg) {
  activeCfg = cfg;
  applyColorOverrides(cfg);

  const glassPx = typeof cfg.glassBlur === 'number' ? Math.max(0, Math.min(24, cfg.glassBlur)) : 12;
  document.documentElement.style.setProperty('--glass-blur', `${glassPx}px`);

  const imgEl = document.getElementById('kuro-bg-image');
  const hasBg = cfg.bgType === 'image' || cfg.bgType === 'ascii';
  document.body.classList.toggle('has-custom-bg', hasBg);

  if (cfg.bgType === 'ascii') {
    if (imgEl) {
      imgEl.removeAttribute('src');
      imgEl.classList.add('hidden');
    }
    startAscii(cfg);
    return;
  }

  stopAscii();

  if (cfg.bgType === 'image' && imgEl) {
    const data = await loadWallpaperData();
    if (activeCfg !== cfg) return;
    if (data) {
      let src = null;
      if (typeof data === 'string') {
        src = data;
      } else if (data instanceof Blob) {
        if (currentUrl) URL.revokeObjectURL(currentUrl);
        currentUrl = URL.createObjectURL(data);
        src = currentUrl;
      }
      if (src && src.startsWith('data:')) {
        imgEl.onload = () => imgEl.classList.remove('hidden');
        imgEl.onerror = () => {
          imgEl.classList.add('hidden');
          imgEl.removeAttribute('src');
        };
        imgEl.style.opacity = String(Math.max(0.08, Math.min(1, Number(cfg.bgOpacity) || 0.35)));
        imgEl.style.filter = cfg.bgBlur ? `blur(${Number(cfg.bgBlur)}px)` : 'none';
        imgEl.src = src;
        return;
      }
    }
  }

  if (imgEl) {
    imgEl.removeAttribute('src');
    imgEl.classList.add('hidden');
  }
  document.body.classList.remove('has-custom-bg');
}
