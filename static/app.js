// ============================================================
// ShortsCut AI — Frontend Logic v2
// Preview → Edit → Generate → Results + YouTube Upload
// ============================================================

// API URL: auto-detect local vs hosted custom API server
const SAVED_API = localStorage.getItem('shortsCutApiServer');
const IS_LOCAL = ['localhost', '127.0.0.1'].includes(window.location.hostname);
const API = (!IS_LOCAL && SAVED_API)
  ? SAVED_API.replace(/\/+$/, '') + (SAVED_API.endsWith('/api') ? '' : '/email/video/shorts-generator/api')
  : window.location.origin + '/email/video/shorts-generator/api';
const $ = (s) => document.querySelector(s);

// State
let currentJobId = null;
let segments = [];
let ytAuthenticated = false;

// AI Config (stored in localStorage)
function getAIKeys() {
  return {
    groq_key: localStorage.getItem('groq_key') || '',
    gemini_key: localStorage.getItem('gemini_key') || ''
  };
}

function hasAIKeys() {
  const keys = getAIKeys();
  return !!(keys.groq_key || keys.gemini_key);
}

function updateAIBadge() {
  const badge = document.getElementById('aiBadge');
  if (badge) badge.style.display = hasAIKeys() ? 'block' : 'none';
}

// DOM refs
const urlInput       = $('#urlInput');
const analyzeBtn     = $('#analyzeBtn');
const progressSection = $('#progressSection');
const progressLabel  = $('#progressLabel');
const progressPct    = $('#progressPct');
const progressFill   = $('#progressFill');
const statusLog      = $('#statusLog');
const step2          = $('#step2');
const videoThumb     = $('#videoThumb');
const videoTitle     = $('#videoTitle');
const videoDuration  = $('#videoDuration');
const previewPlayer  = $('#previewPlayer');
const timelineBar    = $('#timelineBar');
const step3          = $('#step3');
const segmentsList   = $('#segmentsList');
const generateBtn    = $('#generateBtn');
const genProgressSection = $('#genProgressSection');
const genProgressLabel = $('#genProgressLabel');
const genProgressPct = $('#genProgressPct');
const genProgressFill = $('#genProgressFill');
const step4          = $('#step4');
const resultsGrid    = $('#resultsGrid');
const toastBox       = $('#toastBox');

// YouTube Modal
const ytConnectBtn   = $('#ytConnectBtn');
const ytBtnText      = $('#ytBtnText');
const ytModal        = $('#ytModal');
const ytModalClose   = $('#ytModalClose');
const ytAuthBtn      = $('#ytAuthBtn');

// ── Toast ──
function toast(msg, type = 'info') {
  const icons = { info: 'ℹ️', success: '✅', error: '❌' };
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${icons[type]||''}</span> ${msg}`;
  toastBox.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(30px)';
    el.style.transition = 'all 0.3s';
    setTimeout(() => el.remove(), 300);
  }, 4000);
}

// ── Helpers ──
function formatTime(sec) {
  const total = Math.max(0, Number(sec) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function parseTimeInput(str) {
  const raw = String(str || '').trim();
  if (!raw) return NaN;
  if (raw.includes(':')) {
    const parts = raw.split(':').map(p => parseFloat(p.trim()));
    if (parts.some(p => isNaN(p) || p < 0)) return NaN;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return NaN;
  }
  const num = parseFloat(raw);
  return isNaN(num) || num < 0 ? NaN : num;
}

function log(msg) {
  statusLog.textContent += msg + '\n';
  statusLog.scrollTop = statusLog.scrollHeight;
}

function setProgress(fill, label, pct, labelText, pctVal) {
  fill.style.width = `${pctVal}%`;
  pct.textContent = `${pctVal}%`;
  label.textContent = labelText;
}

// ── Status label mapping ──
const STATUS_LABELS = {
  starting: '🚀 Starting up...',
  fetching_info: '📡 Fetching video info from YouTube...',
  downloading: '⬇️ Downloading video (this may take a few minutes)...',
  extracting_transcript: '💬 Reading video audio captions...',
  ai_analyzing: '🤖 AI analyzing best moments...',
  analyzing_audio: '🔊 Analyzing audio energy levels...',
  detecting_scenes: '🎬 Detecting scene changes...',
  finding_highlights: '🔍 Finding best highlight moments...',
  analyzed: '✅ Analysis complete!',
  error: '❌ Error occurred',
};

// ═══════════════════════════════════════
// STEP 1: Analyze
// ═══════════════════════════════════════
analyzeBtn.addEventListener('click', async () => {
  const url = urlInput.value.trim();
  if (!url) { toast('Please paste a YouTube URL', 'error'); return; }

  analyzeBtn.disabled = true;
  progressSection.classList.add('active');
  step2.classList.remove('active');
  step3.classList.remove('active');
  step4.classList.remove('active');
  statusLog.textContent = '';
  setProgress(progressFill, progressLabel, progressPct, 'Connecting to server...', 0);
  log('🚀 Starting analysis...');

  try {
    const aiKeys = getAIKeys();
    log(aiKeys.groq_key || aiKeys.gemini_key ? '🤖 AI-powered analysis...' : '📡 Sending URL to server...');
    
    let res;
    try {
      res = await fetch(`${API}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          num_clips: +$('#numClips').value,
          clip_duration: +$('#clipDuration').value,
          youtube_cookies: localStorage.getItem('youtube_cookies') || '',
          ...aiKeys
        })
      });
    } catch (fetchErr) {
      throw new Error('Cannot reach the server. Make sure the server is running on this machine.');
    }

    // Check if response is JSON
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await res.text();
      console.error('Non-JSON response:', text.substring(0, 200));
      throw new Error('Server returned an error page. Make sure the Flask server is running (python3.11 server.py)');
    }

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Failed to start analysis');
    }

    const data = await res.json();
    currentJobId = data.job_id;
    log(`🆔 Job started: ${currentJobId}`);
    await pollJobStatus(currentJobId);

  } catch (err) {
    log(`❌ Error: ${err.message}`);
    toast(err.message, 'error');
    setProgress(progressFill, progressLabel, progressPct, 'Failed', 0);
    analyzeBtn.disabled = false;
  }
});

// Direct local video file upload for Shorts Generator (bypasses YouTube cloud IP blocks)
const uploadShortsVideoBtn = $('#uploadShortsVideoBtn');
const shortsVideoFileInput = $('#shortsVideoFileInput');
if (uploadShortsVideoBtn && shortsVideoFileInput) {
  uploadShortsVideoBtn.addEventListener('click', () => shortsVideoFileInput.click());
  shortsVideoFileInput.addEventListener('change', async () => {
    const file = shortsVideoFileInput.files && shortsVideoFileInput.files[0];
    if (!file) return;

    analyzeBtn.disabled = true;
    uploadShortsVideoBtn.disabled = true;
    progressSection.classList.add('active');
    step2.classList.remove('active');
    step3.classList.remove('active');
    step4.classList.remove('active');
    statusLog.textContent = '';
    setProgress(progressFill, progressLabel, progressPct, 'Uploading video file...', 10);
    log(`📁 Uploading ${file.name}...`);

    try {
      const aiKeys = getAIKeys();
      const formData = new FormData();
      formData.append('file', file);
      formData.append('num_clips', $('#numClips').value);
      formData.append('clip_duration', $('#clipDuration').value);
      formData.append('groq_key', aiKeys.groq_key || '');
      formData.append('gemini_key', aiKeys.gemini_key || '');

      const res = await fetch(`${API}/analyze-upload`, {
        method: 'POST',
        body: formData
      });

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Server returned an unexpected response while uploading video.');
      }
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Upload failed');
      }

      const data = await res.json();
      currentJobId = data.job_id;
      log(`🆔 Job started: ${currentJobId}`);
      await pollJobStatus(currentJobId);
    } catch (err) {
      log(`❌ Error: ${err.message}`);
      toast(err.message, 'error');
      setProgress(progressFill, progressLabel, progressPct, 'Failed', 0);
      analyzeBtn.disabled = false;
    } finally {
      uploadShortsVideoBtn.disabled = false;
      shortsVideoFileInput.value = '';
    }
  });
}

async function pollJobStatus(jobId) {
  let lastStatus = '';
  let videoDur = 0;
  let consecutiveNetErrors = 0;

  while (true) {
    await new Promise(r => setTimeout(r, 3000));

    try {
      const res = await fetch(`${API}/status/${jobId}`);
      if (!res.ok) {
        if (res.status >= 500 || res.status === 502 || res.status === 503 || res.status === 504) {
          throw new TypeError(`Temporary gateway error (${res.status})`);
        }
        throw new Error('Failed to check status');
      }

      consecutiveNetErrors = 0;
      const job = await res.json();
      const statusText = STATUS_LABELS[job.status] || job.status;
      setProgress(progressFill, progressLabel, progressPct, statusText, job.progress || 0);

      if (job.status !== lastStatus) {
        log(statusText);
        lastStatus = job.status;
      }

      if (job.video_duration) videoDur = job.video_duration;

      // Done!
      if (job.status === 'analyzed') {
        segments = job.segments;
        log(`🔍 Found ${segments.length} highlight segments`);

        // Show step 2: Preview
        showPreview(job, videoDur);
        // Show step 3: Edit
        renderSegments();
        step3.classList.add('active');

        toast(`Found ${segments.length} highlight moments!`, 'success');
        analyzeBtn.disabled = false;
        return;
      }

      if (job.status === 'error') {
        throw new Error(job.error || 'Analysis failed');
      }

    } catch (err) {
      if (err instanceof TypeError && consecutiveNetErrors < 10) {
        consecutiveNetErrors++;
        if (consecutiveNetErrors === 1) {
          log('⚠️ Connection hiccup — reconnecting to server...');
        }
        continue;
      }
      log(`❌ Error: ${err.message}`);
      toast(err.message, 'error');
      setProgress(progressFill, progressLabel, progressPct, 'Failed', 0);
      analyzeBtn.disabled = false;
      return;
    }
  }
}

