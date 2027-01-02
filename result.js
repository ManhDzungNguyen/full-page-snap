import { getCapture, getFrame, saveCapture, deleteCapture } from './db.js';
import { buildPdf } from './pdf.js';
import { loadSettings, PAPER } from './settings.js';
import { shapeSvg, drawShape, moveShape, isTiny, textSize } from './shapes.js';
import { tileHeightFor } from './limits.js';

const JPEG_QUALITY = 0.92;
const COPY_PIXEL_LIMIT = 25_000_000; // the most Google Docs accepts on paste
const ZOOM_STEPS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const MIN_FIT_WIDTH = 280; // CSS pixels: the narrowest a fitted image is shown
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
// A very long page is split into several images. Each is a page here, with
// its own edits and undo history: [{ tile, state, snapshot, undo, redo }].
let pages = [];
let current = 0; // the page the editing variables below belong to
let view = 'edit'; // 'overview' shows every image side by side
let tiles = []; // the current page's image: [{ blob, width, height, top, img }]
let scale = 1; // image pixels per CSS pixel
let fullWidth = 0;
let fullHeight = 0;
let baseName = 'screenshot';

// Everything the user can change, and so everything undo/redo restores.
// crop is in image pixels; padding and border are in CSS pixels.
const blankState = () => ({ crop: null, padding: 0, border: 0, info: false, shapes: [] });
let state = blankState();
let snapshot = JSON.stringify(state);
let undoStack = [];
let redoStack = [];

