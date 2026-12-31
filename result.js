import { getCapture, getFrame, saveCapture } from './db.js';
import { buildPdf } from './pdf.js';
import { loadSettings, PAPER } from './settings.js';
import { shapeSvg, drawShape, moveShape, isTiny, textSize } from './shapes.js';

// A canvas that is too large fails silently, so very long images are split
// into several pieces that each stay within these limits.
const MAX_TILE_SIDE = 32000;
const MAX_TILE_AREA = 80_000_000;
const JPEG_QUALITY = 0.92;
const COPY_PIXEL_LIMIT = 25_000_000; // the most Google Docs accepts on paste
const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2];
const MIN_CROP = 10; // image pixels

// The exported frame is always dark ink on white, whatever the page theme.
const FRAME_INK = '#3d3d3a';
const INFO_HEIGHT = 28; // CSS pixels
const INFO_FONT_SIZE = 12;
const FONT_MONO = 'Consolas, Monaco, monospace';

const $ = (id) => document.getElementById(id);
const overlay = $('overlay');
const exportButtons = ['main', 'alt', 'pdf', 'copy'].map($);
const params = new URLSearchParams(location.search);

let settings;
let capture;
let tiles = []; // [{ blob, width, height, top, img }] — the stitched screenshot, top to bottom
let scale = 1; // image pixels per CSS pixel
let fullWidth = 0;
let fullHeight = 0;
let baseName = 'screenshot';

// Everything the user can change, and so everything undo/redo restores.
// crop is in image pixels; padding and border are in CSS pixels.
let state = { crop: null, padding: 0, border: 0, info: false, shapes: [] };
let snapshot = JSON.stringify(state);
const undoStack = [];
const redoStack = [];

let tool = 'select';
let style = { color: '#d93025', size: 'm' };
let zoom = 1;
let selectedId = null;
let draft = null; // shape being drawn
let pendingCrop = null; // crop rectangle drawn but not applied yet
let drag = null;
let textInput = null;

/* ---------- messages ---------- */

function showMessage(text, isError = false) {
  $('progress').hidden = true;
  const message = $('message');
  message.textContent = isError ? `Error: ${text}` : text;
  message.classList.toggle('is-error', isError);
  message.hidden = false;
}

function setStatus(text, isError = false) {
  const status = $('status');
  status.textContent = text;
  status.classList.toggle('is-error', isError);
}

// One bar per captured frame, filled as each frame is stitched.
function showProgress(done, total) {
  const bars = $('frames');
  while (bars.children.length < total) bars.appendChild(document.createElement('span'));
  for (let i = 0; i < total; i++) bars.children[i].classList.toggle('is-done', i < done);
  $('progress-text').textContent = `Stitching frame ${Math.min(done + 1, total)} of ${total}`;
  $('progress-percent').textContent = `${Math.round((done / total) * 100)}%`;
}

/* ---------- stitching ---------- */

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The image is too large to encode'))),
      type,
      quality
    );
  });
}

function tileHeightFor(width, totalHeight) {
  return Math.max(1, Math.min(MAX_TILE_SIDE, Math.floor(MAX_TILE_AREA / width), totalHeight));
}

// Draws every viewport frame at its scroll offset onto one or more canvases.
async function stitch() {
  const first = await createImageBitmap(await getFrame(capture.id, 0));
  scale = first.width / capture.viewportWidth;
  const width = first.width;
  const lastFrame = capture.frames[capture.frames.length - 1];
  const totalHeight = Math.round(lastFrame.y * scale) + first.height;

  const tileHeight = tileHeightFor(width, totalHeight);
  const canvases = [];
  for (let top = 0; top < totalHeight; top += tileHeight) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.min(tileHeight, totalHeight - top);
    canvases.push({ canvas, top, ctx: canvas.getContext('2d') });
  }

  for (let i = 0; i < capture.frames.length; i++) {
    showProgress(i, capture.frames.length);
    const frame = capture.frames[i];
    const bitmap = i === 0 ? first : await createImageBitmap(await getFrame(capture.id, i));
    // Rows above clipTop belong to page chrome already drawn by the first frame.
    const sourceY = Math.round(frame.clipTop * scale);
    const sourceHeight = bitmap.height - sourceY;
    const destY = Math.round(frame.y * scale) + sourceY;
    for (const { canvas, top, ctx } of canvases) {
      if (destY + sourceHeight <= top || destY >= top + canvas.height) continue;
      ctx.drawImage(bitmap, 0, sourceY, width, sourceHeight, 0, destY - top, width, sourceHeight);
    }
    bitmap.close();
  }
  showProgress(capture.frames.length, capture.frames.length);

  const result = [];
  for (const { canvas, top } of canvases) {
    const blob = await canvasToBlob(canvas, 'image/png');
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    img.alt = '';
    img.draggable = false;
    await img.decode();
    result.push({ blob, width: canvas.width, height: canvas.height, top, img });
    canvas.width = canvas.height = 0; // release the pixel buffer
  }
  fullWidth = width;
  fullHeight = totalHeight;
  return result;
}