// ═══════════════════════════════════════
// STEP 2: Video Preview
// ═══════════════════════════════════════
function showPreview(job, duration) {
  // Video info
  videoThumb.src = job.thumbnail || '';
  videoTitle.textContent = job.title || 'Video';
  videoDuration.textContent = `Duration: ${formatTime(duration)} · ${segments.length} highlights detected`;

  // Set preview player source to the downloaded video
  previewPlayer.src = `${API}/preview/${currentJobId}`;
  previewPlayer.load();

  // Build timeline markers
  renderTimeline(duration);

  step2.classList.add('active');
  step2.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderTimeline(duration) {
  const track = timelineBar.querySelector('.timeline-track');
  track.innerHTML = '';

  segments.forEach((seg, i) => {
    const leftPct = (seg.start / duration) * 100;
    const widthPct = (seg.duration / duration) * 100;

    const marker = document.createElement('div');
    marker.className = 'timeline-marker';
    marker.style.left = `${leftPct}%`;
    marker.style.width = `${Math.max(widthPct, 1.5)}%`;
    marker.textContent = i + 1;
    marker.title = `Highlight #${i+1}: ${formatTime(seg.start)} → ${formatTime(seg.start + seg.duration)}`;

    // Click marker to seek video to that point
    marker.addEventListener('click', () => {
      previewPlayer.currentTime = seg.start;
      previewPlayer.play();
    });

    track.appendChild(marker);
  });
}

// ═══════════════════════════════════════
// STEP 3: Edit Segments
// ═══════════════════════════════════════
function renderSegments() {
  segmentsList.innerHTML = '';
  segments.forEach((seg, i) => {
    if (seg.crop_position === undefined) seg.crop_position = 50;

    const el = document.createElement('div');
    el.className = 'segment-item';
    el.innerHTML = `
      <div class="seg-num">${i + 1}</div>
      <div class="seg-info" style="flex:1">
        <div class="seg-edit-row">
          <div class="seg-field">
            <label>Start Time</label>
            <input type="text" class="seg-input" data-field="start" value="${formatTime(seg.start)}" placeholder="1:30" title="Enter time as m:ss (e.g. 1:30) or h:mm:ss">
          </div>
          <div class="seg-field">
            <label>Duration (sec)</label>
            <input type="number" class="seg-input" data-field="duration" value="${seg.duration}" step="0.5" min="3" max="60">
          </div>
          <div class="seg-field">
            <label>Preview</label>
            <button class="seg-preview-btn" title="Jump to this time in video">▶ Play</button>
          </div>
          <div class="seg-field" style="flex:2">
            <label>Frame: <span class="crop-label">${seg.crop_position === 0 ? 'Left' : seg.crop_position === 100 ? 'Right' : seg.crop_position === 50 ? 'Center' : seg.crop_position + '%'}</span></label>
            <input type="range" class="seg-slider" data-field="crop_position" value="${seg.crop_position}" min="0" max="100" step="5">
          </div>
        </div>
        <div class="seg-meta">⚡ Score: ${seg.score} · End: ${formatTime(seg.start + seg.duration)}</div>
      </div>
      <button class="seg-remove" data-idx="${i}" title="Remove">✕</button>
    `;

    // Live-edit handlers
    el.querySelectorAll('.seg-input').forEach(inp => {
      inp.addEventListener('change', () => {
        if (inp.dataset.field === 'start') {
          const parsed = parseTimeInput(inp.value);
          if (isNaN(parsed)) {
            toast('Enter time as m:ss (e.g. 1:30)', 'error');
            inp.value = formatTime(seg.start);
            return;
          }
          seg.start = Math.round(parsed * 10) / 10;
          inp.value = formatTime(seg.start);
          seg.end = seg.start + seg.duration;
        } else {
          const val = parseFloat(inp.value);
          if (!isNaN(val) && val > 0) {
            seg[inp.dataset.field] = val;
          } else {
            inp.value = seg[inp.dataset.field];
          }
          if (inp.dataset.field === 'duration') seg.end = seg.start + seg.duration;
        }
        el.querySelector('.seg-meta').textContent =
          `⚡ Score: ${seg.score} · End: ${formatTime(seg.start + seg.duration)}`;
        // Update timeline
        if (previewPlayer.duration) renderTimeline(previewPlayer.duration);
      });
    });

    // Preview button — seek video player
    el.querySelector('.seg-preview-btn').addEventListener('click', () => {
      previewPlayer.currentTime = seg.start;
      previewPlayer.play();
      step2.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // Crop slider
    const slider = el.querySelector('.seg-slider');
    const cropLabel = el.querySelector('.crop-label');
    slider.addEventListener('input', () => {
      const v = parseInt(slider.value);
      seg.crop_position = v;
      cropLabel.textContent = v === 0 ? 'Left' : v === 100 ? 'Right' : v === 50 ? 'Center' : v + '%';
    });

    // Remove
    el.querySelector('.seg-remove').addEventListener('click', () => {
      segments.splice(i, 1);
      renderSegments();
      if (previewPlayer.duration) renderTimeline(previewPlayer.duration);
      toast('Segment removed', 'info');
    });

    segmentsList.appendChild(el);
  });
}

// ═══════════════════════════════════════
// Generate Shorts
// ═══════════════════════════════════════
generateBtn.addEventListener('click', async () => {
  if (!currentJobId || segments.length === 0) {
    toast('No segments to generate', 'error');
    return;
  }

  generateBtn.disabled = true;
  genProgressSection.classList.add('active');
  step4.classList.remove('active');
  setProgress(genProgressFill, genProgressLabel, genProgressPct, 'Generating 9:16 shorts...', 0);

  try {
    toast('Generating shorts with thumbnails, titles & hashtags...', 'info');

    const aiKeys = getAIKeys();
    const res = await fetch(`${API}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_id: currentJobId,
        segments: segments.map(s => ({
          start: s.start,
          duration: s.duration,
          crop_position: s.crop_position || 50
        })),
        ...aiKeys
      })
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`Server returned HTTP ${res.status} while starting generation. Please retry.`);
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Generation failed');
    }

    let clips = data.clips;
    if (data.status === 'generating' || !clips) {
      clips = await pollGenerationStatus(currentJobId);
    }

    setProgress(genProgressFill, genProgressLabel, genProgressPct, 'Complete!', 100);

    renderResults(clips);
    step4.classList.add('active');
    step4.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast(`${clips.length} shorts generated! 🎉`, 'success');

  } catch (err) {
    toast(err.message, 'error');
    setProgress(genProgressFill, genProgressLabel, genProgressPct, 'Failed', 0);
  } finally {
    generateBtn.disabled = false;
  }
});

async function pollGenerationStatus(jobId) {
  let consecutiveNetErrors = 0;

  while (true) {
    await new Promise(r => setTimeout(r, 2500));

    try {
      const res = await fetch(`${API}/status/${jobId}`);
      if (!res.ok) {
        if (res.status >= 500) throw new TypeError(`Temporary gateway error (${res.status})`);
        throw new Error('Failed to check generation status');
      }

      consecutiveNetErrors = 0;
      const job = await res.json();
      const label = job.gen_step || 'Generating 9:16 shorts...';
      setProgress(genProgressFill, genProgressLabel, genProgressPct, label, job.progress || 0);

      if (job.status === 'complete' && Array.isArray(job.generated)) {
        return job.generated;
      }
      if (job.status === 'error') {
        throw new Error(job.error || 'Generation failed');
      }
    } catch (err) {
      if (err instanceof TypeError && consecutiveNetErrors < 10) {
        consecutiveNetErrors++;
        continue;
      }
      throw err;
    }
  }
}

// ═══════════════════════════════════════
// STEP 4: Results with Title, Hashtags, Thumbnail, YouTube Upload
// ═══════════════════════════════════════
function renderResults(clips) {
  resultsGrid.innerHTML = '';
  const base = window.location.origin;

  clips.forEach((clip) => {
    const hashStr = clip.hashtags ? clip.hashtags.join(' ') : '';
    const card = document.createElement('div');
    card.className = 'result-card';
    card.innerHTML = `
      <video src="${base}${clip.download_url}" controls playsinline></video>
      <div class="card-body">
        <div class="result-title-row">
          <h4 class="result-title" contenteditable="true" spellcheck="false">${clip.title || 'Short #' + clip.id}</h4>
          <button class="copy-btn" data-copy="title" title="Copy title">📋</button>
        </div>

        <div class="result-description">
          <p class="desc-text" contenteditable="true" spellcheck="false">${clip.description || ''}</p>
          <button class="copy-btn" data-copy="description" title="Copy description">📋</button>
        </div>

        <div class="result-hashtags">
          <p class="hashtag-text" contenteditable="true" spellcheck="false">${hashStr}</p>
          <button class="copy-btn" data-copy="hashtags" title="Copy hashtags">📋</button>
        </div>

        <div class="result-thumb-row">
          <img src="${base}${clip.thumbnail_url}" alt="thumbnail" class="result-thumb">
          <a class="thumb-dl-btn" href="${base}${clip.thumbnail_url}" download title="Download Thumbnail">
            🖼️ Thumbnail
          </a>
        </div>

        <p class="result-meta">From ${formatTime(clip.start)} · ${clip.duration}s · Crop: ${clip.crop_position}%</p>

        <a class="dl-btn" href="${base}${clip.download_url}" download>
          ⬇️ Download Short
        </a>

        <button class="yt-upload-btn" data-filename="${clip.filename}" ${!ytAuthenticated ? 'title="Connect YouTube first"' : ''}>
          📺 Upload to YouTube
        </button>
      </div>
    `;

    // Copy handlers
    card.querySelectorAll('.copy-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        let text = '';
        if (btn.dataset.copy === 'title') {
          text = card.querySelector('.result-title').textContent;
        } else if (btn.dataset.copy === 'description') {
          text = card.querySelector('.desc-text').textContent;
        } else {
          text = card.querySelector('.hashtag-text').textContent;
        }
        navigator.clipboard.writeText(text).then(() => {
          toast('Copied to clipboard!', 'success');
          btn.textContent = '✅';
          setTimeout(() => btn.textContent = '📋', 1500);
        });
      });
    });

    // YouTube upload handler
    card.querySelector('.yt-upload-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (!ytAuthenticated) {
        toast('Please connect your YouTube channel first (top-right button)', 'error');
        return;
      }

      btn.disabled = true;
      btn.textContent = '⏳ Uploading...';

      const title = card.querySelector('.result-title').textContent;
      const desc = card.querySelector('.desc-text')?.textContent || '';
      const hashtags = card.querySelector('.hashtag-text').textContent;

      try {
        const res = await fetch(`${API}/youtube/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: btn.dataset.filename,
            title: title,
            description: `${desc}\n\n${hashtags}`,
            tags: hashtags.split(/\s+/).filter(t => t.startsWith('#')).map(t => t.slice(1))
          })
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed');

        btn.textContent = '✅ Uploaded!';
        btn.classList.add('uploaded');
        toast(`Uploaded! → ${data.url}`, 'success');

        // Add link
        const link = document.createElement('a');
        link.href = data.url;
        link.target = '_blank';
        link.textContent = '🔗 View on YouTube';
        link.style.cssText = 'display:block;text-align:center;margin-top:6px;color:var(--accent-2);font-size:12px;';
        btn.parentElement.appendChild(link);

      } catch (err) {
        toast(err.message, 'error');
        btn.textContent = '📺 Upload to YouTube';
        btn.disabled = false;
      }
    });

    resultsGrid.appendChild(card);
  });
}

// ═══════════════════════════════════════
// YouTube OAuth
// ═══════════════════════════════════════
ytConnectBtn.addEventListener('click', () => {
  if (ytAuthenticated) {
    toast('Already connected to YouTube!', 'success');
    return;
  }
  ytModal.classList.add('active');
});

ytModalClose.addEventListener('click', () => {
  ytModal.classList.remove('active');
});

ytModal.addEventListener('click', (e) => {
  if (e.target === ytModal) ytModal.classList.remove('active');
});