let tool = 'select';
let style = { color: '#d93025', size: 'm' };
let zoom = 1;
let selectedId = null;
let draft = null; // shape being drawn
let cropBox = null; // the crop box being adjusted while the Crop tool is active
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

  // Where no frame draws (beside a side panel that does not scroll), show the
  // page's own background rather than transparency.
  for (const { canvas, ctx } of canvases) {
    ctx.fillStyle = capture.background || '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // Copies one rectangle of a frame (image pixels) to the same x, at destY.
  const draw = (bitmap, x, y, w, h, destY) => {
    if (w <= 0 || h <= 0) return;
    for (const { canvas, top, ctx } of canvases) {
      if (destY + h <= top || destY >= top + canvas.height) continue;
      ctx.drawImage(bitmap, x, y, w, h, x, destY - top, w, h);
    }
  };

  const lastIndex = capture.frames.length - 1;
  for (let i = 0; i <= lastIndex; i++) {
    showProgress(i, capture.frames.length);
    const frame = capture.frames[i];
    const bitmap = i === 0 ? first : await createImageBitmap(await getFrame(capture.id, i));
    const offset = Math.round(frame.y * scale);
    if (i === 0) {
      draw(bitmap, 0, 0, width, bitmap.height, 0);
    } else {
      // Later frames contribute only the part of the viewport that scrolls;
      // the page chrome around it was already drawn by the first frame.
      const clip = frame.clip || { left: 0, top: frame.clipTop || 0, right: Infinity, bottom: Infinity };
      const x = Math.min(width, Math.round(clip.left * scale));
      const y = Math.min(bitmap.height, Math.round(clip.top * scale));
      const right = Math.min(width, Math.round(clip.right * scale));
      const bottom = Math.min(bitmap.height, Math.round(clip.bottom * scale));
      draw(bitmap, x, y, right - x, bottom - y, offset + y);
      // Chrome below the scrolling area ends the page, so the last frame draws it.
      if (i === lastIndex) draw(bitmap, 0, bottom, width, bitmap.height - bottom, offset + bottom);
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
  return result;
}

/* ---------- pages ---------- */

// Keeps the current page's edits in its page record.
function stash() {
  const page = pages[current];
  if (page) Object.assign(page, { state, snapshot });
}

// Points the editing variables at one page. Does not touch the document.
function loadPage(index) {
  const page = pages[index];
  current = index;
  tiles = [page.tile];
  fullWidth = page.tile.width;
  fullHeight = page.tile.height;
  ({ state, snapshot, undo: undoStack, redo: redoStack } = page);
}

// Runs `task` with another page loaded, then returns to the current one.
// `task` must be synchronous so no edit can happen in between.
function withPage(index, task) {
  const previous = current;
  if (index === previous) return task();
  stash();
  loadPage(index);
  try {
    return task();
  } finally {
    stash();
    loadPage(previous);
  }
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

const fullBox = () => ({ x: 0, y: 0, w: fullWidth, h: fullHeight });

// What the stage shows. While cropping it is the whole screenshot without
// the frame, so the crop box can be dragged back out over hidden parts.
function displayFrame() {
  if (tool !== 'crop') return frameOf();
  return {
    crop: fullBox(),
    pad: 0,
    border: 0,
    infoHeight: 0,
    infoLeft: 0,
    x0: 0,
    y0: 0,
    outWidth: fullWidth,
    outHeight: fullHeight,
  };
}

function layout() {
  const f = displayFrame();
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

  const out = frameOf();
  const which = pages.length > 1 ? ` · image ${current + 1} of ${pages.length}` : '';
  $('meta').textContent = `${capture.url} · ${out.outWidth} × ${out.outHeight} px${which}`;
  $('zoom').textContent = `${Math.round(zoom * 100)}%`;
  renderOverlay();
  refreshControls();
}

const HANDLE_CURSORS = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  p1: 'crosshair',
  p2: 'crosshair',
  move: 'move',
};

// Eight points around a box: corners and edge midpoints.
function boxPoints(b) {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return [
    ['nw', b.x, b.y], ['n', cx, b.y], ['ne', b.x + b.w, b.y],
    ['e', b.x + b.w, cy], ['se', b.x + b.w, b.y + b.h], ['s', cx, b.y + b.h],
    ['sw', b.x, b.y + b.h], ['w', b.x, cy],
  ];
}

// The crop box: everything outside is dimmed, every edge and corner can be
// dragged, and dragging inside moves the whole box.
function cropMarkup(f, ds) {
  const c = cropBox;
  const right = c.x + c.w;
  const bottom = c.y + c.h;
  const hit = 18 / ds;
  const arm = Math.min(22 / ds, c.w / 3, c.h / 3);
  const bar = Math.min(26 / ds, c.w / 3, c.h / 3);
  const thick = 4 / ds;
  const accent = '#d97757';

  const edge = (name, x1, y1, x2, y2) =>
    `<line data-handle="${name}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" ` +
    `stroke-width="${hit}" style="cursor:${HANDLE_CURSORS[name]}"/>`;
  const corner = (name, x, y, sx, sy) =>
    `<path pointer-events="none" fill="none" stroke="${accent}" stroke-width="${thick}" ` +
    `d="M${x + sx * arm} ${y}H${x}V${y + sy * arm}"/>` +
    `<rect data-handle="${name}" x="${x - hit / 2}" y="${y - hit / 2}" width="${hit}" height="${hit}" ` +
    `fill="transparent" style="cursor:${HANDLE_CURSORS[name]}"/>`;
  const midBar = (x1, y1, x2, y2) =>
    `<line pointer-events="none" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${accent}" stroke-width="${thick}"/>`;
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;

  return (
    `<path pointer-events="none" fill="rgba(0,0,0,0.55)" fill-rule="evenodd" ` +
    `d="M${f.crop.x} ${f.crop.y}h${f.crop.w}v${f.crop.h}h${-f.crop.w}z` +
    `M${c.x} ${c.y}h${c.w}v${c.h}h${-c.w}z"/>` +
    `<rect data-handle="move" x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" fill="transparent" style="cursor:move"/>` +
    `<rect pointer-events="none" x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" fill="none" ` +
    `stroke="${accent}" stroke-width="${1.5 / ds}"/>` +
    midBar(cx - bar / 2, c.y, cx + bar / 2, c.y) +
    midBar(cx - bar / 2, bottom, cx + bar / 2, bottom) +
    midBar(c.x, cy - bar / 2, c.x, cy + bar / 2) +
    midBar(right, cy - bar / 2, right, cy + bar / 2) +
    edge('n', c.x, c.y, right, c.y) +
    edge('s', c.x, bottom, right, bottom) +
    edge('w', c.x, c.y, c.x, bottom) +
    edge('e', right, c.y, right, bottom) +
    corner('nw', c.x, c.y, 1, 1) +
    corner('ne', right, c.y, -1, 1) +
    corner('sw', c.x, bottom, 1, -1) +
    corner('se', right, bottom, -1, -1)
  );
}

// Handles of the selected shape: two end points for lines and arrows, eight
// points around rectangles and ellipses. Text can be moved but not resized.
function selectionMarkup(shape, element, ds) {
  const accent = '#d97757';
  const size = 9 / ds;
  const handle = ([name, x, y]) =>
    `<rect data-shape-handle="${name}" x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}" ` +
    `fill="#ffffff" stroke="${accent}" stroke-width="${1.5 / ds}" style="cursor:${HANDLE_CURSORS[name]}"/>`;

  if (shape.type === 'line' || shape.type === 'arrow') {
    return [['p1', shape.x1, shape.y1], ['p2', shape.x2, shape.y2]].map(handle).join('');
  }
  if (shape.type === 'text') {
    const box = element.getBBox();
    const margin = 5 / ds;
    return (
      `<rect pointer-events="none" x="${box.x - margin}" y="${box.y - margin}" ` +
      `width="${box.width + 2 * margin}" height="${box.height + 2 * margin}" fill="none" ` +
      `stroke="${accent}" stroke-width="${1.5 / ds}" stroke-dasharray="${5 / ds} ${4 / ds}"/>`
    );
  }
  const b = {
    x: Math.min(shape.x1, shape.x2),
    y: Math.min(shape.y1, shape.y2),
    w: Math.abs(shape.x2 - shape.x1),
    h: Math.abs(shape.y2 - shape.y1),
  };
  return (
    `<rect pointer-events="none" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" ` +
    `stroke="${accent}" stroke-width="${1 / ds}"/>` + boxPoints(b).map(handle).join('')
  );
}

function renderOverlay() {
  const f = displayFrame();
  const ds = zoom / scale;
  overlay.setAttribute('viewBox', `${f.crop.x} ${f.crop.y} ${f.crop.w} ${f.crop.h}`);

  const shapes = draft ? [...state.shapes, draft] : state.shapes;
  let markup = shapes.map((shape) => shapeSvg(shape, scale, 14 / ds)).join('');
  if (tool === 'crop' && cropBox) markup += cropMarkup(f, ds);
  overlay.innerHTML = markup;

  if (tool === 'crop') {
    if (cropBox) $('crop-size').textContent = `${cropBox.w} × ${cropBox.h} px`;
    return;
  }
  const shape = selectedShape();
  const element = shape && overlay.querySelector(`[data-id="${shape.id}"]`);
  if (element) {
    element.classList.add('is-selected');
    overlay.insertAdjacentHTML('beforeend', selectionMarkup(shape, element, ds));
  }
}

const TOOL_NAMES = {
  select: 'Select',
  crop: 'Crop',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  arrow: 'Arrow',
  line: 'Line',
  text: 'Text',
};

function refreshControls() {
  for (const button of $('tools').children) {
    const on = button.dataset.tool === tool;
    button.classList.toggle('is-on', on);
    button.setAttribute('aria-pressed', String(on));
  }
  // Colour and size show the selected shape's own style, else the style new shapes get.
  const shown = selectedShape() || style;
  for (const button of $('sizes').children) {
    button.classList.toggle('is-on', button.dataset.size === shown.size);
  }
  for (const button of $('page-tabs').children) {
    button.classList.toggle('is-on', Number(button.dataset.page) === current);
  }
  $('tool-name').textContent = TOOL_NAMES[tool];
  $('color').value = shown.color;
  overlay.classList.toggle('is-select', tool === 'select');
  overlay.classList.toggle('is-crop', tool === 'crop');
  $('shot').classList.toggle('is-cropping', tool === 'crop');
  overlay.classList.toggle('is-text', tool === 'text');

  // The options bar shows the settings of the active tool only.
  $('crop-group').hidden = tool !== 'crop';
  // Colour and size appear only when they apply: a drawing tool or a selected shape.
  $('style-group').hidden = tool === 'crop' || (tool === 'select' && !selectedId);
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

// Fits the whole image in the window, never enlarging it. A very long page
// would become a thin strip, so it keeps a readable width and scrolls instead.
function fitZoom() {
  const preview = $('preview');
  const f = displayFrame();
  const width = f.outWidth / scale;
  const height = f.outHeight / scale;
  const availableWidth = Math.max(100, preview.clientWidth - 40);
  const availableHeight = Math.max(100, preview.clientHeight - 40);
  const fit = Math.min(1, availableWidth / width, availableHeight / height);
  const readable = Math.min(1, availableWidth / width, MIN_FIT_WIDTH / width);
  zoom = Math.max(fit, readable);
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
    stash();
    capture.edits = { pages: pages.map((page) => JSON.parse(page.snapshot)) };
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
  if (tool === 'crop') {
    tool = 'select';
    cropBox = null;
  }
  persist();
  layout();
}

/* ---------- editing ---------- */

const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const selectedShape = () => state.shapes.find((shape) => shape.id === selectedId);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function setTool(next) {
  closeTextInput(true);
  if (next === tool) return;
  if (tool === 'crop') applyCrop(); // leaving the crop tool keeps the crop
  tool = next;
  if (tool === 'crop') {
    cropBox = state.crop ? { ...state.crop } : fullBox();
    selectedId = null;
    fitZoom();
  }
  layout();
}

function applyCrop() {
  if (tool !== 'crop') return;
  const box = cropBox;
  const isFull = box.w === fullWidth && box.h === fullHeight;
  tool = 'select';
  cropBox = null;
  state.crop = isFull ? null : box;
  commit();
  fitZoom();
  layout();
}

function cancelCrop() {
  if (tool !== 'crop') return;
  tool = 'select';
  cropBox = null;
  fitZoom();
  layout();
}

// Pointer position in image pixels.
function pointOf(event) {
  const rect = overlay.getBoundingClientRect();
  const { crop } = displayFrame();
  return {
    x: crop.x + ((event.clientX - rect.left) / rect.width) * crop.w,
    y: crop.y + ((event.clientY - rect.top) / rect.height) * crop.h,
  };
}

// The crop box after dragging `handle` by (dx, dy) from its original place.
function dragCropBox(orig, handle, dx, dy) {
  let left = orig.x;
  let top = orig.y;
  let right = orig.x + orig.w;
  let bottom = orig.y + orig.h;
  if (handle === 'move') {
    left = clamp(orig.x + dx, 0, fullWidth - orig.w);
    top = clamp(orig.y + dy, 0, fullHeight - orig.h);
    right = left + orig.w;
    bottom = top + orig.h;
  } else {
    if (handle.includes('w')) left = clamp(left + dx, 0, right - MIN_CROP);
    if (handle.includes('e')) right = clamp(right + dx, left + MIN_CROP, fullWidth);
    if (handle.includes('n')) top = clamp(top + dy, 0, bottom - MIN_CROP);
    if (handle.includes('s')) bottom = clamp(bottom + dy, top + MIN_CROP, fullHeight);
  }
  left = Math.round(left);
  top = Math.round(top);
  return { x: left, y: top, w: Math.round(right) - left, h: Math.round(bottom) - top };
}

// Moves one handle of the selected shape to `point`.
function resizeShape(shape, handle, point) {
  if (handle === 'p1') {
    shape.x1 = point.x;
    shape.y1 = point.y;
  } else if (handle === 'p2') {
    shape.x2 = point.x;
    shape.y2 = point.y;
  } else {
    if (handle.includes('w')) shape.x1 = point.x;
    if (handle.includes('e')) shape.x2 = point.x;
    if (handle.includes('n')) shape.y1 = point.y;
    if (handle.includes('s')) shape.y2 = point.y;
  }
}

overlay.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || tool === 'text') return;
  const point = pointOf(event);

  if (tool === 'crop') {
    const handle = event.target.closest('[data-handle]');
    if (!handle) return;
    drag = { kind: 'crop', handle: handle.dataset.handle, start: point, orig: { ...cropBox } };
  } else {
    const handle = event.target.closest('[data-shape-handle]');
    const hit = event.target.closest('[data-id]');
    const shape = selectedShape();
    if (handle && shape) {
      // Put the box's corners in order so "w" is x1, "n" is y1, and so on.
      if (shape.type === 'rect' || shape.type === 'ellipse') {
        [shape.x1, shape.x2] = [Math.min(shape.x1, shape.x2), Math.max(shape.x1, shape.x2)];
        [shape.y1, shape.y2] = [Math.min(shape.y1, shape.y2), Math.max(shape.y1, shape.y2)];
      }
      drag = { kind: 'resize', handle: handle.dataset.shapeHandle };
    } else if (hit && (tool === 'select' || hit.dataset.id === selectedId)) {
      selectedId = hit.dataset.id;
      drag = { kind: 'move', last: point };
    } else if (tool === 'select') {
      selectedId = null;
    } else {
      selectedId = null;
      draft = { id: newId(), type: tool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, ...style };
      drag = { kind: 'draw' };
    }
    refreshControls();
  }
  if (drag) overlay.setPointerCapture(event.pointerId);
  renderOverlay();
});

