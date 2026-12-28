/**
 * GSK MEDIAVERSE v2.0 - Real Full-Stack Media Engine
 * Powered by Node.js + yt-dlp + FFmpeg (zero mock outputs)
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { ensureBinaries, resolveFfmpegPath, resolveYtDlpPath } = require('./scripts/setup_binaries');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_UPLOAD_BYTES = (parseInt(process.env.MAX_UPLOAD_SIZE_MB || '200', 10) || 200) * 1024 * 1024;
const ROOT_DIR = __dirname;
const TEMP_DIR = path.join(ROOT_DIR, 'temp_storage');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const COOKIES_PATH = path.join(TEMP_DIR, '_ytdlp_cookies.txt');

fs.mkdirSync(TEMP_DIR, { recursive: true });

// Write optional base64-encoded (or raw Netscape) cookies file for yt-dlp (YouTube/Instagram auth if configured on Render)
function getCookiesPath() {
  const raw = process.env.YTDLP_COOKIES_B64;
  if (raw && raw.trim()) {
    try {
      const trimmed = raw.trim();
      let content = '';
      if (trimmed.startsWith('# Netscape') || trimmed.includes('\t')) {
        content = trimmed;
      } else {
        content = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf8');
      }
      if (content.trim()) {
        fs.writeFileSync(COOKIES_PATH, content, 'utf8');
        return COOKIES_PATH;
      }
    } catch {}
  }
  if (process.env.YTDLP_COOKIES_PATH && fs.existsSync(process.env.YTDLP_COOKIES_PATH)) {
    return process.env.YTDLP_COOKIES_PATH;
  }
  return null;
}

let binState = {
  ffmpegPath: resolveFfmpegPath(),
  ytDlpPath: resolveYtDlpPath(),
  ready: false,
  error: null,
};

let initPromise = null;
function initBinaries() {
  if (!initPromise) {
    initPromise = ensureBinaries()
      .then((res) => {
        binState = { ...binState, ...res, ready: true, error: null };
        console.log('[engine] Binaries ready:', {
          ffmpeg: Boolean(res.ffmpegPath),
          ytDlp: Boolean(res.ytDlpPath),
          ffmpegPath: res.ffmpegPath,
          ytDlpPath: res.ytDlpPath,
        });
        return binState;
      })
      .catch((err) => {
        binState = { ...binState, ready: false, error: err.message };
        console.error('[engine] Binary init warning:', err.message);
        initPromise = null; // allow retry on next request
        return binState;
      });
  }
  return initPromise;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  '.webm': 'video/webm',
};

// Periodic Temp Cleaner (every 10 mins, delete files older than 30 mins, except cookies file)
setInterval(() => {
  try {
    const now = Date.now();
    for (const file of fs.readdirSync(TEMP_DIR)) {
      if (file === '_ytdlp_cookies.txt') continue;
      const fp = path.join(TEMP_DIR, file);
      const stat = fs.statSync(fp);
      if (stat.isFile() && now - stat.mtimeMs > 30 * 60 * 1000) {
        fs.unlinkSync(fp);
      }
    }
  } catch {}
}, 10 * 60 * 1000);

function safeUnlink(fp) {
  if (!fp) return;
  try {
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch {}
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('JSON payload too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function saveRawBodyToFile(req, destPath) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let failed = false;
    const out = fs.createWriteStream(destPath);
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > MAX_UPLOAD_BYTES) {
        failed = true;
        out.destroy();
        safeUnlink(destPath);
        req.destroy();
        reject(new Error(`File exceeds maximum limit of ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB.`));
      }
    });
    req.pipe(out);
    out.on('finish', () => {
      if (failed) return;
      if (total === 0) {
        safeUnlink(destPath);
        return reject(new Error('Uploaded file is empty.'));
      }
      resolve(total);
    });
    out.on('error', (err) => {
      if (failed) return;
      failed = true;
      safeUnlink(destPath);
      reject(err);
    });
    req.on('error', (err) => {
      if (failed) return;
      failed = true;
      out.destroy();
      safeUnlink(destPath);
      reject(err);
    });
  });
}

function runProcess(cmd, args, { timeoutMs = 240000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let killedByTimeout = false;

    const timer = setTimeout(() => {
      killedByTimeout = true;
      proc.kill('SIGKILL');
    }, timeoutMs);

    proc.stdout.on('data', (d) => {
      if (stdout.length < 5_000_000) stdout += d.toString();
    });
    proc.stderr.on('data', (d) => {
      if (stderr.length < 500_000) stderr += d.toString();
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (killedByTimeout) {
        return reject(new Error('Operation timed out on server. Try a shorter clip or lower quality.'));
      }
      resolve({ code, stdout, stderr });
    });
  });
}

function detectPlatform(url) {
  if (!url) return 'generic';
  if (/youtube\.com|youtu\.be/i.test(url)) return 'youtube';
  if (/instagram\.com/i.test(url)) return 'instagram';
  if (/tiktok\.com/i.test(url)) return 'tiktok';
  if (/facebook\.com|fb\.watch/i.test(url)) return 'facebook';
  if (/twitter\.com|x\.com/i.test(url)) return 'twitter';
  return 'generic';
}

function isValidHttpUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isDirectMediaUrl(str) {
  return /\.(mp4|mov|webm|mkv|mp3|wav|m4a|aac|ogg)(\?|#|$)/i.test(str);
}

function formatDuration(sec) {
  if (!sec || isNaN(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function extractYouTubeId(url) {
  const match = url.match(/(?:v=|\/shorts\/|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

function extractInstagramCode(url) {
  const match = url.match(/(?:p|reel|reels|tv)\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function sanitizeFileStem(name, fallback = 'gsk_media') {
  const cleaned = String(name || fallback)
    .replace(/[^a-zA-Z0-9_\-\s]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 48);
  return cleaned || fallback;
}

function buildFriendlyYtDlpError(stderr, platform) {
  const low = (stderr || '').toLowerCase();
  if (low.includes('sign in to confirm') || low.includes('not a bot') || low.includes('confirm your age')) {
    return (
      `${platform === 'instagram' ? 'Instagram' : 'YouTube'} requested login/bot verification from this cloud server IP. ` +
      'Try another public link, upload the file directly into the Converter / Video Editor / Audio Cutter, ' +
      'or configure YTDLP_COOKIES_B64 in Render environment variables.'
    );
  }
  if (low.includes('private') || low.includes('login required') || low.includes('empty media response')) {
    return 'This post appears to be private, deleted, or login-gated. Only publicly accessible media can be downloaded.';
  }
  if (low.includes('video unavailable') || low.includes('not available')) {
    return 'This video is unavailable or region-restricted.';
  }
  if (low.includes('unsupported url')) {
    return 'That URL format is not supported. Paste a public YouTube, Instagram Reel/Post, or direct MP4/MP3 link.';
  }
  const lastLine = (stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('WARNING:'))
    .slice(-1)[0];
  return lastLine ? lastLine.replace(/^ERROR:\s*/i, '') : 'Media extraction failed for this link.';
}