ytAuthBtn.addEventListener('click', async () => {
  const clientId = $('#ytClientId').value.trim();
  const clientSecret = $('#ytClientSecret').value.trim();

  if (!clientId || !clientSecret) {
    toast('Please enter both Client ID and Secret', 'error');
    return;
  }

  ytAuthBtn.disabled = true;
  ytAuthBtn.textContent = '⏳ Opening browser...';

  try {
    const res = await fetch(`${API}/youtube/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Auth failed');

    toast('Check your browser to authorize with Google', 'info');
    ytAuthBtn.textContent = '⏳ Waiting for authorization...';

    // Poll for auth completion
    await pollYtAuth();

  } catch (err) {
    toast(err.message, 'error');
    ytAuthBtn.textContent = '🔗 Authorize with Google';
    ytAuthBtn.disabled = false;
  }
});

async function pollYtAuth() {
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 3000));

    try {
      const res = await fetch(`${API}/youtube/status`);
      const data = await res.json();

      if (data.authenticated) {
        ytAuthenticated = true;
        ytConnectBtn.classList.add('connected');
        ytBtnText.textContent = '✅ Connected';
        ytModal.classList.remove('active');
        toast('YouTube connected successfully! 🎉', 'success');
        ytAuthBtn.textContent = '🔗 Authorize with Google';
        ytAuthBtn.disabled = false;
        return;
      }

      if (data.error) {
        throw new Error(data.error);
      }

    } catch (err) {
      toast(err.message, 'error');
      ytAuthBtn.textContent = '🔗 Authorize with Google';
      ytAuthBtn.disabled = false;
      return;
    }
  }

  toast('Authorization timed out. Please try again.', 'error');
  ytAuthBtn.textContent = '🔗 Authorize with Google';
  ytAuthBtn.disabled = false;
}

// Check YouTube status on page load
(async () => {
  try {
    const res = await fetch(`${API}/youtube/status`);
    const data = await res.json();
    if (data.authenticated) {
      ytAuthenticated = true;
      ytConnectBtn.classList.add('connected');
      ytBtnText.textContent = '✅ Connected';
    }
  } catch (e) {}
})();

// ── Enter key triggers analyze ──
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') analyzeBtn.click();
});

// ═══════════════════════════════════════
// TAB SWITCHING
// ═══════════════════════════════════════
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    tab.classList.add('active');
    const target = tab.dataset.tab;
    document.getElementById(target === 'shorts' ? 'tabShorts' : 'tabEditor').classList.add('active');
  });
});

// ═══════════════════════════════════════
// VIDEO EDITOR (4-PART VLOG BUILDER)
// ═══════════════════════════════════════
const PART_META = {
  1: { name: 'Part 1: In This Video', short: 'P1', cls: 'part-1' },
  2: { name: 'Part 2: Intro',         short: 'P2', cls: 'part-2' },
  3: { name: 'Part 3: Main Video',    short: 'P3', cls: 'part-3' },
  4: { name: 'Part 4: End Screen',    short: 'P4', cls: 'part-4' },
};

const editorState = {
  parts: { 1: [], 2: [], 3: [], 4: [] },
  clips: [], // Flattened in strict Part 1 -> Part 2 -> Part 3 -> Part 4 order
  vlogNumber: '1',
  bgMusic: null, // { filename, original_name, volume }
  mergeJobId: null
};

function syncOrderedClips() {
  editorState.clips = [
    ...editorState.parts[1],
    ...editorState.parts[2],
    ...editorState.parts[3],
    ...editorState.parts[4]
  ];
}

const edFileInput      = $('#editorFileInput');
const edClipsSection   = $('#editorClipsSection');
const edClipCount      = $('#editorClipCount');
const mergeBtn         = $('#mergeBtn');
const noiseReduction   = $('#noiseReduction');
const noiseStrength    = $('#noiseStrength');
const noiseStrWrap     = $('#noiseStrengthWrap');
const noiseStrVal      = $('#noiseStrengthVal');
const mergeProgSection = $('#mergeProgressSection');
const mergeProgLabel   = $('#mergeProgressLabel');
const mergeProgPct     = $('#mergeProgressPct');
const mergeProgFill    = $('#mergeProgressFill');
const edResultSection  = $('#editorResultSection');
const edResultVideo    = $('#editorResultVideo');
const edDownloadBtn    = $('#editorDownloadBtn');

// ── Vlog Number Editor (in Part 2, appears on Part 3 videos) ──
const vlogNumberInput     = $('#vlogNumberInput');
const vlogNumDec          = $('#vlogNumDec');
const vlogNumInc          = $('#vlogNumInc');
const vlogNumPreviewLabel = $('#vlogNumPreviewLabel');
const edLiveInThisVideoTag = $('#edLiveInThisVideoTag');
const edLiveVlogTag        = $('#edLiveVlogTag');
const edLiveClipTextTag    = $('#edLiveClipTextTag');
const edProxyBadge         = $('#edProxyBadge');

function updateVlogNumberDisplay() {
  const val = vlogNumberInput ? String(vlogNumberInput.value || '').trim() : '';
  editorState.vlogNumber = val;
  if (vlogNumPreviewLabel) vlogNumPreviewLabel.textContent = val || '—';
  if (edLiveVlogTag) edLiveVlogTag.textContent = val ? `VLOG #${val}` : '';
  updatePreviewOverlayBadges();
}

if (vlogNumberInput) {
  vlogNumberInput.addEventListener('input', updateVlogNumberDisplay);
  vlogNumberInput.addEventListener('change', updateVlogNumberDisplay);
}
if (vlogNumDec && vlogNumberInput) {
  vlogNumDec.addEventListener('click', () => {
    const cur = parseInt(vlogNumberInput.value, 10) || 1;
    vlogNumberInput.value = Math.max(1, cur - 1);
    updateVlogNumberDisplay();
  });
}
if (vlogNumInc && vlogNumberInput) {
  vlogNumInc.addEventListener('click', () => {
    const cur = parseInt(vlogNumberInput.value, 10) || 0;
    vlogNumberInput.value = cur + 1;
    updateVlogNumberDisplay();
  });
}

// ── Wire Up All 4 Part Dropzones & File Inputs ──
[1, 2, 3, 4].forEach(partNum => {
  const dz = $(`#part${partNum}Dropzone`);
  const inp = $(`#part${partNum}FileInput`);
  const btn = dz ? dz.querySelector('.ed-part-browse') : null;

  if (dz && inp) {
    // Prevent input click from bubbling back up to dropzone
    inp.addEventListener('click', (e) => e.stopPropagation());
    dz.addEventListener('click', (e) => {
      if (e.target === inp) return;
      inp.click();
    });
    if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); inp.click(); });

    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      if (e.dataTransfer.files.length) uploadEditorFiles(e.dataTransfer.files, partNum);
    });

    inp.addEventListener('change', () => {
      if (inp.files && inp.files.length) {
        const picked = Array.from(inp.files);
        inp.value = '';
        uploadEditorFiles(picked, partNum);
      }
    });
  }
});

