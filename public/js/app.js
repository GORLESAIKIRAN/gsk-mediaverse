/**
 * GSK MEDIAVERSE v2.0 - Real Client Application Engine
 * Connected to real yt-dlp + FFmpeg backend (zero mock downloads)
 */

const state = {
  currentTab: 'youtube-video',
  isDark: true,
  mediaData: { ytVideo: null, ytAudio: null, igVideo: null, igAudio: null },
  selectedQuality: {
    ytVideo: '720p',
    ytAudioFmt: 'mp3',
    ytAudioBr: '320k',
    igVideo: '1080p',
    igAudioFmt: 'mp3',
  },
  converterFile: null,
  editorFile: null,
  studioFile: null,
  studio: {
    isPlaying: false,
    speed: 1.0,
    volume: 1.0,
    audioCtx: null,
    analyser: null,
    sourceNode: null,
    gainNode: null,
    rafId: null,
  },
  ytAudioEl: null,
  ytAudioPlaying: false,
  deferredInstallPrompt: null,
};

function refreshIcons() {
  if (window.lucide) window.lucide.createIcons();
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function formatSec(sec) {
  if (!sec || isNaN(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatFileSize(bytes) {
  if (!bytes || isNaN(bytes)) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerFileDownload(url, fileName, format = '') {
  const dlUrl = url + (url.includes('?') ? '&' : '?') + 'dl=1';
  const absUrl = dlUrl.startsWith('http') ? dlUrl : `${window.location.origin}${dlUrl}`;
  if (window.AndroidBridge && typeof window.AndroidBridge.downloadToGallery === 'function') {
    window.AndroidBridge.downloadToGallery(absUrl, fileName || 'gsk_media', format || '');
    return;
  }
  const a = document.createElement('a');
  a.href = dlUrl;
  a.download = fileName || '';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function shareFileToPhotos(url, fileName, format) {
  try {
    showToast('Preparing file for Photos / Gallery...', 'info');
    const res = await fetch(url);
    if (!res.ok) throw new Error('Could not load file.');
    const blob = await res.blob();
    const mime = blob.type || (format === 'mp4' ? 'video/mp4' : format === 'gif' ? 'image/gif' : 'audio/mpeg');
    const file = new File([blob], fileName, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: fileName });
      showToast('Shared! Choose "Save Video" / "Save to Gallery".', 'success');
    } else {
      triggerFileDownload(url, fileName, format);
    }
  } catch (e) {
    if (e && e.name !== 'AbortError') {
      triggerFileDownload(url, fileName, format);
    }
  }
}

// =========================================================================
// 1. PARTICLE CANVAS
// =========================================================================
function initParticleCanvas() {
  const canvas = document.getElementById('particleCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let width = (canvas.width = window.innerWidth);
  let height = (canvas.height = window.innerHeight);

  window.addEventListener('resize', () => {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
  });

  const particles = [];
  const count = Math.min(45, Math.floor(width / 30));
  for (let i = 0; i < count; i++) {
    particles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.4,
      vy: (Math.random() - 0.5) * 0.4,
      r: Math.random() * 1.6 + 0.8,
      c: Math.random() > 0.5 ? '#8b5cf6' : '#06b6d4',
    });
  }

  function animate() {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      if (p.x < 0) p.x = width;
      if (p.x > width) p.x = 0;
      if (p.y < 0) p.y = height;
      if (p.y > height) p.y = 0;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.c;
      ctx.globalAlpha = 0.45;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(animate);
  }
  animate();
}

// =========================================================================
// 2. TAB NAVIGATION & TOASTS
// =========================================================================
function switchTab(tabId) {
  state.currentTab = tabId;
  document.querySelectorAll('.tool-tab-content').forEach((el) => {
    el.classList.add('hidden');
    el.classList.remove('block');
  });
  const target = document.getElementById(`tab-${tabId}`);
  if (target) {
    target.classList.remove('hidden');
    target.classList.add('block');
  }
  document.querySelectorAll('.tab-button').forEach((btn) => {
    btn.classList.remove('border-violet-500/40', 'text-white', 'shadow-lg', 'shadow-violet-950/60');
    btn.classList.add('border-violet-800/20', 'text-slate-400');
  });
  const activeBtn = document.getElementById(`tabBtn-${tabId}`);
  if (activeBtn) {
    activeBtn.classList.add('border-violet-500/40', 'text-white', 'shadow-lg', 'shadow-violet-950/60');
    activeBtn.classList.remove('text-slate-400');
  }
  refreshIcons();
  if (tabId === 'youtube-audio') drawWaveform();
  if (tabId === 'audio-studio') startStudioSpectrumLoop();
}

function scrollToSection(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: 'smooth' });
}

function toggleMobileMenu() {
  const menu = document.getElementById('mobileMenu');
  if (menu) menu.classList.toggle('hidden');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  const borderClass =
    type === 'success' ? 'border-emerald-500/60 text-emerald-300' :
    type === 'error' ? 'border-red-500/60 text-red-300' :
    type === 'copy' ? 'border-cyan-500/60 text-cyan-300' :
    'border-violet-500/50 text-white';
  const icon =
    type === 'success' ? 'check-circle' :
    type === 'error' ? 'alert-triangle' :
    type === 'copy' ? 'clipboard-check' : 'info';

  toast.className = `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl glass-panel text-xs font-semibold shadow-2xl border max-w-sm ${borderClass}`;
  toast.innerHTML = `<i data-lucide="${icon}" class="w-4 h-4 shrink-0"></i><span>${escapeHtml(message)}</span>`;
  container.appendChild(toast);
  refreshIcons();
  setTimeout(() => toast.remove(), type === 'error' ? 6000 : 3500);
}

// =========================================================================
// 3. CLIPBOARD & UNIVERSAL URL HANDLER
// =========================================================================
async function pasteClipboardTo(inputId) {
  try {
    const text = await navigator.clipboard.readText();
    const input = document.getElementById(inputId);
    if (input) {
      input.value = text.trim();
      showToast('URL pasted from clipboard!', 'copy');
    }
  } catch {
    showToast('Clipboard permission denied. Please paste manually.', 'error');
  }
}

function handleUniversalAnalyze() {
  const input = document.getElementById('universalUrlInput');
  const url = (input ? input.value : '').trim();
  if (!url) return showToast('Please paste a YouTube or Instagram link first.', 'error');

  if (/instagram\.com/i.test(url)) {
    switchTab('instagram-video');
    document.getElementById('igVideoInput').value = url;
    fetchMediaInfo('igVideo');
  } else {
    switchTab('youtube-video');
    document.getElementById('ytVideoInput').value = url;
    fetchMediaInfo('ytVideo');
  }
  scrollToSection('studioTools');
}

function loadSample(type) {
  if (type === 'yt') {
    document.getElementById('ytVideoInput').value = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
    fetchMediaInfo('ytVideo');
  } else if (type === 'yt-audio') {
    document.getElementById('ytAudioInput').value = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
    fetchMediaInfo('ytAudio');
  } else if (type === 'ig') {
    const el = state.currentTab === 'instagram-audio'
      ? document.getElementById('igAudioInput')
      : document.getElementById('igVideoInput');
    if (el) {
      el.focus();
      showToast('Paste any public Instagram Reel/Post link to extract it.', 'info');
    }
  }
}

// =========================================================================
// 4. REAL METADATA FETCH & RENDER
// =========================================================================
async function fetchMediaInfo(key) {
  const inputMap = { ytVideo: 'ytVideoInput', ytAudio: 'ytAudioInput', igVideo: 'igVideoInput', igAudio: 'igAudioInput' };
  const btnMap = { ytVideo: 'ytVideoFetchBtn', ytAudio: 'ytAudioFetchBtn', igVideo: 'igVideoFetchBtn', igAudio: 'igAudioFetchBtn' };
  const url = (document.getElementById(inputMap[key])?.value || '').trim();
  const btn = document.getElementById(btnMap[key]);

  if (!url) return showToast('Please enter a valid media URL.', 'error');
  if (key.startsWith('ig') && !/instagram\.com/i.test(url)) {
    return showToast('Please enter a valid Instagram URL.', 'error');
  }

  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader" class="w-4 h-4 animate-spin"></i><span>Analyzing...</span>`;
    refreshIcons();
  }

  try {
    const res = await fetch('/api/media/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to analyze media.');
    state.mediaData[key] = data;
    renderMediaResult(key, data);
    showToast(data.notice || 'Media metadata loaded!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      refreshIcons();
    }
  }
}

