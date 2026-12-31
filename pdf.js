// Minimal PDF writer: one JPEG image per page, placed at the top of the page
// and spanning its width.
// pages: [{ jpeg: Uint8Array, width, height (image pixels),
//           pageWidthPt, pageHeightPt, imageHeightPt }]

const MAX_PAGE_SIDE_PT = 14400; // PDF viewers reject pages larger than 200 inches

export function buildPdf(pages) {
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let length = 0;

  const push = (data) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (number, ...parts) => {
    offsets[number] = length;
    push(`${number} 0 obj\n`);
    parts.forEach(push);
    push('\nendobj\n');
  };
  const num = (value) => String(Math.round(value * 100) / 100);

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // marks the file as binary

  // Object numbers: 1 catalog, 2 page tree, then page / content / image per page.
  const pageObject = (i) => 3 + i * 3;
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(
    2,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages
      .map((_, i) => `${pageObject(i)} 0 R`)
      .join(' ')}] >>`
  );

  pages.forEach((page, i) => {
    const fit = Math.min(1, MAX_PAGE_SIDE_PT / Math.max(page.pageWidthPt, page.pageHeightPt));
    const w = num(page.pageWidthPt * fit);
    const h = num(page.pageHeightPt * fit);
    const imageHeight = num(page.imageHeightPt * fit);
    const imageBottom = num((page.pageHeightPt - page.imageHeightPt) * fit);
    const pageNo = pageObject(i);
    const contentNo = pageNo + 1;
    const imageNo = pageNo + 2;
    const content = `q ${w} 0 0 ${imageHeight} 0 ${imageBottom} cm /Im0 Do Q`;

    object(
      pageNo,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << /XObject << /Im0 ${imageNo} 0 R >> >> /Contents ${contentNo} 0 R >>`
    );
    object(contentNo, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    object(
      imageNo,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      page.jpeg,
      '\nendstream'
    );
  });

  const objectCount = 2 + pages.length * 3;
  const xrefOffset = length;
  push(`xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`);
  for (let n = 1; n <= objectCount; n++) {
    push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}