/* ---------- geometry of the exported image ---------- */

// All values in image pixels. (x0, y0) is where the screenshot starts inside
// the output; outWidth × outHeight is the size of the exported image.
function frameOf() {
  const crop = state.crop || { x: 0, y: 0, w: fullWidth, h: fullHeight };
  const pad = Math.round(state.padding * scale);
  const border = Math.round(state.border * scale);
  const infoHeight = state.info ? Math.round(INFO_HEIGHT * scale) : 0;
  const x0 = pad + border;
  const y0 = infoHeight + pad + border;
  return {
    crop,
    pad,
    border,
    infoHeight,
    infoLeft: Math.max(pad, Math.round(8 * scale)),
    x0,
    y0,
    outWidth: crop.w + 2 * x0,
    outHeight: infoHeight + crop.h + 2 * (pad + border),
  };
}

const infoText = () => `${capture.url} · ${new Date(capture.createdAt).toLocaleString()}`;

const isPristine = () =>
  !state.crop && !state.padding && !state.border && !state.info && state.shapes.length === 0;

/* ---------- display ---------- */

function layout() {
  const f = frameOf();
  const ds = zoom / scale; // displayed CSS pixels per image pixel
  const px = (value) => `${value * ds}px`;

  const stage = $('stage');
  stage.style.width = px(f.outWidth);
  stage.style.height = px(f.outHeight);

  const info = $('info-line');
  info.hidden = !f.infoHeight;
  if (f.infoHeight) {
    info.textContent = infoText();
    info.style.left = info.style.right = px(f.infoLeft);
    info.style.height = info.style.lineHeight = px(f.infoHeight);
    info.style.fontSize = `${INFO_FONT_SIZE * zoom}px`;
  }

  const borderBox = $('border-box');
  borderBox.hidden = !f.border;
  borderBox.style.left = px(f.pad);
  borderBox.style.top = px(f.infoHeight + f.pad);
  borderBox.style.width = px(f.crop.w + 2 * f.border);
  borderBox.style.height = px(f.crop.h + 2 * f.border);

  const shot = $('shot');
  shot.style.left = px(f.x0);
  shot.style.top = px(f.y0);
  shot.style.width = px(f.crop.w);
  shot.style.height = px(f.crop.h);
  for (const tile of tiles) {
    tile.img.style.left = px(-f.crop.x);
    tile.img.style.top = px(tile.top - f.crop.y);
    tile.img.style.width = px(fullWidth);
    tile.img.style.height = px(tile.height);
  }

  $('meta').textContent = `${capture.url} · ${f.outWidth} × ${f.outHeight} px`;
  $('zoom').textContent = `${Math.round(zoom * 100)}%`;
  renderOverlay();
  refreshControls();
}