overlay.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const point = pointOf(event);
  if (drag.kind === 'crop') {
    cropBox = dragCropBox(drag.orig, drag.handle, point.x - drag.start.x, point.y - drag.start.y);
  } else if (drag.kind === 'resize') {
    const shape = selectedShape();
    if (shape) resizeShape(shape, drag.handle, point);
  } else if (drag.kind === 'move') {
    const shape = selectedShape();
    if (shape) moveShape(shape, point.x - drag.last.x, point.y - drag.last.y);
    drag.last = point;
  } else {
    draft.x2 = point.x;
    draft.y2 = point.y;
  }
  renderOverlay();
});

function endDrag() {
  if (!drag) return;
  const { kind } = drag;
  drag = null;
  if (kind === 'draw') {
    const shape = draft;
    draft = null;
    if (isTiny(shape, 4 * scale)) {
      renderOverlay();
      return;
    }
    // The new shape stays selected so it can be adjusted straight away.
    state.shapes.push(shape);
    selectedId = shape.id;
  }
  if (kind !== 'crop') commit(); // records an undo step only if something changed
  renderOverlay();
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
    const shape = { id: newId(), type: 'text', x, y, text, ...style };
    state.shapes.push(shape);
    selectedId = shape.id;
    commit();
  }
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

// One page as image files: usually one, more if its frame made it too large.
async function exportPage(index, type) {
  // An unedited PNG is exactly the stitched image: no need to redraw it.
  const f = withPage(index, () => (type === 'image/png' && isPristine() ? null : frameOf()));
  if (!f) {
    const { blob, width, height } = pages[index].tile;
    return [{ blob, width, height }];
  }
  const step = tileHeightFor(f.outWidth, f.outHeight);
  const images = [];
  for (let top = 0; top < f.outHeight; top += step) {
    const canvas = withPage(index, () => renderRows(top, Math.min(step, f.outHeight - top)));
    images.push({
      blob: await canvasToBlob(canvas, type, JPEG_QUALITY),
      width: canvas.width,
      height: canvas.height,
    });
    canvas.width = canvas.height = 0;
  }
  return images;
}

