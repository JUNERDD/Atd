const OPAQUE_TOKENS = [
  'background',
  'foreground',
  'card',
  'popover',
  'primary',
  'primary-foreground',
  'secondary',
  'muted',
  'muted-foreground',
  'accent',
  'destructive',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
];
const ALPHA_TOKENS = ['border', 'input', 'ring'];
const ALL_TOKENS = [...OPAQUE_TOKENS, ...ALPHA_TOKENS];

const PRESETS = {
  indigo: {
    light: {
      background: '#fbfbfc',
      foreground: '#1a1b21',
      card: '#ffffff',
      popover: '#ffffff',
      primary: '#5960d0',
      'primary-foreground': '#ffffff',
      secondary: '#f3f4f7',
      muted: '#f3f4f7',
      'muted-foreground': '#5a5d67',
      accent: '#ebecf9',
      destructive: '#c4363d',
      border: '#1a1b2114',
      input: '#1a1b2117',
      ring: '#5960d0',
      'chart-1': '#5960d0',
      'chart-2': '#2c976a',
      'chart-3': '#c59222',
      'chart-4': '#cb464d',
      'chart-5': '#2392aa',
    },
    dark: {
      background: '#0d0e11',
      foreground: '#f3f4f6',
      card: '#131418',
      popover: '#131418',
      primary: '#5960d0',
      'primary-foreground': '#ffffff',
      secondary: '#18191e',
      muted: '#18191e',
      'muted-foreground': '#b5b9c4',
      accent: '#1c1d2d',
      destructive: '#e4605f',
      border: '#ffffff14',
      input: '#ffffff1c',
      ring: '#7a80e2',
      'chart-1': '#7a80e2',
      'chart-2': '#50b185',
      'chart-3': '#e9c25a',
      'chart-4': '#e4605f',
      'chart-5': '#36adc5',
    },
    panelBackground: { tone: { light: 251, dark: 13 }, tint: 'graphite' },
  },
  moss: {
    light: {
      background: '#fcfcf9',
      foreground: '#35372f',
      card: '#ffffff',
      popover: '#fcfcf9',
      primary: '#2a6c4c',
      'primary-foreground': '#ffffff',
      secondary: '#f3f3ee',
      muted: '#f3f3ee',
      'muted-foreground': '#5b5d54',
      accent: '#e9f1ea',
      destructive: '#a54a43',
      border: '#35372f1a',
      input: '#35372f17',
      ring: '#2a6c4c',
      'chart-1': '#2f7656',
      'chart-2': '#628440',
      'chart-3': '#357689',
      'chart-4': '#a67940',
      'chart-5': '#ab6150',
    },
    dark: {
      background: '#141513',
      foreground: '#dad7cb',
      card: '#1a1b18',
      popover: '#1a1b18',
      primary: '#5c9a7b',
      'primary-foreground': '#10110f',
      secondary: '#20211d',
      muted: '#20211d',
      'muted-foreground': '#bcb8aa',
      accent: '#1d2722',
      destructive: '#d07b71',
      border: '#dad7cb17',
      input: '#dad7cb1f',
      ring: '#5c9a7b',
      'chart-1': '#5c9a7b',
      'chart-2': '#8bab69',
      'chart-3': '#579f96',
      'chart-4': '#c49c6c',
      'chart-5': '#cd8f7f',
    },
    panelBackground: { tone: { light: 253, dark: 20 }, tint: 'neutral' },
  },
  nord: {
    light: {
      background: '#f5f7fa',
      foreground: '#242933',
      card: '#ffffff',
      popover: '#f8fafc',
      primary: '#42638a',
      'primary-foreground': '#ffffff',
      secondary: '#e5e9f0',
      muted: '#eceff4',
      'muted-foreground': '#4c566a',
      accent: '#dfe7f1',
      destructive: '#b43d48',
      border: '#2e34401c',
      input: '#2e344020',
      ring: '#4c729c',
      'chart-1': '#5e81ac',
      'chart-2': '#4f8a7c',
      'chart-3': '#b08239',
      'chart-4': '#bf616a',
      'chart-5': '#8b6689',
    },
    dark: {
      background: '#222732',
      foreground: '#eceff4',
      card: '#292f3c',
      popover: '#242934',
      primary: '#88c0d0',
      'primary-foreground': '#1b2029',
      secondary: '#323949',
      muted: '#2e3440',
      'muted-foreground': '#bac4d6',
      accent: '#343e52',
      destructive: '#df7a83',
      border: '#eceff41a',
      input: '#eceff424',
      ring: '#88c0d0',
      'chart-1': '#88c0d0',
      'chart-2': '#a3be8c',
      'chart-3': '#ebcb8b',
      'chart-4': '#d08770',
      'chart-5': '#b48ead',
    },
    panelBackground: { tone: { light: 246, dark: 34 }, tint: 'blue' },
  },
  'warm-paper': {
    light: {
      background: '#faf6ee',
      foreground: '#2b2620',
      card: '#fffdf9',
      popover: '#fcf9f2',
      primary: '#7c4a1d',
      'primary-foreground': '#ffffff',
      secondary: '#f0eadf',
      muted: '#f2ece1',
      'muted-foreground': '#595248',
      accent: '#ede3d2',
      destructive: '#b3382c',
      border: '#2b26201a',
      input: '#2b262020',
      ring: '#8f5928',
      'chart-1': '#8f5928',
      'chart-2': '#466f55',
      'chart-3': '#3b6580',
      'chart-4': '#a04843',
      'chart-5': '#7a5b82',
    },
    dark: {
      background: '#1a1714',
      foreground: '#ece6dc',
      card: '#221e1a',
      popover: '#1f1c18',
      primary: '#d9a566',
      'primary-foreground': '#1a1612',
      secondary: '#2b2621',
      muted: '#28231e',
      'muted-foreground': '#c2b9ac',
      accent: '#342d25',
      destructive: '#e57368',
      border: '#ece6dc1a',
      input: '#ece6dc24',
      ring: '#d9a566',
      'chart-1': '#d9a566',
      'chart-2': '#7fb08e',
      'chart-3': '#7aa8c7',
      'chart-4': '#e08479',
      'chart-5': '#b89ac4',
    },
    panelBackground: { tone: { light: 248, dark: 24 }, tint: 'sand' },
  },
  'high-contrast': {
    light: {
      background: '#ffffff',
      foreground: '#000000',
      card: '#ffffff',
      popover: '#ffffff',
      primary: '#003ea8',
      'primary-foreground': '#ffffff',
      secondary: '#ededed',
      muted: '#f0f0f0',
      'muted-foreground': '#3b3b3b',
      accent: '#e3edff',
      destructive: '#9e0010',
      border: '#0000004d',
      input: '#00000059',
      ring: '#003ea8',
      'chart-1': '#003ea8',
      'chart-2': '#005c38',
      'chart-3': '#7a3b00',
      'chart-4': '#8f0047',
      'chart-5': '#4b1f8c',
    },
    dark: {
      background: '#000000',
      foreground: '#ffffff',
      card: '#0d0d0d',
      popover: '#0a0a0a',
      primary: '#ffd447',
      'primary-foreground': '#000000',
      secondary: '#1c1c1c',
      muted: '#1a1a1a',
      'muted-foreground': '#e4e4e4',
      accent: '#242424',
      destructive: '#ff8585',
      border: '#ffffff59',
      input: '#ffffff66',
      ring: '#ffd447',
      'chart-1': '#ffd447',
      'chart-2': '#75f0b3',
      'chart-3': '#7cc4ff',
      'chart-4': '#ff9ec7',
      'chart-5': '#caa6ff',
    },
    panelBackground: { tone: { light: 255, dark: 0 }, tint: 'neutral' },
  },
};

