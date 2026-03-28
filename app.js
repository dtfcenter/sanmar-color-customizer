let catalogs = [];
let currentCatalog = null;
let originalImageData = null;
let currentPrimaryColor = null;
let currentSecondaryColor = null;

// RGB to HSL
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h, s, l = (max + min) / 2;
  if (max === min) {
    h = s = 0;
  } else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  return [h * 360, s, l];
}

// HSL to RGB
function hslToRgb(h, s, l) {
  h /= 360;
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1/3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1/3);
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function hueDist(h1, h2) {
  let d = Math.abs(h1 - h2);
  return d > 180 ? 360 - d : d;
}

function parseHex(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return rgbToHsl(r, g, b);
}

// ============================================================
// MODE 1: Hue Shift - rotates hue, keeps original S and L
// ============================================================
function applyHueShift(pixels, srcHue, hueRange, targetH, targetS, blend) {
  const hueDiff = targetH - srcHue;
  let newH = pixels.h + hueDiff;
  if (newH < 0) newH += 360;
  if (newH >= 360) newH -= 360;

  const satRatio = targetS > 0.01 ? targetS / Math.max(pixels.s, 0.01) : 1;
  let newS = pixels.s * (1 + (satRatio - 1) * 0.5 * blend);
  newS = Math.min(1, Math.max(0, newS));

  return {
    h: pixels.h + (newH - pixels.h) * blend,
    s: pixels.s + (newS - pixels.s) * blend,
    l: pixels.l
  };
}

// ============================================================
// MODE 2: Colorize - replaces H and S with target, keeps L
// Like Photoshop's Colorize
// ============================================================
function applyColorize(pixels, targetH, targetS, targetL, blend) {
  // For very dark/light targets (black/white), also adjust lightness
  let newL = pixels.l;
  if (targetL < 0.15) {
    // Target is black/very dark: push lightness down
    newL = pixels.l * (targetL / 0.5) * 1.5;
    newL = Math.max(0.02, newL);
  } else if (targetL > 0.85) {
    // Target is white/very light: push lightness up, reduce saturation
    newL = pixels.l + (1 - pixels.l) * ((targetL - 0.5) / 0.5) * 0.6;
  }

  return {
    h: pixels.h + (targetH - pixels.h) * blend,
    s: pixels.s + (targetS - pixels.s) * blend,
    l: pixels.l + (newL - pixels.l) * blend
  };
}

// ============================================================
// MODE 3: Hybrid - colorize but preserve some original texture
// ============================================================
function applyHybrid(pixels, srcHue, targetH, targetS, targetL, blend) {
  const textureMix = 0.35; // how much original texture to keep

  // Colorize base
  let newH = targetH;
  let newS = targetS;
  let newL = pixels.l;

  // Adjust L for black/white targets
  if (targetL < 0.15) {
    newL = pixels.l * (targetL / 0.5) * 1.5;
    newL = Math.max(0.02, newL);
  } else if (targetL > 0.85) {
    newL = pixels.l + (1 - pixels.l) * ((targetL - 0.5) / 0.5) * 0.5;
  }

  // Blend saturation with original to preserve texture
  newS = targetS * (1 - textureMix) + pixels.s * textureMix;

  return {
    h: pixels.h + (newH - pixels.h) * blend,
    s: pixels.s + (newS - pixels.s) * blend,
    l: pixels.l + (newL - pixels.l) * blend
  };
}