// Every page, in order.
async function exportImages(type) {
  const images = [];
  for (let i = 0; i < pages.length; i++) images.push(...(await exportPage(i, type)));
  return images;
}

// One PDF holding every page of the capture.
async function exportPdf() {
  const paper = PAPER[settings.pdfPaper];
  const pdfPages = [];
  for (let i = 0; i < pages.length; i++) {
    const f = withPage(i, frameOf);
    const widthPt = (f.outWidth / scale) * 0.75; // CSS pixels are 1/96 inch, points 1/72
    // With a paper size the image spans the page width and is cut at the page
    // height; without one, each piece of the image becomes its own page.
    const step = paper
      ? Math.max(1, Math.round((f.outWidth * paper[1]) / paper[0]))
      : tileHeightFor(f.outWidth, f.outHeight);

    for (let top = 0; top < f.outHeight; top += step) {
      const canvas = withPage(i, () => renderRows(top, Math.min(step, f.outHeight - top)));
      const blob = await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY);
      const pageWidthPt = paper ? paper[0] : widthPt;
      const imageHeightPt = (pageWidthPt * canvas.height) / canvas.width;
      pdfPages.push({
        jpeg: new Uint8Array(await blob.arrayBuffer()),
        width: canvas.width,
        height: canvas.height,
        pageWidthPt,
        pageHeightPt: paper ? paper[1] : imageHeightPt,
        imageHeightPt,
      });
      canvas.width = canvas.height = 0;
    }
  }
  return buildPdf(pdfPages);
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
  // Copies the image being edited; the clipboard holds one image at a time.
  const images = await exportPage(current, 'image/png');
  let { blob, width, height } = images[0];
  let note = pages.length > 1 ? ` Image ${current + 1} of ${pages.length}.` : '';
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
  if (tool === 'crop') applyCrop(); // export what the crop box shows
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