function renderOverlay() {
  const f = frameOf();
  const ds = zoom / scale;
  overlay.setAttribute('viewBox', `${f.crop.x} ${f.crop.y} ${f.crop.w} ${f.crop.h}`);

  const shapes = draft ? [...state.shapes, draft] : state.shapes;
  let markup = shapes.map((shape) => shapeSvg(shape, scale, 14 / ds)).join('');
  if (pendingCrop) {
    const c = pendingCrop;
    markup +=
      `<path pointer-events="none" fill="rgba(0,0,0,0.5)" fill-rule="evenodd" ` +
      `d="M${f.crop.x} ${f.crop.y}h${f.crop.w}v${f.crop.h}h${-f.crop.w}z` +
      `M${c.x} ${c.y}h${c.w}v${c.h}h${-c.w}z"/>` +
      `<rect pointer-events="none" x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" ` +
      `fill="none" stroke="#d97757" stroke-width="${2 / ds}"/>`;
  }
  overlay.innerHTML = markup;

  const selected = selectedId && overlay.querySelector(`[data-id="${selectedId}"]`);
  if (selected) {
    const box = selected.getBBox();
    const margin = 6 / ds;
    overlay.insertAdjacentHTML(
      'beforeend',
      `<rect pointer-events="none" x="${box.x - margin}" y="${box.y - margin}" ` +
        `width="${box.width + 2 * margin}" height="${box.height + 2 * margin}" fill="none" ` +
        `stroke="#d97757" stroke-width="${1.5 / ds}" stroke-dasharray="${5 / ds} ${4 / ds}"/>`
    );
  }
}

function refreshControls() {
  for (const button of $('tools').children) {
    button.classList.toggle('is-on', button.dataset.tool === tool);
  }
  for (const button of $('sizes').children) {
    button.classList.toggle('is-on', button.dataset.size === style.size);
  }
  $('color').value = style.color;
  overlay.classList.toggle('is-select', tool === 'select');
  overlay.classList.toggle('is-text', tool === 'text');

  $('apply-crop').hidden = $('cancel-crop').hidden = !pendingCrop;
  $('remove-crop').hidden = !state.crop || Boolean(pendingCrop);
  $('delete').hidden = !selectedId;

  $('undo').textContent = `Undo (${undoStack.length})`;
  $('undo').disabled = undoStack.length === 0;
  $('redo').textContent = `Redo (${redoStack.length})`;
  $('redo').disabled = redoStack.length === 0;

  if (document.activeElement !== $('padding')) $('padding').value = state.padding;
  if (document.activeElement !== $('border')) $('border').value = state.border;
  $('info').setAttribute('aria-checked', String(state.info));
  $('info').querySelector('.switch-state').textContent = state.info ? 'On' : 'Off';
}

function fitZoom() {
  const available = $('preview').clientWidth - 40;
  zoom = Math.min(1, available / (frameOf().outWidth / scale));
  if (!(zoom > 0)) zoom = 1;
}

function stepZoom(direction) {
  const next =
    direction > 0
      ? ZOOM_STEPS.find((step) => step > zoom + 0.001)
      : [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001);
  if (next) {
    zoom = next;
    layout();
  }
}

/* ---------- history ---------- */

let persistTimer;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    capture.edits = JSON.parse(snapshot);
    saveCapture(capture).catch(console.error);
  }, 400);
}

// Call after changing `state`: records the previous state for undo.
function commit() {
  const next = JSON.stringify(state);
  if (next === snapshot) return;
  undoStack.push(snapshot);
  redoStack.length = 0;
  snapshot = next;
  persist();
  layout();
}

function restore(from, to) {
  if (!from.length) return;
  closeTextInput(false);
  to.push(snapshot);
  snapshot = from.pop();
  state = JSON.parse(snapshot);
  selectedId = null;
  pendingCrop = null;
  persist();
  layout();
}

/* ---------- editing ---------- */

const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const selectedShape = () => state.shapes.find((shape) => shape.id === selectedId);

function setTool(next) {
  closeTextInput(true);
  tool = next;
  if (tool !== 'crop') pendingCrop = null;
  if (tool !== 'select') selectedId = null;
  renderOverlay();
  refreshControls();
}

// Pointer position in image pixels.
function pointOf(event) {
  const rect = overlay.getBoundingClientRect();
  const { crop } = frameOf();
  return {
    x: crop.x + ((event.clientX - rect.left) / rect.width) * crop.w,
    y: crop.y + ((event.clientY - rect.top) / rect.height) * crop.h,
  };
}

