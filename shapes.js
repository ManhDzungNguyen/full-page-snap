// Annotation shapes. Each shape is drawn twice from the same geometry: as SVG
// while editing and on a canvas when exporting. Coordinates are image pixels;
// `scale` is image pixels per CSS pixel, so sizes look the same on any screen.
//
// rect / ellipse / line / arrow: { id, type, x1, y1, x2, y2, color, size }
// text:                           { id, type, x, y (baseline), text, color, size }

export const SIZES = {
  s: { stroke: 2, text: 14 },
  m: { stroke: 4, text: 20 },
  l: { stroke: 6, text: 28 },
};

const TEXT_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

export const strokeWidth = (shape, scale) => SIZES[shape.size].stroke * scale;
export const textSize = (shape, scale) => SIZES[shape.size].text * scale;

const escapeXml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The arrow's shaft stops at the base of its head so the tip stays sharp.
function arrowHead(shape, scale) {
  const dx = shape.x2 - shape.x1;
  const dy = shape.y2 - shape.y1;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const head = Math.min(length, Math.max(strokeWidth(shape, scale) * 4, 10 * scale));
  const half = head * 0.5;
  const bx = shape.x2 - ux * head;
  const by = shape.y2 - uy * head;
  return {
    base: [bx, by],
    left: [bx - uy * half, by + ux * half],
    right: [bx + uy * half, by - ux * half],
  };
}

function box(shape) {
  return {
    x: Math.min(shape.x1, shape.x2),
    y: Math.min(shape.y1, shape.y2),
    w: Math.abs(shape.x2 - shape.x1),
    h: Math.abs(shape.y2 - shape.y1),
  };
}

// Returns the SVG markup of one shape. Thin strokes get an invisible, wider
// twin (`hitWidth`) so they are easy to click.
export function shapeSvg(shape, scale, hitWidth) {
  const color = escapeXml(shape.color);
  const id = escapeXml(shape.id);
  if (shape.type === 'text') {
    return (
      `<g data-id="${id}"><text x="${shape.x}" y="${shape.y}" fill="${color}" ` +
      `font-family='${TEXT_FONT}' font-weight="700" font-size="${textSize(shape, scale)}" ` +
      `style="white-space: pre; user-select: none">${escapeXml(shape.text)}</text></g>`
    );
  }

  const width = strokeWidth(shape, scale);
  let geometry;
  let extra = '';
  if (shape.type === 'rect') {
    const b = box(shape);
    geometry = `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"`;
  } else if (shape.type === 'ellipse') {
    const b = box(shape);
    geometry = `<ellipse cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" rx="${b.w / 2}" ry="${b.h / 2}"`;
  } else if (shape.type === 'arrow') {
    const head = arrowHead(shape, scale);
    geometry = `<line x1="${shape.x1}" y1="${shape.y1}" x2="${head.base[0]}" y2="${head.base[1]}"`;
    extra =
      `<polygon fill="${color}" points="${shape.x2},${shape.y2} ` +
      `${head.left[0]},${head.left[1]} ${head.right[0]},${head.right[1]}"/>`;
  } else {
    geometry = `<line x1="${shape.x1}" y1="${shape.y1}" x2="${shape.x2}" y2="${shape.y2}"`;
  }
  return (
    `<g data-id="${id}">` +
    `${geometry} fill="none" stroke="transparent" stroke-width="${Math.max(width, hitWidth)}" pointer-events="stroke"/>` +
    `${geometry} fill="none" stroke="${color}" stroke-width="${width}"/>` +
    `${extra}</g>`
  );
}

export function drawShape(ctx, shape, scale) {
  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineWidth = strokeWidth(shape, scale);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  if (shape.type === 'text') {
    ctx.font = `700 ${textSize(shape, scale)}px ${TEXT_FONT}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(shape.text, shape.x, shape.y);
  } else if (shape.type === 'rect') {
    const b = box(shape);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
  } else if (shape.type === 'ellipse') {
    const b = box(shape);
    ctx.beginPath();
    ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const end = shape.type === 'arrow' ? arrowHead(shape, scale) : null;
    ctx.beginPath();
    ctx.moveTo(shape.x1, shape.y1);
    ctx.lineTo(end ? end.base[0] : shape.x2, end ? end.base[1] : shape.y2);
    ctx.stroke();
    if (end) {
      ctx.beginPath();
      ctx.moveTo(shape.x2, shape.y2);
      ctx.lineTo(end.left[0], end.left[1]);
      ctx.lineTo(end.right[0], end.right[1]);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

export function moveShape(shape, dx, dy) {
  if (shape.type === 'text') {
    shape.x += dx;
    shape.y += dy;
  } else {
    shape.x1 += dx;
    shape.x2 += dx;
    shape.y1 += dy;
    shape.y2 += dy;
  }
}

// True for an accidental click rather than a deliberate drag.
export const isTiny = (shape, minimum) =>
  Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) < minimum;
