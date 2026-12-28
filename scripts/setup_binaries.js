const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT, 'bin');

function commandExists(cmd) {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function downloadFile(url, destPath, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('Too many redirects'));
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'GSK-MediaVerse-Setup/2.0' } },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return resolve(downloadFile(next, destPath, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
        }
        const tmp = `${destPath}.part`;
        const file = fs.createWriteStream(tmp);
        res.pipe(file);
        file.on('finish', () => {
          file.close(() => {
            fs.renameSync(tmp, destPath);
            resolve(destPath);
          });
        });
        file.on('error', (err) => {
          try { fs.unlinkSync(tmp); } catch {}
          reject(err);
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(120000, () => {
      req.destroy(new Error(`Timeout downloading ${url}`));
    });
  });
}

function resolveFfmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const localName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const localBin = path.join(BIN_DIR, localName);
  if (fs.existsSync(localBin) && fs.statSync(localBin).size > 1_000_000) {
    return localBin;
  }
  if (commandExists('ffmpeg')) return 'ffmpeg';
  return null;
}

function resolveYtDlpPath() {
  if (process.env.YTDLP_PATH && fs.existsSync(process.env.YTDLP_PATH)) {
    return process.env.YTDLP_PATH;
  }
  const localName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const localBin = path.join(BIN_DIR, localName);
  if (fs.existsSync(localBin) && fs.statSync(localBin).size > 1_000_000) {
    return localBin;
  }
  if (commandExists('yt-dlp')) return 'yt-dlp';
  // Common Windows Python Scripts path fallback
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const pyScripts = path.join(
      process.env.LOCALAPPDATA,
      'Programs',
      'Python',
      'Python312',
      'Scripts',
      'yt-dlp.exe'
    );
    if (fs.existsSync(pyScripts)) return pyScripts;
  }
  return null;
}

async function ensureBinaries({ logger = console } = {}) {
  if (!fs.existsSync(BIN_DIR)) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
  }

  let ffmpegPath = resolveFfmpegPath();
  let ytDlpPath = resolveYtDlpPath();

  if (process.platform === 'linux') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

    if (!ffmpegPath) {
      const dest = path.join(BIN_DIR, 'ffmpeg');
      const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/ffmpeg-linux-${arch}`;
      logger.log(`[setup] Downloading static ffmpeg (${arch})...`);
      await downloadFile(url, dest);
      fs.chmodSync(dest, 0o755);
      ffmpegPath = dest;
      logger.log(`[setup] ffmpeg ready at ${dest}`);
    }

    if (!ytDlpPath) {
      const dest = path.join(BIN_DIR, 'yt-dlp');
      const asset = arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
      const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
      logger.log(`[setup] Downloading yt-dlp (${asset})...`);
      await downloadFile(url, dest);
      fs.chmodSync(dest, 0o755);
      ytDlpPath = dest;
      logger.log(`[setup] yt-dlp ready at ${dest}`);
    }
  }

  return { ffmpegPath, ytDlpPath };
}

if (require.main === module) {
  ensureBinaries()
    .then((res) => {
      console.log('[setup] Binary check complete:', res);
    })
    .catch((err) => {
      console.error('[setup] Warning:', err.message);
      process.exitCode = 0; // Don't hard-fail build; server retries lazily on startup
    });
}

module.exports = { ensureBinaries, resolveFfmpegPath, resolveYtDlpPath };