function renderMediaResult(key, data) {
  if (key === 'ytVideo') {
    document.getElementById('ytVideoThumb').src = data.thumbnail || '';
    document.getElementById('ytVideoTitle').textContent = data.title;
    document.getElementById('ytVideoChannel').textContent = data.uploader || 'Creator';
    document.getElementById('ytVideoDuration').textContent = data.duration_formatted || '—';

    const qContainer = document.getElementById('ytVideoQualities');
    qContainer.innerHTML = '';
    const formats = data.available_video_formats || [];
    formats.forEach((f, idx) => {
      const selected = idx === 0;
      if (selected) state.selectedQuality.ytVideo = f.resolution;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `p-3 rounded-xl border text-left transition-all yt-res-card ${
        selected ? 'border-cyan-400 bg-cyan-950/40 text-white shadow-lg' : 'border-violet-900/40 bg-obsidian/70 text-slate-400 hover:text-white'
      }`;
      card.onclick = () => selectYtResolution(f.resolution, card);
      card.innerHTML = `<div class="text-xs font-extrabold text-white">${escapeHtml(f.resolution)}</div><div class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(f.note || 'MP4')}</div>`;
      qContainer.appendChild(card);
    });
    document.getElementById('ytVideoResult').classList.remove('hidden');
  } else if (key === 'ytAudio') {
    document.getElementById('ytAudioThumb').src = data.thumbnail || '';
    document.getElementById('ytAudioTitle').textContent = data.title;
    document.getElementById('ytAudioChannel').textContent = data.uploader || 'Creator';
    document.getElementById('ytAudioDuration').textContent = data.duration_formatted || '—';
    document.getElementById('ytAudioResult').classList.remove('hidden');
    drawWaveform();
  } else if (key === 'igVideo') {
    const thumb = document.getElementById('igVideoThumb');
    thumb.src = data.thumbnail || '';
    document.getElementById('igVideoTitle').textContent = data.title;
    document.getElementById('igVideoAuthor').textContent = data.uploader || '@instagram';
    document.getElementById('igVideoResult').classList.remove('hidden');
  } else if (key === 'igAudio') {
    document.getElementById('igAudioTitle').textContent = data.title;
    document.getElementById('igAudioAuthor').textContent = `Sound by ${data.uploader || '@instagram'}`;
    document.getElementById('igAudioResult').classList.remove('hidden');
  }
  refreshIcons();
}