async function fetchYouTubeOEmbed(url) {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, {
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

// Attempt extracting direct public video URL from Instagram embed page as fallback
async function fetchInstagramEmbedDirect(url) {
  const code = extractInstagramCode(url);
  if (!code) return null;
  const candidates = [
    `https://www.instagram.com/reel/${code}/embed/captioned/`,
    `https://www.instagram.com/p/${code}/embed/captioned/`,
    `https://www.instagram.com/reel/${code}/embed/`,
  ];
  for (const embedUrl of candidates) {
    try {
      const res = await fetch(embedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) continue;
      const html = await res.text();
      const videoMatch =
        html.match(/"video_url"\s*:\s*"([^"]+)"/) ||
        html.match(/<video[^>]+src="([^"]+)"/i) ||
        html.match(/property="og:video"\s+content="([^"]+)"/i);
      const thumbMatch =
        html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+)"/i) ||
        html.match(/"display_url"\s*:\s*"([^"]+)"/);
      const authorMatch = html.match(/class="UsernameText"[^>]*>([^<]+)</i);
      const unesc = (s) =>
        s
          ? s
              .replace(/\\u0026/g, '&')
              .replace(/\\\//g, '/')
              .replace(/&amp;/g, '&')
          : null;
      if (videoMatch || thumbMatch) {
        return {
          videoUrl: videoMatch ? unesc(videoMatch[1]) : null,
          thumbnail: thumbMatch ? unesc(thumbMatch[1]) : null,
          author: authorMatch ? authorMatch[1].trim() : '@instagram_creator',
          code,
        };
      }
    } catch {}
  }
  return null;
}

function buildYtDlpBaseArgs(platform, clientSpec = null) {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-check-certificates',
    '--geo-bypass',
    '--js-runtimes',
    `node:${process.execPath}`,
  ];
  const cookies = getCookiesPath();
  if (cookies) {
    args.push('--cookies', cookies);
  }
  if (binState.ffmpegPath) {
    const ffmpegDir = binState.ffmpegPath === 'ffmpeg' ? null : path.dirname(binState.ffmpegPath);
    if (ffmpegDir) args.push('--ffmpeg-location', ffmpegDir);
  }
  if (platform === 'youtube') {
    if (clientSpec) {
      args.push('--extractor-args', `youtube:player_client=${clientSpec}`);
    } else if (!cookies) {
      // Unauthenticated default: let yt-dlp pick its best client with Node JS runtime enabled
    }
  } else if (platform === 'instagram') {
    args.push(
      '--user-agent',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    );
  }
  return args;
}