// Legacy file input defaults to Part 3 (Main Videos)
if (edFileInput) {
  edFileInput.addEventListener('change', () => {
    if (edFileInput.files && edFileInput.files.length) {
      const picked = Array.from(edFileInput.files);
      edFileInput.value = '';
      uploadEditorFiles(picked, 3);
    }
  });
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

// Send a single chunk with live XHR upload progress + safe JSON parsing
function sendUploadChunk(formData, onChunkProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/editor/upload-chunk`, true);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onChunkProgress) {
        onChunkProgress(e.loaded, e.total);
      }
    };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300 && data) {
        resolve(data);
      } else {
        const msg = (data && data.error) ? data.error : `Upload failed (HTTP ${xhr.status})`;
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.ontimeout = () => reject(new Error('Upload chunk timed out'));
    xhr.timeout = 95000;
    xhr.send(formData);
  });
}

// Upload ONE video file with parallel chunking (10MB chunks x 3 parallel on Cloudflare, single-shot on localhost or <=45MB)
async function uploadSingleVideoChunked(file, onProgress) {
  const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const CHUNK_SIZE = (isLocalHost || file.size <= 45 * 1024 * 1024)
    ? Math.max(1, file.size)
    : 10 * 1024 * 1024; // 10 MB parallel chunks over Cloudflare
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
  const uploadId = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const loadedPerChunk = new Array(totalChunks).fill(0);
  let finalResp = null;
  let nextChunkIdx = 0;

  const emitProgress = () => {
    const uploadedBytes = Math.min(file.size, loadedPerChunk.reduce((a, b) => a + b, 0));
    const pct = Math.min(99, Math.round((uploadedBytes / Math.max(1, file.size)) * 100));
    const processing = uploadedBytes >= file.size;
    onProgress(pct, uploadedBytes, file.size, processing);
  };

  async function chunkWorker() {
    while (nextChunkIdx < totalChunks) {
      const idx = nextChunkIdx++;
      const start = idx * CHUNK_SIZE;
      const end = Math.min(file.size, start + CHUNK_SIZE);
      const blob = file.slice(start, end);

      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const fd = new FormData();
          fd.append('chunk', blob, file.name);
          fd.append('upload_id', uploadId);
          fd.append('filename', file.name);
          fd.append('chunk_index', String(idx));
          fd.append('total_chunks', String(totalChunks));

          const resp = await sendUploadChunk(fd, (loaded) => {
            loadedPerChunk[idx] = Math.min(blob.size, loaded);
            emitProgress();
          });
          loadedPerChunk[idx] = blob.size;
          emitProgress();
          if (resp && resp.done) finalResp = resp;
          lastErr = null;
          break;
        } catch (err) {
          loadedPerChunk[idx] = 0;
          lastErr = err;
          if (attempt < 2) await new Promise(r => setTimeout(r, 1200));
        }
      }
      if (lastErr) throw lastErr;
    }
  }

  // Upload up to 3 chunks in parallel per file for maximum speed
  const CHUNK_WORKERS = Math.min(3, totalChunks);
  await Promise.all(Array.from({ length: CHUNK_WORKERS }, () => chunkWorker()));

  if (!finalResp || !finalResp.done || !finalResp.clip) {
    throw new Error('Server did not return clip metadata');
  }
  return finalResp.clip;
}

// ── Upload Files into Specific Part (1, 2, 3, or 4) — ALL Videos Start at the EXACT Same Time ──
async function uploadEditorFiles(fileList, partNum = 3) {
  const files = Array.from(fileList);
  if (!files.length) return;

  const queueEl = $(`#part${partNum}Uploads`);
  let successCount = 0;

  // Create an individual progress bar card for EVERY selected video immediately
  const tasks = files.map((file) => {
    const row = document.createElement('div');
    row.className = 'ed-upload-item';
    row.innerHTML = `
      <div class="ed-upload-top">
        <span class="ed-upload-name" title="${file.name}">⬆️ ${file.name} (${formatMB(file.size)})</span>
        <span class="ed-upload-status">0%</span>
      </div>
      <div class="ed-upload-bar"><div class="ed-upload-bar-fill"></div></div>
    `;
    if (queueEl) queueEl.appendChild(row);
    return {
      file,
      row,
      nameEl: row.querySelector('.ed-upload-name'),
      statusEl: row.querySelector('.ed-upload-status'),
      fillEl: row.querySelector('.ed-upload-bar-fill')
    };
  });

  // Start ALL selected videos simultaneously (no waiting in queue!)
  await Promise.all(tasks.map(async (task) => {
    const { file, row, nameEl, statusEl, fillEl } = task;
    try {
      const clip = await uploadSingleVideoChunked(file, (pct, uploadedBytes, totalBytes, processing) => {
        fillEl.style.width = `${pct}%`;
        if (processing) {
          statusEl.textContent = `⚙️ Processing... 99%`;
        } else {
          statusEl.textContent = `${pct}% · ${formatMB(uploadedBytes)} / ${formatMB(totalBytes)}`;
        }
      });

      clip.objectUrl = URL.createObjectURL(file);
      clip.part = partNum;
      clip.trim_start = 0;
      clip.trim_end = clip.duration;
      clip.cut_from = 0;
      clip.cut_to = 0;
      clip.crop = 'none';
      clip.rotate = 0;
      clip.volume = 100;
      clip.speed = 1;
      clip.filter = 'none';
      clip.fade = 'none';
      clip.flip_h = false;
      clip.muted = false;
      clip.overlay_text = '';
      clip.overlay_text_pos = 'bottom';
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      clip.useProxy = ['mkv', 'avi', 'wmv', 'flv', 'ts', 'mts'].includes(ext);

      editorState.parts[partNum].push(clip);
      syncOrderedClips();
      renderEditorClips();

      // Warm up faststart 480p preview proxy in background for non-MP4 or large clips
      if (clip.useProxy || ext === 'mov' || file.size > 40 * 1024 * 1024) {
        fetch(`${API}/editor/clip-proxy/${encodeURIComponent(clip.filename)}`, { method: 'HEAD' }).catch(() => {});
      }

      row.classList.add('done');
      nameEl.textContent = `✅ ${file.name}`;
      statusEl.textContent = '100% · Imported';
      fillEl.style.width = '100%';
      successCount++;

      setTimeout(() => {
        row.remove();
      }, 2500);
    } catch (err) {
      row.classList.add('error');
      nameEl.textContent = `❌ ${file.name}`;
      statusEl.textContent = err.message || 'Upload failed';
      fillEl.style.width = '100%';
      toast(`Failed importing ${file.name}: ${err.message}`, 'error');
    }
  }));

  if (successCount > 0) {
    toast(`✅ Imported ${successCount}/${files.length} video(s) into ${PART_META[partNum].name}`, 'success');
  }
}

// ── Render All 4 Part Lists + Unified Timeline ──
let selectedClipId = null;
let selectedClipIdx = -1;
let playAllMode = false;

function updatePreviewOverlayBadges() {
  const clip = editorState.clips[selectedClipIdx];
  if (!edLiveInThisVideoTag || !edLiveVlogTag) return;
  if (!clip) {
    edLiveInThisVideoTag.style.display = 'none';
    edLiveVlogTag.style.display = 'none';
    if (edLiveClipTextTag) edLiveClipTextTag.style.display = 'none';
    return;
  }
  edLiveInThisVideoTag.style.display = clip.part === 1 ? 'block' : 'none';
  const firstPart3Clip = editorState.parts[3][0];
  const isFirstPart3 = clip.part === 3 && firstPart3Clip && firstPart3Clip.id === clip.id;
  const showVlog = isFirstPart3 && Boolean(editorState.vlogNumber);
  edLiveVlogTag.style.display = showVlog ? 'block' : 'none';
  if (showVlog) edLiveVlogTag.textContent = `VLOG #${editorState.vlogNumber}`;

  if (edLiveClipTextTag) {
    const txt = (clip.overlay_text || '').trim();
    if (txt) {
      edLiveClipTextTag.textContent = txt;
      edLiveClipTextTag.classList.remove('top-center', 'mid-center', 'bottom-center');
      const pos = clip.overlay_text_pos || 'bottom';
      edLiveClipTextTag.classList.add(pos === 'top' ? 'top-center' : (pos === 'center' ? 'mid-center' : 'bottom-center'));
      edLiveClipTextTag.style.display = 'block';
    } else {
      edLiveClipTextTag.style.display = 'none';
    }
  }
}

let draggedClipRef = null; // { clipId, fromPart, fromIdx }

function moveClipInParts(clipId, targetPart, targetIndex = null) {
  let foundClip = null;
  for (const p of [1, 2, 3, 4]) {
    const idx = editorState.parts[p].findIndex(c => c.id === clipId);
    if (idx >= 0) {
      [foundClip] = editorState.parts[p].splice(idx, 1);
      break;
    }
  }
  if (!foundClip) return;
  foundClip.part = targetPart;
  const dest = editorState.parts[targetPart];
  if (targetIndex === null || targetIndex < 0 || targetIndex > dest.length) {
    dest.push(foundClip);
  } else {
    dest.splice(targetIndex, 0, foundClip);
  }
  syncOrderedClips();
  selectedClipIdx = editorState.clips.findIndex(c => c.id === selectedClipId);
  renderEditorClips();
}

function renderPartLists() {
  [1, 2, 3, 4].forEach(partNum => {
    const listEl = $(`#part${partNum}ClipsList`);
    const countEl = $(`#part${partNum}Count`);
    const partClips = editorState.parts[partNum];
    if (countEl) countEl.textContent = `${partClips.length} clip${partClips.length !== 1 ? 's' : ''}`;
    if (!listEl) return;

    // Allow dropping a dragged clip onto an empty or non-empty part list
    listEl.ondragover = (e) => {
      if (draggedClipRef) {
        e.preventDefault();
        listEl.classList.add('drag-target');
      }
    };
    listEl.ondragleave = () => listEl.classList.remove('drag-target');
    listEl.ondrop = (e) => {
      listEl.classList.remove('drag-target');
      if (!draggedClipRef) return;
      e.preventDefault();
      moveClipInParts(draggedClipRef.clipId, partNum, null);
      draggedClipRef = null;
    };

    listEl.innerHTML = '';
    partClips.forEach((clip, localIdx) => {
      const item = document.createElement('div');
      item.className = 'ed-part-clip-item' + (clip.id === selectedClipId ? ' selected' : '');
      item.dataset.clipId = clip.id;
      item.draggable = true;

      const trimmedDur = Math.max(0, (clip.trim_end || clip.duration) - (clip.trim_start || 0));
      const rangeInfo = (clip.trim_start > 0 || clip.trim_end < clip.duration)
        ? `${formatTime(clip.trim_start)} → ${formatTime(clip.trim_end)} (${trimmedDur.toFixed(1)}s)`
        : `${formatTime(clip.duration)} (${clip.duration}s)`;

      item.innerHTML = `
        <div class="ed-part-clip-top">
          <span class="ed-drag-handle" title="Drag to change video sequence">⠿</span>
          <video class="ed-part-clip-thumb" src="${clip.objectUrl || ''}" muted preload="metadata"></video>
          <div class="ed-part-clip-meta">
            <div class="ed-part-clip-name" title="${clip.original_name}">${localIdx + 1}. ${clip.original_name}</div>
            <div class="ed-part-clip-dur" data-dur-label>${rangeInfo}</div>
          </div>
          <div class="ed-part-clip-actions">
            <select class="ed-part-move-select" data-act="move-part" title="Move to another part">
              <option value="1" ${partNum===1?'selected':''}>P1</option>
              <option value="2" ${partNum===2?'selected':''}>P2</option>
              <option value="3" ${partNum===3?'selected':''}>P3</option>
              <option value="4" ${partNum===4?'selected':''}>P4</option>
            </select>
            <button type="button" class="ed-mini-btn" data-act="up" title="Move earlier" ${localIdx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="ed-mini-btn" data-act="down" title="Move later" ${localIdx === partClips.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="ed-mini-btn" data-act="play" title="Preview">▶</button>
            <button type="button" class="ed-mini-btn" data-act="edit" title="More edits">✏️</button>
            <button type="button" class="ed-mini-btn danger" data-act="remove" title="Remove">✕</button>
          </div>
        </div>
        ${partNum === 3 && clip.type !== 'greenscreen' ? `
        <div class="ed-dual-trim">
          <div class="ed-dual-trim-row">
            <div class="ed-dual-trim-field">
              <label>✂️ Start:</label>
              <input type="text" data-trim="start-text" value="${formatTime(clip.trim_start)}" title="Start time (m:ss)">
              <button type="button" class="ed-mini-btn" data-trim="set-start" title="Set start to current preview player time">⏱ Set</button>
            </div>
            <div class="ed-dual-trim-field">
              <label>✂️ End:</label>
              <input type="text" data-trim="end-text" value="${formatTime(clip.trim_end)}" title="End time (m:ss)">
              <button type="button" class="ed-mini-btn" data-trim="set-end" title="Set end to current preview player time">⏱ Set</button>
            </div>
          </div>
          <div class="ed-dual-trim-sliders">
            <div class="ed-dual-trim-slider-wrap">
              <span>Trim Left (Start)</span>
              <input type="range" data-trim="start-range" min="0" max="${Math.max(0.5, clip.duration - 0.5)}" step="0.1" value="${clip.trim_start}">
            </div>
            <div class="ed-dual-trim-slider-wrap">
              <span>Trim Right (End)</span>
              <input type="range" data-trim="end-range" min="0.5" max="${clip.duration}" step="0.1" value="${clip.trim_end}">
            </div>
          </div>
        </div>` : ''}
      `;

      // Drag-and-drop sequence reordering (within same part or across parts)
      item.addEventListener('dragstart', (e) => {
        if (e.target && e.target.tagName === 'INPUT') { e.preventDefault(); return; }
        draggedClipRef = { clipId: clip.id, fromPart: partNum, fromIdx: localIdx };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', clip.id);
        item.classList.add('dragging');
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        document.querySelectorAll('.ed-part-clip-item.drag-over-item, .ed-part-clips.drag-target')
          .forEach(el => el.classList.remove('drag-over-item', 'drag-target'));
        draggedClipRef = null;
      });
      item.addEventListener('dragover', (e) => {
        if (!draggedClipRef || draggedClipRef.clipId === clip.id) return;
        e.preventDefault();
        e.stopPropagation();
        item.classList.add('drag-over-item');
      });
      item.addEventListener('dragleave', () => item.classList.remove('drag-over-item'));
      item.addEventListener('drop', (e) => {
        item.classList.remove('drag-over-item');
        if (!draggedClipRef || draggedClipRef.clipId === clip.id) return;
        e.preventDefault();
        e.stopPropagation();
        moveClipInParts(draggedClipRef.clipId, partNum, localIdx);
        draggedClipRef = null;
      });

      // Move between Parts via dropdown
      const partSel = item.querySelector('[data-act="move-part"]');
      if (partSel) {
        partSel.addEventListener('change', () => {
          const newPart = parseInt(partSel.value, 10);
          if (newPart !== partNum) {
            moveClipInParts(clip.id, newPart, null);
            toast(`Moved "${clip.original_name}" to ${PART_META[newPart].name}`, 'info');
          }
        });
      }

      const selectAndPreview = (openEditor = false, autoPlay = false) => {
        playAllMode = false;
        selectedClipId = clip.id;
        selectedClipIdx = editorState.clips.indexOf(clip);
        highlightSelectedClip(selectedClipIdx);
        showClipPreview(clip, selectedClipIdx, autoPlay);
        if (openEditor) showClipEditor(clip, selectedClipIdx);
      };

      item.querySelector('.ed-part-clip-thumb').addEventListener('click', () => selectAndPreview(false, true));
      item.querySelector('.ed-part-clip-meta').addEventListener('click', () => selectAndPreview(true, false));

      item.querySelector('[data-act="play"]').addEventListener('click', () => {
        selectAndPreview(false, true);
        edClipsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });

      item.querySelector('[data-act="edit"]').addEventListener('click', () => {
        selectAndPreview(true, false);
        const ce = document.getElementById('edClipEditor');
        if (ce) ce.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });

      item.querySelector('[data-act="up"]').addEventListener('click', () => {
        if (localIdx > 0) {
          const arr = editorState.parts[partNum];
          [arr[localIdx - 1], arr[localIdx]] = [arr[localIdx], arr[localIdx - 1]];
          syncOrderedClips();
          selectedClipIdx = editorState.clips.findIndex(c => c.id === selectedClipId);
          renderEditorClips();
        }
      });

      item.querySelector('[data-act="down"]').addEventListener('click', () => {
        const arr = editorState.parts[partNum];
        if (localIdx < arr.length - 1) {
          [arr[localIdx], arr[localIdx + 1]] = [arr[localIdx + 1], arr[localIdx]];
          syncOrderedClips();
          selectedClipIdx = editorState.clips.findIndex(c => c.id === selectedClipId);
          renderEditorClips();
        }
      });

      item.querySelector('[data-act="remove"]').addEventListener('click', () => {
        editorState.parts[partNum].splice(localIdx, 1);
        syncOrderedClips();
        if (clip.id === selectedClipId) {
          selectedClipId = editorState.clips[0] ? editorState.clips[0].id : null;
          selectedClipIdx = selectedClipId ? 0 : -1;
        } else {
          selectedClipIdx = editorState.clips.findIndex(c => c.id === selectedClipId);
        }
        renderEditorClips();
        if (selectedClipIdx >= 0) {
          showClipPreview(editorState.clips[selectedClipIdx], selectedClipIdx);
        } else {
          hideClipEditor();
        }
        toast('Clip removed', 'info');
      });

      // Part 3: Dual-side trim handlers (Trim Start & Trim End from both sides)
      if (partNum === 3 && clip.type !== 'greenscreen') {
        const startText  = item.querySelector('[data-trim="start-text"]');
        const endText    = item.querySelector('[data-trim="end-text"]');
        const startRange = item.querySelector('[data-trim="start-range"]');
        const endRange   = item.querySelector('[data-trim="end-range"]');
        const setStartBtn = item.querySelector('[data-trim="set-start"]');
        const setEndBtn   = item.querySelector('[data-trim="set-end"]');
        const durLabel    = item.querySelector('[data-dur-label]');

        const syncTrimUI = (seekTo = null) => {
          clip.trim_start = Math.max(0, Math.min(clip.trim_start, clip.duration - 0.5));
          clip.trim_end   = Math.max(clip.trim_start + 0.5, Math.min(clip.trim_end, clip.duration));
          clip.trim_start = Math.round(clip.trim_start * 10) / 10;
          clip.trim_end   = Math.round(clip.trim_end * 10) / 10;
          startText.value  = formatTime(clip.trim_start);
          endText.value    = formatTime(clip.trim_end);
          startRange.value = clip.trim_start;
          endRange.value   = clip.trim_end;
          const d = Math.max(0, clip.trim_end - clip.trim_start);
          durLabel.textContent = `${formatTime(clip.trim_start)} → ${formatTime(clip.trim_end)} (${d.toFixed(1)}s)`;

          if (seekTo !== null) {
            const player = document.getElementById('edPreviewPlayer');
            if (selectedClipId !== clip.id) {
              selectedClipId = clip.id;
              selectedClipIdx = editorState.clips.indexOf(clip);
              showClipPreview(clip, selectedClipIdx, false);
            }
            if (player && player.readyState >= 1) {
              player.currentTime = seekTo;
            }
          }
          if (selectedClipId === clip.id) updateVnBarUI(clip);
        };

        startRange.addEventListener('input', () => {
          clip.trim_start = parseFloat(startRange.value);
          if (clip.trim_start >= clip.trim_end - 0.5) clip.trim_end = Math.min(clip.duration, clip.trim_start + 0.5);
          syncTrimUI(clip.trim_start);
        });

        endRange.addEventListener('input', () => {
          clip.trim_end = parseFloat(endRange.value);
          if (clip.trim_end <= clip.trim_start + 0.5) clip.trim_start = Math.max(0, clip.trim_end - 0.5);
          syncTrimUI(clip.trim_end);
        });

        startText.addEventListener('change', () => {
          const parsed = parseTimeInput(startText.value);
          if (!isNaN(parsed)) {
            clip.trim_start = parsed;
            syncTrimUI(clip.trim_start);
          } else {
            startText.value = formatTime(clip.trim_start);
          }
        });

        endText.addEventListener('change', () => {
          const parsed = parseTimeInput(endText.value);
          if (!isNaN(parsed)) {
            clip.trim_end = parsed;
            syncTrimUI(clip.trim_end);
          } else {
            endText.value = formatTime(clip.trim_end);
          }
        });

        setStartBtn.addEventListener('click', () => {
          const player = document.getElementById('edPreviewPlayer');
          if (selectedClipId !== clip.id) {
            selectAndPreview(false, false);
            toast('Play/scrub this clip in preview first, then click ⏱ Set', 'info');
            return;
          }
          if (player) {
            clip.trim_start = player.currentTime;
            syncTrimUI();
            toast(`Trim start set to ${formatTime(clip.trim_start)}`, 'success');
          }
        });

        setEndBtn.addEventListener('click', () => {
          const player = document.getElementById('edPreviewPlayer');
          if (selectedClipId !== clip.id) {
            selectAndPreview(false, false);
            toast('Play/scrub this clip in preview first, then click ⏱ Set', 'info');
            return;
          }
          if (player) {
            clip.trim_end = player.currentTime;
            syncTrimUI();
            toast(`Trim end set to ${formatTime(clip.trim_end)}`, 'success');
          }
        });
      }

      listEl.appendChild(item);
    });
  });
}

function renderEditorClips() {
  syncOrderedClips();
  const clips = editorState.clips;
  edClipCount.textContent = `${clips.length} clip${clips.length !== 1 ? 's' : ''}`;
  mergeBtn.disabled = clips.length === 0;

  if (clips.length > 0) {
    edClipsSection.classList.add('active');
  } else {
    edClipsSection.classList.remove('active');
    selectedClipIdx = -1;
    selectedClipId = null;
  }

  // Keep selectedClipIdx synced with selectedClipId
  if (clips.length > 0) {
    const found = selectedClipId ? clips.findIndex(c => c.id === selectedClipId) : -1;
    if (found >= 0) {
      selectedClipIdx = found;
    } else {
      selectedClipIdx = 0;
      selectedClipId = clips[0].id;
      showClipPreview(clips[0], 0);
    }
  }

  renderPartLists();
  updatePreviewOverlayBadges();

  // Render Unified Ordered Timeline (Part 1 → Part 2 → Part 3 → Part 4)
  const timeline = document.getElementById('edTimeline');
  timeline.innerHTML = '';

  clips.forEach((clip, i) => {
    const meta = PART_META[clip.part] || PART_META[3];
    const thumb = document.createElement('div');
    thumb.className = 'ed-tl-clip' + (i === selectedClipIdx ? ' selected' : '') + (clip.type === 'greenscreen' ? ' gs-clip' : '');
    thumb.draggable = true;
    thumb.title = 'Drag left/right to change video sequence';

    thumb.innerHTML = `
      ${clip.type === 'greenscreen' ? '🟩' : `<video src="${clip.objectUrl}" muted preload="metadata"></video>`}
      <span class="tl-part-pill ${meta.cls}">${meta.short} · ${i + 1}</span>
      <span class="tl-label">${clip.original_name}</span>
      ${clip.overlay ? '<span class="tl-overlay-badge">OVR</span>' : ''}
      <button class="tl-remove">✕</button>
    `;

    // Drag-and-drop reordering directly on the Timeline
    thumb.addEventListener('dragstart', (e) => {
      draggedClipRef = { clipId: clip.id, fromPart: clip.part, fromIdx: editorState.parts[clip.part].indexOf(clip) };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', clip.id);
      thumb.style.opacity = '0.4';
    });
    thumb.addEventListener('dragend', () => {
      thumb.style.opacity = '1';
      draggedClipRef = null;
    });
    thumb.addEventListener('dragover', (e) => {
      if (!draggedClipRef || draggedClipRef.clipId === clip.id) return;
      e.preventDefault();
      thumb.style.borderColor = 'var(--primary)';
    });
    thumb.addEventListener('dragleave', () => {
      thumb.style.borderColor = i === selectedClipIdx ? 'var(--accent)' : 'transparent';
    });
    thumb.addEventListener('drop', (e) => {
      e.preventDefault();
      thumb.style.borderColor = 'transparent';
      if (!draggedClipRef || draggedClipRef.clipId === clip.id) return;
      const targetIdx = editorState.parts[clip.part].indexOf(clip);
      moveClipInParts(draggedClipRef.clipId, clip.part, targetIdx);
      draggedClipRef = null;
    });

    // Click to select & preview (lightweight highlight without tearing down video thumbnails)
    thumb.addEventListener('click', (e) => {
      if (e.target.classList.contains('tl-remove')) return;
      playAllMode = false;
      selectedClipIdx = i;
      selectedClipId = clip.id;
      highlightSelectedClip(i);
      showClipPreview(clip, i, false);
      showClipEditor(clip, i);
    });

    // Remove button
    thumb.querySelector('.tl-remove').addEventListener('click', (e) => {
      e.stopPropagation();
      const pArr = editorState.parts[clip.part];
      const lIdx = pArr.indexOf(clip);
      if (lIdx >= 0) pArr.splice(lIdx, 1);
      syncOrderedClips();
      if (selectedClipId === clip.id) {
        selectedClipId = editorState.clips[0] ? editorState.clips[0].id : null;
        selectedClipIdx = selectedClipId ? 0 : -1;
      } else {
        selectedClipIdx = editorState.clips.findIndex(c => c.id === selectedClipId);
      }
      renderEditorClips();
      if (editorState.clips.length > 0 && selectedClipIdx >= 0) {
        showClipPreview(editorState.clips[selectedClipIdx], selectedClipIdx);
        showClipEditor(editorState.clips[selectedClipIdx], selectedClipIdx);
      } else {
        hideClipEditor();
      }
      toast('Clip removed', 'info');
    });

    timeline.appendChild(thumb);
  });
}

// ── Zero-Buffer Dual-Preload Playback + Live VN Effects & Proxy Auto-Fallback ──
const VN_CSS_FILTERS = {
  none: 'none',
  vivid: 'contrast(1.12) saturate(1.38) brightness(1.03)',
  cinematic: 'contrast(1.18) saturate(0.86) brightness(0.95)',
  warm: 'sepia(0.18) saturate(1.18) brightness(1.04)',
  cool: 'hue-rotate(12deg) saturate(1.08) contrast(1.05)',
  bright: 'brightness(1.12) contrast(1.05) saturate(1.1)',
  bw: 'grayscale(1) contrast(1.15)'
};

function getClipPreviewUrl(clip) {
  if (!clip) return '';
  if (clip.useProxy || !clip.objectUrl) {
    return `${API}/editor/clip-proxy/${encodeURIComponent(clip.filename)}`;
  }
  return clip.objectUrl;
}

function formatTimeTenths(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${rem}`;
}

function highlightSelectedClip(idx) {
  const clip = editorState.clips[idx];
  const cid = clip ? clip.id : null;
  document.querySelectorAll('.ed-tl-clip').forEach((el, i) => {
    el.classList.toggle('selected', i === idx);
    el.classList.toggle('playing', i === idx);
  });
  document.querySelectorAll('.ed-part-clip-item').forEach((el) => {
    el.classList.toggle('selected', el.dataset.clipId === cid);
  });
}

function applyClipLiveEffects(clip, player) {
  if (!clip || !player) return;
  try {
    player.playbackRate = Number(clip.speed || 1);
  } catch (e) {}
  player.muted = Boolean(clip.muted);
  const vol = clip.volume !== undefined ? Number(clip.volume) : 100;
  player.volume = Math.min(1, Math.max(0, vol / 100));
  player.style.filter = VN_CSS_FILTERS[clip.filter || 'none'] || 'none';
  const transforms = [];
  if (clip.flip_h) transforms.push('scaleX(-1)');
  if (clip.rotate && Number(clip.rotate) !== 0) transforms.push(`rotate(${Number(clip.rotate)}deg)`);
  player.style.transform = transforms.length ? transforms.join(' ') : 'none';
}

function findNextPlayableIdx(fromIdx) {
  for (let i = fromIdx + 1; i < editorState.clips.length; i++) {
    if (editorState.clips[i] && editorState.clips[i].type !== 'greenscreen') {
      return i;
    }
  }
  return -1;
}

function preloadNextClip(currentIdx) {
  const preloader = document.getElementById('edPreviewPlayerB');
  if (!preloader) return;
  const nextIdx = findNextPlayableIdx(currentIdx);
  if (nextIdx < 0) return;
  const nextClip = editorState.clips[nextIdx];
  const nextUrl = getClipPreviewUrl(nextClip);
  if (preloader.dataset.loadedUrl !== nextUrl) {
    preloader.dataset.loadedUrl = nextUrl;
    preloader.muted = true;
    preloader.src = nextUrl;
    preloader.load();
    preloader.onloadedmetadata = () => {
      if (nextClip.trim_start > 0 && nextClip.trim_start < preloader.duration) {
        try { preloader.currentTime = nextClip.trim_start; } catch (e) {}
      }
    };
  }
}

let previewLoadToken = 0;

function showClipPreview(clip, idx, autoPlay = false) {
  const player = document.getElementById('edPreviewPlayer');
  const empty = document.getElementById('edPreviewEmpty');
  const nowPlaying = document.getElementById('edNowPlaying');
  const vnBar = document.getElementById('vnEditorBar');

  if (!clip || clip.type === 'greenscreen') {
    updatePreviewOverlayBadges();
    if (vnBar) vnBar.style.display = 'none';
    if (playAllMode) {
      advanceToNextClip();
    }
    return;
  }

  const token = ++previewLoadToken;
  const meta = PART_META[clip.part] || PART_META[3];
  const targetUrl = getClipPreviewUrl(clip);
  const sameSource = player.dataset.loadedUrl === targetUrl && player.readyState >= 1;

  player.classList.add('active');
  empty.classList.add('hidden');
  if (vnBar) vnBar.style.display = 'block';
  if (edProxyBadge) {
    edProxyBadge.style.display = clip.useProxy ? 'inline-flex' : 'none';
    edProxyBadge.title = clip.useProxy ? 'Playing fast 480p smooth proxy (final export is Full HD)' : '';
  }

  const startPlayback = () => {
    if (token !== previewLoadToken) return;
    // Detect HEVC / unsupported codec where audio plays but videoWidth is 0
    if (player.videoWidth === 0 && !clip.useProxy) {
      clip.useProxy = true;
      toast('⚡ Converting clip to smooth preview proxy...', 'info');
      showClipPreview(clip, idx, autoPlay);
      return;
    }
    applyClipLiveEffects(clip, player);
    const desiredStart = Math.max(0, Number(clip.trim_start) || 0);
    if (desiredStart > 0 && desiredStart < (player.duration || clip.duration)) {
      if (Math.abs(player.currentTime - desiredStart) > 0.15) {
        try { player.currentTime = desiredStart; } catch (e) {}
      }
    } else if (autoPlay) {
      try { player.currentTime = desiredStart; } catch (e) {}
    }
    updateVnBarUI(clip);
    if (autoPlay) {
      player.play().catch(() => {});
    }
    preloadNextClip(idx);
  };

  if (sameSource) {
    startPlayback();
  } else {
    player.dataset.loadedUrl = targetUrl;
    player.src = targetUrl;
    player.load();
    player.onloadedmetadata = startPlayback;
    player.onerror = () => {
      if (token !== previewLoadToken) return;
      if (!clip.useProxy) {
        clip.useProxy = true;
        toast('⚡ Switching clip to smooth proxy for playback...', 'info');
        showClipPreview(clip, idx, autoPlay);
      } else if (playAllMode) {
        toast(`Skipped unreadable clip: ${clip.original_name}`, 'error');
        advanceToNextClip();
      }
    };
  }

  nowPlaying.textContent = `[${meta.name}] ${idx + 1}/${editorState.clips.length} · ${clip.original_name}`;
  updatePreviewOverlayBadges();
  updateVnBarUI(clip);
  highlightSelectedClip(idx);
}

// Play All — gapless sequential playback through ALL 4 parts (1 → 2 → 3 → 4)
const edPlayAllBtn = document.getElementById('edPlayAllBtn');
if (edPlayAllBtn) {
  edPlayAllBtn.addEventListener('click', () => {
    syncOrderedClips();
    const firstIdx = findNextPlayableIdx(-1);
    if (firstIdx < 0) { toast('Add videos to Parts 1–4 first', 'error'); return; }
    playAllMode = true;
    selectedClipIdx = firstIdx;
    selectedClipId = editorState.clips[firstIdx].id;
    highlightSelectedClip(firstIdx);
    showClipPreview(editorState.clips[firstIdx], firstIdx, true);
  });
}

// Play / Pause toggle button
const edPlayPauseBtn = document.getElementById('edPlayPauseBtn');
if (edPlayPauseBtn) {
  edPlayPauseBtn.addEventListener('click', () => {
    const player = document.getElementById('edPreviewPlayer');
    const clip = editorState.clips[selectedClipIdx];
    if (!player || !clip) { toast('Select a clip first', 'info'); return; }
    if (player.paused) {
      const endT = clip.trim_end || clip.duration || player.duration || 0;
      const startT = clip.trim_start || 0;
      if (endT > 0 && player.currentTime >= endT - 0.1) {
        player.currentTime = startT;
      }
      player.play().catch(() => {});
    } else {
      playAllMode = false;
      player.pause();
    }
  });
}

// Advance to next playable clip at trim_end or ended (without rebuilding DOM!)
const edPreviewPlayer = document.getElementById('edPreviewPlayer');
let _advancingClip = false;

function advanceToNextClip() {
  if (_advancingClip) return;
  _advancingClip = true;
  setTimeout(() => { _advancingClip = false; }, 120);

  const next = findNextPlayableIdx(selectedClipIdx);
  if (next >= 0) {
    selectedClipIdx = next;
    selectedClipId = editorState.clips[next].id;
    highlightSelectedClip(next);
    showClipPreview(editorState.clips[next], next, true);
  } else {
    playAllMode = false;
    const nowPlaying = document.getElementById('edNowPlaying');
    if (nowPlaying) nowPlaying.textContent = '✅ Finished all 4 parts';
    document.querySelectorAll('.ed-tl-clip').forEach(el => el.classList.remove('playing'));
  }
}

if (edPreviewPlayer) {
  edPreviewPlayer.addEventListener('timeupdate', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    updateVnPlayheadOnly(clip, edPreviewPlayer.currentTime);
    const endT = clip.trim_end || clip.duration;
    if (endT && endT < (clip.duration - 0.05) && edPreviewPlayer.currentTime >= endT) {
      if (playAllMode) {
        advanceToNextClip();
      } else {
        edPreviewPlayer.pause();
      }
    }
  });

  edPreviewPlayer.addEventListener('ended', () => {
    if (!playAllMode) return;
    advanceToNextClip();
  });

  edPreviewPlayer.addEventListener('play', () => {
    if (edPlayPauseBtn) edPlayPauseBtn.textContent = '⏸ Pause';
  });
  edPreviewPlayer.addEventListener('pause', () => {
    if (edPlayPauseBtn) edPlayPauseBtn.textContent = '▶ Play';
  });
}

// ═══════════════════════════════════════
// VN-STYLE INTERACTIVE TRIM SCRUBBER & PRO TOOLS
// ═══════════════════════════════════════
function syncPartCardTrimDisplays(clip) {
  if (!clip) return;
  const card = document.querySelector(`.ed-part-clip-item[data-clip-id="${clip.id}"]`);
  if (!card) return;
  const durLabel = card.querySelector('[data-dur-label]');
  const trimmedDur = Math.max(0, (clip.trim_end || clip.duration) - (clip.trim_start || 0));
  if (durLabel) {
    durLabel.textContent = (clip.trim_start > 0 || clip.trim_end < clip.duration)
      ? `${formatTime(clip.trim_start)} → ${formatTime(clip.trim_end)} (${trimmedDur.toFixed(1)}s)`
      : `${formatTime(clip.duration)} (${clip.duration}s)`;
  }
  const sText = card.querySelector('[data-trim="start-text"]');
  const eText = card.querySelector('[data-trim="end-text"]');
  const sRng = card.querySelector('[data-trim="start-range"]');
  const eRng = card.querySelector('[data-trim="end-range"]');
  if (sText) sText.value = formatTime(clip.trim_start);
  if (eText) eText.value = formatTime(clip.trim_end);
  if (sRng) sRng.value = clip.trim_start;
  if (eRng) eRng.value = clip.trim_end;
}

function updateVnPlayheadOnly(clip, curTime) {
  const dur = Math.max(0.1, Number(clip.duration) || 1);
  const pct = Math.max(0, Math.min(100, (curTime / dur) * 100));
  const ph = document.getElementById('vnPlayhead');
  const curLbl = document.getElementById('vnCurLabel');
  if (ph) ph.style.left = `${pct}%`;
  if (curLbl) curLbl.textContent = formatTimeTenths(curTime);
}

function updateVnBarUI(clip) {
  const vnBar = document.getElementById('vnEditorBar');
  if (!vnBar) return;
  if (!clip || clip.type === 'greenscreen') {
    vnBar.style.display = 'none';
    return;
  }
  vnBar.style.display = 'block';
  const dur = Math.max(0.1, Number(clip.duration) || 1);
  const start = Math.max(0, Math.min(Number(clip.trim_start) || 0, dur));
  const end = Math.max(start + 0.1, Math.min(Number(clip.trim_end) || dur, dur));
  const leftPct = (start / dur) * 100;
  const rightPct = (end / dur) * 100;

  const sLbl = document.getElementById('vnStartLabel');
  const eLbl = document.getElementById('vnEndLabel');
  const dLbl = document.getElementById('vnDurLabel');
  if (sLbl) sLbl.textContent = formatTimeTenths(start);
  if (eLbl) eLbl.textContent = formatTimeTenths(end);
  if (dLbl) dLbl.textContent = `${((end - start) / (Number(clip.speed) || 1)).toFixed(1)}s`;

  const dimL = document.getElementById('vnDimLeft');
  const sel = document.getElementById('vnTrimSelected');
  const dimR = document.getElementById('vnDimRight');
  const hL = document.getElementById('vnHandleLeft');
  const hR = document.getElementById('vnHandleRight');
  if (dimL) dimL.style.width = `${leftPct}%`;
  if (sel) { sel.style.left = `${leftPct}%`; sel.style.width = `${Math.max(0.5, rightPct - leftPct)}%`; }
  if (dimR) dimR.style.width = `${Math.max(0, 100 - rightPct)}%`;
  if (hL) hL.style.left = `${leftPct}%`;
  if (hR) hR.style.left = `${rightPct}%`;

  const player = document.getElementById('edPreviewPlayer');
  updateVnPlayheadOnly(clip, player ? player.currentTime : start);

  // Sync button badges & active chips
  const spdVal = document.getElementById('vnSpeedVal');
  if (spdVal) spdVal.textContent = `${clip.speed || 1}x`;
  document.querySelectorAll('#vnSpeedChips .vn-chip').forEach(b => {
    b.classList.toggle('active', parseFloat(b.dataset.speed) === Number(clip.speed || 1));
  });
  document.querySelectorAll('#vnFilterChips .vn-chip').forEach(b => {
    b.classList.toggle('active', b.dataset.filter === (clip.filter || 'none'));
  });
  document.querySelectorAll('#vnFadeChips .vn-chip').forEach(b => {
    b.classList.toggle('active', b.dataset.fade === (clip.fade || 'none'));
  });

  const muteBtn = document.getElementById('vnMuteBtn');
  if (muteBtn) {
    muteBtn.textContent = clip.muted ? '🔇 Muted' : '🔊 Audio';
    muteBtn.classList.toggle('active', Boolean(clip.muted));
  }
  const flipBtn = document.getElementById('vnFlipBtn');
  if (flipBtn) flipBtn.classList.toggle('active', Boolean(clip.flip_h));
  const rotBtn = document.getElementById('vnRotateBtn');
  if (rotBtn) {
    const deg = Number(clip.rotate || 0);
    rotBtn.textContent = deg ? `🔄 ${deg}°` : '🔄 Rotate';
    rotBtn.classList.toggle('active', deg !== 0);
  }
  const txtInp = document.getElementById('vnClipTextInput');
  const txtPos = document.getElementById('vnClipTextPos');
  if (txtInp && document.activeElement !== txtInp) txtInp.value = clip.overlay_text || '';
  if (txtPos) txtPos.value = clip.overlay_text_pos || 'bottom';
}

// Interactive VN Trim Track Dragging (Left Handle, Right Handle, Playhead)
(function initVnTrimTrack() {
  const track = document.getElementById('vnTrimTrack');
  const handleL = document.getElementById('vnHandleLeft');
  const handleR = document.getElementById('vnHandleRight');
  if (!track || !handleL || !handleR) return;

  let dragMode = null; // 'left' | 'right' | 'scrub'

  const pctFromEvent = (e) => {
    const rect = track.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  };

  const applyDrag = (e) => {
    if (!dragMode) return;
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip) return;
    const dur = Math.max(0.5, Number(clip.duration) || 1);
    const t = Math.round(pctFromEvent(e) * dur * 10) / 10;

    if (dragMode === 'left') {
      const maxStart = Math.max(0, (clip.trim_end || dur) - 0.3);
      clip.trim_start = Math.max(0, Math.min(t, maxStart));
      if (player && player.readyState >= 1) player.currentTime = clip.trim_start;
      updateVnBarUI(clip);
      syncPartCardTrimDisplays(clip);
    } else if (dragMode === 'right') {
      const minEnd = Math.min(dur, (clip.trim_start || 0) + 0.3);
      clip.trim_end = Math.max(minEnd, Math.min(t, dur));
      if (player && player.readyState >= 1) player.currentTime = clip.trim_end;
      updateVnBarUI(clip);
      syncPartCardTrimDisplays(clip);
    } else if (dragMode === 'scrub') {
      if (player && player.readyState >= 1) {
        player.currentTime = Math.max(0, Math.min(t, dur));
      }
      updateVnPlayheadOnly(clip, t);
    }
  };

  handleL.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    dragMode = 'left';
    handleL.setPointerCapture(e.pointerId);
  });
  handleR.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    dragMode = 'right';
    handleR.setPointerCapture(e.pointerId);
  });
  track.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.vn-trim-handle')) return;
    dragMode = 'scrub';
    track.setPointerCapture(e.pointerId);
    applyDrag(e);
  });

  window.addEventListener('pointermove', (e) => {
    if (dragMode) applyDrag(e);
  });
  window.addEventListener('pointerup', () => {
    dragMode = null;
  });
})();

// VN Sub-panel toggles
document.querySelectorAll('[data-vn-panel]').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.vnPanel;
    const panelMap = {
      speed: 'vnPanelSpeed',
      filter: 'vnPanelFilter',
      fade: 'vnPanelFade',
      text: 'vnPanelText'
    };
    const targetId = panelMap[key];
    const targetEl = document.getElementById(targetId);
    if (!targetEl) return;
    const willOpen = targetEl.style.display === 'none';
    Object.values(panelMap).forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
    document.querySelectorAll('[data-vn-panel]').forEach(b => b.classList.remove('active'));
    if (willOpen) {
      targetEl.style.display = 'flex';
      btn.classList.add('active');
    }
  });
});

// VN Action Buttons
const vnTrimLeftBtn = document.getElementById('vnTrimLeftBtn');
if (vnTrimLeftBtn) {
  vnTrimLeftBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip || !player) return;
    const cur = Math.round(player.currentTime * 10) / 10;
    if (cur >= (clip.trim_end || clip.duration) - 0.3) {
      toast('Move playhead earlier before Trim End', 'error');
      return;
    }
    clip.trim_start = Math.max(0, cur);
    updateVnBarUI(clip);
    syncPartCardTrimDisplays(clip);
    toast(`⏮ Trimmed start to ${formatTimeTenths(clip.trim_start)}`, 'success');
  });
}

const vnTrimRightBtn = document.getElementById('vnTrimRightBtn');
if (vnTrimRightBtn) {
  vnTrimRightBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip || !player) return;
    const cur = Math.round(player.currentTime * 10) / 10;
    if (cur <= (clip.trim_start || 0) + 0.3) {
      toast('Move playhead later after Trim Start', 'error');
      return;
    }
    clip.trim_end = Math.min(clip.duration, cur);
    updateVnBarUI(clip);
    syncPartCardTrimDisplays(clip);
    toast(`⏭ Trimmed end to ${formatTimeTenths(clip.trim_end)}`, 'success');
  });
}

const vnSplitBtn = document.getElementById('vnSplitBtn');
if (vnSplitBtn) {
  vnSplitBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip || !player || clip.type === 'greenscreen') return;
    const cur = Math.round(player.currentTime * 10) / 10;
    const start = Number(clip.trim_start) || 0;
    const end = Number(clip.trim_end) || Number(clip.duration) || 0;
    if (cur <= start + 0.3 || cur >= end - 0.3) {
      toast('Scrub playhead inside the selected clip range to split', 'error');
      return;
    }
    const pArr = editorState.parts[clip.part];
    const localIdx = pArr.indexOf(clip);
    if (localIdx < 0) return;

    const secondHalf = {
      ...clip,
      id: clip.id + '_s' + Date.now().toString(36).slice(-4),
      trim_start: cur,
      trim_end: end,
      cut_from: 0,
      cut_to: 0
    };
    clip.trim_end = cur;
    pArr.splice(localIdx + 1, 0, secondHalf);
    syncOrderedClips();
    selectedClipId = secondHalf.id;
    selectedClipIdx = editorState.clips.indexOf(secondHalf);
    renderEditorClips();
    showClipPreview(secondHalf, selectedClipIdx, false);
    toast(`✂️ Split clip at ${formatTimeTenths(cur)} into 2 clips!`, 'success');
  });
}

const vnDuplicateBtn = document.getElementById('vnDuplicateBtn');
if (vnDuplicateBtn) {
  vnDuplicateBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    const pArr = editorState.parts[clip.part];
    const localIdx = pArr.indexOf(clip);
    if (localIdx < 0) return;
    const copy = {
      ...clip,
      id: clip.id + '_d' + Date.now().toString(36).slice(-4)
    };
    pArr.splice(localIdx + 1, 0, copy);
    syncOrderedClips();
    selectedClipId = copy.id;
    selectedClipIdx = editorState.clips.indexOf(copy);
    renderEditorClips();
    showClipPreview(copy, selectedClipIdx, false);
    toast('📋 Clip duplicated', 'success');
  });
}

document.querySelectorAll('#vnSpeedChips .vn-chip').forEach(btn => {
  btn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip) return;
    clip.speed = parseFloat(btn.dataset.speed) || 1;
    applyClipLiveEffects(clip, player);
    updateVnBarUI(clip);
    toast(`⚡ Speed set to ${clip.speed}x`, 'info');
  });
});

document.querySelectorAll('#vnFilterChips .vn-chip').forEach(btn => {
  btn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip) return;
    clip.filter = btn.dataset.filter || 'none';
    applyClipLiveEffects(clip, player);
    updateVnBarUI(clip);
    toast(`✨ Filter: ${btn.textContent}`, 'info');
  });
});

document.querySelectorAll('#vnFadeChips .vn-chip').forEach(btn => {
  btn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    clip.fade = btn.dataset.fade || 'none';
    updateVnBarUI(clip);
    toast(`🎞️ Transition: ${btn.textContent}`, 'info');
  });
});

const vnMuteBtn = document.getElementById('vnMuteBtn');
if (vnMuteBtn) {
  vnMuteBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip) return;
    clip.muted = !clip.muted;
    applyClipLiveEffects(clip, player);
    updateVnBarUI(clip);
    toast(clip.muted ? '🔇 Clip audio muted' : '🔊 Clip audio unmuted', 'info');
  });
}

const vnFlipBtn = document.getElementById('vnFlipBtn');
if (vnFlipBtn) {
  vnFlipBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip) return;
    clip.flip_h = !clip.flip_h;
    applyClipLiveEffects(clip, player);
    updateVnBarUI(clip);
    toast(clip.flip_h ? '🪞 Clip mirrored' : '🪞 Mirror off', 'info');
  });
}

const vnRotateBtn = document.getElementById('vnRotateBtn');
if (vnRotateBtn) {
  vnRotateBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    const player = document.getElementById('edPreviewPlayer');
    if (!clip) return;
    clip.rotate = ((Number(clip.rotate) || 0) + 90) % 360;
    applyClipLiveEffects(clip, player);
    updateVnBarUI(clip);
    toast(`🔄 Rotated ${clip.rotate}°`, 'info');
  });
}

const vnClipTextInput = document.getElementById('vnClipTextInput');
const vnClipTextPos   = document.getElementById('vnClipTextPos');
const vnClearTextBtn  = document.getElementById('vnClearTextBtn');
if (vnClipTextInput) {
  vnClipTextInput.addEventListener('input', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    clip.overlay_text = vnClipTextInput.value;
    updatePreviewOverlayBadges();
  });
}
if (vnClipTextPos) {
  vnClipTextPos.addEventListener('change', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    clip.overlay_text_pos = vnClipTextPos.value;
    updatePreviewOverlayBadges();
  });
}
if (vnClearTextBtn) {
  vnClearTextBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    clip.overlay_text = '';
    if (vnClipTextInput) vnClipTextInput.value = '';
    updatePreviewOverlayBadges();
  });
}

const vnDeleteBtn = document.getElementById('vnDeleteBtn');
if (vnDeleteBtn) {
  vnDeleteBtn.addEventListener('click', () => {
    const clip = editorState.clips[selectedClipIdx];
    if (!clip) return;
    const pArr = editorState.parts[clip.part];
    const lIdx = pArr.indexOf(clip);
    if (lIdx >= 0) pArr.splice(lIdx, 1);
    syncOrderedClips();
    selectedClipId = editorState.clips[0] ? editorState.clips[0].id : null;
    selectedClipIdx = selectedClipId ? 0 : -1;
    renderEditorClips();
    if (selectedClipIdx >= 0) {
      showClipPreview(editorState.clips[selectedClipIdx], selectedClipIdx, false);
    } else {
      hideClipEditor();
    }
    toast('🗑️ Clip deleted', 'info');
  });
}

// ── Background Music Track Upload & Volume ──
const bgMusicBtn       = document.getElementById('bgMusicBtn');
const bgMusicFileInput = document.getElementById('bgMusicFileInput');
const bgMusicName      = document.getElementById('bgMusicName');
const bgMusicRemoveBtn = document.getElementById('bgMusicRemoveBtn');
const bgMusicVolWrap   = document.getElementById('bgMusicVolWrap');
const bgMusicVolume    = document.getElementById('bgMusicVolume');
const bgMusicVolVal    = document.getElementById('bgMusicVolVal');

if (bgMusicBtn && bgMusicFileInput) {
  bgMusicBtn.addEventListener('click', () => bgMusicFileInput.click());
  bgMusicFileInput.addEventListener('change', async () => {
    const file = bgMusicFileInput.files && bgMusicFileInput.files[0];
    if (!file) return;
    bgMusicFileInput.value = '';
    const fd = new FormData();
    fd.append('file', file);
    if (bgMusicName) bgMusicName.textContent = `⬆️ Uploading ${file.name}...`;
    try {
      const res = await fetch(`${API}/editor/upload-music`, { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Music upload failed');
      editorState.bgMusic = {
        filename: data.filename,
        original_name: data.original_name || file.name,
        volume: bgMusicVolume ? parseInt(bgMusicVolume.value, 10) : 20
      };
      if (bgMusicName) bgMusicName.textContent = `🎵 ${editorState.bgMusic.original_name}`;
      if (bgMusicRemoveBtn) bgMusicRemoveBtn.style.display = 'inline-flex';
      if (bgMusicVolWrap) bgMusicVolWrap.style.display = 'flex';
      toast(`🎵 Background music added: ${file.name}`, 'success');
    } catch (err) {
      if (bgMusicName) bgMusicName.textContent = 'None';
      toast(err.message, 'error');
    }
  });
}
if (bgMusicVolume) {
  bgMusicVolume.addEventListener('input', () => {
    if (bgMusicVolVal) bgMusicVolVal.textContent = `${bgMusicVolume.value}%`;
    if (editorState.bgMusic) editorState.bgMusic.volume = parseInt(bgMusicVolume.value, 10);
  });
}
if (bgMusicRemoveBtn) {
  bgMusicRemoveBtn.addEventListener('click', () => {
    editorState.bgMusic = null;
    if (bgMusicName) bgMusicName.textContent = 'None';
    bgMusicRemoveBtn.style.display = 'none';
    if (bgMusicVolWrap) bgMusicVolWrap.style.display = 'none';
    toast('Background music removed', 'info');
  });
}

// ── Clip Editor Panel ──
let overlayPendingClipIdx = -1;

function showClipEditor(clip, idx) {
  const editor = document.getElementById('edClipEditor');
  const title = document.getElementById('edEditorTitle');
  const body = document.getElementById('edEditorBody');
  editor.style.display = 'block';

  const meta = PART_META[clip.part] || PART_META[3];
  title.textContent = `✏️ [${meta.name}] ${clip.original_name} · ${formatTime(clip.duration)}`;
  body.innerHTML = `
    <div class="clip-row">
      <div class="clip-field"><label>✂️ Trim Start (m:ss)</label>
        <input type="text" class="ce-input" data-key="trim_start" value="${formatTime(clip.trim_start)}" placeholder="0:00">
      </div>
      <div class="clip-field"><label>✂️ Trim End (m:ss)</label>
        <input type="text" class="ce-input" data-key="trim_end" value="${formatTime(clip.trim_end)}" placeholder="${formatTime(clip.duration)}">
      </div>
      <div class="clip-field"><label>🔪 Cut From (s)</label>
        <input type="number" class="ce-input" data-key="cut_from" value="${clip.cut_from}" step="0.1" min="0" max="${clip.duration}">
      </div>
      <div class="clip-field"><label>🔪 Cut To (s)</label>
        <input type="number" class="ce-input" data-key="cut_to" value="${clip.cut_to}" step="0.1" min="0" max="${clip.duration}">
      </div>
    </div>
    <div class="clip-row">
      <div class="clip-field"><label>🖼️ Crop</label>
        <select class="ce-input" data-key="crop">
          <option value="none" ${clip.crop==='none'?'selected':''}>None</option>
          <option value="16:9" ${clip.crop==='16:9'?'selected':''}>16:9</option>
          <option value="9:16" ${clip.crop==='9:16'?'selected':''}>9:16</option>
          <option value="1:1" ${clip.crop==='1:1'?'selected':''}>1:1</option>
          <option value="4:3" ${clip.crop==='4:3'?'selected':''}>4:3</option>
        </select>
      </div>
      <div class="clip-field"><label>🔄 Rotate</label>
        <select class="ce-input" data-key="rotate">
          <option value="0" ${clip.rotate==0?'selected':''}>0°</option>
          <option value="90" ${clip.rotate==90?'selected':''}>90°</option>
          <option value="180" ${clip.rotate==180?'selected':''}>180°</option>
          <option value="270" ${clip.rotate==270?'selected':''}>270°</option>
        </select>
      </div>
      <div class="clip-field" style="flex:2"><label>🔊 Volume: <span id="ceVolLabel">${clip.volume}%</span></label>
        <input type="range" class="ce-input" data-key="volume" value="${clip.volume}" min="0" max="200" step="5">
      </div>
    </div>
    <div class="ed-overlay-section">
      <h4>🎭 Chroma Key Overlay</h4>
      <p style="font-size:11px;color:var(--text-3);margin:0 0 8px">Add a green-screen clip on top. The green background will be removed automatically.</p>
      <div class="ed-overlay-row" id="overlayRow">
        ${clip.overlay
          ? `<div class="ed-overlay-info">
               <span>🎭 ${clip.overlay.name}</span>
               <button class="ed-overlay-remove" id="removeOverlayBtn">✕</button>
             </div>`
          : `<button class="ed-overlay-btn" id="addOverlayBtn">＋ Add Overlay Clip</button>`
        }
      </div>
      ${clip.overlay ? `
      <div class="clip-row" style="margin-top:8px">
        <div class="clip-field"><label>🎨 Key Color</label>
          <input type="color" id="overlayColor" value="${clip.overlay.color || '#00FF00'}">
        </div>
        <div class="clip-field"><label>🎚️ Similarity</label>
          <input type="number" id="overlaySim" value="${clip.overlay.similarity || 0.3}" min="0.05" max="0.9" step="0.05">
        </div>
        <div class="clip-field"><label>🌫️ Blend</label>
          <input type="number" id="overlayBlend" value="${clip.overlay.blend || 0.1}" min="0" max="1" step="0.05">
        </div>
      </div>` : ''}
    </div>
  `;

  // Input handlers
  body.querySelectorAll('.ce-input').forEach(inp => {
    const handler = () => {
      const key = inp.dataset.key;
      if (key === 'volume') {
        clip[key] = parseInt(inp.value);
        document.getElementById('ceVolLabel').textContent = `${clip.volume}%`;
      } else if (key === 'trim_start' || key === 'trim_end') {
        const parsed = parseTimeInput(inp.value);
        if (!isNaN(parsed)) {
          clip[key] = Math.max(0, Math.min(clip.duration, parsed));
          if (clip.trim_end <= clip.trim_start + 0.5) {
            clip.trim_end = Math.min(clip.duration, clip.trim_start + 0.5);
          }
          renderPartLists();
        }
      } else if (inp.tagName === 'SELECT') {
        clip[key] = inp.value;
      } else {
        clip[key] = parseFloat(inp.value);
      }
    };
    inp.addEventListener('change', handler);
    if (inp.dataset.key === 'volume') inp.addEventListener('input', handler);
  });

  // Overlay add
  const addBtn = body.querySelector('#addOverlayBtn');
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      overlayPendingClipIdx = idx;
      document.getElementById('overlayFileInput').click();
    });
  }

  // Overlay remove
  const removeBtn = body.querySelector('#removeOverlayBtn');
  if (removeBtn) {
    removeBtn.addEventListener('click', () => {
      delete clip.overlay;
      showClipEditor(clip, idx);
      renderEditorClips();
      toast('Overlay removed', 'info');
    });
  }

  // Overlay settings
  const colorInp = body.querySelector('#overlayColor');
  if (colorInp) colorInp.addEventListener('input', (e) => { clip.overlay.color = e.target.value; });
  const simInp = body.querySelector('#overlaySim');
  if (simInp) simInp.addEventListener('change', (e) => { clip.overlay.similarity = parseFloat(e.target.value); });
  const blendInp = body.querySelector('#overlayBlend');
  if (blendInp) blendInp.addEventListener('change', (e) => { clip.overlay.blend = parseFloat(e.target.value); });
}

// Overlay file input handler
document.getElementById('overlayFileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || overlayPendingClipIdx < 0) return;
  const clip = editorState.clips[overlayPendingClipIdx];
  if (!clip) return;

  const formData = new FormData();
  formData.append('files', file);
  toast('Uploading overlay...', 'info');
  try {
    const res = await fetch(`${API}/editor/upload`, { method: 'POST', body: formData });
    if (!res.ok) throw new Error('Upload failed');
    const data = await res.json();
    clip.overlay = {
      filename: data.clips[0].filename,
      name: file.name,
      color: '#00FF00',
      similarity: 0.3,
      blend: 0.1
    };
    showClipEditor(clip, overlayPendingClipIdx);
    renderEditorClips();
    toast(`🎭 Overlay "${file.name}" added`, 'success');
  } catch (err) {
    toast('Overlay upload failed: ' + err.message, 'error');
  }
  e.target.value = '';
  overlayPendingClipIdx = -1;
});

function hideClipEditor() {
  document.getElementById('edClipEditor').style.display = 'none';
  const vnBar = document.getElementById('vnEditorBar');
  if (vnBar && editorState.clips.length === 0) vnBar.style.display = 'none';
  const player = document.getElementById('edPreviewPlayer');
  if (editorState.clips.length === 0) {
    player.classList.remove('active');
    document.getElementById('edPreviewEmpty').classList.remove('hidden');
    selectedClipIdx = -1;
    selectedClipId = null;
  }
  updatePreviewOverlayBadges();
}

// Close editor button
const edEditorClose = document.getElementById('edEditorClose');
if (edEditorClose) {
  edEditorClose.addEventListener('click', () => {
    hideClipEditor();
    renderEditorClips();
  });
}

// Add more clips button -> adds to Part 3 (Main Videos)
const addMoreClipsBtn = document.getElementById('addMoreClipsBtn');
if (addMoreClipsBtn) {
  addMoreClipsBtn.addEventListener('click', () => {
    const p3 = $('#part3FileInput');
    if (p3) p3.click();
    else if (edFileInput) edFileInput.click();
  });
}

function createGreenScreenClip() {
  return {
    type: 'greenscreen',
    id: 'gs_' + Date.now(),
    part: 3,
    duration: 3,
    color: '#00FF00',
    original_name: 'Green Screen'
  };
}

// ── Noise Reduction Toggle ──
if (typeof noiseReduction !== 'undefined' && noiseReduction) {
  noiseReduction.addEventListener('change', () => {
    if (noiseStrWrap) noiseStrWrap.style.display = noiseReduction.checked ? 'flex' : 'none';
  });
}
if (typeof noiseStrength !== 'undefined' && noiseStrength) {
  noiseStrength.addEventListener('input', () => {
    if (noiseStrVal) noiseStrVal.textContent = `${noiseStrength.value} dB`;
  });
}

// ── Green Screen Button ──
const addGreenScreenBtn = document.getElementById('addGreenScreenBtn');
if (addGreenScreenBtn) {
  addGreenScreenBtn.addEventListener('click', () => {
    editorState.parts[3].push(createGreenScreenClip());
    syncOrderedClips();
    renderEditorClips();
    toast('🟩 Green screen clip added to Part 3', 'success');
  });
}

// ── AI Silence Removal ──
const removeSilenceBtn = document.getElementById('removeSilenceBtn');
if (removeSilenceBtn) {
  removeSilenceBtn.addEventListener('click', async () => {
  syncOrderedClips();
  const videoClips = editorState.clips.filter(c => c.type !== 'greenscreen');
  if (videoClips.length === 0) {
    toast('Upload video clips first', 'error');
    return;
  }

  const btn = document.getElementById('removeSilenceBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Analyzing...';
  toast('🤫 Scanning clips for silence...', 'info');

  let totalRemoved = 0;
  let clipsProcessed = 0;

  for (const clip of videoClips) {
    try {
      const res = await fetch(`${API}/editor/detect-silence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: clip.filename,
          noise_db: -30,
          min_silence: 0.5
        })
      });

      if (!res.ok) continue;
      const data = await res.json();

      if (data.silence_removed > 0.5 && data.speaking_segments.length > 0) {
        const firstSpeak = data.speaking_segments[0];
        const lastSpeak = data.speaking_segments[data.speaking_segments.length - 1];
        clip.trim_start = firstSpeak.start;
        clip.trim_end = lastSpeak.end;

        if (data.speaking_segments.length > 1) {
          let biggestGap = 0;
          let gapStart = 0, gapEnd = 0;
          for (let s = 0; s < data.speaking_segments.length - 1; s++) {
            const gap = data.speaking_segments[s + 1].start - data.speaking_segments[s].end;
            if (gap > biggestGap) {
              biggestGap = gap;
              gapStart = data.speaking_segments[s].end;
              gapEnd = data.speaking_segments[s + 1].start;
            }
          }
          if (biggestGap > 0.5) {
            clip.cut_from = gapStart;
            clip.cut_to = gapEnd;
          }
        }

        totalRemoved += data.silence_removed;
        clipsProcessed++;
      }
    } catch (err) {
      console.error('Silence detect error:', err);
    }
  }

  renderEditorClips();
  btn.disabled = false;
  btn.textContent = '🤫 Remove Silence';

  if (clipsProcessed > 0) {
    toast(`✅ Removed ${totalRemoved.toFixed(1)}s of silence from ${clipsProcessed} clip(s)`, 'success');
  } else {
    toast('No significant silence found in clips', 'info');
  }
});
}