/* ---------- overview and switching images ---------- */

// Opens one image in the editor.
function showPage(index) {
  closeTextInput(true);
  if (tool === 'crop') applyCrop();
  selectedId = null;
  stash();
  loadPage(index);
  view = 'edit';

  for (const img of $('shot').querySelectorAll('img')) img.remove();
  $('shot').insertBefore(pages[index].tile.img, overlay);
  $('overview').hidden = true;
  $('stage').hidden = false;
  $('toolbar').hidden = false;
  $('tools').hidden = false;
  $('copy').hidden = false;
  fitZoom();
  layout();
}

// Shows every image of a split capture side by side, each with its own
// button to edit it. Downloads from here save all of them.
function showOverview() {
  closeTextInput(true);
  if (tool === 'crop') applyCrop();
  selectedId = null;
  stash();
  view = 'overview';

  const box = $('overview');
  box.textContent = '';
  pages.forEach((page, index) => {
    const number = index + 1;
    const out = withPage(index, frameOf);
    const edited = withPage(index, () => !isPristine());

    const card = document.createElement('figure');
    card.className = 'card';
    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    thumb.tabIndex = 0;
    const img = new Image();
    img.src = page.tile.img.src;
    img.alt = `Image ${number} of ${pages.length}`;
    thumb.appendChild(img);

    const caption = document.createElement('figcaption');
    const name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = `Image ${number} of ${pages.length}`;
    const size = document.createElement('div');
    size.className = 'note';
    size.textContent = `${out.outWidth} × ${out.outHeight} px${edited ? ' · edited' : ''}`;
    caption.append(name, size);

    const edit = document.createElement('button');
    edit.className = 'btn';
    edit.textContent = `Edit image ${number}`;
    edit.addEventListener('click', () => showPage(index));

    card.append(thumb, caption, edit);
    box.appendChild(card);
  });

  $('stage').hidden = true;
  $('toolbar').hidden = true;
  $('tools').hidden = true;
  $('copy').hidden = true;
  box.hidden = false;
  $('meta').textContent = `${capture.url} · ${pages.length} images`;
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

  $('all-images').addEventListener('click', showOverview);
  $('page-tabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (button && Number(button.dataset.page) !== current) showPage(Number(button.dataset.page));
  });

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
  $('cancel-crop').addEventListener('click', cancelCrop);
  $('reset-crop').addEventListener('click', () => {
    cropBox = fullBox();
    renderOverlay();
  });
  $('delete').addEventListener('click', deleteSelected);
  $('undo').addEventListener('click', () => restore(undoStack, redoStack));
  $('redo').addEventListener('click', () => restore(redoStack, undoStack));

  const setZoom = (value) => {
    zoom = value;
    layout();
  };
  const fit = () => {
    fitZoom();
    layout();
  };
  $('zoom-in').addEventListener('click', () => stepZoom(1));
  $('zoom-out').addEventListener('click', () => stepZoom(-1));
  $('zoom-fit').addEventListener('click', fit);
  // Ctrl/Cmd + wheel (and trackpad pinch) zooms the image, not the page.
  let lastWheelZoom = 0;
  $('preview').addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (event.timeStamp - lastWheelZoom < 120) return;
      lastWheelZoom = event.timeStamp;
      stepZoom(event.deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );

  // Frame popover: live preview while typing, one undo step per change.
  const framePanel = $('frame-panel');
  const toggleFrame = (open) => {
    if (open && tool === 'crop') applyCrop(); // the frame is hidden while cropping
    framePanel.hidden = !open;
    $('frame').setAttribute('aria-expanded', String(open));
  };
  $('frame').addEventListener('click', () => toggleFrame(framePanel.hidden));
  document.addEventListener('pointerdown', (event) => {
    if (!framePanel.hidden && !event.target.closest('.anchor')) toggleFrame(false);
  });
  for (const [id, max] of [['padding', 400], ['border', 40]]) {
    const read = () => clamp(Math.round(Number($(id).value) || 0), 0, max);
    $(id).addEventListener('input', () => {
      state[id] = read();
      layout();
    });
    $(id).addEventListener('change', () => {
      state[id] = read();
      $(id).value = state[id];
      commit();
    });
  }
  $('info').addEventListener('click', () => {
    state.info = !state.info;
    commit();
  });

  const toolKeys = { v: 'select', c: 'crop', r: 'rect', e: 'ellipse', a: 'arrow', l: 'line', t: 'text' };
  document.addEventListener('keydown', (event) => {
    if ($('toolbar').hidden || optionsDialog.open || discardDialog.open) return;
    if (event.target.closest?.('input, select, textarea')) return;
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
      toggleFrame(false);
      if (tool === 'crop') cancelCrop();
      else {
        selectedId = null;
        renderOverlay();
        refreshControls();
      }
    } else if (key === '+' || key === '=') {
      stepZoom(1);
    } else if (key === '-') {
      stepZoom(-1);
    } else if (key === '0') {
      fit();
    } else if (key === '1') {
      setZoom(1);
    } else if (toolKeys[key]) {
      setTool(toolKeys[key]);
    }
  });

  const reloadSettings = async () => {
    settings = await loadSettings();
    labelFormatButtons();
  };
  globalThis.chrome?.storage?.onChanged.addListener(reloadSettings);
  // Outside an extension the settings live in localStorage (see settings.js).
  window.addEventListener('storage', (event) => event.key === 'settings' && reloadSettings());
}