function selectYtResolution(res, cardEl) {
  state.selectedQuality.ytVideo = res;
  document.querySelectorAll('.yt-res-card').forEach((c) => {
    c.classList.remove('border-cyan-400', 'bg-cyan-950/40', 'text-white', 'shadow-lg');
    c.classList.add('border-violet-900/40', 'bg-obsidian/70', 'text-slate-400');
  });
  cardEl.classList.add('border-cyan-400', 'bg-cyan-950/40', 'text-white', 'shadow-lg');
  cardEl.classList.remove('border-violet-900/40', 'bg-obsidian/70', 'text-slate-400');
}

function setAudioFormat(fmt) {
  state.selectedQuality.ytAudioFmt = fmt;
  document.querySelectorAll('.audio-fmt-btn').forEach((b) => {
    b.classList.toggle('border-violet-500', b.dataset.fmt === fmt);
    b.classList.toggle('bg-violet-900/40', b.dataset.fmt === fmt);
    b.classList.toggle('text-white', b.dataset.fmt === fmt);
  });
}

function setAudioBitrate(br) {
  state.selectedQuality.ytAudioBr = br;
  document.querySelectorAll('.audio-br-btn').forEach((b) => {
    b.classList.toggle('border-cyan-500', b.dataset.br === br);
    b.classList.toggle('bg-cyan-950/40', b.dataset.br === br);
    b.classList.toggle('text-cyan-300', b.dataset.br === br);
  });
}

function setIgAudioFormat(fmt) {
  state.selectedQuality.igAudioFmt = fmt;
  document.querySelectorAll('.ig-fmt-btn').forEach((b) => {
    b.classList.toggle('border-cyan-500', b.dataset.fmt === fmt);
    b.classList.toggle('bg-cyan-950/40', b.dataset.fmt === fmt);
    b.classList.toggle('text-white', b.dataset.fmt === fmt);
  });
}

// =========================================================================
// 5. REAL DOWNLOAD PROCESSING (NO FAKE SAMPLES!)
// =========================================================================
async function executeDownload(key) {
  const meta = state.mediaData[key];
  if (!meta) return showToast('Please analyze the media link first.', 'error');

  const isAudio = key.includes('Audio');
  const format = isAudio
    ? (key === 'ytAudio' ? state.selectedQuality.ytAudioFmt : state.selectedQuality.igAudioFmt)
    : 'mp4';
  const quality = isAudio
    ? (key === 'ytAudio' ? state.selectedQuality.ytAudioBr : '192k')
    : state.selectedQuality.ytVideo;

  const btnId = `${key}DownloadBtn`;
  const btn = document.getElementById(btnId);
  const origHtml = btn ? btn.innerHTML : '';
  const progressBox = document.getElementById('ytVideoProgressBox');
  const bar = document.getElementById('ytVideoProgressBar');
  const statusEl = document.getElementById('ytVideoProgressStatus');
  const pctEl = document.getElementById('ytVideoProgressPercent');

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader" class="w-4 h-4 animate-spin"></i><span>Downloading real ${format.toUpperCase()}...</span>`;
    refreshIcons();
  }
  if (key === 'ytVideo' && progressBox) {
    progressBox.classList.remove('hidden');
    if (statusEl) statusEl.textContent = 'Fetching stream with yt-dlp & FFmpeg...';
    if (pctEl) pctEl.textContent = 'Working...';
    if (bar) bar.style.width = '65%';
  }

  try {
    const res = await fetch('/api/media/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: meta.url,
        title: meta.title,
        format_type: isAudio ? 'audio' : 'video',
        quality,
        audio_format: format,
        audio_bitrate: quality,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Download failed.');

    if (key === 'ytVideo' && progressBox) {
      if (statusEl) statusEl.textContent = 'Ready! Saving to device...';
      if (pctEl) pctEl.textContent = '100%';
      if (bar) bar.style.width = '100%';
    }

    // Wire real downloaded audio into preview player
    if (key === 'ytAudio') {
      if (!state.ytAudioEl) state.ytAudioEl = new Audio();
      state.ytAudioEl.src = data.download_url + '?inline=1';
      state.ytAudioEl.load();
    }

    triggerFileDownload(data.download_url, data.file_name, data.format || '');
    if (window.confetti) {
      window.confetti({ particleCount: 70, spread: 65, origin: { y: 0.6 } });
    }
    addToHistory({
      id: data.job_id || String(Date.now()),
      title: meta.title,
      platform: meta.platform,
      format: (data.format || format).toUpperCase(),
      size: formatFileSize(data.file_size),
      date: new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      downloadUrl: data.download_url,
      fileName: data.file_name,
    });
    openSuccessModal(data.file_name, data.format || format, data.file_size, data.download_url);
    showToast('Download ready!', 'success');
  } catch (err) {
    if (key === 'ytVideo' && progressBox) {
      if (statusEl) statusEl.textContent = err.message;
      if (pctEl) pctEl.textContent = 'Failed';
      if (bar) bar.style.width = '0%';
    }
    showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      refreshIcons();
    }
  }
}

