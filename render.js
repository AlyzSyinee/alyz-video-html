import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import unzipper from 'unzipper';
const { Extract } = unzipper;

const exec = promisify(execFile);
const source = process.env.SOURCE_PATH;
const fps = 30;
if (!source || !/^incoming\/[a-f0-9-]+\.(html|zip)$/i.test(source)) throw Error('Invalid SOURCE_PATH');
const base = path.resolve('incoming');
const input = path.resolve(source);
if (!input.startsWith(base + path.sep)) throw Error('Source path escaped incoming directory');
const work = path.resolve('.render-work');
await fs.rm(work, { recursive: true, force: true });
await fs.mkdir(work, { recursive: true });
await fs.mkdir('output', { recursive: true });

if (source.toLowerCase().endsWith('.zip')) {
  await createReadStream(input).pipe(Extract({ path: work })).promise();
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

// Read declared dimensions and timeline duration from common HTML/JS scene formats.
const htmlSource = await fs.readFile(html, 'utf8');
function extractObjectAfter(sourceText, marker) {
  const startAt = sourceText.indexOf(marker);
  if (startAt < 0) return null;
  const start = sourceText.indexOf('{', startAt + marker.length);
  if (start < 0) return null;
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < sourceText.length; i++) {
    const c = sourceText[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return sourceText.slice(start, i + 1);
  }
  return null;
}
let declaredWidth = null, declaredHeight = null, declaredDuration = null;
const dimensionsMatch = htmlSource.match(/\bconst\s+W\s*=\s*(\d+)\s*,\s*H\s*=\s*(\d+)/);
if (dimensionsMatch) {
  declaredWidth = Number(dimensionsMatch[1]);
  declaredHeight = Number(dimensionsMatch[2]);
}
const timelineText = extractObjectAfter(htmlSource, 'TL=');
if (timelineText) {
  try {
    const timeline = JSON.parse(timelineText);
    declaredDuration = Number(timeline?.T?.total ?? timeline?.total ?? timeline?.duration);
  } catch {}
}
if (!(declaredDuration > 0)) {
  const durationMatches = [...htmlSource.matchAll(/(?:totalDuration|duration|total)\s*[=:]\s*["']?(\d+(?:\.\d+)?)/gi)]
    .map(match => Number(match[1])).filter(value => value > 0 && value <= 3600);
  if (durationMatches.length) declaredDuration = Math.max(...durationMatches);
}

// Ambil audio base64 dari HTML biar videonya gak bisu
let audioFile = null;
const audioMatch = htmlSource.match(/data:audio\/[^;]+;base64,([A-Za-z0-9+/=]+)/);
if (audioMatch) {
  audioFile = path.join(work, 'audio.mp3');
  await fs.writeFile(audioFile, Buffer.from(audioMatch[1], 'base64'));
  console.log('Audio ketemu, bakal dimasukin ke MP4');
}

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required']
});
try {
  const page = await browser.newPage({ viewport: { width: declaredWidth || 1280, height: declaredHeight || 720 }, deviceScaleFactor: 1 });
  page.on('console', message => console.log(`[browser:${message.type()}] ${message.text()}`));
  page.on('pageerror', error => console.log(`[pageerror] ${error.message}`));
  await page.goto('file://' + html, { waitUntil: 'load', timeout: 60000 });

  // Tunggu sampe window.frame siap (Three.js dari CDN butuh waktu)
  try {
    await page.waitForFunction(() => typeof window.frame === 'function', { timeout: 30000 });
    console.log('window.frame siap');
  } catch {
    console.log('window.frame tidak ketemu, lanjut pake animasi biasa');
    await page.waitForTimeout(2000);
  }

  const pageInfo = await page.evaluate(() => {
    const valid = (w, h) => Number.isFinite(w) && Number.isFinite(h) && w >= 320 && h >= 320 && w <= 3840 && h <= 3840;
    const canvases = [...document.querySelectorAll('canvas')].map(el => {
      const rect = el.getBoundingClientRect();
      const intrinsic = valid(el.width, el.height) && !(el.width === 300 && el.height === 150);
      const width = intrinsic ? el.width : Math.round(rect.width);
      const height = intrinsic ? el.height : Math.round(rect.height);
      return { width, height, area: width * height };
    }).filter(item => valid(item.width, item.height)).sort((a, b) => b.area - a.area);
    const videos = [...document.querySelectorAll('video')].map(el => ({ width: el.videoWidth || el.width, height: el.videoHeight || el.height, duration: el.duration }))
      .filter(item => valid(item.width, item.height));
    const animations = document.getAnimations().map(animation => Number(animation.effect?.getComputedTiming?.().endTime)).filter(value => Number.isFinite(value) && value > 0);
    return {
      canvas: canvases[0] || null,
      video: videos[0] || null,
      videoDuration: videos.filter(item => Number.isFinite(item.duration)).reduce((max, item) => Math.max(max, item.duration), 0),
      animationDuration: animations.length ? Math.max(...animations) / 1000 : 0,
      svgDuration: [...document.querySelectorAll('animate, animateTransform, set')].map(el => {
        const raw = el.getAttribute('dur') || '';
        const m = raw.match(/([\d.]+)(ms|s)?/);
        return m ? Number(m[1]) * (m[2] === 'ms' ? .001 : 1) : 0;
      }).reduce((a, b) => Math.max(a, b), 0)
    };
  });

  const width = Math.min(3840, Math.max(320, Math.round((declaredWidth || pageInfo.canvas?.width || pageInfo.video?.width || 1280) / 2) * 2));
  const height = Math.min(3840, Math.max(320, Math.round((declaredHeight || pageInfo.canvas?.height || pageInfo.video?.height || 720) / 2) * 2));
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(300);

  const duration = Math.min(600, Math.max(1,
    declaredDuration || pageInfo.videoDuration || pageInfo.animationDuration || pageInfo.svgDuration || 10
  ));
  const frames = Math.ceil(duration * fps);
  const hasFrameFunction = await page.evaluate(() => typeof window.frame === 'function');
  console.log(`Detected HTML duration: ${duration.toFixed(3)}s; rendering ${frames} frames at ${fps} FPS (${width}x${height})`);

  // Freeze native Web Animations and drive explicit frame(t) timelines at exact timestamps.
  await page.evaluate(() => {
    document.getAnimations().forEach(animation => animation.pause());
    const au = document.getElementById('au'); if (au) au.pause();
    const btn = document.getElementById('snd'); if (btn) btn.remove();
    const load = document.getElementById('load'); if (load) load.remove();
    document.body.style.margin = '0';
    document.body.style.background = '#000';
    window.requestAnimationFrame = () => 0;
  });
  await page.waitForTimeout(200);

  const frameDir = path.join(work, 'frames');
  await fs.mkdir(frameDir, { recursive: true });
  for (let i = 0; i < frames; i++) {
    const time = i / fps;
    if (hasFrameFunction) {
      await page.evaluate(t => window.frame(t), time);
    } else {
      await page.evaluate(t => document.getAnimations().forEach(animation => {
        try { animation.currentTime = t * 1000; } catch {}
      }), time);
      if (i > 0) await page.waitForTimeout(1000 / fps);
    }
    await page.screenshot({ path: path.join(frameDir, `frame-${String(i).padStart(6, '0')}.png`), type: 'png' });
    if (i % (fps * 5) === 0) console.log(`Rendered ${i}/${frames} frames`);
  }

  const ffmpegArgs = [
    '-y', '-framerate', String(fps), '-i', path.join(frameDir, 'frame-%06d.png')
  ];
  if (audioFile) ffmpegArgs.push('-i', audioFile);
  ffmpegArgs.push(
    '-vf', 'scale=1080:1920:flags=lanczos',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-pix_fmt', 'yuv420p', '-r', String(fps)
  );
  if (audioFile) ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
  ffmpegArgs.push('-movflags', '+faststart', 'output/video.mp4');

  await exec('ffmpeg', ffmpegArgs);
  console.log('MP4 ready: output/video.mp4');
} finally {
  await browser.close();
}