// Options open in a dialog over the editor, so there is no tab to switch to.
// The dialog shows options.html; changes reach this page through storage events.
const optionsDialog = $('options-dialog');
$('options').addEventListener('click', () => {
  closeTextInput(true);
  if (!$('options-frame').src) $('options-frame').src = 'options.html?embed=1';
  optionsDialog.showModal();
});
$('options-close').addEventListener('click', () => optionsDialog.close());
optionsDialog.addEventListener('click', (event) => {
  if (event.target === optionsDialog) optionsDialog.close(); // click on the dimmed backdrop
});

// Trash button: removes the screenshot for good, then returns to the page
// it was taken from. Asks first, because a long capture takes time to redo.
const discardDialog = $('discard-dialog');
$('discard').addEventListener('click', () => {
  closeTextInput(true);
  discardDialog.showModal();
});
$('discard-keep').addEventListener('click', () => discardDialog.close());
discardDialog.addEventListener('click', (event) => {
  if (event.target === discardDialog) discardDialog.close();
});
$('discard-confirm').addEventListener('click', async () => {
  discardDialog.close();
  clearTimeout(persistTimer); // a pending save would write the screenshot back
  try {
    await deleteCapture(capture.id);
  } catch (error) {
    console.error(error);
    setStatus(`Error: the screenshot could not be deleted (${error.message}). Try again.`, true);
    return;
  }
  const tabs = globalThis.chrome?.tabs;
  if (tabs) {
    // The page may have been closed since; then only this tab closes.
    if (capture.tabId) await tabs.update(capture.tabId, { active: true }).catch(() => {});
    const own = await tabs.getCurrent();
    await tabs.remove(own.id);
    return;
  }
  // Not running as an extension: there is no tab to go back to.
  for (const id of ['stage', 'overview', 'toolbar', 'tools', 'notes', 'discard']) $(id).hidden = true;
  exportButtons.forEach((button) => (button.disabled = true));
  $('meta').textContent = '';
  showMessage('Screenshot deleted.');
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

  $('discard').hidden = false;
  baseName = makeBaseName();
  document.title = `Screenshot – ${capture.title || capture.url}`;
  $('title').textContent = capture.title || capture.url;

  pages = (await stitch()).map((tile) => {
    const pageState = blankState();
    return {
      tile: { ...tile, top: 0 },
      state: pageState,
      snapshot: JSON.stringify(pageState),
      undo: [],
      redo: [],
    };
  });
  loadPage(0);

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

  // Edits saved earlier: one entry per image (captures from before images
  // were edited separately hold a single entry for the whole page).
  const saved = capture.edits?.pages || (capture.edits && pages.length === 1 ? [capture.edits] : []);
  pages.forEach((page, index) => {
    if (!saved[index]) return;
    page.state = { ...blankState(), ...saved[index] };
    page.snapshot = JSON.stringify(page.state);
  });
  loadPage(0);

  const notes = [];
  if (capture.truncated) {
    notes.push('Not complete: the page kept growing, so the capture stopped before the end.');
  }
  if (pages.length > 1) {
    notes.push(
      `Very long page: it is split into ${pages.length} images. Downloads save all of them; each one is edited on its own.`
    );
    $('page-group').hidden = false;
    pages.forEach((page, index) => {
      const button = document.createElement('button');
      button.className = 'opt';
      button.dataset.page = index;
      button.textContent = `Image ${index + 1}`;
      $('page-tabs').appendChild(button);
    });
  }
  for (const text of notes) {
    const note = document.createElement('p');
    note.textContent = text;
    $('notes').appendChild(note);
  }

  $('progress').hidden = true;
  wire();
  if (pages.length > 1) showOverview();
  else showPage(0);
  if (!params.has('auto')) setStatus('');
  exportButtons.forEach((button) => (button.disabled = false));
}

init().catch((error) => {
  console.error(error);
  setStatus('');
  showMessage(`The screenshot could not be built (${error.message}). Capture the page again.`, true);
});
