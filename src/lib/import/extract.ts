// Turn PDFs and screenshots into text lines, entirely in the browser.
//  - Text PDFs: read the embedded text with pdf.js.
//  - Scanned PDFs and images: OCR with Tesseract (runs locally in a web worker; only the OCR
//    engine and English language data are downloaded, never your files).

export class PdfPasswordError extends Error {}

export type Progress = (stage: string, fraction?: number) => void;

async function loadPdf(data: ArrayBuffer, password?: string) {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  try {
    return await pdfjs.getDocument({ data, password }).promise;
  } catch (e) {
    if ((e as { name?: string }).name === 'PasswordException') throw new PdfPasswordError(password ? 'Wrong PDF password' : 'This PDF needs a password');
    throw e;
  }
}

/** Embedded text of a PDF, one string per visual line (items grouped by y, sorted by x). */
export async function pdfTextLines(data: ArrayBuffer, password?: string): Promise<string[]> {
  const doc = await loadPdf(data, password);
  const lines: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of content.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 2) * 2;
      (rows.get(y) ?? rows.set(y, []).get(y)!).push({ x: it.transform[4], s: it.str });
    }
    [...rows.entries()]
      .sort((a, b) => b[0] - a[0])
      .forEach(([, items]) => lines.push(items.sort((a, b) => a.x - b.x).map((i) => i.s.trim()).join(' ')));
  }
  return lines;
}

/** Render PDF pages to canvases (for OCR of scanned PDFs). */
async function pdfPageCanvases(data: ArrayBuffer, password?: string, maxPages = 10): Promise<HTMLCanvasElement[]> {
  const doc = await loadPdf(data, password);
  const out: HTMLCanvasElement[] = [];
  for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
    out.push(canvas);
  }
  return out;
}

/**
 * Make screenshots OCR-friendly: grayscale, flip dark-mode screens to dark-on-light, enlarge
 * (desktop screenshots have ~11px text that Tesseract misreads), and convert to pure black and
 * white so faint grey and red/green numbers stay readable.
 */
async function prepareImage(src: Blob | HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const bmp = src instanceof Blob ? await createImageBitmap(src) : src;
  // Aim for ~3000-4500px wide, but stay under ~24 megapixels.
  const scale = Math.max(1, Math.min(3, 3600 / bmp.width, Math.sqrt(24e6 / (bmp.width * bmp.height))));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = g;
    sum += g;
  }
  if (sum / (d.length / 4) < 110) for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = 255 - d[i];
  const t = otsuThreshold(d);
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = d[i] > t ? 255 : 0;
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Otsu's method: the grey level that best separates text from background. */
function otsuThreshold(d: Uint8ClampedArray): number {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < d.length; i += 4) hist[d[i]]++;
  const total = d.length / 4;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const between = wB * wF * (sumB / wB - (sumAll - sumB) / wF) ** 2;
    if (between > best) {
      best = between;
      threshold = i;
    }
  }
  return threshold;
}

async function ocr(images: (Blob | HTMLCanvasElement)[], progress: Progress): Promise<string[]> {
  const { createWorker } = await import('tesseract.js');
  progress('Loading text recognition (first time only)…', 0);
  let page = 0;
  const worker = await createWorker('eng', 1, {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === 'recognizing text') progress(`Reading text${images.length > 1 ? ` (page ${page + 1} of ${images.length})` : ''}…`, (page + m.progress) / images.length);
    },
  });
  try {
    // Keep runs of spaces so table columns stay apart.
    await worker.setParameters({ preserve_interword_spaces: '1' });
    const lines: string[] = [];
    for (; page < images.length; page++) {
      const { data } = await worker.recognize(await prepareImage(images[page]));
      lines.push(...data.text.split('\n'));
    }
    return lines;
  } finally {
    await worker.terminate();
  }
}

export interface Extracted {
  lines: string[];
  method: 'pdf-text' | 'pdf-ocr' | 'image-ocr';
}

/** Text lines from a PDF or image file. Scanned PDFs (little embedded text) fall back to OCR. */
export async function extractLines(file: File, password: string | undefined, progress: Progress): Promise<Extracted> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    progress('Reading PDF…');
    const data = await file.arrayBuffer();
    // pdf.js may detach the buffer; give each call its own copy.
    const lines = await pdfTextLines(data.slice(0), password);
    if (lines.join('').replace(/\s/g, '').length > 80) return { lines: clean(lines), method: 'pdf-text' };
    const pages = await pdfPageCanvases(data.slice(0), password);
    return { lines: clean(await ocr(pages, progress)), method: 'pdf-ocr' };
  }
  if (!file.type.startsWith('image/')) throw new Error(`${file.name} isn’t a PDF or image.`);
  return { lines: clean(await ocr([file], progress)), method: 'image-ocr' };
}

const clean = (lines: string[]) => lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