// ============================================================
// Main apply function
// ============================================================
function applyColors() {
  if (!currentCatalog || !originalImageData) return;

  const canvas = document.getElementById('catalog-canvas');
  const ctx = canvas.getContext('2d');
  const mode = document.getElementById('mode-select').value;
  const scope = document.getElementById('scope-select').value;

  const srcHue = currentCatalog.dominantHue;
  const hueRange = currentCatalog.hueRange || 35;

  // Higher saturation threshold for "products only" to skip background elements
  // Also skip light-colored pixels that are likely background (sky, clouds, etc.)
  const satThreshold = scope === 'products' ? 0.40 : 0.15;
  const lightnessMax = scope === 'products' ? 0.80 : 0.96;

  let primaryH, primaryS, primaryL;
  if (currentPrimaryColor) {
    [primaryH, primaryS, primaryL] = parseHex(currentPrimaryColor);
  }

  let secH, secS, secL;
  if (currentSecondaryColor) {
    [secH, secS, secL] = parseHex(currentSecondaryColor);
  }

  const newData = new ImageData(
    new Uint8ClampedArray(originalImageData.data),
    originalImageData.width,
    originalImageData.height
  );

  const px = newData.data;
  for (let i = 0; i < px.length; i += 4) {
    const [h, s, l] = rgbToHsl(px[i], px[i+1], px[i+2]);

    if (l < 0.06 || l > lightnessMax) continue;

    // PRIMARY COLOR: saturated pixels matching dominant hue
    if (currentPrimaryColor && s >= satThreshold) {
      const dist = hueDist(h, srcHue);
      if (dist <= hueRange) {
        let blend = 1.0;
        if (dist > hueRange * 0.6) {
          blend = 1.0 - (dist - hueRange * 0.6) / (hueRange * 0.4);
        }

        let result;
        if (mode === 'hue-shift') {
          result = applyHueShift({ h, s, l }, srcHue, hueRange, primaryH, primaryS, blend);
        } else if (mode === 'colorize') {
          result = applyColorize({ h, s, l }, primaryH, primaryS, primaryL, blend);
        } else {
          result = applyHybrid({ h, s, l }, srcHue, primaryH, primaryS, primaryL, blend);
        }

        const [nr, ng, nb] = hslToRgb(((result.h % 360) + 360) % 360, Math.min(1, Math.max(0, result.s)), Math.min(1, Math.max(0, result.l)));
        px[i] = nr; px[i+1] = ng; px[i+2] = nb;
        continue;
      }
    }

    // SECONDARY COLOR: gray/low-saturation pixels
    if (currentSecondaryColor && s < 0.15 && l > 0.15 && l < 0.85) {
      // For "products only", skip light grays (likely background/sky/clouds)
      if (scope === 'products' && l > 0.55) continue;

      let result;
      const strength = 0.75;

      if (mode === 'colorize') {
        // Full colorize on grays
        let newL = l;
        if (secL < 0.15) {
          newL = l * 0.3;
        } else if (secL > 0.85) {
          newL = l + (1 - l) * 0.5;
        }
        const [nr, ng, nb] = hslToRgb(secH, secS * strength, newL);
        px[i] = nr; px[i+1] = ng; px[i+2] = nb;
      } else if (mode === 'hue-shift') {
        const [nr, ng, nb] = hslToRgb(secH, secS * strength * 0.7, l);
        px[i] = nr; px[i+1] = ng; px[i+2] = nb;
      } else {
        // Hybrid
        const newS = secS * strength * 0.85;
        let newL = l;
        if (secL < 0.15) newL = l * 0.4;
        else if (secL > 0.85) newL = l + (1 - l) * 0.4;
        const [nr, ng, nb] = hslToRgb(secH, newS, newL);
        px[i] = nr; px[i+1] = ng; px[i+2] = nb;
      }
    }
  }

  ctx.putImageData(newData, 0, 0);
}

// Fit canvas to available space without scroll
function fitCanvas() {
  const canvas = document.getElementById('catalog-canvas');
  const wrap = document.querySelector('.canvas-wrap');
  if (!canvas || !wrap) return;

  const wrapW = wrap.clientWidth - 16;
  const wrapH = wrap.clientHeight - 16;
  const imgRatio = canvas.width / canvas.height;
  const wrapRatio = wrapW / wrapH;

  let displayW, displayH;
  if (imgRatio > wrapRatio) {
    // Image is wider than container
    displayW = wrapW;
    displayH = wrapW / imgRatio;
  } else {
    // Image is taller than container
    displayH = wrapH;
    displayW = wrapH * imgRatio;
  }

  canvas.style.width = Math.floor(displayW) + 'px';
  canvas.style.height = Math.floor(displayH) + 'px';
  canvas.style.position = '';
  canvas.style.top = '';
  canvas.style.left = '';
  canvas.style.transform = '';
}