// =========================================================================
// 6. SUCCESS MODAL
// =========================================================================
function openSuccessModal(fileName, format, size, url) {
  document.getElementById('successFileName').textContent = fileName;
  document.getElementById('successFormat').textContent = `${String(format).toUpperCase()} File`;
  document.getElementById('successFileSize').textContent = formatFileSize(size);

  const previewUrl = url + (url.includes('?') ? '&' : '?') + 'inline=1';
  const videoEl = document.getElementById('successVideoPreview');
  const audioEl = document.getElementById('successAudioPreview');
  const isVid = ['mp4', 'webm', 'mov'].includes(String(format).toLowerCase());
  const isGif = String(format).toLowerCase() === 'gif';

  if (videoEl && audioEl) {
    videoEl.pause();
    audioEl.pause();
    if (isVid) {
      videoEl.src = previewUrl;
      videoEl.classList.remove('hidden');
      audioEl.classList.add('hidden');
    } else if (!isGif) {
      audioEl.src = previewUrl;
      audioEl.classList.remove('hidden');
      videoEl.classList.add('hidden');
    } else {
      videoEl.classList.add('hidden');
      audioEl.classList.add('hidden');
    }
  }

  const dlUrl = url + (url.includes('?') ? '&' : '?') + 'dl=1';
  const directBtn = document.getElementById('successDirectDownloadBtn');
  if (directBtn) {
    directBtn.href = dlUrl;
    directBtn.setAttribute('download', fileName);
    directBtn.onclick = (e) => {
      if (window.AndroidBridge && typeof window.AndroidBridge.downloadToGallery === 'function') {
        e.preventDefault();
        triggerFileDownload(url, fileName, format);
      } else {
        showToast('Saving file to Downloads / Gallery...', 'success');
      }
    };
  }
  const shareBtn = document.getElementById('successSharePhotosBtn');
  if (shareBtn) {
    shareBtn.onclick = () => shareFileToPhotos(url, fileName, format);
  }
  document.getElementById('successModal').classList.remove('hidden');
}

function closeSuccessModal() {
  document.getElementById('successModal').classList.add('hidden');
  const v = document.getElementById('successVideoPreview');
  const a = document.getElementById('successAudioPreview');
  if (v) { v.pause(); v.src = ''; }
  if (a) { a.pause(); a.src = ''; }
}

// =========================================================================
// 7. YOUTUBE AUDIO PREVIEW PLAYER
// =========================================================================
function drawWaveform() {
  const canvas = document.getElementById('ytAudioWaveform');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = canvas.offsetWidth || 500;
  canvas.height = canvas.offsetHeight || 56;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const bars = 48;
  const barW = canvas.width / bars - 2.5;
  const ratio = state.ytAudioEl && state.ytAudioEl.duration ? state.ytAudioEl.currentTime / state.ytAudioEl.duration : 0;
  for (let i = 0; i < bars; i++) {
    const h = Math.max(6, Math.abs(Math.sin(i * 0.35) * Math.cos(i * 0.15)) * (canvas.height - 10) + 6);
    ctx.fillStyle = i / bars <= ratio ? '#06b6d4' : '#6d28d9';
    ctx.fillRect(i * (barW + 2.5), (canvas.height - h) / 2, barW, h);
  }
}

function toggleYtAudioPlayback() {
  if (!state.ytAudioEl || !state.ytAudioEl.src) {
    return showToast('Click "Download Converted Audio" first to load the real audio preview.', 'info');
  }
  const icon = document.getElementById('ytAudioPlayIcon');
  if (state.ytAudioEl.paused) {
    state.ytAudioEl.play();
    if (icon) icon.setAttribute('data-lucide', 'pause');
  } else {
    state.ytAudioEl.pause();
    if (icon) icon.setAttribute('data-lucide', 'play');
  }
  refreshIcons();
}

function handleYtAudioSeek(val) {
  if (state.ytAudioEl && state.ytAudioEl.duration) {
    state.ytAudioEl.currentTime = (val / 100) * state.ytAudioEl.duration;
    drawWaveform();
  }
}

function handleYtAudioVolume(val) {
  if (state.ytAudioEl) state.ytAudioEl.volume = parseFloat(val);
}

// =========================================================================
// 8. REAL UNIVERSAL CONVERTER
// =========================================================================
function handleConverterFileSelected(file) {
  if (!file) return;
  if (file.size > 200 * 1024 * 1024) {
    return showToast('File exceeds maximum limit of 200 MB.', 'error');
  }
  state.converterFile = file;
  const info = document.getElementById('converterSelectedFileInfo');
  info.textContent = `${file.name} (${formatFileSize(file.size)})`;
  info.classList.remove('hidden');
  document.getElementById('converterOptions').classList.remove('hidden');
}

function handleConverterFormatChange(val) {
  document.getElementById('converterFpsBox').classList.toggle('hidden', val !== 'gif');
}