function buildDefaultVideoFormats() {
  return [
    { format_id: '1080p', resolution: '1080p Full HD', extension: 'mp4', note: 'Best up to 1080p MP4', has_audio: true, has_video: true },
    { format_id: '720p', resolution: '720p HD', extension: 'mp4', note: 'Standard HD • Fast', has_audio: true, has_video: true },
    { format_id: '480p', resolution: '480p SD', extension: 'mp4', note: 'Balanced Size', has_audio: true, has_video: true },
    { format_id: '360p', resolution: '360p', extension: 'mp4', note: 'Data Saver', has_audio: true, has_video: true },
  ];
}

function buildDefaultAudioFormats() {
  return [
    { format_id: 'mp3_320k', resolution: '320 kbps', extension: 'mp3', note: 'Studio Quality MP3', has_audio: true, has_video: false },
    { format_id: 'mp3_256k', resolution: '256 kbps', extension: 'mp3', note: 'High Quality MP3', has_audio: true, has_video: false },
    { format_id: 'mp3_192k', resolution: '192 kbps', extension: 'mp3', note: 'Standard MP3', has_audio: true, has_video: false },
    { format_id: 'mp3_128k', resolution: '128 kbps', extension: 'mp3', note: 'Compact MP3', has_audio: true, has_video: false },
    { format_id: 'wav_lossless', resolution: 'Lossless', extension: 'wav', note: 'Uncompressed WAV', has_audio: true, has_video: false },
    { format_id: 'aac_256k', resolution: '256 kbps', extension: 'aac', note: 'Apple AAC', has_audio: true, has_video: false },
    { format_id: 'm4a_192k', resolution: '192 kbps', extension: 'm4a', note: 'M4A Audio', has_audio: true, has_video: false },
  ];
}

function buildAtempoChain(speed) {
  const s = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  if (Math.abs(s - 1.0) < 0.01) return null;
  return `atempo=${s.toFixed(2)}`;
}

async function fetchDirectUrlToFile(url, destPath) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36',
    },
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error(`Remote server returned HTTP ${res.status}`);
  const out = fs.createWriteStream(destPath);
  const reader = res.body.getReader();
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_UPLOAD_BYTES) {
        throw new Error('Remote media exceeds 200 MB limit.');
      }
      out.write(Buffer.from(value));
    }
    await new Promise((resolve, reject) => {
      out.end(resolve);
      out.on('error', reject);
    });
  } catch (err) {
    out.destroy();
    safeUnlink(destPath);
    throw err;
  }
  return total;
}

async function runFfmpegConvert(inputPath, outputPath, targetFormat, { bitrate = '320k', gifFps = 15, startTime = null, endTime = null, speed = 1.0, volume = 1.0 } = {}) {
  const ffmpeg = binState.ffmpegPath || resolveFfmpegPath();
  if (!ffmpeg) throw new Error('FFmpeg is not available on this server.');

  const validBitrates = new Set(['320k', '256k', '192k', '128k']);
  const br = validBitrates.has(bitrate) ? bitrate : '192k';
  const fps = Math.max(5, Math.min(30, parseInt(gifFps, 10) || 15));
  const fmt = String(targetFormat || 'mp3').toLowerCase().replace('.', '');

  const timeArgs = [];
  if (startTime !== null && !isNaN(startTime) && startTime >= 0) {
    timeArgs.push('-ss', startTime.toFixed(2));
  }
  const hasEnd = endTime !== null && !isNaN(endTime) && endTime > (startTime || 0);
  const dur = hasEnd ? Math.max(0.1, endTime - (startTime || 0)) : null;

  if (fmt === 'gif') {
    const palette = path.join(TEMP_DIR, `pal_${crypto.randomUUID().slice(0, 8)}.png`);
    try {
      const args1 = ['-y', ...timeArgs, '-i', inputPath];
      if (dur) args1.push('-t', dur.toFixed(2));
      args1.push('-vf', `fps=${fps},scale=480:-1:flags=lanczos,palettegen`, palette);
      const r1 = await runProcess(ffmpeg, args1);
      if (r1.code !== 0) throw new Error(r1.stderr.slice(-400) || 'GIF palette generation failed.');

      const args2 = ['-y', ...timeArgs, '-i', inputPath, '-i', palette];
      if (dur) args2.push('-t', dur.toFixed(2));
      args2.push('-filter_complex', `fps=${fps},scale=480:-1:flags=lanczos[x];[x][1:v]paletteuse`, outputPath);
      const r2 = await runProcess(ffmpeg, args2);
      if (r2.code !== 0 || !fs.existsSync(outputPath)) {
        throw new Error(r2.stderr.slice(-400) || 'GIF conversion failed.');
      }
      return outputPath;
    } finally {
      safeUnlink(palette);
    }
  }

  const audioFilters = [];
  const atempo = buildAtempoChain(speed);
  if (atempo) audioFilters.push(atempo);
  const vol = Math.max(0.05, Math.min(3.0, Number(volume) || 1.0));
  if (Math.abs(vol - 1.0) > 0.01) audioFilters.push(`volume=${vol.toFixed(2)}`);

  const args = ['-y', ...timeArgs, '-i', inputPath];
  if (dur) args.push('-t', dur.toFixed(2));

  if (fmt === 'mp3') {
    if (audioFilters.length) args.push('-af', audioFilters.join(','));
    args.push('-vn', '-c:a', 'libmp3lame', '-b:a', br, outputPath);
  } else if (fmt === 'wav') {
    if (audioFilters.length) args.push('-af', audioFilters.join(','));
    args.push('-vn', '-c:a', 'pcm_s16le', '-ar', '44100', outputPath);
  } else if (fmt === 'aac') {
    if (audioFilters.length) args.push('-af', audioFilters.join(','));
    args.push('-vn', '-c:a', 'aac', '-b:a', br, outputPath);
  } else if (fmt === 'm4a') {
    if (audioFilters.length) args.push('-af', audioFilters.join(','));
    args.push('-vn', '-c:a', 'aac', '-b:a', br, '-movflags', '+faststart', outputPath);
  } else if (fmt === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-c:a', 'libopus', outputPath);
  } else {
    // Default MP4 H.264/AAC yuv420p +faststart (universally playable in Android Gallery & iOS Photos)
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outputPath
    );
  }

  const res = await runProcess(ffmpeg, args);
  if (res.code !== 0 || !fs.existsSync(outputPath) || fs.statSync(outputPath).size < 100) {
    throw new Error(res.stderr.split(/\r?\n/).slice(-5).join(' ') || 'FFmpeg processing failed.');
  }
  return outputPath;
}