function cropBetween(a, b) {
  const { crop } = frameOf();
  const clampX = (v) => Math.min(crop.x + crop.w, Math.max(crop.x, Math.round(v)));
  const clampY = (v) => Math.min(crop.y + crop.h, Math.max(crop.y, Math.round(v)));
  const x1 = clampX(Math.min(a.x, b.x));
  const x2 = clampX(Math.max(a.x, b.x));
  const y1 = clampY(Math.min(a.y, b.y));
  const y2 = clampY(Math.max(a.y, b.y));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

overlay.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || tool === 'text') return;
  const point = pointOf(event);
  if (tool === 'select') {
    const hit = event.target.closest('[data-id]');
    selectedId = hit ? hit.dataset.id : null;
    if (hit) drag = { kind: 'move', last: point, moved: false };
    refreshControls();
  } else if (tool === 'crop') {
    pendingCrop = null;
    drag = { kind: 'crop', start: point };
  } else {
    draft = { id: newId(), type: tool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, ...style };
    drag = { kind: 'draw' };
  }
  if (drag) overlay.setPointerCapture(event.pointerId);
  renderOverlay();
});

overlay.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const point = pointOf(event);
  if (drag.kind === 'move') {
    const shape = selectedShape();
    if (shape) moveShape(shape, point.x - drag.last.x, point.y - drag.last.y);
    drag.last = point;
    drag.moved = true;
  } else if (drag.kind === 'crop') {
    pendingCrop = cropBetween(drag.start, point);
  } else {
    draft.x2 = point.x;
    draft.y2 = point.y;
  }
  renderOverlay();
});

function endDrag() {
  if (!drag) return;
  const { kind, moved } = drag;
  drag = null;
  if (kind === 'move') {
    if (moved) commit();
  } else if (kind === 'crop') {
    if (pendingCrop && (pendingCrop.w < MIN_CROP || pendingCrop.h < MIN_CROP)) pendingCrop = null;
    renderOverlay();
    refreshControls();
  } else {
    const shape = draft;
    draft = null;
    if (isTiny(shape, 4 * scale)) renderOverlay();
    else {
      state.shapes.push(shape);
      commit();
    }
  }
}
overlay.addEventListener('pointerup', endDrag);
overlay.addEventListener('pointercancel', endDrag);

// Text tool: a click opens an input where the text will sit.
overlay.addEventListener('click', (event) => {
  if (tool !== 'text') return;
  const point = pointOf(event);
  const rect = overlay.getBoundingClientRect();
  const size = textSize(style, scale) * (zoom / scale);

  const input = document.createElement('input');
  input.className = 'text-input';
  input.type = 'text';
  input.setAttribute('aria-label', 'Text to add');
  input.style.left = `${event.clientX - rect.left}px`;
  input.style.top = `${event.clientY - rect.top}px`;
  input.style.fontSize = `${size}px`;
  input.style.color = style.color;
  input.size = 12;
  // The click point is the top-left of the text; shapes store the baseline.
  textInput = { input, x: point.x, y: point.y + textSize(style, scale) * 0.95 };
  input.addEventListener('keydown', (keyEvent) => {
    keyEvent.stopPropagation();
    if (keyEvent.key === 'Enter') closeTextInput(true);
    if (keyEvent.key === 'Escape') closeTextInput(false);
  });
  input.addEventListener('input', () => (input.size = Math.max(12, input.value.length + 2)));
  input.addEventListener('blur', () => closeTextInput(true));
  $('shot').appendChild(input);
  input.focus();
});

function closeTextInput(keep) {
  if (!textInput) return;
  const { input, x, y } = textInput;
  textInput = null;
  const text = input.value.trim();
  input.remove();
  if (keep && text) {
    state.shapes.push({ id: newId(), type: 'text', x, y, text, ...style });
    commit();
  }
}

function applyCrop() {
  if (!pendingCrop) return;
  state.crop = pendingCrop;
  pendingCrop = null;
  tool = 'select';
  commit();
}

function deleteSelected() {
  if (!selectedId) return;
  state.shapes = state.shapes.filter((shape) => shape.id !== selectedId);
  selectedId = null;
  commit();
}

function setStyle(patch) {
  Object.assign(style, patch);
  const shape = selectedShape();
  if (shape) {
    Object.assign(shape, patch);
    commit();
  }
  refreshControls();
}

/* ---------- export ---------- */