// ── Merge & Export (Strict Order: Part 1 → Part 2 → Part 3 → Part 4) ──
mergeBtn.addEventListener('click', async () => {
  syncOrderedClips();
  const exportClips = editorState.clips.filter(c => c.type !== 'greenscreen');
  if (exportClips.length === 0) { toast('Add video clips to Parts 1–4 first', 'error'); return; }

  mergeBtn.disabled = true;
  mergeProgSection.classList.add('active');
  edResultSection.classList.remove('active');
  setProgress(mergeProgFill, mergeProgLabel, mergeProgPct, 'Starting 4-part export...', 0);

  try {
    const payload = {
      clips: exportClips.map(c => {
        const clipData = {
          filename: c.filename,
          part: c.part || 3,
          duration: c.duration || 0,
          trim_start: c.trim_start || 0,
          trim_end: c.trim_end || c.duration || 0,
          cut_from: c.cut_from || 0,
          cut_to: c.cut_to || 0,
          crop: c.crop || 'none',
          rotate: Number(c.rotate) || 0,
          flip_h: Boolean(c.flip_h),
          filter: c.filter || 'none',
          speed: Number(c.speed) || 1.0,
          muted: Boolean(c.muted),
          fade: c.fade || 'none',
          overlay_text: c.overlay_text || '',
          overlay_text_pos: c.overlay_text_pos || 'bottom',
          volume: c.volume !== undefined ? c.volume : 100
        };
        if (c.overlay) {
          clipData.overlay = {
            filename: c.overlay.filename,
            color: c.overlay.color || '#00FF00',
            similarity: c.overlay.similarity || 0.3,
            blend: c.overlay.blend || 0.1
          };
        }
        return clipData;
      }),
      vlog_number: editorState.vlogNumber || '',
      bg_music: editorState.bgMusic ? editorState.bgMusic.filename : '',
      bg_music_volume: editorState.bgMusic ? editorState.bgMusic.volume : 20,
      noise_reduction: noiseReduction.checked,
      noise_strength: parseInt(noiseStrength.value),
      output_resolution: $('#outputResolution').value,
      precap_text: ($('#precapText') || {}).value || '',
      precap_duration: parseFloat(($('#precapDuration') || {}).value || 3),
      outro_text: ($('#outroText') || {}).value || '',
      outro_duration: parseFloat(($('#outroDuration') || {}).value || 3)
    };

    const res = await fetch(`${API}/editor/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok) { const err = await res.json(); throw new Error(err.error || 'Merge failed'); }
    const data = await res.json();
    editorState.mergeJobId = data.job_id;

    // Poll for progress
    await pollMergeStatus(data.job_id);

  } catch (err) {
    toast(err.message, 'error');
    setProgress(mergeProgFill, mergeProgLabel, mergeProgPct, 'Failed', 0);
    mergeBtn.disabled = false;
  }
});

async function pollMergeStatus(jobId) {
  while (true) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const res = await fetch(`${API}/editor/status/${jobId}`);
      const job = await res.json();

      setProgress(mergeProgFill, mergeProgLabel, mergeProgPct,
        job.status === 'done' ? '✅ Complete!' : `Processing... ${job.progress}%`, job.progress);

      if (job.status === 'done') {
        const videoUrl = `${API}/editor/preview/${jobId}`;
        edResultVideo.src = videoUrl;
        edResultVideo.load();
        edDownloadBtn.href = videoUrl;
        edDownloadBtn.download = `merged_video_${jobId}.mp4`;

        edResultSection.classList.add('active');
        edResultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast('Video merged successfully! 🎉', 'success');
        mergeBtn.disabled = false;
        return;
      }

      if (job.status === 'error') {
        throw new Error(job.error || 'Merge failed');
      }
    } catch (err) {
      toast(err.message, 'error');
      setProgress(mergeProgFill, mergeProgLabel, mergeProgPct, 'Failed', 0);
      mergeBtn.disabled = false;
      return;
    }
  }
}

// ═══════════════════════════════════════
// AI SETTINGS MODAL
// ═══════════════════════════════════════
const settingsBtn   = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const settingsClose = document.getElementById('settingsClose');
const saveKeysBtn   = document.getElementById('saveKeysBtn');
const groqKeyInput  = document.getElementById('groqKeyInput');
const geminiKeyInput= document.getElementById('geminiKeyInput');
const groqStatus    = document.getElementById('groqStatus');
const geminiStatus  = document.getElementById('geminiStatus');
const ytCookiesInput = document.getElementById('ytCookiesInput');
const cookiesStatus  = document.getElementById('cookiesStatus');

// Open/close
settingsBtn.addEventListener('click', () => {
  settingsModal.classList.add('active');
  groqKeyInput.value = localStorage.getItem('groq_key') || '';
  geminiKeyInput.value = localStorage.getItem('gemini_key') || '';
  if (ytCookiesInput) ytCookiesInput.value = localStorage.getItem('youtube_cookies') || '';
});

settingsClose.addEventListener('click', () => {
  settingsModal.classList.remove('active');
});

settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) settingsModal.classList.remove('active');
});

// Save & validate
saveKeysBtn.addEventListener('click', async () => {
  const groqKey = groqKeyInput.value.trim();
  const geminiKey = geminiKeyInput.value.trim();
  const ytCookies = ytCookiesInput ? ytCookiesInput.value.trim() : '';

  saveKeysBtn.disabled = true;
  saveKeysBtn.textContent = '⏳ Saving...';
  groqStatus.textContent = '';
  geminiStatus.textContent = '';
  if (cookiesStatus) cookiesStatus.textContent = '';

  // Save to localStorage immediately
  if (groqKey) localStorage.setItem('groq_key', groqKey);
  else localStorage.removeItem('groq_key');

  if (geminiKey) localStorage.setItem('gemini_key', geminiKey);
  else localStorage.removeItem('gemini_key');

  if (ytCookies) localStorage.setItem('youtube_cookies', ytCookies);
  else localStorage.removeItem('youtube_cookies');

  // Validate via backend
  try {
    const res = await fetch(`${API}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groq_key: groqKey,
        gemini_key: geminiKey,
        youtube_cookies: ytCookies
      })
    });
    const status = await res.json();

    if (groqKey) {
      groqStatus.textContent = status.groq ? '✓ Valid' : '✗ Invalid';
      groqStatus.className = 'key-status ' + (status.groq ? 'valid' : 'invalid');
      if (!status.groq) localStorage.removeItem('groq_key');
    }

    if (geminiKey) {
      geminiStatus.textContent = status.gemini ? '✓ Valid' : '✗ Invalid';
      geminiStatus.className = 'key-status ' + (status.gemini ? 'valid' : 'invalid');
      if (!status.gemini) localStorage.removeItem('gemini_key');
    }

    if (ytCookies && cookiesStatus) {
      cookiesStatus.textContent = status.cookies ? '✓ Saved' : '✗ Error';
      cookiesStatus.className = 'key-status ' + (status.cookies ? 'valid' : 'invalid');
    }

    updateAIBadge();

    if ((groqKey && status.groq) || (geminiKey && status.gemini)) {
      toast('🤖 Settings saved! AI features enabled.', 'success');
    } else if (ytCookies) {
      toast('🍪 YouTube cookies saved to bypass 429!', 'success');
    } else if (!groqKey && !geminiKey) {
      toast('Settings saved.', 'info');
    } else {
      toast('Key validation failed. Check your keys.', 'error');
    }

  } catch (err) {
    toast('Could not save settings: ' + err.message, 'error');
  }

  saveKeysBtn.disabled = false;
  saveKeysBtn.textContent = '🔑 Save Settings';
});

// Init AI badge on page load
updateAIBadge();