// Show catalog detail
function showCatalog(catalog) {
  currentCatalog = catalog;
  currentPrimaryColor = null;
  currentSecondaryColor = null;

  document.getElementById('catalog-view').classList.add('hidden');
  document.getElementById('detail-view').classList.remove('hidden');
  document.getElementById('catalog-title').textContent = catalog.label;

  const canvas = document.getElementById('catalog-canvas');
  const ctx = canvas.getContext('2d');

  const wrap = document.querySelector('.canvas-wrap');
  wrap.innerHTML = '<div class="loading">Loading catalog...</div>';

  const img = new Image();
  img.onload = () => {
    wrap.innerHTML = '';
    // Set canvas display size BEFORE adding to DOM to prevent layout expansion
    canvas.style.width = '1px';
    canvas.style.height = '1px';
    wrap.appendChild(canvas);
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    originalImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    requestAnimationFrame(fitCanvas);
  };
  img.src = 'images/' + catalog.file;

  document.getElementById('color-picker').value = '#3366cc';
  document.getElementById('color-picker-2').value = '#808080';
  document.getElementById('mode-select').value = 'colorize';
  document.getElementById('scope-select').value = 'all';
}

// Build thumbnail grid
function buildGrid() {
  const grid = document.getElementById('catalog-grid');
  grid.innerHTML = '';
  catalogs.forEach(cat => {
    const card = document.createElement('div');
    card.className = 'catalog-card';
    card.innerHTML = `
      <img src="images/${cat.file}" alt="${cat.label}" loading="lazy">
      <div class="card-label">${cat.label}</div>
    `;
    card.addEventListener('click', () => showCatalog(cat));
    grid.appendChild(card);
  });
}

// Init
async function init() {
  const resp = await fetch('catalogs.json');
  catalogs = await resp.json();
  buildGrid();

  window.addEventListener('resize', () => {
    if (currentCatalog) fitCanvas();
  });

  document.getElementById('back-btn').addEventListener('click', () => {
    document.getElementById('detail-view').classList.add('hidden');
    document.getElementById('catalog-view').classList.remove('hidden');
    currentCatalog = null;
    originalImageData = null;
    currentPrimaryColor = null;
    currentSecondaryColor = null;
  });

  // Primary color picker
  document.getElementById('color-picker').addEventListener('input', (e) => {
    currentPrimaryColor = e.target.value;
    applyColors();
  });

  // Secondary color picker
  document.getElementById('color-picker-2').addEventListener('input', (e) => {
    currentSecondaryColor = e.target.value;
    applyColors();
  });

  // Primary presets
  document.querySelectorAll('.preset-colors[data-target="primary"] .preset').forEach(p => {
    p.addEventListener('click', () => {
      const color = p.dataset.color;
      document.getElementById('color-picker').value = color;
      currentPrimaryColor = color;
      applyColors();
    });
  });

  // Secondary presets
  document.querySelectorAll('.preset-colors[data-target="secondary"] .preset').forEach(p => {
    p.addEventListener('click', () => {
      const color = p.dataset.color;
      document.getElementById('color-picker-2').value = color;
      currentSecondaryColor = color;
      applyColors();
    });
  });

  // Mode & Scope change
  document.getElementById('mode-select').addEventListener('change', () => {
    if (currentPrimaryColor || currentSecondaryColor) applyColors();
  });
  document.getElementById('scope-select').addEventListener('change', () => {
    if (currentPrimaryColor || currentSecondaryColor) applyColors();
  });

  // Reset
  document.getElementById('reset-btn').addEventListener('click', () => {
    if (originalImageData) {
      const canvas = document.getElementById('catalog-canvas');
      const ctx = canvas.getContext('2d');
      ctx.putImageData(originalImageData, 0, 0);
      document.getElementById('color-picker').value = '#3366cc';
      document.getElementById('color-picker-2').value = '#808080';
      currentPrimaryColor = null;
      currentSecondaryColor = null;
    }
  });
}

init();