function streamMediaFile(req, res, filePath, fileName) {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const range = req.headers.range;
  const safeName = path.basename(fileName || filePath).replace(/"/g, '');

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? Math.min(parseInt(parts[1], 10), fileSize - 1) : fileSize - 1;
    if (isNaN(start) || start < 0 || start >= fileSize || end < start) {
      res.writeHead(416, {
        'Content-Range': `bytes */${fileSize}`,
        'Content-Type': contentType,
      });
      return res.end();
    }
    const chunksize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': contentType,
      'Content-Disposition': `inline; filename="${safeName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=3600',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    const inline = req.url.includes('inline=1') && !req.url.includes('dl=1');
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

function getHeaderParam(req, name, fallback = '') {
  const val = req.headers[name.toLowerCase()];
  if (!val) return fallback;
  try {
    return decodeURIComponent(Array.isArray(val) ? val[0] : val);
  } catch {
    return Array.isArray(val) ? val[0] : val;
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With, Range, x-target-format, x-file-name, x-bitrate, x-gif-fps, x-start-time, x-end-time, x-extract-audio, x-speed, x-volume'
  );

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // PWA root routes
  if (pathname === '/manifest.json') {
    const fp = path.join(PUBLIC_DIR, 'manifest.json');
    if (fs.existsSync(fp)) {
      res.writeHead(200, {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      return fs.createReadStream(fp).pipe(res);
    }
  }
  if (pathname === '/sw.js') {
    const fp = path.join(PUBLIC_DIR, 'sw.js');
    if (fs.existsSync(fp)) {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Service-Worker-Allowed': '/',
        'Cache-Control': 'no-cache',
      });
      return fs.createReadStream(fp).pipe(res);
    }
  }
  if (pathname === '/apple-touch-icon.png' || pathname === '/favicon.ico') {
    const fp = path.join(PUBLIC_DIR, 'icons', 'apple-touch-icon.png');
    if (fs.existsSync(fp)) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(fp).pipe(res);
    }
  }

  // API ROUTES
  if (pathname.startsWith('/api/')) {
    // 1. Health check
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        status: 'healthy',
        app: 'GSK MEDIAVERSE Engine',
        version: '2.0.0',
        platform: process.platform,
        node: process.version,
        max_upload_size_mb: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024),
        binaries: {
          ffmpeg: Boolean(binState.ffmpegPath || resolveFfmpegPath()),
          yt_dlp: Boolean(binState.ytDlpPath || resolveYtDlpPath()),
          cookies_configured: Boolean(getCookiesPath()),
        },
        features: {
          youtube_video_downloader: true,
          youtube_audio_converter: true,
          instagram_video_downloader: true,
          instagram_audio_extractor: true,
          universal_converter: true,
          video_editor: true,
          audio_cutter: true,
          audio_studio: true,
          qr_code_share: true,
          download_history: true,
        },
      });
    }

    // 2. Thumbnail proxy (avoids Instagram CDN hotlink blocks)
    if (pathname === '/api/proxy/thumb' && req.method === 'GET') {
      const target = parsedUrl.searchParams.get('url') || '';
      if (!isValidHttpUrl(target)) {
        res.writeHead(400);
        return res.end('Invalid url');
      }
      try {
        const host = new URL(target).hostname.toLowerCase();
        const allowed =
          host.endsWith('ytimg.com') ||
          host.endsWith('youtube.com') ||
          host.endsWith('cdninstagram.com') ||
          host.endsWith('fbcdn.net') ||
          host.endsWith('unsplash.com');
        if (!allowed) {
          res.writeHead(403);
          return res.end('Host not allowed');
        }
        const upstream = await fetch(target, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (!upstream.ok) {
          res.writeHead(upstream.status);
          return res.end();
        }
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': upstream.headers.get('content-type') || 'image/jpeg',
          'Cache-Control': 'public, max-age=3600',
        });
        return res.end(buf);
      } catch {
        res.writeHead(502);
        return res.end();
      }
    }

    // 3. Real Media Metadata Extraction
    if (pathname === '/api/media/info' && req.method === 'POST') {
      try {
        const body = await parseJsonBody(req);
        const url = (body.url || '').trim();
        if (!url || !isValidHttpUrl(url)) {
          return sendJson(res, 400, { error: 'Please enter a valid http/https video or audio URL.' });
        }

        await initBinaries();
        const platform = detectPlatform(url);
        const ytId = extractYouTubeId(url);
        const igCode = extractInstagramCode(url);

        // Try direct media URL shortcut
        if (isDirectMediaUrl(url)) {
          const base = path.basename(new URL(url).pathname) || 'direct_media.mp4';
          return sendJson(res, 200, {
            id: crypto.randomUUID().slice(0, 8),
            title: path.parse(base).name,
            url,
            platform: 'generic',
            thumbnail: '',
            duration: 0,
            duration_formatted: 'Live',
            uploader: new URL(url).hostname,
            available_video_formats: buildDefaultVideoFormats(),
            available_audio_formats: buildDefaultAudioFormats(),
            live_extraction: true,
            notice: 'Direct media link ready to download or convert.',
          });
        }

        // Try real yt-dlp JSON extraction
        const ytDlp = binState.ytDlpPath || resolveYtDlpPath();
        if (ytDlp) {
          try {
            const args = [...buildYtDlpBaseArgs(platform), '--dump-single-json', '--skip-download', url];
            const resProc = await runProcess(ytDlp, args, { timeoutMs: 45000 });
            if (resProc.code === 0 && resProc.stdout.trim()) {
              const info = JSON.parse(resProc.stdout.trim().split('\n').pop());
              const rawFormats = Array.isArray(info.formats) ? info.formats : [];
              const seenRes = new Set();
              const videoFormats = [];
              const allowedHeights = [1080, 720, 480, 360, 240, 144];
              for (const h of allowedHeights) {
                const match = rawFormats.find((f) => f.vcodec && f.vcodec !== 'none' && Number(f.height) >= h - 20 && Number(f.height) <= h + 20);
                if (match && !seenRes.has(h)) {
                  seenRes.add(h);
                  videoFormats.push({
                    format_id: `${h}p`,
                    resolution: h >= 1080 ? '1080p Full HD' : h === 720 ? '720p HD' : `${h}p`,
                    extension: 'mp4',
                    note: h >= 720 ? 'HD MP4 • Audio + Video' : 'Compact MP4',
                    filesize_approx: match.filesize || match.filesize_approx || null,
                    has_audio: true,
                    has_video: true,
                  });
                }
              }
              let thumb = info.thumbnail || '';
              if (platform === 'instagram' && thumb) {
                thumb = `/api/proxy/thumb?url=${encodeURIComponent(thumb)}`;
              }
              return sendJson(res, 200, {
                id: String(info.id || ytId || igCode || crypto.randomUUID().slice(0, 8)),
                title: info.title || 'Public Media Stream',
                url,
                platform,
                thumbnail: thumb,
                duration: Number(info.duration) || 0,
                duration_formatted: formatDuration(info.duration),
                uploader: info.uploader || info.channel || info.uploader_id || 'Creator',
                view_count: info.view_count || null,
                available_video_formats: videoFormats.length ? videoFormats : buildDefaultVideoFormats(),
                available_audio_formats: buildDefaultAudioFormats(),
                live_extraction: true,
                notice: 'Live metadata extracted via yt-dlp.',
              });
            }
          } catch (err) {
            console.warn('[info] yt-dlp note:', err.message);
          }
        }

        // Fallback metadata for YouTube oEmbed or Instagram embed
        if (platform === 'youtube' && ytId) {
          const oe = await fetchYouTubeOEmbed(url);
          if (oe) {
            return sendJson(res, 200, {
              id: ytId,
              title: oe.title || `YouTube Video (${ytId})`,
              url,
              platform: 'youtube',
              thumbnail: oe.thumbnail_url || `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`,
              duration: 0,
              duration_formatted: 'Auto',
              uploader: oe.author_name || 'YouTube Channel',
              available_video_formats: buildDefaultVideoFormats(),
              available_audio_formats: buildDefaultAudioFormats(),
              live_extraction: true,
              notice: 'Metadata loaded via YouTube oEmbed.',
            });
          }
        }

        if (platform === 'instagram') {
          const ig = await fetchInstagramEmbedDirect(url);
          if (ig && (ig.videoUrl || ig.thumbnail)) {
            return sendJson(res, 200, {
              id: ig.code,
              title: `Instagram Reel #${ig.code}`,
              url,
              platform: 'instagram',
              thumbnail: ig.thumbnail ? `/api/proxy/thumb?url=${encodeURIComponent(ig.thumbnail)}` : '',
              duration: 0,
              duration_formatted: 'Reel',
              uploader: ig.author || '@instagram_creator',
              available_video_formats: buildDefaultVideoFormats(),
              available_audio_formats: buildDefaultAudioFormats(),
              live_extraction: Boolean(ig.videoUrl),
              notice: ig.videoUrl
                ? 'Public Instagram Reel stream found!'
                : 'Metadata loaded. Click Download to attempt stream fetch.',
            });
          }
        }

        return sendJson(res, 422, {
          error:
            'Could not extract media metadata from this link. It may be private, deleted, age-restricted, or temporarily rate-limited by the platform.',
        });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // 4. Real Media Download (YouTube, Instagram, Direct URLs) -> ZERO mock sample files!
    if (pathname === '/api/media/download' && req.method === 'POST') {
      try {
        const body = await parseJsonBody(req);
        const url = String(body.url || '').trim();
        const formatType = body.format_type === 'audio' ? 'audio' : 'video';
        const qualityRaw = String(body.quality || '720p');
        const audioFormat = String(body.audio_format || 'mp3').toLowerCase().replace('.', '');
        const audioBitrate = String(body.audio_bitrate || '192k');
        const cleanTitle = sanitizeFileStem(body.title, 'gsk_media');

        if (!url || !isValidHttpUrl(url)) {
          return sendJson(res, 400, { error: 'Please provide a valid media URL.' });
        }

        await initBinaries();
        const platform = detectPlatform(url);
        const jobId = crypto.randomUUID().slice(0, 8);
        const ext = formatType === 'audio' ? (['mp3', 'wav', 'aac', 'm4a'].includes(audioFormat) ? audioFormat : 'mp3') : 'mp4';
        const outFileName = `${cleanTitle}_${jobId}.${ext}`;
        const outPath = path.join(TEMP_DIR, outFileName);

        // Path A: Direct HTTP media link (.mp4, .mp3, etc.)
        if (isDirectMediaUrl(url)) {
          const rawPath = path.join(TEMP_DIR, `raw_${jobId}${path.extname(new URL(url).pathname) || '.mp4'}`);
          try {
            await fetchDirectUrlToFile(url, rawPath);
            if (formatType === 'audio' || path.extname(rawPath).toLowerCase() !== `.${ext}`) {
              await runFfmpegConvert(rawPath, outPath, ext, { bitrate: audioBitrate });
              safeUnlink(rawPath);
            } else {
              fs.renameSync(rawPath, outPath);
            }
            const stat = fs.statSync(outPath);
            return sendJson(res, 200, {
              job_id: jobId,
              status: 'completed',
              download_url: `/api/media/stream/${outFileName}`,
              file_name: outFileName,
              file_size: stat.size,
              format: ext,
              quality: qualityRaw,
            });
          } catch (err) {
            safeUnlink(rawPath);
            safeUnlink(outPath);
            return sendJson(res, 422, { error: 'Direct media download failed: ' + err.message });
          }
        }

        // Path B: Real yt-dlp download (try multiple standard player clients for YouTube)
        const ytDlp = binState.ytDlpPath || resolveYtDlpPath();
        let lastErr = '';
        if (ytDlp) {
          const maxHeightMatch = qualityRaw.match(/(\d{3,4})/);
          const maxHeight = maxHeightMatch ? parseInt(maxHeightMatch[1], 10) : 720;
          const outTmpl = path.join(TEMP_DIR, `${cleanTitle}_${jobId}.%(ext)s`);
          const hasCookies = Boolean(getCookiesPath());
          const clientSpecs =
            platform === 'youtube'
              ? hasCookies
                ? [null, 'web,mweb', 'tv']
                : [null, 'android_vr,ios', 'mweb,tv']
              : [null];

          for (const spec of clientSpecs) {
            const args = [...buildYtDlpBaseArgs(platform, spec), '-o', outTmpl];
            if (formatType === 'audio') {
              args.push('-x', '--audio-format', ext, '--audio-quality', audioBitrate.replace('k', 'K'));
            } else {
              args.push(
                '-f',
                `bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]/b[height<=${maxHeight}][ext=mp4]/b[height<=${maxHeight}]/best`,
                '--merge-output-format',
                'mp4'
              );
            }
            args.push(url);

            const procRes = await runProcess(ytDlp, args, { timeoutMs: 240000 });
            lastErr = procRes.stderr || procRes.stdout;

            if (procRes.code === 0) {
              let finalPath = outPath;
              if (!fs.existsSync(finalPath)) {
                const found = fs.readdirSync(TEMP_DIR).find((f) => f.includes(`_${jobId}.`) && !f.endsWith('.part'));
                if (found) finalPath = path.join(TEMP_DIR, found);
              }
              if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 1000) {
                const finalName = path.basename(finalPath);
                const stat = fs.statSync(finalPath);
                return sendJson(res, 200, {
                  job_id: jobId,
                  status: 'completed',
                  download_url: `/api/media/stream/${finalName}`,
                  file_name: finalName,
                  file_size: stat.size,
                  format: path.extname(finalName).slice(1) || ext,
                  quality: qualityRaw,
                });
              }
            }
          }
        }

        // Path C: Instagram embed direct video fallback
        if (platform === 'instagram') {
          const ig = await fetchInstagramEmbedDirect(url);
          if (ig && ig.videoUrl) {
            const rawIg = path.join(TEMP_DIR, `ig_raw_${jobId}.mp4`);
            try {
              await fetchDirectUrlToFile(ig.videoUrl, rawIg);
              if (formatType === 'audio') {
                await runFfmpegConvert(rawIg, outPath, ext, { bitrate: audioBitrate });
                safeUnlink(rawIg);
              } else {
                fs.renameSync(rawIg, outPath);
              }
              const stat = fs.statSync(outPath);
              return sendJson(res, 200, {
                job_id: jobId,
                status: 'completed',
                download_url: `/api/media/stream/${outFileName}`,
                file_name: outFileName,
                file_size: stat.size,
                format: ext,
                quality: 'Original HD',
              });
            } catch (err) {
              safeUnlink(rawIg);
              safeUnlink(outPath);
              lastErr = err.message;
            }
          }
        }

        safeUnlink(outPath);
        return sendJson(res, 422, {
          error: buildFriendlyYtDlpError(lastErr, platform),
        });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    // 5. Stream / Download File with HTTP Range Support
    if (pathname.startsWith('/api/media/stream/')) {
      const fileName = path.basename(decodeURIComponent(pathname.replace('/api/media/stream/', '')));
      const filePath = path.join(TEMP_DIR, fileName);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        return streamMediaFile(req, res, filePath, fileName);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('File not found or expired (temp files are removed after 30 minutes).');
    }

    // 6. Real Universal Converter (FFmpeg on actual uploaded file!)
    if (pathname === '/api/convert/file' && req.method === 'POST') {
      let inPath = null;
      let outPath = null;
      try {
        await initBinaries();
        const targetFormat = getHeaderParam(req, 'x-target-format', 'mp3').toLowerCase().replace('.', '');
        const bitrate = getHeaderParam(req, 'x-bitrate', '192k').toLowerCase();
        const gifFps = parseInt(getHeaderParam(req, 'x-gif-fps', '15'), 10) || 15;
        const originalName = getHeaderParam(req, 'x-file-name', 'media.mp4');
        const allowedFormats = new Set(['mp3', 'wav', 'aac', 'm4a', 'mp4', 'webm', 'gif']);
        if (!allowedFormats.has(targetFormat)) {
          return sendJson(res, 400, { error: `Unsupported target format: ${targetFormat}` });
        }

        const fileId = crypto.randomUUID().slice(0, 8);
        const origExt = path.extname(originalName).toLowerCase() || '.mp4';
        const baseName = sanitizeFileStem(path.parse(originalName).name, 'converted');
        inPath = path.join(TEMP_DIR, `in_${fileId}${origExt}`);
        const outFileName = `gsk_${baseName}_${fileId}.${targetFormat}`;
        outPath = path.join(TEMP_DIR, outFileName);

        await saveRawBodyToFile(req, inPath);
        await runFfmpegConvert(inPath, outPath, targetFormat, { bitrate, gifFps });
        safeUnlink(inPath);
        inPath = null;

        const stat = fs.statSync(outPath);
        return sendJson(res, 200, {
          success: true,
          download_url: `/api/media/stream/${outFileName}`,
          file_name: outFileName,
          file_size: stat.size,
          format: targetFormat,
        });
      } catch (err) {
        safeUnlink(inPath);
        safeUnlink(outPath);
        return sendJson(res, 500, { error: 'Conversion failed: ' + err.message });
      }
    }

    // 7. Real Video Editor / Trimmer (FFmpeg on actual uploaded video!)
    if (pathname === '/api/editor/trim' && req.method === 'POST') {
      let inPath = null;
      let outPath = null;
      try {
        await initBinaries();
        const startTime = Math.max(0, parseFloat(getHeaderParam(req, 'x-start-time', '0')) || 0);
        const endTimeRaw = parseFloat(getHeaderParam(req, 'x-end-time', '0'));
        const endTime = !isNaN(endTimeRaw) && endTimeRaw > startTime ? endTimeRaw : null;
        const extractAudio = getHeaderParam(req, 'x-extract-audio', '0') === '1';
        const originalName = getHeaderParam(req, 'x-file-name', 'video.mp4');
        const ext = extractAudio ? 'mp3' : 'mp4';

        const fileId = crypto.randomUUID().slice(0, 8);
        const origExt = path.extname(originalName).toLowerCase() || '.mp4';
        const baseName = sanitizeFileStem(path.parse(originalName).name, 'trimmed');
        inPath = path.join(TEMP_DIR, `edit_in_${fileId}${origExt}`);
        const outFileName = `gsk_${baseName}_${Math.round(startTime)}s_${fileId}.${ext}`;
        outPath = path.join(TEMP_DIR, outFileName);

        await saveRawBodyToFile(req, inPath);
        await runFfmpegConvert(inPath, outPath, ext, {
          startTime,
          endTime,
          bitrate: '320k',
        });
        safeUnlink(inPath);
        inPath = null;

        const stat = fs.statSync(outPath);
        return sendJson(res, 200, {
          success: true,
          download_url: `/api/media/stream/${outFileName}`,
          file_name: outFileName,
          file_size: stat.size,
          format: ext,
        });
      } catch (err) {
        safeUnlink(inPath);
        safeUnlink(outPath);
        return sendJson(res, 500, { error: 'Video trimming failed: ' + err.message });
      }
    }

    // 8. Real Audio Cutter & Studio (Cut + Speed + Volume + Format conversion!)
    if (pathname === '/api/audio/process' && req.method === 'POST') {
      let inPath = null;
      let outPath = null;
      try {
        await initBinaries();
        const startTime = Math.max(0, parseFloat(getHeaderParam(req, 'x-start-time', '0')) || 0);
        const endTimeRaw = parseFloat(getHeaderParam(req, 'x-end-time', '0'));
        const endTime = !isNaN(endTimeRaw) && endTimeRaw > startTime ? endTimeRaw : null;
        const speed = Math.max(0.5, Math.min(2.0, parseFloat(getHeaderParam(req, 'x-speed', '1')) || 1.0));
        const volume = Math.max(0.1, Math.min(2.5, parseFloat(getHeaderParam(req, 'x-volume', '1')) || 1.0));
        const targetFormat = getHeaderParam(req, 'x-target-format', 'mp3').toLowerCase().replace('.', '');
        const bitrate = getHeaderParam(req, 'x-bitrate', '320k').toLowerCase();
        const originalName = getHeaderParam(req, 'x-file-name', 'audio.mp3');

        const ext = ['mp3', 'wav', 'aac', 'm4a'].includes(targetFormat) ? targetFormat : 'mp3';
        const fileId = crypto.randomUUID().slice(0, 8);
        const origExt = path.extname(originalName).toLowerCase() || '.mp3';
        const baseName = sanitizeFileStem(path.parse(originalName).name, 'audio_cut');
        inPath = path.join(TEMP_DIR, `aud_in_${fileId}${origExt}`);
        const outFileName = `gsk_${baseName}_cut_${fileId}.${ext}`;
        outPath = path.join(TEMP_DIR, outFileName);

        await saveRawBodyToFile(req, inPath);
        await runFfmpegConvert(inPath, outPath, ext, {
          startTime,
          endTime,
          speed,
          volume,
          bitrate,
        });
        safeUnlink(inPath);
        inPath = null;

        const stat = fs.statSync(outPath);
        return sendJson(res, 200, {
          success: true,
          download_url: `/api/media/stream/${outFileName}`,
          file_name: outFileName,
          file_size: stat.size,
          format: ext,
        });
      } catch (err) {
        safeUnlink(inPath);
        safeUnlink(outPath);
        return sendJson(res, 500, { error: 'Audio processing failed: ' + err.message });
      }
    }

    return sendJson(res, 404, { error: 'Endpoint Not Found' });
  }

  // STATIC FILE SERVING
  let safePath = pathname === '/' || pathname === '' ? '/index.html' : pathname;
  let localFile = path.join(PUBLIC_DIR, safePath);
  if (!localFile.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(localFile) && safePath.startsWith('/media/')) {
    localFile = path.join(ASSETS_DIR, path.basename(safePath));
  }
  if (!fs.existsSync(localFile)) {
    localFile = path.join(PUBLIC_DIR, 'index.html');
  }

  if (fs.existsSync(localFile) && fs.statSync(localFile).isFile()) {
    const ext = path.extname(localFile).toLowerCase();
    if (['.mp4', '.mp3', '.wav', '.webm', '.m4a'].includes(ext)) {
      return streamMediaFile(req, res, localFile, path.basename(localFile));
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    return fs.createReadStream(localFile).pipe(res);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('404 Not Found');
});

server.listen(PORT, HOST, () => {
  console.log(`\n=====================================================================`);
  console.log(`   GSK MEDIAVERSE v2.0 - Real yt-dlp + FFmpeg Studio Server`);
  console.log(`   URL: http://${HOST}:${PORT}`);
  console.log(`   Node: ${process.version} | Platform: ${process.platform}`);
  console.log(`=====================================================================\n`);
  // Ensure ffmpeg/yt-dlp ready asynchronously on startup
  initBinaries();
});