async function runUniversalConversion() {
  if (!state.converterFile) return showToast('Please upload a media file first.', 'error');
  const targetFormat = document.getElementById('converterTargetFormat').value;
  const bitrate = document.getElementById('converterBitrate').value;
  const gifFps = document.getElementById('converterGifFps')?.value || '15';
  const btn = document.getElementById('converterSubmitBtn');
  const origHtml = btn.innerHTML;

  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader" class="w-4 h-4 animate-spin"></i><span>Converting with FFmpeg...</span>`;
  refreshIcons();

  try {
    const res = await fetch('/api/convert/file', {
      method: 'POST',
      headers: {
        'x-target-format': targetFormat,
        'x-bitrate': bitrate,
        'x-gif-fps': gifFps,
        'x-file-name': encodeURIComponent(state.converterFile.name),
        'Content-Type': 'application/octet-stream',
      },
      body: state.converterFile,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Conversion failed.');

    triggerFileDownload(data.download_url, data.file_name, data.format || '');
    if (window.confetti) window.confetti({ particleCount: 70, spread: 65, origin: { y: 0.6 } });
    addToHistory({
      id: String(Date.now()),
      title: state.converterFile.name,
      platform: 'Converter',
      format: targetFormat.toUpperCase(),
      size: formatFileSize(data.file_size),
      date: new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      downloadUrl: data.download_url,
      fileName: data.file_name,
    });
    openSuccessModal(data.file_name, targetFormat, data.file_size, data.download_url);
    showToast(`Converted to ${targetFormat.toUpperCase()} successfully!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = origHtml;
    refreshIcons();
  }
}

const dropZone = document.getElementById('dropZone');
if (dropZone) {
  ['dragenter', 'dragover'].forEach((ev) =>
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.add('border-cyan-400');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-cyan-400');
    })
  );
  dropZone.addEventListener('drop', (e) => {
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleConverterFileSelected(e.dataTransfer.files[0]);
    }
  });
}

// =========================================================================
// 9. REAL VIDEO EDITOR / TRIMMER
// =========================================================================
function handleEditorFileSelected(file) {
  if (!file) return;
  if (file.size > 200 * 1024 * 1024) return showToast('Video exceeds 200 MB limit.', 'error');
  state.editorFile = file;
  const badge = document.getElementById('editorFileNameBadge');
  if (badge) {
    badge.textContent = `${file.name} (${formatFileSize(file.size)})`;
    badge.classList.remove('hidden');
  }
  const video = document.getElementById('editorVideoPlayer');
  if (video) {
    video.src = URL.createObjectURL(file);
    video.load();
  }
  showToast('Video loaded! Adjust start & end sliders to trim.', 'success');
}

function loadSampleVideoToEditor() {
  state.editorFile = null;
  const video = document.getElementById('editorVideoPlayer');
  if (video) {
    video.src = '/media/sample_video.mp4?inline=1';
    video.load();
  }
  const badge = document.getElementById('editorFileNameBadge');
  if (badge) {
    badge.textContent = 'sample_video.mp4 (demo clip)';
    badge.classList.remove('hidden');
  }
  showToast('Loaded sample video into editor.', 'info');
}

function bindEditorVideoEvents() {
  const video = document.getElementById('editorVideoPlayer');
  if (!video) return;
  video.addEventListener('loadedmetadata', () => {
    const dur = Math.max(0.5, video.duration || 15);
    const s = document.getElementById('editorStartSlider');
    const e = document.getElementById('editorEndSlider');
    s.max = dur.toFixed(1);
    e.max = dur.toFixed(1);
    s.value = 0;
    e.value = Math.min(dur, Math.max(1, dur)).toFixed(1);
    document.getElementById('editorDuration').textContent = `${formatSec(dur)}.${Math.floor((dur % 1) * 10)}`;
    updateEditorTrim();
  });
  video.addEventListener('timeupdate', () => {
    const t = video.currentTime || 0;
    document.getElementById('editorCurrentTime').textContent = `${formatSec(t)}.${Math.floor((t % 1) * 10)}`;
  });
}

function updateEditorTrim() {
  const s = document.getElementById('editorStartSlider');
  const e = document.getElementById('editorEndSlider');
  let start = parseFloat(s.value);
  let end = parseFloat(e.value);
  if (start >= end) {
    start = Math.max(0, end - 0.5);
    s.value = start.toFixed(1);
  }
  document.getElementById('editorStartTimeVal').textContent = `${start.toFixed(1)}s`;
  document.getElementById('editorEndTimeVal').textContent = `${end.toFixed(1)}s`;
  document.getElementById('editorSelectedDuration').textContent = `${(end - start).toFixed(1)} seconds`;
  const video = document.getElementById('editorVideoPlayer');
  if (video && video.readyState >= 1) video.currentTime = start;
}

function previewTrimmedSection() {
  const video = document.getElementById('editorVideoPlayer');
  const start = parseFloat(document.getElementById('editorStartSlider').value);
  const end = parseFloat(document.getElementById('editorEndSlider').value);
  if (!video) return;
  video.currentTime = start;
  video.play();
  const stopAtEnd = () => {
    if (video.currentTime >= end) {
      video.pause();
      video.removeEventListener('timeupdate', stopAtEnd);
    }
  };
  video.addEventListener('timeupdate', stopAtEnd);
}

async function exportTrimmedVideo(audioOnly = false) {
  const start = parseFloat(document.getElementById('editorStartSlider').value) || 0;
  const end = parseFloat(document.getElementById('editorEndSlider').value) || 10;
  const btn = document.getElementById(audioOnly ? 'editorExportMp3Btn' : 'editorExportMp4Btn');
  const origHtml = btn ? btn.innerHTML : '';

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader" class="w-4 h-4 animate-spin"></i><span>Cutting with FFmpeg...</span>`;
    refreshIcons();
  }

  try {
    let payloadBlob = state.editorFile;
    let fileName = state.editorFile ? state.editorFile.name : 'sample_video.mp4';
    if (!payloadBlob) {
      const sampleRes = await fetch('/media/sample_video.mp4');
      payloadBlob = await sampleRes.blob();
    }

    const res = await fetch('/api/editor/trim', {
      method: 'POST',
      headers: {
        'x-start-time': String(start),
        'x-end-time': String(end),
        'x-extract-audio': audioOnly ? '1' : '0',
        'x-file-name': encodeURIComponent(fileName),
        'Content-Type': 'application/octet-stream',
      },
      body: payloadBlob,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Trimming failed.');

    triggerFileDownload(data.download_url, data.file_name, data.format || '');
    if (window.confetti) window.confetti({ particleCount: 70, spread: 65, origin: { y: 0.6 } });
    addToHistory({
      id: String(Date.now()),
      title: `${fileName} (${start.toFixed(1)}s - ${end.toFixed(1)}s)`,
      platform: 'Video Editor',
      format: (data.format || (audioOnly ? 'MP3' : 'MP4')).toUpperCase(),
      size: formatFileSize(data.file_size),
      date: new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      downloadUrl: data.download_url,
      fileName: data.file_name,
    });
    openSuccessModal(data.file_name, data.format, data.file_size, data.download_url);
    showToast(`Exported real trimmed ${data.format.toUpperCase()}!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      refreshIcons();
    }
  }
}

// =========================================================================
// 10. REAL AUDIO CUTTER & STUDIO (ZERO 440Hz BEEP!)
// =========================================================================
function handleStudioFileSelected(file) {
  if (!file) return;
  if (file.size > 200 * 1024 * 1024) return showToast('File exceeds 200 MB limit.', 'error');
  state.studioFile = file;
  const audioEl = document.getElementById('studioAudioElement');
  audioEl.src = URL.createObjectURL(file);
  audioEl.load();
  document.getElementById('studioTrackTitle').textContent = file.name;
  document.getElementById('studioStatusText').textContent = `READY · ${formatFileSize(file.size)}`;
  showToast('Audio loaded! Cut, adjust speed/volume, and export.', 'success');
}

function loadSampleAudioToStudio() {
  state.studioFile = null;
  const audioEl = document.getElementById('studioAudioElement');
  audioEl.src = '/media/sample_audio.mp3?inline=1';
  audioEl.load();
  document.getElementById('studioTrackTitle').textContent = 'sample_audio.mp3 (demo track)';
  document.getElementById('studioStatusText').textContent = 'DEMO AUDIO READY';
  showToast('Loaded sample audio track.', 'info');
}

function bindStudioAudioEvents() {
  const audioEl = document.getElementById('studioAudioElement');
  if (!audioEl) return;
  audioEl.addEventListener('loadedmetadata', () => {
    const dur = Math.max(0.5, audioEl.duration || 10);
    const s = document.getElementById('studioStartSlider');
    const e = document.getElementById('studioEndSlider');
    s.max = dur.toFixed(1);
    e.max = dur.toFixed(1);
    s.value = 0;
    e.value = dur.toFixed(1);
    updateStudioTrim();
    document.getElementById('studioTimeDisplay').textContent = `00:00 / ${formatSec(dur)}`;
  });
  audioEl.addEventListener('timeupdate', () => {
    const end = parseFloat(document.getElementById('studioEndSlider').value);
    if (audioEl.currentTime >= end && !audioEl.paused) {
      audioEl.pause();
      state.studio.isPlaying = false;
      document.getElementById('studioPlayIcon').setAttribute('data-lucide', 'play');
      refreshIcons();
    }
    document.getElementById('studioTimeDisplay').textContent = `${formatSec(audioEl.currentTime)} / ${formatSec(audioEl.duration)}`;
  });
}

function updateStudioTrim() {
  const s = document.getElementById('studioStartSlider');
  const e = document.getElementById('studioEndSlider');
  let start = parseFloat(s.value);
  let end = parseFloat(e.value);
  if (start >= end) {
    start = Math.max(0, end - 0.5);
    s.value = start.toFixed(1);
  }
  document.getElementById('studioStartTimeVal').textContent = `${start.toFixed(1)}s`;
  document.getElementById('studioEndTimeVal').textContent = `${end.toFixed(1)}s`;
}

function ensureStudioAnalyser() {
  const audioEl = document.getElementById('studioAudioElement');
  if (!state.studio.audioCtx && audioEl) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const src = ctx.createMediaElementSource(audioEl);
    const analyser = ctx.createAnalyser();
    const gain = ctx.createGain();
    analyser.fftSize = 128;
    gain.gain.value = state.studio.volume;
    src.connect(gain);
    gain.connect(analyser);
    analyser.connect(ctx.destination);
    state.studio.audioCtx = ctx;
    state.studio.analyser = analyser;
    state.studio.gainNode = gain;
  }
}

function startStudioSpectrumLoop() {
  const canvas = document.getElementById('studioSpectrumCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = canvas.offsetWidth || 600;
  canvas.height = canvas.offsetHeight || 100;

  function render() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const bars = 48;
    const barW = canvas.width / bars - 2;
    let bins = null;
    if (state.studio.analyser && state.studio.isPlaying) {
      bins = new Uint8Array(state.studio.analyser.frequencyBinCount);
      state.studio.analyser.getByteFrequencyData(bins);
    }
    for (let i = 0; i < bars; i++) {
      const h = bins ? Math.max(6, (bins[i % bins.length] / 255) * (canvas.height - 6)) : 8;
      const grad = ctx.createLinearGradient(0, canvas.height - h, 0, canvas.height);
      grad.addColorStop(0, '#06b6d4');
      grad.addColorStop(0.5, '#8b5cf6');
      grad.addColorStop(1, '#3b82f6');
      ctx.fillStyle = grad;
      ctx.fillRect(i * (barW + 2), canvas.height - h, barW, h);
    }
    if (state.currentTab === 'audio-studio') {
      state.studio.rafId = requestAnimationFrame(render);
    }
  }
  cancelAnimationFrame(state.studio.rafId);
  render();
}

function toggleStudioAudio() {
  const audioEl = document.getElementById('studioAudioElement');
  if (!audioEl || !audioEl.src) {
    return showToast('Upload an audio/video file or click Load Demo Audio first.', 'info');
  }
  ensureStudioAnalyser();
  if (state.studio.audioCtx && state.studio.audioCtx.state === 'suspended') {
    state.studio.audioCtx.resume();
  }
  const icon = document.getElementById('studioPlayIcon');
  if (audioEl.paused) {
    const start = parseFloat(document.getElementById('studioStartSlider').value) || 0;
    const end = parseFloat(document.getElementById('studioEndSlider').value) || audioEl.duration;
    if (audioEl.currentTime < start || audioEl.currentTime >= end) audioEl.currentTime = start;
    audioEl.playbackRate = state.studio.speed;
    audioEl.play();
    state.studio.isPlaying = true;
    if (icon) icon.setAttribute('data-lucide', 'pause');
  } else {
    audioEl.pause();
    state.studio.isPlaying = false;
    if (icon) icon.setAttribute('data-lucide', 'play');
  }
  refreshIcons();
}

function setStudioSpeed(spd) {
  state.studio.speed = spd;
  const audioEl = document.getElementById('studioAudioElement');
  if (audioEl) audioEl.playbackRate = spd;
  document.querySelectorAll('.studio-spd-btn').forEach((b) => {
    const active = parseFloat(b.dataset.spd) === spd;
    b.classList.toggle('bg-violet-600', active);
    b.classList.toggle('text-white', active);
    b.classList.toggle('text-slate-400', !active);
  });
}

function setStudioVolume(vol) {
  const v = parseFloat(vol);
  state.studio.volume = v;
  if (state.studio.gainNode) state.studio.gainNode.gain.value = v;
  const lbl = document.getElementById('studioVolumeVal');
  if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
}

async function exportStudioAudio() {
  const start = parseFloat(document.getElementById('studioStartSlider').value) || 0;
  const end = parseFloat(document.getElementById('studioEndSlider').value) || 0;
  const fmt = document.getElementById('studioExportFormat')?.value || 'mp3';
  const btn = document.getElementById('studioExportBtn');
  const origHtml = btn.innerHTML;

  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader" class="w-4 h-4 animate-spin"></i><span>Processing audio...</span>`;
  refreshIcons();

  try {
    let payloadBlob = state.studioFile;
    let fileName = state.studioFile ? state.studioFile.name : 'sample_audio.mp3';
    if (!payloadBlob) {
      const sampleRes = await fetch('/media/sample_audio.mp3');
      payloadBlob = await sampleRes.blob();
    }

    const res = await fetch('/api/audio/process', {
      method: 'POST',
      headers: {
        'x-start-time': String(start),
        'x-end-time': String(end),
        'x-speed': String(state.studio.speed),
        'x-volume': String(state.studio.volume),
        'x-target-format': fmt,
        'x-bitrate': '320k',
        'x-file-name': encodeURIComponent(fileName),
        'Content-Type': 'application/octet-stream',
      },
      body: payloadBlob,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Audio export failed.');

    triggerFileDownload(data.download_url, data.file_name, data.format || '');
    if (window.confetti) window.confetti({ particleCount: 70, spread: 65, origin: { y: 0.6 } });
    addToHistory({
      id: String(Date.now()),
      title: `${fileName} (${start.toFixed(1)}s - ${end.toFixed(1)}s · ${state.studio.speed}x)`,
      platform: 'Audio Cutter',
      format: data.format.toUpperCase(),
      size: formatFileSize(data.file_size),
      date: new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
      downloadUrl: data.download_url,
      fileName: data.file_name,
    });
    openSuccessModal(data.file_name, data.format, data.file_size, data.download_url);
    showToast(`Exported real cut ${data.format.toUpperCase()}!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = origHtml;
    refreshIcons();
  }
}

// =========================================================================
// 11. REAL DOWNLOAD HISTORY (NO FAKE DEMO ITEMS)
// =========================================================================
const HISTORY_STORAGE_KEY = 'gsk_mediaverse_history_v2';

function getHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}
function saveHistory(list) {
  try { localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(list)); } catch {}
}
function addToHistory(item) {
  const list = getHistory();
  list.unshift(item);
  saveHistory(list.slice(0, 50));
  renderHistory();
}
function clearHistory() {
  if (confirm('Clear your local processing history?')) {
    saveHistory([]);
    renderHistory();
    showToast('History cleared.', 'info');
  }
}
function deleteHistoryItem(id) {
  saveHistory(getHistory().filter((i) => i.id !== id));
  renderHistory();
}
function renderHistory() {
  const tbody = document.getElementById('historyTableBody');
  const empty = document.getElementById('historyEmptyState');
  if (!tbody) return;
  const list = getHistory();
  tbody.innerHTML = '';
  if (!list.length) {
    if (empty) empty.classList.remove('hidden');
    return;
  }
  if (empty) empty.classList.add('hidden');
  list.forEach((item) => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-violet-950/20 transition-colors';
    tr.innerHTML = `
      <td class="py-3 px-4"><span class="font-bold text-white">${escapeHtml(item.title)}</span></td>
      <td class="py-3 px-4"><span class="px-2 py-0.5 rounded-full bg-violet-950 border border-violet-800 text-[10px] font-bold text-violet-300">${escapeHtml(item.format)}</span></td>
      <td class="py-3 px-4 text-slate-400">${escapeHtml(item.size)}</td>
      <td class="py-3 px-4 text-slate-400">${escapeHtml(item.date)}</td>
      <td class="py-3 px-4 text-right">
        <a href="${escapeHtml(item.downloadUrl + (item.downloadUrl.includes('?') ? '&' : '?') + 'dl=1')}" download="${escapeHtml(item.fileName)}" onclick="if(window.AndroidBridge){event.preventDefault();triggerFileDownload('${escapeHtml(item.downloadUrl)}','${escapeHtml(item.fileName)}','${escapeHtml(item.format)}');}" class="inline-flex p-1.5 rounded-lg bg-violet-900/40 text-cyan-400 mr-1" title="Save to Gallery"><i data-lucide="download" class="w-3.5 h-3.5"></i></a>
        <button onclick="deleteHistoryItem('${escapeHtml(item.id)}')" class="inline-flex p-1.5 rounded-lg bg-violet-900/40 text-slate-400 hover:text-red-400" title="Delete"><i data-lucide="trash" class="w-3.5 h-3.5"></i></button>
      </td>`;
    tbody.appendChild(tr);
  });
  refreshIcons();
}

// =========================================================================
// 12. REAL SCANNABLE QR CODE
// =========================================================================
let currentShareUrl = window.location.href;

function openQrModal(key) {
  const meta = state.mediaData[key];
  currentShareUrl = (meta && meta.url) ? meta.url : window.location.href;
  const container = document.getElementById('qrCanvasContainer');
  container.innerHTML = '';
  const img = document.createElement('img');
  img.width = 160;
  img.height = 160;
  img.alt = 'QR Code';
  img.src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(currentShareUrl)}`;
  container.appendChild(img);
  document.getElementById('qrModal').classList.remove('hidden');
}

function closeQrModal() {
  document.getElementById('qrModal').classList.add('hidden');
}

async function copyShareLink() {
  try {
    await navigator.clipboard.writeText(currentShareUrl);
    showToast('Direct link copied!', 'copy');
  } catch {
    showToast('Copy failed. Please copy manually.', 'error');
  }
}

async function triggerNativeShare() {
  if (navigator.share) {
    try {
      await navigator.share({ title: 'GSK MEDIAVERSE', url: currentShareUrl });
    } catch {}
  } else {
    copyShareLink();
  }
}

// =========================================================================
// 13. THEME, FAQ & PWA INSTALL
// =========================================================================
function toggleTheme() {
  state.isDark = !state.isDark;
  document.documentElement.classList.toggle('dark', state.isDark);
  refreshIcons();
}

function toggleFaq(id) {
  const content = document.getElementById(`faqContent-${id}`);
  const icon = document.getElementById(`faqIcon-${id}`);
  if (!content) return;
  content.classList.toggle('hidden');
  if (icon) icon.classList.toggle('rotate-180');
}

async function triggerPwaInstall() {
  if (state.deferredInstallPrompt) {
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
  } else {
    document.getElementById('iosInstallSheet')?.classList.toggle('hidden');
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  document.getElementById('installAppBtn')?.classList.remove('hidden');
});

window.addEventListener('appinstalled', () => {
  state.deferredInstallPrompt = null;
  document.getElementById('installAppBtn')?.classList.add('hidden');
  document.getElementById('iosInstallSheet')?.classList.add('hidden');
});

document.addEventListener('DOMContentLoaded', () => {
  refreshIcons();
  initParticleCanvas();
  renderHistory();
  bindEditorVideoEvents();
  bindStudioAudioEvents();

  if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) {
    document.getElementById('installAppBtn')?.classList.add('hidden');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
});
