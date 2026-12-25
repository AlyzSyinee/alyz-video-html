import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { extract } from 'unzipper';

const exec = promisify(execFile);
const source = process.env.SOURCE_PATH;
const fps = 30;
const duration = Number(process.env.DURATION || 10);
if (!source || !/^incoming\/[a-f0-9-]+\.(html|zip)$/i.test(source)) throw Error('Invalid SOURCE_PATH');
if (!Number.isInteger(duration) || duration < 1 || duration > 180) throw Error('Invalid duration');

const base = path.resolve('incoming');
const input = path.resolve(source);
if (!input.startsWith(base + path.sep)) throw Error('Source path escaped incoming directory');
const work = path.resolve('.render-work');
await fs.rm(work, { recursive: true, force: true });
await fs.mkdir(work, { recursive: true });
await fs.mkdir('output', { recursive: true });

if (source.endsWith('.zip')) {
  await fs.createReadStream(input).pipe(extract({ path: work })).promise();
} else {
  await fs.copyFile(input, path.join(work, 'index.html'));
}

async function findHtml(dir) {
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    const candidate = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const found = await findHtml(candidate);
      if (found) return found;
    } else if (/^index\.html?$/i.test(ent.name)) return candidate;
  }
  return null;
}
const html = await findHtml(work);
if (!html) throw Error('ZIP must contain index.html (at root or in a folder)');

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader']
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.on('console', message => console.log(`[browser:${message.type()}] ${message.text()}`));
  page.on('pageerror', error => console.log(`[pageerror] ${error.message}`));
  await page.goto('file://' + html, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(1500);

  // Prioritaskan ukuran intrinsik canvas / video / SVG dari HTML.
  const dimensions = await page.evaluate(() => {
    const valid = (w, h) => Number.isFinite(w) && Number.isFinite(h) && w >= 320 && h >= 320 && w <= 3840 && h <= 3840;
    const canvases = [...document.querySelectorAll('canvas')].map(el => {
      const rect = el.getBoundingClientRect();
      const intrinsic = valid(el.width, el.height) && !(el.width === 300 && el.height === 150);
      const w = intrinsic ? el.width : Math.round(rect.width);
      const h = intrinsic ? el.height : Math.round(rect.height);
      return { width: w, height: h, area: w * h };
    }).filter(item => valid(item.width, item.height)).sort((a, b) => b.area - a.area);
    if (canvases.length) return canvases[0];

    const videos = [...document.querySelectorAll('video')].map(el => ({
      width: el.videoWidth || el.width, height: el.videoHeight || el.height
    })).filter(item => valid(item.width, item.height));
    if (videos.length) return videos[0];

    const svgs = [...document.querySelectorAll('svg[viewBox]')].map(el => {
      const values = el.getAttribute('viewBox').trim().split(/[ ,]+/).map(Number);
      return { width: values[2], height: values[3] };
    }).filter(item => valid(item.width, item.height)).sort((a, b) => b.width * b.height - a.width * a.height);
    if (svgs.length) return svgs[0];

    const body = document.body, root = document.documentElement;
    const width = Math.max(body.scrollWidth, root.scrollWidth);
    const height = Math.max(body.scrollHeight, root.scrollHeight);
    if (valid(width, height) && (width !== innerWidth || height !== innerHeight)) return { width, height };
    return { width: 1280, height: 720 };
  });

  const width = Math.min(3840, Math.max(320, Math.round(dimensions.width / 2) * 2));
  const height = Math.min(3840, Math.max(320, Math.round(dimensions.height / 2) * 2));
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(500);

  const frames = Math.ceil(duration * fps);
  const frameDir = path.join(work, 'frames');
  await fs.mkdir(frameDir, { recursive: true });
  console.log(`Rendering ${frames} frames at ${fps} FPS (${width}x${height})`);

  for (let i = 0; i < frames; i++) {
    await page.screenshot({ path: path.join(frameDir, `frame-${String(i).padStart(6, '0')}.png`), type: 'png' });
    if (i % fps === 0) console.log(`Rendered ${i}/${frames} frames`);
    await page.waitForTimeout(1000 / fps);
  }

  await exec('ffmpeg', [
    '-y', '-framerate', String(fps), '-i', path.join(frameDir, 'frame-%06d.png'),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    'output/video.mp4'
  ]);
  console.log('MP4 ready: output/video.mp4');
} finally {
  await browser.close();
}