// Renders rows [top, top + height) of the output image onto a new canvas.
function renderRows(top, height) {
  const f = frameOf();
  const canvas = document.createElement('canvas');
  canvas.width = f.outWidth;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.translate(0, -top);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, top, f.outWidth, height);

  if (f.infoHeight) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(f.infoLeft, 0, f.outWidth - 2 * f.infoLeft, f.infoHeight);
    ctx.clip();
    ctx.fillStyle = FRAME_INK;
    ctx.font = `${INFO_FONT_SIZE * scale}px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(infoText(), f.infoLeft, f.infoHeight / 2);
    ctx.restore();
  }
  if (f.border) {
    ctx.fillStyle = FRAME_INK;
    ctx.fillRect(f.pad, f.infoHeight + f.pad, f.crop.w + 2 * f.border, f.crop.h + 2 * f.border);
  }

  ctx.beginPath();
  ctx.rect(f.x0, f.y0, f.crop.w, f.crop.h);
  ctx.clip();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(f.x0, f.y0, f.crop.w, f.crop.h);
  for (const tile of tiles) {
    const from = Math.max(f.crop.y, tile.top);
    const to = Math.min(f.crop.y + f.crop.h, tile.top + tile.height);
    if (to <= from) continue;
    const destY = f.y0 + (from - f.crop.y);
    if (destY + (to - from) <= top || destY >= top + height) continue;
    ctx.drawImage(tile.img, f.crop.x, from - tile.top, f.crop.w, to - from, f.x0, destY, f.crop.w, to - from);
  }
  ctx.translate(f.x0 - f.crop.x, f.y0 - f.crop.y);
  for (const shape of state.shapes) drawShape(ctx, shape, scale);
  return canvas;
}

async function exportImages(type) {
  // An unedited PNG is exactly the stitched screenshot: no need to redraw it.
  if (type === 'image/png' && isPristine()) {
    return tiles.map(({ blob, width, height }) => ({ blob, width, height }));
  }
  const f = frameOf();
  const step = tileHeightFor(f.outWidth, f.outHeight);
  const images = [];
  for (let top = 0; top < f.outHeight; top += step) {
    const canvas = renderRows(top, Math.min(step, f.outHeight - top));
    images.push({
      blob: await canvasToBlob(canvas, type, JPEG_QUALITY),
      width: canvas.width,
      height: canvas.height,
    });
    canvas.width = canvas.height = 0;
  }
  return images;
}

async function exportPdf() {
  const f = frameOf();
  const paper = PAPER[settings.pdfPaper];
  const widthPt = (f.outWidth / scale) * 0.75; // CSS pixels are 1/96 inch, points 1/72
  // With a paper size the image spans the page width and is cut at the page
  // height; without one, each piece of the image becomes its own page.
  const step = paper
    ? Math.max(1, Math.round((f.outWidth * paper[1]) / paper[0]))
    : tileHeightFor(f.outWidth, f.outHeight);

  const pages = [];
  for (let top = 0; top < f.outHeight; top += step) {
    const canvas = renderRows(top, Math.min(step, f.outHeight - top));
    const blob = await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY);
    const pageWidthPt = paper ? paper[0] : widthPt;
    const imageHeightPt = (pageWidthPt * canvas.height) / canvas.width;
    pages.push({
      jpeg: new Uint8Array(await blob.arrayBuffer()),
      width: canvas.width,
      height: canvas.height,
      pageWidthPt,
      pageHeightPt: paper ? paper[1] : imageHeightPt,
      imageHeightPt,
    });
    canvas.width = canvas.height = 0;
  }
  return buildPdf(pages);
}

// Saves a file through the downloads API so the folder and "Save as" options
// apply. With `wait`, resolves only once the file is completely written.
async function saveFile(blob, filename, { wait = false, allowSaveAs = true } = {}) {
  const url = URL.createObjectURL(blob);
  const downloads = globalThis.chrome?.downloads;
  if (!downloads) {
    // Not running as an extension (page opened from a web server for testing).
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }

  const id = await downloads.download({
    url,
    filename: settings.directory ? `${settings.directory}/${filename}` : filename,
    saveAs: settings.saveAs && allowSaveAs,
    conflictAction: 'uniquify',
  });
  const finished = new Promise((resolve) => {
    const done = (state) => {
      if (!state || state === 'in_progress') return;
      downloads.onChanged.removeListener(onChanged);
      URL.revokeObjectURL(url);
      resolve(state === 'complete');
    };
    const onChanged = (delta) => delta.id === id && done(delta.state?.current);
    downloads.onChanged.addListener(onChanged);
    downloads.search({ id }).then(([item]) => done(item?.state));
  });
  if (wait && !(await finished)) throw new Error('The download was interrupted');
}

const formatInfo = (format) =>
  format === 'jpeg'
    ? { type: 'image/jpeg', extension: 'jpg', label: 'JPEG' }
    : { type: 'image/png', extension: 'png', label: 'PNG' };

async function downloadImages(format, options = {}) {
  const { type, extension, label } = formatInfo(format);
  const images = await exportImages(type);
  for (let i = 0; i < images.length; i++) {
    const name =
      images.length > 1 ? `${baseName}-${i + 1}.${extension}` : `${baseName}.${extension}`;
    await saveFile(images[i].blob, name, { ...options, allowSaveAs: images.length === 1 });
  }
  return images.length > 1 ? `${label} downloaded as ${images.length} files.` : `${label} downloaded.`;
}

async function copyImage() {
  const images = await exportImages('image/png');
  let { blob, width, height } = images[0];
  let note = images.length > 1 ? ` Part 1 of ${images.length}.` : '';
  if (settings.fitCopy && width * height > COPY_PIXEL_LIMIT) {
    const ratio = Math.sqrt(COPY_PIXEL_LIMIT / (width * height));
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    blob = await canvasToBlob(canvas, 'image/png');
    note += ` Shrunk to ${canvas.width} × ${canvas.height} px.`;
    canvas.width = canvas.height = 0;
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return `Image copied.${note}`;
}

async function withBusy(label, task) {
  closeTextInput(true);
  exportButtons.forEach((button) => (button.disabled = true));
  setStatus(label);
  try {
    setStatus((await task()) || '');
  } catch (error) {
    console.error(error);
    setStatus(`Error: ${error.message}. Try again.`, true);
  } finally {
    exportButtons.forEach((button) => (button.disabled = false));
  }
}

function makeBaseName() {
  let host = 'page';
  try {
    host = new URL(capture.url).hostname.replace(/^www\./, '') || host;
  } catch {
    // Not a parseable URL; keep the default.
  }
  const d = new Date(capture.createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `screenshot-${host.replace(/[^a-z0-9.-]/gi, '_')}-${stamp}`;
}

// The primary button follows the "Image format" option.
function labelFormatButtons() {
  const other = settings.format === 'jpeg' ? 'png' : 'jpeg';
  $('main').textContent = `Download ${formatInfo(settings.format).label}`;
  $('alt').textContent = `Download ${formatInfo(other).label}`;
  $('alt').dataset.format = other;
}

/* ---------- wiring ---------- */

function wire() {
  $('main').addEventListener('click', () =>
    withBusy('Saving image', () => downloadImages(settings.format))
  );
  $('alt').addEventListener('click', () =>
    withBusy('Saving image', () => downloadImages($('alt').dataset.format))
  );
  $('pdf').addEventListener('click', () =>
    withBusy('Building PDF', async () => {
      await saveFile(await exportPdf(), `${baseName}.pdf`);
      return 'PDF downloaded.';
    })
  );
  $('copy').addEventListener('click', () => withBusy('Copying image', copyImage));

  $('tools').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tool]');
    if (button) setTool(button.dataset.tool);
  });
  $('sizes').addEventListener('click', (event) => {
    const button = event.target.closest('[data-size]');
    if (button) setStyle({ size: button.dataset.size });
  });
  $('color').addEventListener('change', (event) => setStyle({ color: event.target.value }));

  $('apply-crop').addEventListener('click', applyCrop);
  $('cancel-crop').addEventListener('click', () => {
    pendingCrop = null;
    renderOverlay();
    refreshControls();
  });
  $('remove-crop').addEventListener('click', () => {
    state.crop = null;
    commit();
  });
  $('delete').addEventListener('click', deleteSelected);
  $('undo').addEventListener('click', () => restore(undoStack, redoStack));
  $('redo').addEventListener('click', () => restore(redoStack, undoStack));
  $('zoom-in').addEventListener('click', () => stepZoom(1));
  $('zoom-out').addEventListener('click', () => stepZoom(-1));

  // Frame popover: live preview while typing, one undo step per change.
  const framePanel = $('frame-panel');
  const toggleFrame = (open) => {
    framePanel.hidden = !open;
    $('frame').setAttribute('aria-expanded', String(open));
  };
  $('frame').addEventListener('click', () => toggleFrame(framePanel.hidden));
  document.addEventListener('pointerdown', (event) => {
    if (!framePanel.hidden && !event.target.closest('.anchor')) toggleFrame(false);
  });
  for (const [id, key, max] of [['padding', 'padding', 400], ['border', 'border', 40]]) {
    const read = () => Math.min(max, Math.max(0, Math.round(Number($(id).value) || 0)));
    $(id).addEventListener('input', () => {
      state[key] = read();
      layout();
    });
    $(id).addEventListener('change', () => {
      state[key] = read();
      $(id).value = state[key];
      commit();
    });
  }
  $('info').addEventListener('click', () => {
    state.info = !state.info;
    commit();
  });

  const toolKeys = { v: 'select', c: 'crop', r: 'rect', e: 'ellipse', a: 'arrow', l: 'line', t: 'text' };
  document.addEventListener('keydown', (event) => {
    if ($('toolbar').hidden || event.target.closest('input, select, textarea')) return;
    const key = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) restore(redoStack, undoStack);
      else restore(undoStack, redoStack);
    } else if ((event.metaKey || event.ctrlKey) && key === 'y') {
      event.preventDefault();
      restore(redoStack, undoStack);
    } else if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    } else if (key === 'delete' || key === 'backspace') {
      deleteSelected();
    } else if (key === 'enter') {
      applyCrop();
    } else if (key === 'escape') {
      pendingCrop = null;
      selectedId = null;
      toggleFrame(false);
      renderOverlay();
      refreshControls();
    } else if (toolKeys[key]) {
      setTool(toolKeys[key]);
    }
  });

  globalThis.chrome?.storage?.onChanged.addListener(async () => {
    settings = await loadSettings();
    labelFormatButtons();
  });
}

$('options').addEventListener('click', () => {
  if (globalThis.chrome?.runtime?.openOptionsPage) chrome.runtime.openOptionsPage();
  else window.open('options.html');
});

async function init() {
  settings = await loadSettings();
  labelFormatButtons();

  if (params.has('error')) {
    showMessage(params.get('error'), true);
    return;
  }
  capture = await getCapture(params.get('id'));
  if (!capture || !capture.frames.length) {
    showMessage('This screenshot is no longer stored. Capture the page again.', true);
    return;
  }

  baseName = makeBaseName();
  document.title = `Screenshot – ${capture.title || capture.url}`;
  $('title').textContent = capture.title || capture.url;

  tiles = await stitch();
  for (const tile of tiles) $('shot').insertBefore(tile.img, overlay);

  // Automatic download: save in the configured format, then close this tab.
  if (params.has('auto')) {
    try {
      await downloadImages(settings.format, { wait: true, allowSaveAs: false });
      const tab = await chrome.tabs.getCurrent();
      await chrome.tabs.remove(tab.id);
      return;
    } catch (error) {
      console.error(error);
      setStatus(`Error: ${error.message}. Download it from this page instead.`, true);
      chrome.tabs?.getCurrent().then((tab) => chrome.tabs.update(tab.id, { active: true }));
    }
  }

  if (capture.edits) {
    state = { ...state, ...capture.edits };
    snapshot = JSON.stringify(state);
  }

  const notes = [];
  if (capture.truncated) {
    notes.push('Not complete: the page kept growing, so the capture stopped before the end.');
  }
  if (tiles.length > 1) {
    notes.push(`Very long page: image downloads are split into ${tiles.length} files.`);
  }
  for (const text of notes) {
    const note = document.createElement('p');
    note.textContent = text;
    $('notes').appendChild(note);
  }

  $('progress').hidden = true;
  $('stage').hidden = false;
  $('toolbar').hidden = false;
  wire();
  fitZoom();
  layout();
  if (!params.has('auto')) setStatus('');
  exportButtons.forEach((button) => (button.disabled = false));
}

init().catch((error) => {
  console.error(error);
  setStatus('');
  showMessage(`The screenshot could not be built (${error.message}). Capture the page again.`, true);
});