const clone = (obj) => JSON.parse(JSON.stringify(obj));
let theme = clone(PRESETS.indigo);
let mode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const HEX8 = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

function toLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function parseRgb(hex) {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex) {
  const [r, g, b] = parseRgb(hex);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function ratio(l1, l2) {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function contrastHex(a, b) {
  return ratio(luminance(a), luminance(b));
}

// Mirrors Atd's translucent glass readable-floor check (`contrast.ts`).
function overGlass(textHex, appearance, toneByte) {
  const secLum = luminance(appearance === 'dark' ? '#b4b4b4' : '#636363');
  const limit = appearance === 'dark' ? (secLum + 0.05) / 4.6 - 0.05 : 4.6 * (secLum + 0.05) - 0.05;
  const tLum = luminance(textHex);
  const low = appearance === 'dark' ? 0 : limit;
  const high = appearance === 'dark' ? limit : 1;
  const translucent = tLum >= high ? ratio(tLum, high) : tLum <= low ? ratio(tLum, low) : 1;
  const toneHex = '#' + toneByte.toString(16).padStart(2, '0').repeat(3);
  return Math.min(translucent, ratio(tLum, luminance(toneHex)));
}

function auditMode(appearance) {
  const t = theme[appearance];
  const tone = theme.panelBackground.tone[appearance];
  return [
    { label: 'fg / background', value: contrastHex(t.foreground, t.background) },
    { label: 'fg / card', value: contrastHex(t.foreground, t.card) },
    { label: 'fg / muted', value: contrastHex(t.foreground, t.muted) },
    { label: 'fg / accent', value: contrastHex(t.foreground, t.accent) },
    { label: 'primary text', value: contrastHex(t['primary-foreground'], t.primary) },
    { label: 'muted / background', value: contrastHex(t['muted-foreground'], t.background) },
    { label: 'muted / card', value: contrastHex(t['muted-foreground'], t.card) },
    {
      label: 'muted / glass floor',
      value: overGlass(t['muted-foreground'], appearance, tone),
    },
  ];
}

function blendToward(hex, target, step) {
  const [r, g, b] = parseRgb(hex);
  const [tr, tg, tb] = parseRgb(target);
  const mix = (a, b2) => Math.max(0, Math.min(255, Math.round(a + (b2 - a) * step)));
  return (
    '#' + [mix(r, tr), mix(g, tg), mix(b, tb)].map((n) => n.toString(16).padStart(2, '0')).join('')
  );
}

function autoFixContrast() {
  for (const m of ['light', 'dark']) {
    const t = theme[m];
    const toward = m === 'light' ? '#000000' : '#ffffff';
    const tone = theme.panelBackground.tone[m];
    for (let i = 0; i < 40; i += 1) {
      const minFg = Math.min(
        contrastHex(t.foreground, t.background),
        contrastHex(t.foreground, t.card),
        contrastHex(t.foreground, t.muted),
        contrastHex(t.foreground, t.accent),
        overGlass(t.foreground, m, tone),
      );
      if (minFg >= 4.6) break;
      t.foreground = blendToward(t.foreground, toward, 0.12);
    }
    for (let i = 0; i < 40; i += 1) {
      const minMuted = Math.min(
        contrastHex(t['muted-foreground'], t.background),
        contrastHex(t['muted-foreground'], t.card),
        contrastHex(t['muted-foreground'], t.muted),
        overGlass(t['muted-foreground'], m, tone),
      );
      if (minMuted >= 4.6) break;
      t['muted-foreground'] = blendToward(t['muted-foreground'], toward, 0.12);
    }
    const whiteRatio = contrastHex('#ffffff', t.primary);
    const blackRatio = contrastHex('#101114', t.primary);
    t['primary-foreground'] = whiteRatio >= blackRatio ? '#ffffff' : '#101114';
    for (let i = 0; i < 30; i += 1) {
      if (contrastHex(t['primary-foreground'], t.primary) >= 4.6) break;
      const shift = t['primary-foreground'] === '#ffffff' ? '#000000' : '#ffffff';
      t.primary = blendToward(t.primary, shift, 0.1);
    }
  }
  render();
}

function render() {
  const t = theme[mode];
  document.getElementById('mode-light').classList.toggle('active', mode === 'light');
  document.getElementById('mode-dark').classList.toggle('active', mode === 'dark');
  document.getElementById('editing-mode').textContent = mode;

  const preview = document.getElementById('preview');
  for (const token of ALL_TOKENS) {
    preview.style.setProperty(`--p-${token}`, t[token]);
  }
  const chartSpans = document.querySelectorAll('#chart-bar span');
  for (let i = 0; i < 5; i += 1) {
    chartSpans[i].style.background = t[`chart-${i + 1}`];
  }

  const checks = auditMode(mode);
  const bothMin = Math.min(
    ...auditMode('light').map((c) => c.value),
    ...auditMode('dark').map((c) => c.value),
  );
  const badge = document.getElementById('overall-badge');
  if (bothMin >= 7.0) {
    badge.className = 'badge aaa';
    badge.textContent = `AAA · ${bothMin.toFixed(1)}:1`;
  } else if (bothMin >= 4.5) {
    badge.className = 'badge pass';
    badge.textContent = `AA · ${bothMin.toFixed(1)}:1`;
  } else {
    badge.className = 'badge fail';
    badge.textContent = `FAIL · ${bothMin.toFixed(1)}:1`;
  }

  const contrastGrid = document.getElementById('contrast-grid');
  contrastGrid.innerHTML = '';
  for (const item of checks) {
    const row = document.createElement('div');
    row.className = 'contrast-row';
    const name = document.createElement('span');
    name.className = 'contrast-name';
    name.textContent = item.label;
    const pill = document.createElement('span');
    const grade = item.value >= 7 ? 'aaa' : item.value >= 4.5 ? 'pass' : 'fail';
    pill.className = `badge ${grade}`;
    pill.textContent = `${item.value.toFixed(2)}:1`;
    row.append(name, pill);
    contrastGrid.appendChild(row);
  }

  const tokenGrid = document.getElementById('token-grid');
  tokenGrid.innerHTML = '';
  for (const token of ALL_TOKENS) {
    const allowAlpha = ALPHA_TOKENS.includes(token);
    const item = document.createElement('div');
    item.className = 'token-item';

    const label = document.createElement('label');
    label.textContent = token;

    const wrap = document.createElement('div');
    wrap.className = 'token-inputs';

    const picker = document.createElement('input');
    picker.type = 'color';
    picker.className = 'swatch';
    picker.value = t[token].slice(0, 7);
    picker.setAttribute('aria-label', `${token} color`);

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'hex';
    input.value = t[token];
    input.maxLength = allowAlpha ? 9 : 7;
    input.spellcheck = false;

    picker.addEventListener('input', () => {
      const suffix = allowAlpha && t[token].length === 9 ? t[token].slice(7) : '';
      t[token] = picker.value.toLowerCase() + suffix;
      input.value = t[token];
      renderLiveOnly();
    });

    input.addEventListener('change', () => {
      const val = input.value.trim().toLowerCase();
      const ok = allowAlpha ? HEX8.test(val) : HEX6.test(val);
      if (ok) {
        t[token] = val;
        picker.value = val.slice(0, 7);
        renderLiveOnly();
      } else {
        input.value = t[token];
      }
    });

    wrap.append(picker, input);
    item.append(label, wrap);
    tokenGrid.appendChild(item);
  }

  document.getElementById('panel-tint').value = theme.panelBackground.tint;
  document.getElementById('tone-light').value = String(theme.panelBackground.tone.light);
  document.getElementById('tone-dark').value = String(theme.panelBackground.tone.dark);
  document.getElementById('tone-light-val').textContent = String(theme.panelBackground.tone.light);
  document.getElementById('tone-dark-val').textContent = String(theme.panelBackground.tone.dark);
  document.getElementById('json-out').textContent = JSON.stringify(theme, null, 2);
}

function renderLiveOnly() {
  const t = theme[mode];
  const preview = document.getElementById('preview');
  for (const token of ALL_TOKENS) preview.style.setProperty(`--p-${token}`, t[token]);
  const chartSpans = document.querySelectorAll('#chart-bar span');
  for (let i = 0; i < 5; i += 1) chartSpans[i].style.background = t[`chart-${i + 1}`];

  const checks = auditMode(mode);
  const bothMin = Math.min(
    ...auditMode('light').map((c) => c.value),
    ...auditMode('dark').map((c) => c.value),
  );
  const badge = document.getElementById('overall-badge');
  badge.className = `badge ${bothMin >= 7 ? 'aaa' : bothMin >= 4.5 ? 'pass' : 'fail'}`;
  badge.textContent = `${bothMin >= 7 ? 'AAA' : bothMin >= 4.5 ? 'AA' : 'FAIL'} · ${bothMin.toFixed(1)}:1`;

  const contrastGrid = document.getElementById('contrast-grid');
  contrastGrid.innerHTML = '';
  for (const item of checks) {
    const row = document.createElement('div');
    row.className = 'contrast-row';
    const name = document.createElement('span');
    name.className = 'contrast-name';
    name.textContent = item.label;
    const pill = document.createElement('span');
    pill.className = `badge ${item.value >= 7 ? 'aaa' : item.value >= 4.5 ? 'pass' : 'fail'}`;
    pill.textContent = `${item.value.toFixed(2)}:1`;
    row.append(name, pill);
    contrastGrid.appendChild(row);
  }
  document.getElementById('json-out').textContent = JSON.stringify(theme, null, 2);
}

async function copyThemeJson(text) {
  // Inside Atd's standalone WKWebView (`ai-userapp://`), `isSecureContext` is false so
  // `navigator.clipboard` is unavailable; write through the shell's narrow `atdApp` bridge.
  const atdApp = window.webkit?.messageHandlers?.atdApp;
  if (atdApp && typeof atdApp.postMessage === 'function') {
    try {
      await atdApp.postMessage({
        type: 'call',
        method: 'clipboard.write',
        params: { text },
      });
      return 'copied';
    } catch {
      // Fall through if clipboard consent was declined or the bridge failed.
    }
  }
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      // Fall through to legacy copy / select-all.
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  if (ok) return 'copied';

  const out = document.getElementById('json-out');
  if (out && window.getSelection) {
    const range = document.createRange();
    range.selectNodeContents(out);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return 'selected';
}

document.getElementById('preset').addEventListener('change', (e) => {
  const key = e.target.value;
  if (PRESETS[key]) {
    theme = clone(PRESETS[key]);
    render();
  }
});

document.getElementById('mode-light').addEventListener('click', () => {
  mode = 'light';
  render();
});
document.getElementById('mode-dark').addEventListener('click', () => {
  mode = 'dark';
  render();
});
document.getElementById('btn-fix').addEventListener('click', autoFixContrast);

document.getElementById('panel-tint').addEventListener('change', (e) => {
  theme.panelBackground.tint = e.target.value;
  renderLiveOnly();
});

document.getElementById('tone-light').addEventListener('input', (e) => {
  const n = Math.max(224, Math.min(255, Number(e.target.value) || 248));
  theme.panelBackground.tone.light = n;
  document.getElementById('tone-light-val').textContent = String(n);
  renderLiveOnly();
});

document.getElementById('tone-dark').addEventListener('input', (e) => {
  const n = Math.max(0, Math.min(64, Number(e.target.value) || 20));
  theme.panelBackground.tone.dark = n;
  document.getElementById('tone-dark-val').textContent = String(n);
  renderLiveOnly();
});

document.getElementById('btn-copy').addEventListener('click', async () => {
  const text = JSON.stringify(theme, null, 2);
  const status = document.getElementById('copy-status');
  const outcome = await copyThemeJson(text);
  status.textContent = outcome === 'copied' ? 'Copied to clipboard' : 'Selected — press ⌘C to copy';
  setTimeout(() => {
    status.textContent = '';
  }, 2400);
});

render();
