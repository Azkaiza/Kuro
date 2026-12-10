// Integrated Apple Music / SMTC Bar in Kuro's header
import { invoke } from '@tauri-apps/api/core';

const POLL_MS = 2200;

let barEl = null;
let pollTimer = null;
let tickTimer = null;
let lastPollAt = 0;
let enabled = true;
let busy = false;
let initialized = false;
let currentArt = null;
let state = {
  active: false,
  app: '',
  title: '',
  artist: '',
  album: '',
  playing: false,
  positionSecs: 0,
  durationSecs: 0,
};

function friendlyAppName(appId) {
  if (!appId) return 'Apple Music';
  const low = appId.toLowerCase();
  if (low.includes('applemusic') || low.includes('itunes')) return 'Apple Music';
  if (low.includes('spotify')) return 'Spotify';
  if (low.includes('chrome')) return 'Chrome';
  if (low.includes('msedge')) return 'Edge';
  if (low.includes('firefox')) return 'Firefox';
  if (low.includes('vlc')) return 'VLC';
  return appId.split('!')[0].split('.').pop() || 'Media';
}

function updateProgressBar() {
  const prog = document.getElementById('music-bar-progress');
  if (!prog) return;
  const elapsed = state.playing && lastPollAt ? (Date.now() - lastPollAt) / 1000 : 0;
  const est = state.positionSecs + elapsed;
  const pct = state.durationSecs > 0 ? Math.min(100, Math.max(0, (est / state.durationSecs) * 100)) : 0;
  prog.style.width = `${pct.toFixed(1)}%`;
}

function renderState() {
  if (!barEl) return;
  const artImg = document.getElementById('music-bar-art');
  const artFallback = document.getElementById('music-bar-art-fallback');
  const titleEl = document.getElementById('music-bar-title');
  const subEl = document.getElementById('music-bar-subtitle');
  const playIcon = document.getElementById('music-bar-play-icon');
  const pauseIcon = document.getElementById('music-bar-pause-icon');

  if (currentArt && artImg && artFallback) {
    artImg.src = currentArt;
    artImg.classList.remove('hidden');
    artFallback.classList.add('hidden');
  } else if (artImg && artFallback) {
    artImg.removeAttribute('src');
    artImg.classList.add('hidden');
    artFallback.classList.remove('hidden');
  }

  const subtitle = state.active
    ? [state.artist, state.album].filter(Boolean).join(' — ') || friendlyAppName(state.app)
    : 'Open Apple Music to connect';

  if (titleEl) titleEl.textContent = state.title || 'Nothing playing';
  if (subEl) subEl.textContent = subtitle;

  const capsule = barEl.querySelector('.music-bar-capsule');
  if (capsule) {
    capsule.title = state.title ? `${state.title} — ${subtitle}` : 'Apple Music / Windows Media';
  }

  if (playIcon) playIcon.classList.toggle('hidden', Boolean(state.playing));
  if (pauseIcon) pauseIcon.classList.toggle('hidden', !state.playing);
  updateProgressBar();
}

function applyPayload(res) {
  if (!res) return;
  state = {
    active: Boolean(res.active),
    app: res.app || '',
    title: res.title || '',
    artist: res.artist || '',
    album: res.album || '',
    playing: Boolean(res.playing),
    positionSecs: Number(res.positionSecs) || 0,
    durationSecs: Number(res.durationSecs) || 0,
  };
  if (res.artworkChanged) {
    currentArt = res.artwork || null;
  }
  lastPollAt = Date.now();
  renderState();
}

async function poll(full = false) {
  if (!enabled || busy) return;
  busy = true;
  try {
    const res = await invoke('media_status', { full });
    applyPayload(res);
  } catch {
    // Silent fallback if SMTC is temporarily unavailable
  } finally {
    busy = false;
  }
}

async function sendAction(action, position) {
  if (busy) return;
  busy = true;
  try {
    const res = await invoke('media_action', { action, position });
    applyPayload(res);
  } catch {
    // Ignore action errors
  } finally {
    busy = false;
  }
}

export function setMusicOrbEnabled(flag) {
  enabled = Boolean(flag);
  if (barEl) {
    barEl.classList.toggle('hidden', !enabled);
    barEl.classList.toggle('flex', enabled);
  }
  if (enabled) {
    if (!pollTimer) {
      poll(true);
      pollTimer = setInterval(() => poll(false), POLL_MS);
    }
    if (!tickTimer) {
      tickTimer = setInterval(() => {
        if (state.playing && state.durationSecs > 0) updateProgressBar();
      }, 500);
    }
  } else {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
      invoke('media_stop').catch(() => {});
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    currentArt = null;
    state = { active: false, app: '', title: '', artist: '', album: '', playing: false };
    renderState();
  }
}

function seek(event) {
  if (!state.active || !(state.durationSecs > 0)) return;
  const box = event.currentTarget.getBoundingClientRect();
  const position = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * state.durationSecs;
  sendAction('seek', position);
}

export function initMusicOrb(initialEnabled = true) {
  barEl = document.getElementById('kuro-music-bar');
  if (!barEl) return;
  if (!initialized) {
    initialized = true;
    document.getElementById('music-bar-prev')?.addEventListener('click', () => sendAction('prev'));
    document.getElementById('music-bar-toggle')?.addEventListener('click', () => sendAction('toggle'));
    document.getElementById('music-bar-next')?.addEventListener('click', () => sendAction('next'));
    const track = document.getElementById('music-bar-progress')?.parentElement;
    track?.classList.add('music-track');
    track?.addEventListener('click', seek);
  }
  setMusicOrbEnabled(initialEnabled);
}
