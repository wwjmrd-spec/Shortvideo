"""
YouTube Shorts Generator — Backend Server
Downloads YouTube videos, detects highlight moments via audio energy analysis,
and generates 9:16 vertical clips (10-15s) ready for YouTube Shorts.
"""

import os
import sys
import json
import uuid
import subprocess
import re
import math
import shutil
from pathlib import Path
from flask import Flask, request, jsonify, send_file, redirect, send_from_directory
from flask_cors import CORS

app = Flask(__name__, static_folder='static', static_url_path='/email/video/shorts-generator/static')
CORS(app, origins="*")  # Allow all origins so hosted frontend can reach local/VPS backend

# URL prefix for all API routes when deployed
URL_PREFIX = "/email/video/shorts-generator"

BASE_DIR = Path(__file__).parent
TEMP_DIR = BASE_DIR / "temp"
DOWNLOADS_DIR = BASE_DIR / "downloads"
TEMP_DIR.mkdir(exist_ok=True)
DOWNLOADS_DIR.mkdir(exist_ok=True)

# Add ~/.local/bin to PATH if present (for Render custom ffmpeg)
home_bin = Path.home() / ".local" / "bin"
if home_bin.exists() and str(home_bin) not in os.environ.get("PATH", ""):
    os.environ["PATH"] = f"{home_bin}:{os.environ.get('PATH', '')}"

# Store job state in memory
jobs = {}


def get_clean_env():
    """Environment without proxy variables so yt-dlp connects directly."""
    return {k: v for k, v in os.environ.items() if not k.lower().endswith('_proxy')}


def get_base_ytdlp_cmd(client_mode="default"):
    """Build base yt-dlp arguments with anti-bot and 429 bypass protections."""
    cmd = [
        "yt-dlp",
        "--socket-timeout", "30",
        "--retries", "5",
        "--extractor-retries", "5",
        "--no-check-certificates",
        "--geo-bypass",
        "--no-update",
        "--no-cache-dir",
        "--force-ipv4",
    ]

    # Add JS challenge solver only when Node.js is installed
    if shutil.which("node"):
        cmd += ["--js-runtimes", "node", "--remote-components", "ejs:github"]

    # Support cookies from file or environment variable (essential for cloud/Render)
    cookies_file = BASE_DIR / "cookies.txt"
    if os.environ.get("YOUTUBE_COOKIES") and not cookies_file.exists():
        try:
            cookies_file.write_text(os.environ.get("YOUTUBE_COOKIES"))
        except Exception:
            pass

    has_cookies = cookies_file.exists() and cookies_file.stat().st_size > 20
    if has_cookies:
        cmd += ["--cookies", str(cookies_file)]
    elif client_mode == "browser_cookies" and sys.platform == "darwin":
        # Automatically pull cookies from local Mac browser when running locally
        browser = os.environ.get("YOUTUBE_BROWSER", "").strip().lower()
        if not browser:
            if Path("/Applications/Google Chrome.app").exists():
                browser = "chrome"
            elif Path("/Applications/Firefox.app").exists():
                browser = "firefox"
            elif Path("/Applications/Brave Browser.app").exists():
                browser = "brave"
        if browser:
            cmd += ["--cookies-from-browser", browser]
            has_cookies = True

    if client_mode == "cloud_embed":
        # Fallback 1 for datacenter IPs: skip webpage and use embedded/VR/TV clients
        clients = "web,mweb,tv" if has_cookies else "tv_simply,web_embedded,android_vr"
        cmd += [
            "--extractor-args", f"youtube:player_skip=webpage,configs;player_client={clients}",
            "--user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
        ]
    elif client_mode == "mobile":
        # Fallback 2: mobile clients without webpage fetch
        clients = "mweb,tv" if has_cookies else "android,ios"
        cmd += [
            "--extractor-args", f"youtube:player_skip=webpage,configs;player_client={clients}",
            "--user-agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36",
        ]
    else:
        # Standard web client: gets full 1080p, DASH streams, multi-language audio
        cmd += [
            "--user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
        ]

    # Support custom proxy if set in environment (e.g. residential proxy on Render)
    if os.environ.get("YOUTUBE_PROXY"):
        cmd += ["--proxy", os.environ.get("YOUTUBE_PROXY")]

    return cmd


def _is_youtube_block_error(err_text):
    low = (err_text or "").lower()
    return ("429" in low or "403" in low or "too many requests" in low
            or "sign in to confirm" in low or "not a bot" in low
            or "confirm your age" in low)


def _get_ytdlp_modes():
    modes = ["default"]
    if sys.platform == "darwin":
        modes.append("browser_cookies")
    modes.extend(["cloud_embed", "mobile"])
    return modes


def get_video_info(url):
    """Get video metadata using yt-dlp without downloading."""
    def _fetch(mode="default"):
        cmd = get_base_ytdlp_cmd(client_mode=mode) + [
            "--dump-json", "--no-download",
            "--no-playlist",
            url
        ]
        return subprocess.run(cmd, capture_output=True, text=True, timeout=180, env=get_clean_env())

    result = None
    for mode in _get_ytdlp_modes():
        result = _fetch(mode=mode)
        if result.returncode == 0:
            break
        if not _is_youtube_block_error(result.stderr):
            break

    if result.returncode != 0:
        err = result.stderr
        if _is_youtube_block_error(err):
            raise Exception(
                "YouTube is blocking requests from this server's cloud IP (HTTP 429 / 403).\n"
                "Cloud hosts like Render/AWS are blocked by YouTube unless authenticated.\n\n"
                "3 WAYS TO FIX THIS:\n"
                "1. Use '📁 Upload Video File' right below the URL box to upload your video directly (works 100% on Render!).\n"
                "2. Click ⚙️ Settings → paste YouTube cookies (from 'Get cookies.txt LOCALLY' browser extension) → Save.\n"
                "3. Or run ShortsCut AI locally on your Mac at http://localhost:5555 (home IP is never blocked)."
            )
        raise Exception(f"yt-dlp error: {err[:500]}")

    return json.loads(result.stdout)


def download_video(url, job_id):
    """Download video using yt-dlp."""
    output_path = TEMP_DIR / f"{job_id}.%(ext)s"

    def _download(mode="default"):
        fmt = "bestvideo[height<=1080]+bestaudio/bestvideo+bestaudio/best[height<=1080]/best"
        if mode not in ("default", "browser_cookies"):
            fmt = "bestvideo[height<=1080]+bestaudio/bestvideo+bestaudio/best"
        cmd = get_base_ytdlp_cmd(client_mode=mode) + [
            "-f", fmt,
            "--merge-output-format", "mp4",
            "-o", str(output_path),
            "--no-playlist",
            url
        ]
        return subprocess.run(cmd, capture_output=True, text=True, timeout=600, env=get_clean_env())

    result = None
    for mode in _get_ytdlp_modes():
        result = _download(mode=mode)
        if result.returncode == 0:
            break
        if not _is_youtube_block_error(result.stderr):
            break

    if result.returncode != 0:
        err = result.stderr
        if _is_youtube_block_error(err):
            raise Exception(
                "YouTube blocked the video download on this cloud server (HTTP 429 / 403).\n"
                "Use '📁 Upload Video File' directly, add YouTube cookies in ⚙️ Settings, or run locally at http://localhost:5555."
            )
        raise Exception(f"Download failed: {err[:500]}")

    # Find the downloaded file
    for f in TEMP_DIR.glob(f"{job_id}.*"):
        if f.suffix in ('.mp4', '.mkv', '.webm'):
            return str(f)
    raise Exception("Downloaded file not found")


def get_video_duration(filepath):
    """Get video duration using ffprobe."""
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        filepath
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    data = json.loads(result.stdout)
    return float(data["format"]["duration"])


def get_video_dimensions(filepath):
    """Get video width and height."""
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_streams",
        "-select_streams", "v:0",
        filepath
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    data = json.loads(result.stdout)
    stream = data["streams"][0]
    return int(stream["width"]), int(stream["height"])


def analyze_audio_energy(filepath, segment_duration=2.0):
    """
    Analyze audio energy levels using a SINGLE ffmpeg pass.
    Extracts raw PCM audio, then computes RMS energy per segment in Python.
    Much faster than running ffmpeg per-second.
    """
    import struct

    duration = get_video_duration(filepath)
    sample_rate = 16000  # 16kHz mono is enough for energy analysis

    # Single ffmpeg call to extract all audio as raw PCM
    cmd = [
        "ffmpeg", "-i", filepath,
        "-ac", "1",              # mono
        "-ar", str(sample_rate), # 16kHz
        "-f", "s16le",           # signed 16-bit little-endian
        "-vn",                   # no video
        "-"
    ]
    result = subprocess.run(cmd, capture_output=True, timeout=120)
    if result.returncode != 0:
        # Fallback: return empty energies
        return [], duration

    raw_audio = result.stdout
    # Each sample is 2 bytes (s16le)
    num_samples = len(raw_audio) // 2
    samples_per_segment = int(sample_rate * segment_duration)

    energies = []
    for i in range(0, num_samples, samples_per_segment):
        chunk = raw_audio[i * 2:(i + samples_per_segment) * 2]
        if len(chunk) < 4:
            continue

        # Compute RMS energy of this chunk
        n = len(chunk) // 2
        fmt = f"<{n}h"
        try:
            values = struct.unpack(fmt, chunk[:n * 2])
            rms = math.sqrt(sum(v * v for v in values) / n)
            # Normalize to 0-100 scale (max s16 value is 32768)
            energy = (rms / 32768.0) * 100
        except Exception:
            energy = 0

        t = (i / samples_per_segment) * segment_duration
        energies.append((t, energy))

    return energies, duration


def detect_scene_changes(filepath, threshold=0.3):
    """Detect scene changes in the video using ffmpeg."""
    cmd = [
        "ffmpeg", "-i", filepath,
        "-vf", f"select='gt(scene,{threshold})',showinfo",
        "-f", "null", "-"
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    stderr = result.stderr

    scenes = []
    for match in re.finditer(r'pts_time:([\d.]+)', stderr):
        scenes.append(float(match.group(1)))

    return scenes


def find_highlight_segments(energies, duration, scene_changes,
                            clip_duration=12, num_clips=5, min_gap=15):
    """
    Find the most engaging segments based on audio energy and scene activity.
    Returns list of (start_time, end_time, score) tuples.
    """
    if not energies:
        # Fallback: evenly spaced segments
        segments = []
        gap = duration / (num_clips + 1)
        for i in range(num_clips):
            start = gap * (i + 1) - clip_duration / 2
            start = max(0, min(start, duration - clip_duration))
            segments.append((start, start + clip_duration, 50))
        return segments

    # Create a scoring window for each possible start position
    candidates = []
    step = 1.0  # 1 second steps

    for start in range(0, int(duration - clip_duration), int(step)):
        end = start + clip_duration

        # Audio energy score for this window
        window_energies = [e for t, e in energies if start <= t < end]
        if not window_energies:
            continue
        avg_energy = sum(window_energies) / len(window_energies)
        peak_energy = max(window_energies)

        # Scene change bonus (more scene changes = more dynamic)
        scene_count = sum(1 for s in scene_changes if start <= s < end)
        scene_bonus = scene_count * 5

        # Avoid very beginning and very end (usually intro/outro)
        position_penalty = 0
        if start < 10 or start > duration - 15:
            position_penalty = -20

        total_score = avg_energy * 0.6 + peak_energy * 0.4 + scene_bonus + position_penalty
        candidates.append((start, end, total_score))

    # Sort by score descending
    candidates.sort(key=lambda x: x[2], reverse=True)

    # Select top segments with minimum gap between them
    selected = []
    for start, end, score in candidates:
        if len(selected) >= num_clips:
            break
        # Check minimum gap from already selected
        too_close = any(abs(start - s) < min_gap for s, e, sc in selected)
        if not too_close:
            selected.append((start, end, score))

    # Sort by start time for nice ordering
    selected.sort(key=lambda x: x[0])
    return selected


def generate_short_clip(input_path, output_path, start, duration,
                        crop_position=50, target_w=1080, target_h=1920):
    """
    Generate a 9:16 vertical clip from horizontal video.
    crop_position: 0=left, 50=center, 100=right (horizontal pan control)
    """
    src_w, src_h = get_video_dimensions(input_path)
    target_ratio = 9 / 16
    src_ratio = src_w / src_h

    if src_ratio > target_ratio:
        crop_h = src_h
        crop_w = int(src_h * target_ratio)
    else:
        crop_w = src_w
        crop_h = int(src_w / target_ratio)

    # Apply crop_position (0=left, 50=center, 100=right)
    max_x = src_w - crop_w
    max_y = src_h - crop_h
    crop_x = int(max_x * (crop_position / 100))
    crop_y = max_y // 2  # always vertically centered

    vf = f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y},scale={target_w}:{target_h}:flags=lanczos"

    cmd = [
        "ffmpeg", "-y",
        "-ss", str(start),
        "-i", input_path,
        "-t", str(duration),
        "-vf", vf,
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "192k",
        "-movflags", "+faststart",
        output_path
    ]

    result = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    if result.returncode != 0:
        raise Exception(f"FFmpeg error: {result.stderr[:300]}")
    return output_path


def extract_thumbnail(input_path, thumb_path, start, crop_position=50,
                      target_w=1080, target_h=1920):
    """Extract a thumbnail frame from the video at the given timestamp."""
    src_w, src_h = get_video_dimensions(input_path)
    target_ratio = 9 / 16

    if src_w / src_h > target_ratio:
        crop_h = src_h
        crop_w = int(src_h * target_ratio)
    else:
        crop_w = src_w
        crop_h = int(src_w / target_ratio)

    max_x = src_w - crop_w
    crop_x = int(max_x * (crop_position / 100))
    crop_y = (src_h - crop_h) // 2

    vf = f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y},scale={target_w}:{target_h}:flags=lanczos"

    cmd = [
        "ffmpeg", "-y",
        "-ss", str(start + 2),  # 2s into the clip for a good frame
        "-i", input_path,
        "-vf", vf,
        "-frames:v", "1",
        "-q:v", "1",
        thumb_path
    ]
    subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    return thumb_path


def get_chapter_for_time(chapters, ts):
    """Return the YouTube chapter title covering timestamp ts, if any."""
    if not chapters:
        return ""
    for ch in chapters:
        try:
            s = float(ch.get("start_time", 0))
            e = float(ch.get("end_time", s + 1))
            if s <= ts < e:
                return (ch.get("title") or "").strip()
        except Exception:
            continue
    return ""


def extract_clip_keyframes(clip_path, job_id, clip_index, count=3):
    """Extract evenly-spaced small JPEG keyframes from a generated clip for vision AI."""
    frames = []
    if not clip_path or not os.path.exists(clip_path):
        return frames
    try:
        dur = get_video_duration(clip_path)
    except Exception:
        dur = 10.0

    ratios = [0.15, 0.50, 0.85] if count == 3 else [0.25, 0.75]
    for idx, r in enumerate(ratios[:count]):
        ts = max(0.2, min(dur - 0.2, dur * r))
        frame_path = TEMP_DIR / f"{job_id}_kf_{clip_index}_{idx}.jpg"
        try:
            subprocess.run([
                "ffmpeg", "-y", "-ss", f"{ts:.2f}", "-i", clip_path,
                "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5",
                str(frame_path)
            ], capture_output=True, timeout=20)
            if frame_path.exists() and frame_path.stat().st_size > 500:
                frames.append(frame_path)
        except Exception:
            pass
    return frames


def transcribe_clip_audio_groq(clip_path, groq_key):
    """Transcribe a short clip's exact spoken audio (any language) using Groq Whisper."""
    if not groq_key or not clip_path or not os.path.exists(clip_path):
        return ""
    audio_path = TEMP_DIR / f"whisper_{uuid.uuid4().hex[:8]}.mp3"
    try:
        res = subprocess.run([
            "ffmpeg", "-y", "-i", clip_path,
            "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
            str(audio_path)
        ], capture_output=True, timeout=30)
        if res.returncode != 0 or not audio_path.exists():
            return ""
        from groq import Groq
        client = Groq(api_key=groq_key)
        with open(audio_path, "rb") as af:
            tr = client.audio.transcriptions.create(
                file=(audio_path.name, af.read()),
                model="whisper-large-v3-turbo",
                response_format="text"
            )
        return str(tr).strip() if tr else ""
    except Exception as e:
        print(f"Groq Whisper error: {e}")
        return ""
    finally:
        audio_path.unlink(missing_ok=True)


def generate_title_and_hashtags(video_title, clip_index, start_time, duration,
                                 transcript_segment=None, ai_config=None,
                                 clip_path=None, chapter_title="",
                                 video_description="", used_titles=None, job_id="clip"):
    """
    Generate a highly relevant, UNIQUE title, description and hashtags for each clip
    based on BOTH what is spoken in the clip's audio AND what is visually shown on screen.
    """
    ai_config = ai_config or {}
    has_ai = bool(ai_config.get("groq_key") or ai_config.get("gemini_key"))
    spoken = (transcript_segment or "").strip()

    # If Groq key is available and subtitle text for this clip is missing/short,
    # transcribe THIS clip's exact audio with Whisper (works for Hindi, Hinglish, English, etc.)
    if ai_config.get("groq_key") and clip_path and len(spoken) < 25:
        whisper_text = transcribe_clip_audio_groq(clip_path, ai_config["groq_key"])
        if whisper_text and len(whisper_text) > len(spoken):
            spoken = whisper_text

    # Try AI multimodal (Video Frames + Audio Transcript) first
    if has_ai and (spoken or clip_path or chapter_title):
        try:
            result = ai_generate_metadata(
                video_title, spoken, clip_index, ai_config,
                clip_path=clip_path, chapter_title=chapter_title,
                video_description=video_description,
                used_titles=used_titles or [], job_id=job_id
            )
            if result:
                return result
        except Exception as e:
            print(f"AI metadata error: {e}")

    # Smart non-AI fallback: extract clean phrase from THIS clip's spoken audio (supports English & Hindi/Unicode)
    if spoken and len(spoken) > 12:
        text = re.sub(r'\s+', ' ', spoken).strip()
        # Split on sentence punctuation (including Hindi danda '।')
        sentences = re.split(r'[.!?।\n]+', text)
        sentences = [s.strip() for s in sentences if len(s.strip()) > 8]

        stopwords = {
            'the','a','an','and','or','but','in','on','at','to','for','of','is',
            'it','this','that','with','from','by','as','our','my','we','i','you',
            'ever','most','very','just','also','so','no','yes','not','be','was',
            'are','been','has','had','have','do','did','will','would','can','could',
            'its','they','them','then','than','there','here','what','when','where',
            'how','why','who','all','each','some','if','about','up','out','like',
            'dont','know','think','going','really','right','gonna','want','got',
            'yeah','okay','well','thing','things','get','one','two','thats',
            'youre','were','hes','shes','theyre','weve','ive','im','lets','theres',
            # Common Hindi filler words
            'है','हैं','था','थे','थी','को','की','के','का','में','से','पर','और',
            'यह','वह','तो','भी','ही','ना','नहीं','एक','हम','आप','मैं','तुम',
            'कर','रहे','रहा','रही','हो','गया','गई','गए','जो','कि','अब','अभी',
            'तो','यार','भाई','गाइज','दोस्तों'
        }

        best_sentence = ""
        best_score = 0
        for s in sentences:
            s_words = s.split()
            content_count = sum(
                1 for w in s_words
                if w.lower().strip('.,!?"\'-।') not in stopwords
                and len(w.strip('.,!?"\'-।')) > 2
            )
            # Prefer natural-length sentences (4-12 words)
            length_bonus = 2 if 4 <= len(s_words) <= 12 else 0
            if content_count + length_bonus > best_score:
                best_score = content_count + length_bonus
                best_sentence = s

        if best_sentence and len(best_sentence) > 8:
            key_phrase = best_sentence[0].upper() + best_sentence[1:]
            if len(key_phrase) > 58:
                key_phrase = key_phrase[:55].rsplit(' ', 1)[0] + '...'
            title = f"{chapter_title}: {key_phrase}" if (chapter_title and len(chapter_title) + len(key_phrase) < 62) else f"{key_phrase} 🎬"
        else:
            words = text.split()
            snippet = ' '.join(words[:10])
            if len(snippet) > 58:
                snippet = snippet[:55].rsplit(' ', 1)[0] + '...'
            title = f"{snippet[0].upper() + snippet[1:]} 🎬"

        if len(title) > 80:
            title = title[:77] + '...'

        desc = text[:190].rsplit(' ', 1)[0] + ('...' if len(text) > 190 else '')

        # Build hashtags from unique content words (keep ASCII/alphanumeric words for clean YouTube tags)
        seen_tags = set()
        hashtags = []
        source_for_tags = f"{chapter_title} {text} {video_title}"
        for w in source_for_tags.split():
            clean_w = re.sub(r'[^a-zA-Z0-9]', '', w)
            if not clean_w or clean_w.lower() in stopwords or len(clean_w) < 3:
                continue
            tag = '#' + clean_w.capitalize()
            if tag.lower() not in seen_tags:
                seen_tags.add(tag.lower())
                hashtags.append(tag)
                if len(hashtags) >= 6:
                    break

        hashtags.extend(['#Shorts', '#YouTubeShorts'])
        return title, desc, hashtags[:10]

    # If no spoken text was found, use Chapter title if present
    if chapter_title:
        title = f"{chapter_title[:65]} 🎬"
        desc = f"{chapter_title} — highlight from {video_title[:120]}"
        tags = ['#' + re.sub(r'[^a-zA-Z0-9]', '', w).capitalize()
                for w in chapter_title.split() if len(re.sub(r'[^a-zA-Z0-9]', '', w)) > 2][:5]
        tags.extend(['#Shorts', '#YouTubeShorts'])
        return title, desc, tags[:10]

    # Clean contextual fallback using parts of the video title (better than "Moment at 1:30")
    mins = int(start_time // 60)
    secs = int(start_time % 60)
    title_parts = [p.strip() for p in re.split(r'[|\-–—•]+', video_title or '') if len(p.strip()) > 3]
    if title_parts:
        part = title_parts[(clip_index - 1) % len(title_parts)]
        if len(part) > 55:
            part = part[:52].rsplit(' ', 1)[0] + '...'
        title = f"{part} (Part {clip_index}) 🎬"
    else:
        title = f"Highlight #{clip_index} ({mins}:{secs:02d}) 🎬"
    desc = f"Highlight from {video_title} ({mins}:{secs:02d})"
    hashtags = ['#Shorts', '#YouTubeShorts', '#Viral', '#Trending']
    return title, desc, hashtags


def ai_generate_metadata(video_title, transcript_segment, clip_index, ai_config,
                         clip_path=None, chapter_title="", video_description="",
                         used_titles=None, job_id="clip"):
    """Use Vision + Audio AI (Gemini or Groq) to write a specific title matching what is SPOKEN & SHOWN."""
    import base64

    frames = extract_clip_keyframes(clip_path, job_id, clip_index, count=3) if clip_path else []
    used_list = "\n".join(f"- {t}" for t in (used_titles or []) if t)
    spoken_block = transcript_segment[:900] if transcript_segment else "(No speech detected — rely closely on the video frames!)"

    prompt = f"""You are a viral YouTube Shorts title writer.
You are given {"3 video frames from this Short clip AND " if frames else ""}the spoken audio transcript from Clip #{clip_index}.
Create a SPECIFIC, catchy YouTube Shorts title that accurately describes what is ACTUALLY BEING SAID in the audio and/or SHOWN visually in this exact clip.

Context:
- Original Video Title: "{video_title}"
- Chapter / Section: "{chapter_title or 'N/A'}"
- Spoken Audio in THIS Clip:
---
{spoken_block}
---
{f"Already used titles for other clips (DO NOT repeat or sound similar):{chr(10)}{used_list}" if used_list else ""}

Rules:
1. Title MUST directly match what the speaker is saying OR what is visually happening in these exact frames.
2. DO NOT copy the original full video title verbatim.
3. DO NOT use empty generic clickbait ("Wait for it", "You won't believe this", "Moment at 1:30").
4. If the audio is in Hindi or Hinglish, write a natural, punchy Hinglish or clear English title (whichever is cleaner and more clickable for YouTube Shorts).
5. Max 65 characters, 1-2 relevant emojis.

Return ONLY valid JSON:
{{
  "title": "Specific, engaging title about what is spoken/shown in this clip (max 65 chars)",
  "description": "1-2 sentences describing what happens/is said in this clip (max 180 chars)",
  "hashtags": ["#Topic1", "#Topic2", "#Topic3", "#Topic4", "#Topic5", "#Shorts", "#YouTubeShorts"]
}}"""

    result = None
    gemini_key = ai_config.get("gemini_key", "")
    groq_key = ai_config.get("groq_key", "")

    try:
        # 1. Prefer Gemini Vision when Gemini key is present (sees video frames + reads audio transcript!)
        if gemini_key:
            try:
                import google.generativeai as genai
                from PIL import Image
                genai.configure(api_key=gemini_key)
                content_parts = [prompt]
                opened_imgs = []
                for fp in frames:
                    try:
                        img = Image.open(fp)
                        opened_imgs.append(img)
                        content_parts.append(img)
                    except Exception:
                        pass
                for model_name in ("gemini-2.0-flash", "gemini-2.5-flash", "gemini-1.5-flash"):
                    try:
                        model = genai.GenerativeModel(model_name)
                        resp = model.generate_content(content_parts)
                        if resp and resp.text:
                            result = resp.text
                            break
                    except Exception as me:
                        print(f"Gemini {model_name} error: {me}")
                for img in opened_imgs:
                    try:
                        img.close()
                    except Exception:
                        pass
            except Exception as e:
                print(f"Gemini vision metadata error: {e}")

        # 2. Try Groq Vision (Llama 4 Scout) with keyframes + audio transcript, then Llama 3.3 text fallback
        if not result and groq_key:
            try:
                from groq import Groq
                client = Groq(api_key=groq_key)
                if frames:
                    try:
                        msg_content = [{"type": "text", "text": prompt}]
                        for fp in frames:
                            b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
                            msg_content.append({
                                "type": "image_url",
                                "image_url": {"url": f"data:image/jpeg;base64,{b64}"}
                            })
                        resp = client.chat.completions.create(
                            model="meta-llama/llama-4-scout-17b-16e-instruct",
                            messages=[{"role": "user", "content": msg_content}],
                            max_tokens=400,
                            temperature=0.7,
                        )
                        result = resp.choices[0].message.content
                    except Exception as ve:
                        print(f"Groq vision fallback: {ve}")

                if not result and transcript_segment:
                    resp = client.chat.completions.create(
                        model="llama-3.3-70b-versatile",
                        messages=[{"role": "user", "content": prompt}],
                        max_tokens=400,
                        temperature=0.7,
                    )
                    result = resp.choices[0].message.content
            except Exception as e:
                print(f"Groq metadata error: {e}")
    finally:
        for fp in frames:
            fp.unlink(missing_ok=True)

    if not result:
        return None

    try:
        json_match = re.search(r'\{.*\}', result, re.DOTALL)
        if json_match:
            data = json.loads(json_match.group())
            title = (data.get("title") or "").strip()[:80]
            desc = (data.get("description") or "").strip()[:200]
            hashtags = data.get("hashtags", [])
            if title and isinstance(hashtags, list) and hashtags:
                title_lower = title.lower().strip()
                vid_lower = (video_title or "").lower().strip()
                if title_lower != vid_lower:
                    return title, desc or f"Clip {clip_index} highlights", hashtags[:10]
    except (json.JSONDecodeError, KeyError):
        pass

    return None


def get_transcript_for_segment(timed_segments, start, duration):
    """Get clean, deduplicated spoken text for a specific time segment."""
    end = start + duration
    lines = []
    seen = set()
    for t, text in timed_segments:
        if start - 1 <= t <= end + 1:
            norm = text.strip()
            if norm and norm.lower() not in seen:
                seen.add(norm.lower())
                lines.append(norm)
    result = ' '.join(lines)
    if len(result) < 30:
        lines = []
        seen = set()
        for t, text in timed_segments:
            if start - 5 <= t <= end + 5:
                norm = text.strip()
                if norm and norm.lower() not in seen:
                    seen.add(norm.lower())
                    lines.append(norm)
        result = ' '.join(lines)
    return result


# ──────────────────────────────────────
# AI Integration
# ──────────────────────────────────────

def extract_transcript(url, job_id, video_lang=None):
    """Extract clean, deduplicated subtitles (English, Hindi, or original language) using yt-dlp."""
    sub_path = TEMP_DIR / f"{job_id}_subs"
    langs = []
    if video_lang and isinstance(video_lang, str):
        base_lang = video_lang.split("-")[0].lower()
        if base_lang:
            langs.append(base_lang)
    for l in ("en", "hi", "en-US", "en-IN", "hi-IN"):
        if l not in langs:
            langs.append(l)

    cmd = get_base_ytdlp_cmd() + [
        "--write-sub", "--write-auto-sub",
        "--sub-lang", ",".join(langs),
        "--skip-download",
        "--sub-format", "vtt",
        "-o", str(sub_path),
        "--no-playlist",
        url
    ]
    subprocess.run(cmd, capture_output=True, text=True, timeout=120, env=get_clean_env())

    # Prefer original language / English / Hindi VTT file (pick ONLY ONE best file so languages don't mix!)
    vtt_files = list(TEMP_DIR.glob(f"{job_id}_subs*.vtt"))
    selected_file = None
    if vtt_files:
        def _lang_priority(p):
            name = p.name.lower()
            if video_lang and f".{video_lang.split('-')[0].lower()}." in name:
                return 0
            if ".en." in name or ".en-us." in name or ".en-in." in name:
                return 1
            if ".hi." in name or ".hi-in." in name:
                return 2
            return 3
        vtt_files.sort(key=_lang_priority)
        selected_file = vtt_files[0]

    transcript_parts = []
    timestamps = []
    last_clean = ""

    if selected_file:
        try:
            content = selected_file.read_text(encoding='utf-8', errors='ignore')
            lines = content.split('\n')
            current_time = None
            for line in lines:
                line = line.strip()
                ts_match = re.match(r'(\d{2}):(\d{2}):(\d{2})\.\d+\s*-->', line)
                if ts_match:
                    h, m, s = int(ts_match.group(1)), int(ts_match.group(2)), int(ts_match.group(3))
                    current_time = h * 3600 + m * 60 + s
                elif line and not line.startswith('WEBVTT') and not line.startswith('Kind:') \
                     and not line.startswith('Language:') and not line.startswith('NOTE') \
                     and not re.match(r'^\d+$', line) and '-->' not in line:
                    clean = re.sub(r'<[^>]+>', '', line)
                    clean = re.sub(r'&nbsp;|&#39;|&amp;|&quot;', ' ', clean)
                    clean = re.sub(r'\s+', ' ', clean).strip()
                    # Deduplicate rolling YouTube auto-caption lines
                    if clean and clean != last_clean and clean not in last_clean:
                        transcript_parts.append(clean)
                        if current_time is not None:
                            timestamps.append((current_time, clean))
                        last_clean = clean
        except Exception:
            pass

    for f in vtt_files:
        f.unlink(missing_ok=True)

    return ' '.join(transcript_parts).strip(), timestamps


def ai_call(prompt, ai_config, max_tokens=1000):
    """Call Groq or Gemini API. Returns the response text."""
    groq_key = ai_config.get("groq_key", "")
    gemini_key = ai_config.get("gemini_key", "")

    # Try Groq first
    if groq_key:
        try:
            from groq import Groq
            client = Groq(api_key=groq_key)
            resp = client.chat.completions.create(
                model="llama-3.3-70b-versatile",
                messages=[{"role": "user", "content": prompt}],
                max_tokens=max_tokens,
                temperature=0.7,
            )
            return resp.choices[0].message.content
        except Exception as e:
            print(f"Groq error: {e}")

    # Fallback to Gemini
    if gemini_key:
        try:
            import google.generativeai as genai
            genai.configure(api_key=gemini_key)
            model = genai.GenerativeModel("gemini-2.0-flash")
            resp = model.generate_content(prompt)
            return resp.text
        except Exception as e:
            print(f"Gemini error: {e}")

    return None


def ai_find_highlights(transcript_text, timed_segments, video_title,
                        duration, clip_duration, num_clips, ai_config):
    """Use AI to find the most interesting moments in the video transcript."""
    if not transcript_text or len(transcript_text) < 50:
        return None

    # Truncate transcript if too long (keep under ~8K tokens)
    max_chars = 12000
    if len(transcript_text) > max_chars:
        transcript_text = transcript_text[:max_chars] + "..."

    prompt = f"""You are a viral content expert. Analyze this YouTube video transcript and find the {num_clips} most interesting, engaging, or viral-worthy moments.

Video Title: "{video_title}"
Video Duration: {duration:.0f} seconds
Desired clip duration: {clip_duration} seconds each

Transcript:
{transcript_text}

Return ONLY a JSON array with exactly {num_clips} objects. Each object must have:
- "start": start time in seconds (number)
- "reason": why this moment is interesting (string, max 15 words)

Rules:
- Moments should be at least 15 seconds apart from each other
- Avoid the first 10 seconds (usually intro) and last 10 seconds (usually outro)
- Pick moments with: surprising facts, emotional peaks, funny moments, key insights, dramatic reveals
- Start times must be between 10 and {max(10, duration - clip_duration - 5):.0f}

Return ONLY the JSON array, no other text. Example:
[{{"start": 45, "reason": "Shocking reveal about the main topic"}}, {{"start": 120, "reason": "Hilarious reaction moment"}}]"""

    result = ai_call(prompt, ai_config, max_tokens=800)
    if not result:
        return None

    try:
        # Extract JSON from response
        json_match = re.search(r'\[.*\]', result, re.DOTALL)
        if json_match:
            highlights = json.loads(json_match.group())
            segments = []
            for h in highlights[:num_clips]:
                start = float(h.get("start", 0))
                start = max(0, min(start, duration - clip_duration))
                segments.append({
                    "start": start,
                    "duration": clip_duration,
                    "reason": h.get("reason", ""),
                    "score": 90  # AI-selected = high score
                })
            return segments
    except (json.JSONDecodeError, KeyError):
        pass

    return None




# ──────────────────────────────────────
# API Key Config
# ──────────────────────────────────────

@app.route("/api/config", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/config", methods=["POST"])
def save_config():
    """Save/validate AI API keys."""
    data = request.json
    groq_key = data.get("groq_key", "").strip()
    gemini_key = data.get("gemini_key", "").strip()

    # Quick validation
    status = {"groq": False, "gemini": False}

    if groq_key:
        try:
            from groq import Groq
            client = Groq(api_key=groq_key)
            client.chat.completions.create(
                model="llama-3.3-70b-versatile",
                messages=[{"role": "user", "content": "Say OK"}],
                max_tokens=5
            )
            status["groq"] = True
        except Exception:
            status["groq"] = False

    if gemini_key:
        try:
            import google.generativeai as genai
            genai.configure(api_key=gemini_key)
            model = genai.GenerativeModel("gemini-2.0-flash")
            model.generate_content("Say OK")
            status["gemini"] = True
        except Exception:
            status["gemini"] = False

    # Save YouTube cookies if provided (for Cloud/Render 429 bypass)
    yt_cookies = data.get("youtube_cookies", "").strip()
    if yt_cookies:
        try:
            cookies_file = BASE_DIR / "cookies.txt"
            cookies_file.write_text(yt_cookies)
            status["cookies"] = True
        except Exception:
            status["cookies"] = False

    return jsonify(status)


# ──────────────────────────────────────
# EDITOR API Routes
# ──────────────────────────────────────

EDITOR_UPLOADS = BASE_DIR / "editor_uploads"
EDITOR_UPLOADS.mkdir(exist_ok=True)

editor_jobs = {}


@app.route("/api/editor/upload", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/editor/upload", methods=["POST"])
def editor_upload():
    """Upload video clips for the editor."""
    if 'files' not in request.files:
        return jsonify({"error": "No files uploaded"}), 400

    files = request.files.getlist('files')
    if not files:
        return jsonify({"error": "No files selected"}), 400

    clips = []
    for f in files:
        if not f.filename:
            continue
        clip_id = str(uuid.uuid4())[:8]
        ext = Path(f.filename).suffix or '.mp4'
        safe_name = f"{clip_id}{ext}"
        filepath = EDITOR_UPLOADS / safe_name
        f.save(str(filepath))

        # Get video info with ffprobe
        clips.append(_probe_editor_clip(filepath, clip_id, safe_name, f.filename))

    return jsonify({"clips": clips})


import threading

_upload_locks = {}
_upload_locks_guard = threading.Lock()


def _get_upload_lock(upload_id):
    with _upload_locks_guard:
        if upload_id not in _upload_locks:
            _upload_locks[upload_id] = threading.Lock()
        return _upload_locks[upload_id]


def _probe_editor_clip(filepath, clip_id, safe_name, original_name):
    """Run fast ffprobe on an uploaded editor clip and return its metadata dict."""
    duration = 0.0
    width = 0
    height = 0
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "quiet",
             "-probesize", "1M", "-analyzeduration", "1M",
             "-print_format", "json",
             "-show_format", "-show_streams", str(filepath)],
            capture_output=True, text=True, timeout=30
        )
        info = json.loads(probe.stdout)
        duration = float(info.get("format", {}).get("duration", 0))
        for s in info.get("streams", []):
            if s.get("codec_type") == "video":
                width = int(s.get("width", 0))
                height = int(s.get("height", 0))
                break
    except Exception:
        pass

    return {
        "id": clip_id,
        "filename": safe_name,
        "original_name": original_name,
        "duration": round(duration, 2),
        "width": width,
        "height": height,
        "path": str(filepath)
    }


@app.route("/api/editor/upload-chunk", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/editor/upload-chunk", methods=["POST"])
def editor_upload_chunk():
    """Fast parallel-safe chunked upload endpoint (supports out-of-order parallel chunks & zero-copy single chunk)."""
    if "chunk" not in request.files:
        return jsonify({"error": "No chunk uploaded"}), 400

    chunk_file = request.files["chunk"]
    upload_id = re.sub(r'[^a-zA-Z0-9_-]', '', request.form.get("upload_id", ""))[:24]
    original_name = request.form.get("filename", "video.mp4")
    chunk_index = int(request.form.get("chunk_index", 0))
    total_chunks = int(request.form.get("total_chunks", 1))

    if not upload_id:
        upload_id = str(uuid.uuid4())[:8]

    ext = Path(original_name).suffix or ".mp4"
    if len(ext) > 10 or not re.match(r'^\.[a-zA-Z0-9]+$', ext):
        ext = ".mp4"

    safe_name = f"{upload_id}{ext}"
    final_path = EDITOR_UPLOADS / safe_name

    # Fast zero-copy path for single-chunk uploads
    if total_chunks <= 1:
        chunk_file.save(str(final_path))
        clip = _probe_editor_clip(final_path, upload_id, safe_name, original_name)
        return jsonify({"done": True, "clip": clip})

    # Write chunk to temp path first, then atomic rename so readers never see partial chunk
    tmp_chunk = EDITOR_UPLOADS / f"{upload_id}.chunk.{chunk_index}.tmp"
    chunk_path = EDITOR_UPLOADS / f"{upload_id}.chunk.{chunk_index}"
    chunk_file.save(str(tmp_chunk))
    tmp_chunk.rename(chunk_path)

    # Check under per-upload lock whether ALL chunks have arrived (works in any order!)
    lock = _get_upload_lock(upload_id)
    with lock:
        if final_path.exists():
            # Already assembled by another concurrent chunk request
            clip = _probe_editor_clip(final_path, upload_id, safe_name, original_name)
            return jsonify({"done": True, "clip": clip})

        all_ready = all(
            (EDITOR_UPLOADS / f"{upload_id}.chunk.{idx}").exists()
            for idx in range(total_chunks)
        )
        if not all_ready:
            return jsonify({
                "done": False,
                "upload_id": upload_id,
                "chunk_index": chunk_index
            })

        # Assemble all chunks with 4MB buffer for maximum disk throughput
        try:
            with open(final_path, "wb") as out_f:
                for idx in range(total_chunks):
                    cp = EDITOR_UPLOADS / f"{upload_id}.chunk.{idx}"
                    with open(cp, "rb") as in_f:
                        shutil.copyfileobj(in_f, out_f, length=4 * 1024 * 1024)
                    cp.unlink(missing_ok=True)
        except Exception as e:
            return jsonify({"error": f"Failed assembling upload: {e}"}), 500
        finally:
            with _upload_locks_guard:
                _upload_locks.pop(upload_id, None)

    clip = _probe_editor_clip(final_path, upload_id, safe_name, original_name)
    return jsonify({"done": True, "clip": clip})


EDITOR_PROXIES = EDITOR_UPLOADS / "proxies"
EDITOR_PROXIES.mkdir(exist_ok=True)


@app.route("/api/editor/clip-proxy/<filename>")
@app.route(f"{URL_PREFIX}/api/editor/clip-proxy/<filename>")
def editor_clip_proxy(filename):
    """Serve a lightweight fast-start 480p H.264 proxy for smooth, zero-buffer browser preview."""
    safe = Path(filename).name
    src = EDITOR_UPLOADS / safe
    if not src.exists():
        return jsonify({"error": "Clip not found"}), 404

    proxy_path = EDITOR_PROXIES / f"{src.stem}_proxy.mp4"
    lock = _get_upload_lock(f"proxy_{src.stem}")
    with lock:
        if not proxy_path.exists():
            tmp_proxy = EDITOR_PROXIES / f"{src.stem}_proxy.tmp.mp4"
            cmd = [
                "ffmpeg", "-y", "-i", str(src),
                "-vf", "scale=-2:480:flags=fast_bilinear",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
                "-pix_fmt", "yuv420p", "-r", "30",
                "-c:a", "aac", "-b:a", "96k", "-ar", "44100", "-ac", "2",
                "-movflags", "+faststart",
                str(tmp_proxy)
            ]
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            if res.returncode == 0 and tmp_proxy.exists():
                tmp_proxy.rename(proxy_path)
            else:
                tmp_proxy.unlink(missing_ok=True)
                return send_file(str(src), mimetype="video/mp4", conditional=True)

    return send_file(str(proxy_path), mimetype="video/mp4", conditional=True)


@app.route("/api/editor/upload-music", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/editor/upload-music", methods=["POST"])
def editor_upload_music():
    """Upload a background music track (MP3, M4A, WAV, AAC, OGG) for the Video Editor."""
    if "file" not in request.files:
        return jsonify({"error": "No music file uploaded"}), 400
    f = request.files["file"]
    if not f or not f.filename:
        return jsonify({"error": "No music file selected"}), 400
    ext = Path(f.filename).suffix.lower() or ".mp3"
    if ext not in (".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac"):
        ext = ".mp3"
    music_id = f"bgm_{uuid.uuid4().hex[:8]}"
    safe_name = f"{music_id}{ext}"
    filepath = EDITOR_UPLOADS / safe_name
    f.save(str(filepath))
    return jsonify({"filename": safe_name, "original_name": f.filename})


@app.route("/api/editor/detect-silence", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/editor/detect-silence", methods=["POST"])
def detect_silence():
    """Detect silent (non-speaking) parts in a video clip using ffmpeg silencedetect."""
    data = request.json
    filename = data.get("filename", "")
    noise_db = int(data.get("noise_db", -30))
    min_silence = float(data.get("min_silence", 0.5))

    filepath = EDITOR_UPLOADS / filename
    if not filepath.exists():
        return jsonify({"error": "File not found"}), 404

    # Get duration
    duration = 0
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "quiet", "-print_format", "json",
             "-show_format", str(filepath)],
            capture_output=True, text=True, timeout=30
        )
        info = json.loads(probe.stdout)
        duration = float(info.get("format", {}).get("duration", 0))
    except Exception:
        return jsonify({"error": "Could not read file"}), 500

    # Run silencedetect
    cmd = [
        "ffmpeg", "-i", str(filepath),
        "-af", f"silencedetect=noise={noise_db}dB:d={min_silence}",
        "-f", "null", "-"
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    stderr = result.stderr

    # Parse silence intervals
    silence_starts = []
    silence_ends = []
    for line in stderr.split('\n'):
        if 'silence_start:' in line:
            match = re.search(r'silence_start:\s*([\d.]+)', line)
            if match:
                silence_starts.append(float(match.group(1)))
        if 'silence_end:' in line:
            match = re.search(r'silence_end:\s*([\d.]+)', line)
            if match:
                silence_ends.append(float(match.group(1)))

    # Build speaking intervals (inverse of silence)
    speaking = []
    cursor = 0.0

    for i, s_start in enumerate(silence_starts):
        if s_start > cursor + 0.1:
            speaking.append({"start": round(cursor, 2), "end": round(s_start, 2)})
        if i < len(silence_ends):
            cursor = silence_ends[i]

    if cursor < duration - 0.1:
        speaking.append({"start": round(cursor, 2), "end": round(duration, 2)})

    # If no silence found, return the whole clip
    if not speaking:
        speaking = [{"start": 0, "end": round(duration, 2)}]

    total_speaking = sum(s["end"] - s["start"] for s in speaking)
    total_silence = duration - total_speaking

    return jsonify({
        "speaking_segments": speaking,
        "total_duration": round(duration, 2),
        "speaking_duration": round(total_speaking, 2),
        "silence_removed": round(total_silence, 2),
        "silence_count": len(silence_starts)
    })


def create_glass_tag_png(text, out_png_path, video_w=1920, accent_dot=False):
    """Render a crisp 2x-supersampled frosted-glass transparent pill badge PNG using Pillow."""
    from PIL import Image, ImageDraw, ImageFont

    scale = 2
    base_font_size = max(24, min(44, int(video_w * 0.023)))
    font_size = base_font_size * scale

    font = None
    for fp in (
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ):
        if os.path.exists(fp):
            try:
                font = ImageFont.truetype(fp, font_size)
                break
            except Exception:
                pass
    if font is None:
        font = ImageFont.load_default()

    # Measure text
    tmp = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    tdraw = ImageDraw.Draw(tmp)
    bbox = tdraw.textbbox((0, 0), text, font=font)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]

    pad_x = int(font_size * 0.85)
    pad_y = int(font_size * 0.42)
    dot_space = int(font_size * 0.65) if accent_dot else 0
    shadow_pad = 10 * scale

    pill_w = text_w + pad_x * 2 + dot_space
    pill_h = text_h + pad_y * 2
    canvas_w = pill_w + shadow_pad * 2
    canvas_h = pill_h + shadow_pad * 2
    radius = pill_h // 2

    img = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    x0, y0 = shadow_pad, shadow_pad
    x1, y1 = x0 + pill_w, y0 + pill_h

    # Soft outer drop shadow
    draw.rounded_rectangle(
        [x0, y0 + 4 * scale, x1, y1 + 4 * scale],
        radius=radius,
        fill=(0, 0, 0, 75),
    )

    # Frosted translucent glass body
    draw.rounded_rectangle(
        [x0, y0, x1, y1],
        radius=radius,
        fill=(18, 22, 36, 138),
        outline=(255, 255, 255, 115),
        width=max(2, int(1.5 * scale)),
    )

    # Subtle top glass highlight sheen
    draw.rounded_rectangle(
        [x0 + 3 * scale, y0 + 2 * scale, x1 - 3 * scale, y0 + pill_h // 2],
        radius=max(4, radius // 2),
        fill=(255, 255, 255, 26),
    )

    # Optional glowing indicator dot (gives a premium live/vlog feel)
    text_x = x0 + pad_x
    if accent_dot:
        dot_r = int(font_size * 0.18)
        dot_cx = x0 + pad_x + dot_r
        dot_cy = (y0 + y1) // 2
        draw.ellipse(
            [dot_cx - dot_r, dot_cy - dot_r, dot_cx + dot_r, dot_cy + dot_r],
            fill=(255, 95, 109, 235),
        )
        text_x += dot_space

    text_y = y0 + (pill_h - text_h) // 2 - bbox[1]
    # Crisp text shadow + pure white label
    draw.text((text_x + 2, text_y + 2), text, font=font, fill=(0, 0, 0, 140))
    draw.text((text_x, text_y), text, font=font, fill=(255, 255, 255, 248))

    # Downscale 2x -> 1x with Lanczos for razor-sharp anti-aliased edges
    final_img = img.resize((canvas_w // scale, canvas_h // scale), Image.LANCZOS)
    final_img.save(str(out_png_path), "PNG")
    return out_png_path


def clip_has_audio(filepath):
    """Return True if the media file contains an audio stream."""
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "quiet", "-select_streams", "a",
             "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(filepath)],
            capture_output=True, text=True, timeout=20
        )
        return bool(probe.stdout.strip())
    except Exception:
        return True


@app.route("/api/editor/merge", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/editor/merge", methods=["POST"])
def editor_merge():
    """Merge 4-part vlog clips with glass tags, trim from both sides, crop, rotate, volume & noise reduction."""
    import threading

    data = request.json
    clips = data.get("clips", [])
    vlog_number = str(data.get("vlog_number", "")).strip()
    bg_music = str(data.get("bg_music", "") or "").strip()
    bg_music_volume = max(0.0, min(1.0, float(data.get("bg_music_volume", 20)) / 100.0))
    noise_reduction = data.get("noise_reduction", False)
    noise_strength = int(data.get("noise_strength", 15))
    output_resolution = data.get("output_resolution", "1920:1080")
    precap_text = data.get("precap_text", "").strip()
    precap_duration = float(data.get("precap_duration", 3))
    outro_text = data.get("outro_text", "").strip()
    outro_duration = float(data.get("outro_duration", 3))

    if not clips:
        return jsonify({"error": "No clips provided"}), 400

    # Preserve exact clip sequence chosen by the user (while keeping each clip's part tag)

    job_id = str(uuid.uuid4())[:8]
    editor_jobs[job_id] = {
        "status": "processing",
        "progress": 0,
        "error": None,
        "output_file": None
    }

    def process_merge():
        in_this_video_png = None
        vlog_num_png = None
        try:
            processed_files = []
            total = len(clips)

            # Determine target canvas width for sizing glass badges
            if output_resolution and output_resolution != "original" and ":" in output_resolution:
                target_w = int(output_resolution.split(":")[0])
            else:
                target_w = 1920

            # Pre-generate reusable frosted-glass overlay PNGs once per merge job
            if any(int(c.get("part", 3)) == 1 for c in clips):
                in_this_video_png = DOWNLOADS_DIR / f"{job_id}_tag_inthisvideo.png"
                create_glass_tag_png("In this Video", in_this_video_png, video_w=target_w, accent_dot=True)

            if vlog_number and any(int(c.get("part", 3)) == 3 for c in clips):
                vlog_num_png = DOWNLOADS_DIR / f"{job_id}_tag_vlognum.png"
                create_glass_tag_png(f"VLOG #{vlog_number}", vlog_num_png, video_w=target_w, accent_dot=False)

            vlog_tag_applied = False
            for i, clip in enumerate(clips):
                editor_jobs[job_id]["progress"] = int((i / total) * 80)

                src = EDITOR_UPLOADS / clip["filename"]
                if not src.exists():
                    raise FileNotFoundError(f"Clip not found: {clip['filename']}")

                part_num = int(clip.get("part", 3))
                has_audio = clip_has_audio(src)

                out_name = f"{job_id}_proc_{i}.mp4"
                out_path = DOWNLOADS_DIR / out_name

                # Build ffmpeg filter chain
                vfilters = []
                afilters = []

                # 1. Trim (both sides: trim_start & trim_end)
                trim_start = max(0.0, float(clip.get("trim_start", 0) or 0))
                trim_end = float(clip.get("trim_end", 0) or 0)
                trim_dur = (trim_end - trim_start) if (trim_end > trim_start + 0.05) else 0.0

                # 2. Cut middle (remove a section)
                cut_from = float(clip.get("cut_from", 0) or 0)
                cut_to = float(clip.get("cut_to", 0) or 0)

                # 3. Crop
                crop = clip.get("crop", "none")
                if crop and crop != "none":
                    ratio_map = {
                        "16:9": "min(iw\\,ih*16/9):min(ih\\,iw*9/16)",
                        "9:16": "min(iw\\,ih*9/16):min(ih\\,iw*16/9)",
                        "1:1": "min(iw\\,ih):min(iw\\,ih)",
                        "4:3": "min(iw\\,ih*4/3):min(ih\\,iw*3/4)"
                    }
                    if crop in ratio_map:
                        vfilters.append(f"crop={ratio_map[crop]}")

                # 4. Rotate & Flip (VN tools)
                rotate = int(clip.get("rotate", 0) or 0)
                if rotate == 90:
                    vfilters.append("transpose=1")
                elif rotate == 180:
                    vfilters.append("transpose=1,transpose=1")
                elif rotate == 270:
                    vfilters.append("transpose=2")
                if clip.get("flip_h"):
                    vfilters.append("hflip")

                # 4b. VN Color Filter Presets
                vfilter_preset = str(clip.get("filter", "none") or "none").lower()
                preset_map = {
                    "vivid":     "eq=contrast=1.12:saturation=1.35:brightness=0.02",
                    "cinematic": "eq=contrast=1.18:saturation=0.88:brightness=-0.03,colorbalance=bs=0.06:rm=0.04",
                    "warm":      "colorbalance=rs=0.08:gs=0.02:bs=-0.08,eq=saturation=1.12",
                    "cool":      "colorbalance=rs=-0.06:bs=0.10,eq=contrast=1.06",
                    "bright":    "eq=brightness=0.08:contrast=1.06:saturation=1.10",
                    "bw":        "hue=s=0,eq=contrast=1.15",
                }
                if vfilter_preset in preset_map:
                    vfilters.append(preset_map[vfilter_preset])

                # 5. Scale to output resolution
                if output_resolution and output_resolution != "original":
                    vfilters.append(f"scale={output_resolution}:force_original_aspect_ratio=decrease:flags=lanczos")
                    vfilters.append(f"pad={output_resolution}:(ow-iw)/2:(oh-ih)/2:color=black")

                # 5b. Speed Control (VN Speed: 0.5x to 2.0x)
                speed = float(clip.get("speed", 1.0) or 1.0)
                speed = max(0.5, min(2.0, speed))
                if abs(speed - 1.0) > 0.01:
                    vfilters.append(f"setpts={1.0/speed:.4f}*PTS")
                    afilters.append(f"atempo={speed:.3f}")

                vfilters.append("fps=30")

                # 6. Volume / Mute
                if clip.get("muted"):
                    afilters.append("volume=0")
                else:
                    volume = float(clip.get("volume", 100)) / 100.0
                    if volume != 1.0:
                        afilters.append(f"volume={volume}")

                # 7. Noise reduction (global) — afftdn: nr is reduction strength [0.01..97], nf is noise floor [-80..-20]
                if noise_reduction:
                    nr_db = max(1, min(60, noise_strength))
                    afilters.append(f"afftdn=nr={nr_db}:nf=-25")

                # 7b. Fade In / Fade Out transition
                fade_mode = str(clip.get("fade", "none") or "none").lower()
                if fade_mode in ("in", "both"):
                    vfilters.append("fade=t=in:st=0:d=0.5")
                    afilters.append("afade=t=in:st=0:d=0.5")
                if fade_mode in ("out", "both"):
                    est_dur = trim_dur if trim_dur > 0 else float(clip.get("duration", 0) or 0)
                    if est_dur <= 0:
                        try:
                            est_dur = get_video_duration(str(src))
                        except Exception:
                            est_dur = 0
                    eff_dur = est_dur / speed if est_dur > 0 else 0
                    if eff_dur > 0.8:
                        fade_st = max(0.0, eff_dur - 0.5)
                        vfilters.append(f"fade=t=out:st={fade_st:.2f}:d=0.5")
                        afilters.append(f"afade=t=out:st={fade_st:.2f}:d=0.5")

                def _encode_segment(seg_out, ss_val, dur_val):
                    vf = ",".join(vfilters) if vfilters else "null"
                    af = ",".join(afilters) if afilters else "anull"
                    cmd = ["ffmpeg", "-y"]
                    if ss_val > 0:
                        cmd += ["-ss", f"{ss_val:.3f}"]
                    cmd += ["-i", str(src)]
                    if not has_audio:
                        cmd += ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]
                    if dur_val > 0:
                        cmd += ["-t", f"{dur_val:.3f}"]
                    if has_audio:
                        cmd += ["-vf", vf, "-af", af]
                    else:
                        cmd += ["-map", "0:v:0", "-map", "1:a:0", "-vf", vf, "-shortest"]
                    cmd += [
                        "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                        str(seg_out)
                    ]
                    res = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                    if res.returncode != 0:
                        raise RuntimeError(f"ffmpeg error on clip {i+1}: {res.stderr[-500:]}")

                # Handle cut from middle
                if cut_from > trim_start and cut_to > cut_from:
                    part1 = DOWNLOADS_DIR / f"{job_id}_part1_{i}.mp4"
                    part2 = DOWNLOADS_DIR / f"{job_id}_part2_{i}.mp4"

                    _encode_segment(part1, trim_start, cut_from - trim_start)
                    p2_dur = (trim_end - cut_to) if (trim_end > cut_to) else 0.0
                    _encode_segment(part2, cut_to, p2_dur)

                    concat_file = DOWNLOADS_DIR / f"{job_id}_concat_{i}.txt"
                    concat_file.write_text(f"file '{part1}'\nfile '{part2}'\n")

                    cmd3 = ["ffmpeg", "-y", "-f", "concat", "-safe", "0",
                            "-i", str(concat_file),
                            "-c", "copy", str(out_path)]
                    subprocess.run(cmd3, capture_output=True, timeout=300)

                    part1.unlink(missing_ok=True)
                    part2.unlink(missing_ok=True)
                    concat_file.unlink(missing_ok=True)
                else:
                    _encode_segment(out_path, trim_start, trim_dur)

                # ── Chroma Key Overlay ──
                overlay_data = clip.get("overlay")
                if overlay_data and out_path.exists():
                    overlay_src = EDITOR_UPLOADS / overlay_data["filename"]
                    if overlay_src.exists():
                        ovr_out = DOWNLOADS_DIR / f"{job_id}_ovr_{i}.mp4"
                        key_color = overlay_data.get("color", "#00FF00")
                        if key_color.startswith("#"):
                            key_color = "0x" + key_color[1:]
                        similarity = float(overlay_data.get("similarity", 0.3))
                        blend_val = float(overlay_data.get("blend", 0.1))

                        filter_complex = (
                            f"[1:v]chromakey={key_color}:{similarity}:{blend_val},"
                            f"scale=iw:ih:force_original_aspect_ratio=decrease[ovr];"
                            f"[0:v][ovr]overlay=(W-w)/2:(H-h)/2:shortest=1[out]"
                        )

                        cmd = [
                            "ffmpeg", "-y",
                            "-i", str(out_path),
                            "-i", str(overlay_src),
                            "-filter_complex", filter_complex,
                            "-map", "[out]", "-map", "0:a?",
                            "-c:v", "libx264", "-preset", "fast", "-crf", "18",
                            "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                            "-pix_fmt", "yuv420p",
                            str(ovr_out)
                        ]
                        result = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                        if result.returncode == 0 and ovr_out.exists():
                            out_path.unlink(missing_ok=True)
                            ovr_out.rename(out_path)
                        else:
                            print(f"Chroma key error: {result.stderr[-300:]}")

                # ── Part 1 Glass Tag ("In this Video" bottom-left) & Part 3 First Clip Vlog Number ("VLOG #N" top-left) ──
                tag_png = None
                overlay_pos = None
                if part_num == 1 and in_this_video_png and in_this_video_png.exists():
                    tag_png = in_this_video_png
                    margin_x = max(24, int(target_w * 0.025))
                    margin_y = max(28, int(target_w * 0.028))
                    overlay_pos = f"{margin_x}:H-h-{margin_y}"
                elif part_num == 3 and not vlog_tag_applied and vlog_num_png and vlog_num_png.exists():
                    tag_png = vlog_num_png
                    vlog_tag_applied = True
                    margin_x = max(24, int(target_w * 0.025))
                    margin_y = max(24, int(target_w * 0.025))
                    overlay_pos = f"{margin_x}:{margin_y}"

                if tag_png and overlay_pos and out_path.exists():
                    tag_out = DOWNLOADS_DIR / f"{job_id}_tag_{i}.mp4"
                    tag_cmd = [
                        "ffmpeg", "-y",
                        "-i", str(out_path),
                        "-i", str(tag_png),
                        "-filter_complex", f"[0:v][1:v]overlay={overlay_pos}[out]",
                        "-map", "[out]", "-map", "0:a?",
                        "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
                        "-c:a", "copy",
                        str(tag_out)
                    ]
                    tag_res = subprocess.run(tag_cmd, capture_output=True, text=True, timeout=600)
                    if tag_res.returncode == 0 and tag_out.exists():
                        out_path.unlink(missing_ok=True)
                        tag_out.rename(out_path)
                    else:
                        print(f"Glass tag overlay error on clip {i+1}: {tag_res.stderr[-300:]}")

                # ── Per-Clip Custom VN Text Sticker Overlay ──
                clip_text = str(clip.get("overlay_text", "") or "").strip()
                if clip_text and out_path.exists():
                    txt_pos = str(clip.get("overlay_text_pos", "bottom") or "bottom").lower()
                    txt_png = DOWNLOADS_DIR / f"{job_id}_cliptxt_{i}.png"
                    txt_out = DOWNLOADS_DIR / f"{job_id}_cliptxt_{i}.mp4"
                    try:
                        create_glass_tag_png(clip_text, txt_png, video_w=target_w, accent_dot=False)
                        if txt_pos == "top":
                            pos_expr = "(W-w)/2:60"
                        elif txt_pos == "center":
                            pos_expr = "(W-w)/2:(H-h)/2"
                        else:
                            pos_expr = "(W-w)/2:H-h-70"
                        tcmd = [
                            "ffmpeg", "-y", "-i", str(out_path), "-i", str(txt_png),
                            "-filter_complex", f"[0:v][1:v]overlay={pos_expr}[out]",
                            "-map", "[out]", "-map", "0:a?",
                            "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
                            "-c:a", "copy", str(txt_out)
                        ]
                        tres = subprocess.run(tcmd, capture_output=True, text=True, timeout=600)
                        if tres.returncode == 0 and txt_out.exists():
                            out_path.unlink(missing_ok=True)
                            txt_out.rename(out_path)
                    finally:
                        txt_png.unlink(missing_ok=True)
                        txt_out.unlink(missing_ok=True)

                processed_files.append(out_path)

            # Final merge: concat all processed clips
            editor_jobs[job_id]["progress"] = 85

            # Generate precap/outro text overlay clips if provided
            res = output_resolution if output_resolution != "original" else "1920:1080"
            res_w, res_h = res.split(":")
            w, h = int(res_w), int(res_h)

            def create_text_clip(text, duration, out_path, label="PRECAP"):
                """Create a video clip with styled text using Pillow + ffmpeg."""
                try:
                    from PIL import Image, ImageDraw, ImageFont

                    # Create dark gradient image
                    img = Image.new('RGB', (w, h), (8, 8, 18))
                    draw = ImageDraw.Draw(img)

                    # Draw subtle radial gradient overlay
                    for i in range(h):
                        alpha = int(20 * (1 - abs(i - h/2) / (h/2)))
                        draw.line([(0, i), (w, i)], fill=(alpha, alpha, alpha+5))

                    # Try to load a nice font, fallback to default
                    font_size = max(28, min(60, w // 20))
                    label_size = max(14, font_size // 3)
                    try:
                        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", font_size)
                        label_font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", label_size)
                    except Exception:
                        try:
                            font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", font_size)
                            label_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", label_size)
                        except Exception:
                            font = ImageFont.load_default()
                            label_font = font

                    # Draw label (e.g. "PRECAP" or "COMING UP")
                    lbox = draw.textbbox((0, 0), label, font=label_font)
                    lw = lbox[2] - lbox[0]
                    draw.text(((w - lw) // 2, h // 2 - font_size - label_size - 10),
                              label, font=label_font, fill=(120, 120, 180))

                    # Draw main text (word-wrap if needed)
                    words = text.split()
                    lines = []
                    current_line = ""
                    max_text_w = w - 120
                    for word in words:
                        test = f"{current_line} {word}".strip()
                        tbox = draw.textbbox((0, 0), test, font=font)
                        if tbox[2] - tbox[0] > max_text_w and current_line:
                            lines.append(current_line)
                            current_line = word
                        else:
                            current_line = test
                    if current_line:
                        lines.append(current_line)

                    total_text_h = len(lines) * (font_size + 8)
                    y_start = h // 2 - total_text_h // 2 + 10

                    for i, line in enumerate(lines):
                        bbox = draw.textbbox((0, 0), line, font=font)
                        tw = bbox[2] - bbox[0]
                        x = (w - tw) // 2
                        y = y_start + i * (font_size + 8)
                        # Shadow
                        draw.text((x + 2, y + 2), line, font=font, fill=(30, 30, 50))
                        # Main text
                        draw.text((x, y), line, font=font, fill=(255, 255, 255))

                    # Draw decorative line under text
                    line_y = y_start + total_text_h + 20
                    line_w = min(200, w // 4)
                    draw.line([(w//2 - line_w//2, line_y), (w//2 + line_w//2, line_y)],
                              fill=(108, 92, 231), width=3)

                    # Save frame as PNG
                    frame_path = out_path.with_suffix('.png')
                    img.save(str(frame_path))

                    # Convert to video with ffmpeg
                    cmd = [
                        "ffmpeg", "-y",
                        "-loop", "1", "-i", str(frame_path),
                        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
                        "-t", str(duration),
                        "-c:v", "libx264", "-preset", "fast",
                        "-tune", "stillimage", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-b:a", "128k",
                        "-shortest", str(out_path)
                    ]
                    result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
                    frame_path.unlink(missing_ok=True)

                    if result.returncode != 0:
                        print(f"Text clip ffmpeg error: {result.stderr[-300:]}")
                        return False
                    return out_path.exists()

                except Exception as e:
                    print(f"Text clip error: {e}")
                    return False

            if precap_text:
                precap_file = DOWNLOADS_DIR / f"{job_id}_precap.mp4"
                if create_text_clip(precap_text, precap_duration, precap_file, "📌 PRECAP"):
                    processed_files.insert(0, precap_file)

            if outro_text:
                outro_file = DOWNLOADS_DIR / f"{job_id}_outro.mp4"
                if create_text_clip(outro_text, outro_duration, outro_file, "🔚 COMING UP"):
                    processed_files.append(outro_file)

            # Final merge (with +faststart so playback streams immediately with zero buffering!)
            final_output = DOWNLOADS_DIR / f"{job_id}_merged.mp4"

            if len(processed_files) == 1:
                cmd = ["ffmpeg", "-y", "-i", str(processed_files[0]),
                       "-c", "copy", "-movflags", "+faststart", str(final_output)]
                result = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
                if result.returncode == 0 and final_output.exists():
                    processed_files[0].unlink(missing_ok=True)
                else:
                    shutil.move(str(processed_files[0]), str(final_output))
            else:
                concat_list = DOWNLOADS_DIR / f"{job_id}_final_concat.txt"
                with open(concat_list, 'w') as f:
                    for pf in processed_files:
                        f.write(f"file '{pf}'\n")

                cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0",
                       "-i", str(concat_list),
                       "-c", "copy", "-movflags", "+faststart", str(final_output)]
                result = subprocess.run(cmd, capture_output=True,
                                        text=True, timeout=600)

                if result.returncode != 0:
                    raise RuntimeError(f"Merge failed: {result.stderr[-500:]}")

                for pf in processed_files:
                    pf.unlink(missing_ok=True)
                concat_list.unlink(missing_ok=True)

            # Mix optional VN Background Music track under the final video
            if bg_music:
                music_path = EDITOR_UPLOADS / Path(bg_music).name
                if music_path.exists() and final_output.exists():
                    editor_jobs[job_id]["progress"] = 93
                    bgm_out = DOWNLOADS_DIR / f"{job_id}_bgm_merged.mp4"
                    bgm_cmd = [
                        "ffmpeg", "-y",
                        "-i", str(final_output),
                        "-stream_loop", "-1", "-i", str(music_path),
                        "-filter_complex",
                        f"[1:a]volume={bg_music_volume:.2f}[bgm];"
                        f"[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]",
                        "-map", "0:v:0", "-map", "[aout]",
                        "-c:v", "copy",
                        "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                        "-movflags", "+faststart",
                        str(bgm_out)
                    ]
                    bgm_res = subprocess.run(bgm_cmd, capture_output=True, text=True, timeout=600)
                    if bgm_res.returncode == 0 and bgm_out.exists():
                        final_output.unlink(missing_ok=True)
                        bgm_out.rename(final_output)
                    else:
                        bgm_out.unlink(missing_ok=True)
                        print(f"Background music mix error: {bgm_res.stderr[-300:]}")

            editor_jobs[job_id]["status"] = "done"
            editor_jobs[job_id]["progress"] = 100
            editor_jobs[job_id]["output_file"] = f"{job_id}_merged.mp4"

        except Exception as e:
            editor_jobs[job_id]["status"] = "error"
            editor_jobs[job_id]["error"] = str(e)
        finally:
            if in_this_video_png:
                in_this_video_png.unlink(missing_ok=True)
            if vlog_num_png:
                vlog_num_png.unlink(missing_ok=True)

    thread = threading.Thread(target=process_merge, daemon=True)
    thread.start()
    return jsonify({"job_id": job_id, "status": "processing"})


@app.route("/api/editor/status/<job_id>")
@app.route(f"{URL_PREFIX}/api/editor/status/<job_id>")
def editor_status(job_id):
    """Check merge job status."""
    if job_id not in editor_jobs:
        return jsonify({"error": "Job not found"}), 404
    return jsonify(editor_jobs[job_id])


@app.route("/api/editor/preview/<job_id>")
@app.route(f"{URL_PREFIX}/api/editor/preview/<job_id>")
def editor_preview(job_id):
    """Stream the merged video."""
    if job_id not in editor_jobs:
        return jsonify({"error": "Job not found"}), 404
    job = editor_jobs[job_id]
    if job["status"] != "done" or not job.get("output_file"):
        return jsonify({"error": "Video not ready"}), 400
    filepath = DOWNLOADS_DIR / job["output_file"]
    if not filepath.exists():
        return jsonify({"error": "File not found"}), 404
    return send_file(str(filepath), mimetype='video/mp4', conditional=True)


# ──────────────────────────────────────
# API Routes
# ──────────────────────────────────────

@app.route("/api/analyze", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/analyze", methods=["POST"])
def analyze_video():
    """Step 1: Start background job to download and analyze video."""
    import threading

    data = request.json
    url = data.get("url", "").strip()
    num_clips = int(data.get("num_clips", 5))
    clip_duration = int(data.get("clip_duration", 12))
    ai_config = {
        "groq_key": data.get("groq_key", ""),
        "gemini_key": data.get("gemini_key", "")
    }
    has_ai = bool(ai_config.get("groq_key") or ai_config.get("gemini_key"))

    # Sync YouTube cookies from browser localStorage (survives cloud container restarts)
    yt_cookies = data.get("youtube_cookies", "").strip()
    if yt_cookies:
        try:
            (BASE_DIR / "cookies.txt").write_text(yt_cookies)
        except Exception:
            pass

    if not url:
        return jsonify({"error": "No URL provided"}), 400

    job_id = str(uuid.uuid4())[:8]
    jobs[job_id] = {"status": "starting", "progress": 0}

    def run_analysis():
        try:
            # Get video info
            jobs[job_id]["status"] = "fetching_info"
            jobs[job_id]["progress"] = 5
            info = get_video_info(url)
            title = info.get("title", "Unknown")
            thumbnail = info.get("thumbnail", "")
            video_duration = info.get("duration", 0)
            chapters = info.get("chapters") or []
            video_description = info.get("description") or ""
            video_lang = info.get("language") or ""

            jobs[job_id].update({
                "title": title,
                "thumbnail": thumbnail,
                "video_duration": video_duration,
                "chapters": chapters,
                "video_description": video_description,
                "video_lang": video_lang
            })

            # Download
            jobs[job_id]["status"] = "downloading"
            jobs[job_id]["progress"] = 15
            filepath = download_video(url, job_id)
            jobs[job_id]["filepath"] = filepath
            jobs[job_id]["progress"] = 50

            # Always extract subtitles (English, Hindi, or original language) for accurate clip titles
            ai_segments = None
            jobs[job_id]["status"] = "extracting_transcript"
            jobs[job_id]["progress"] = 54
            transcript_text, timed_transcript = extract_transcript(url, job_id, video_lang=video_lang)

            if has_ai and transcript_text:
                jobs[job_id]["status"] = "ai_analyzing"
                jobs[job_id]["progress"] = 70
                ai_segments = ai_find_highlights(
                    transcript_text, timed_transcript, title,
                    video_duration, clip_duration, num_clips, ai_config
                )

            # Store transcript data for later use in generate
            jobs[job_id]["transcript_text"] = transcript_text
            jobs[job_id]["timed_transcript"] = timed_transcript
            jobs[job_id]["ai_config"] = ai_config
            jobs[job_id]["url"] = url

            if ai_segments:
                # AI found highlights
                segments = []
                for i, seg in enumerate(ai_segments):
                    segments.append({
                        "id": i + 1,
                        "start": round(seg["start"], 1),
                        "end": round(seg["start"] + seg["duration"], 1),
                        "duration": seg["duration"],
                        "score": seg.get("score", 90),
                        "label": f"🤖 {seg.get('reason', 'AI-selected highlight')}"
                    })
            else:
                # Fallback: audio energy analysis
                jobs[job_id]["status"] = "analyzing_audio"
                jobs[job_id]["progress"] = 55
                energies, duration = analyze_audio_energy(filepath, segment_duration=2.0)
                jobs[job_id]["progress"] = 75

                jobs[job_id]["status"] = "detecting_scenes"
                jobs[job_id]["progress"] = 80
                scene_changes = detect_scene_changes(filepath)
                jobs[job_id]["progress"] = 90

                jobs[job_id]["status"] = "finding_highlights"
                highlights = find_highlight_segments(
                    energies, duration, scene_changes,
                    clip_duration=clip_duration,
                    num_clips=num_clips,
                    min_gap=max(15, clip_duration + 5)
                )

                segments = []
                for i, (start, end, score) in enumerate(highlights):
                    segments.append({
                        "id": i + 1,
                        "start": round(start, 1),
                        "end": round(end, 1),
                        "duration": round(end - start, 1),
                        "score": round(score, 1),
                        "label": f"Highlight #{i+1}"
                    })

            jobs[job_id].update({
                "status": "analyzed",
                "progress": 100,
                "segments": segments,
                "ai_used": ai_segments is not None
            })

        except Exception as e:
            jobs[job_id]["status"] = "error"
            jobs[job_id]["error"] = str(e)

    thread = threading.Thread(target=run_analysis, daemon=True)
    thread.start()

    return jsonify({"job_id": job_id, "status": "started"})


@app.route("/api/analyze-upload", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/analyze-upload", methods=["POST"])
def analyze_uploaded_video():
    """Step 1 (Direct Upload): Upload a local video file and analyze highlights without YouTube."""
    import threading

    if "file" not in request.files:
        return jsonify({"error": "No video file uploaded"}), 400

    f = request.files["file"]
    if not f or not f.filename:
        return jsonify({"error": "No video file selected"}), 400

    num_clips = int(request.form.get("num_clips", 5))
    clip_duration = int(request.form.get("clip_duration", 12))
    ai_config = {
        "groq_key": request.form.get("groq_key", ""),
        "gemini_key": request.form.get("gemini_key", "")
    }

    job_id = str(uuid.uuid4())[:8]
    ext = Path(f.filename).suffix.lower() or ".mp4"
    if ext not in (".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"):
        ext = ".mp4"
    filepath = str(TEMP_DIR / f"{job_id}{ext}")
    f.save(filepath)

    title = Path(f.filename).stem
    jobs[job_id] = {
        "status": "analyzing_audio",
        "progress": 25,
        "title": title,
        "filepath": filepath,
        "ai_config": ai_config,
        "transcript_text": "",
        "timed_transcript": [],
        "url": ""
    }

    def run_upload_analysis():
        try:
            video_duration = get_video_duration(filepath)
            jobs[job_id]["video_duration"] = video_duration

            # Extract a preview thumbnail
            thumb_name = f"{job_id}_source_thumb.jpg"
            thumb_path = DOWNLOADS_DIR / thumb_name
            try:
                subprocess.run([
                    "ffmpeg", "-y", "-ss", str(min(2.0, max(0.0, video_duration / 4.0))),
                    "-i", filepath, "-vframes", "1", "-q:v", "3", str(thumb_path)
                ], capture_output=True, timeout=30)
                if thumb_path.exists():
                    jobs[job_id]["thumbnail"] = f"{URL_PREFIX}/api/download/{thumb_name}"
            except Exception:
                jobs[job_id]["thumbnail"] = ""

            jobs[job_id]["status"] = "analyzing_audio"
            jobs[job_id]["progress"] = 45
            energies, duration = analyze_audio_energy(filepath, segment_duration=2.0)
            jobs[job_id]["progress"] = 70

            jobs[job_id]["status"] = "detecting_scenes"
            jobs[job_id]["progress"] = 80
            scene_changes = detect_scene_changes(filepath)
            jobs[job_id]["progress"] = 90

            jobs[job_id]["status"] = "finding_highlights"
            highlights = find_highlight_segments(
                energies, duration, scene_changes,
                clip_duration=clip_duration,
                num_clips=num_clips,
                min_gap=max(15, clip_duration + 5)
            )

            segments = []
            for i, (start, end, score) in enumerate(highlights):
                segments.append({
                    "id": i + 1,
                    "start": round(start, 1),
                    "end": round(end, 1),
                    "duration": round(end - start, 1),
                    "score": round(score, 1),
                    "label": f"Highlight #{i+1}"
                })

            jobs[job_id].update({
                "status": "analyzed",
                "progress": 100,
                "segments": segments,
                "ai_used": False
            })
        except Exception as e:
            jobs[job_id]["status"] = "error"
            jobs[job_id]["error"] = str(e)

    thread = threading.Thread(target=run_upload_analysis, daemon=True)
    thread.start()

    return jsonify({"job_id": job_id, "status": "started"})


@app.route("/api/generate", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/generate", methods=["POST"])
def generate_shorts():
    """Step 2: Generate clips asynchronously so tunnels/proxies never time out."""
    import threading

    data = request.json
    job_id = data.get("job_id")
    segments = data.get("segments", [])

    if job_id not in jobs:
        return jsonify({"error": "Job not found"}), 404

    job = jobs[job_id]
    filepath = job.get("filepath")
    if not filepath or not os.path.exists(filepath):
        return jsonify({"error": "Source video not found"}), 404

    if not segments:
        return jsonify({"error": "No segments selected"}), 400

    video_title = job.get("title", "Video")
    # Merge any fresh AI keys passed from ⚙️ Settings on Generate
    ai_cfg = dict(job.get("ai_config") or {})
    if data.get("groq_key"):
        ai_cfg["groq_key"] = data.get("groq_key", "").strip()
    if data.get("gemini_key"):
        ai_cfg["gemini_key"] = data.get("gemini_key", "").strip()
    job["ai_config"] = ai_cfg

    job["status"] = "generating"
    job["progress"] = 0
    job["gen_step"] = f"Starting generation of {len(segments)} clips..."
    job.pop("error", None)

    def run_generation():
        generated = []
        used_titles = []
        total = len(segments)
        chapters = job.get("chapters") or []
        video_description = job.get("video_description") or ""
        try:
            for i, seg in enumerate(segments):
                job["gen_step"] = f"Rendering 1080p clip {i+1} of {total}..."
                start = float(seg["start"])
                duration = float(seg["duration"])
                crop_pos = int(seg.get("crop_position", 50))
                clip_name = f"{job_id}_short_{i+1}.mp4"
                thumb_name = f"{job_id}_thumb_{i+1}.jpg"
                output_path = str(DOWNLOADS_DIR / clip_name)
                thumb_path = str(DOWNLOADS_DIR / thumb_name)

                # Generate the clip
                generate_short_clip(filepath, output_path, start, duration,
                                    crop_position=crop_pos)

                # Extract thumbnail
                extract_thumbnail(filepath, thumb_path, start,
                                  crop_position=crop_pos)

                # Generate title, description & hashtags from clip audio + video frames
                job["gen_step"] = f"Writing title from audio & video (clip {i+1} of {total})..."
                transcript_seg = ""
                timed = job.get("timed_transcript", [])
                if timed:
                    transcript_seg = get_transcript_for_segment(timed, start, duration)
                chapter_title = get_chapter_for_time(chapters, start)

                title, description, hashtags = generate_title_and_hashtags(
                    video_title, i + 1, start, duration,
                    transcript_segment=transcript_seg,
                    ai_config=ai_cfg,
                    clip_path=output_path,
                    chapter_title=chapter_title,
                    video_description=video_description,
                    used_titles=used_titles,
                    job_id=job_id)
                used_titles.append(title)

                generated.append({
                    "id": i + 1,
                    "filename": clip_name,
                    "start": seg["start"],
                    "duration": seg["duration"],
                    "crop_position": crop_pos,
                    "download_url": f"{URL_PREFIX}/api/download/{clip_name}",
                    "thumbnail_url": f"{URL_PREFIX}/api/download/{thumb_name}",
                    "title": title,
                    "description": description,
                    "hashtags": hashtags
                })

                job["progress"] = int(((i + 1) / total) * 100)

            job["status"] = "complete"
            job["progress"] = 100
            job["gen_step"] = "Complete!"
            job["generated"] = generated

        except Exception as e:
            job["status"] = "error"
            job["error"] = str(e)

    thread = threading.Thread(target=run_generation, daemon=True)
    thread.start()

    return jsonify({"status": "generating", "job_id": job_id})


@app.route("/api/preview/<job_id>")
@app.route(f"{URL_PREFIX}/api/preview/<job_id>")
def preview_video(job_id):
    """Stream the downloaded source video for preview."""
    if job_id not in jobs:
        return jsonify({"error": "Job not found"}), 404
    filepath = jobs[job_id].get("filepath")
    if not filepath or not os.path.exists(filepath):
        return jsonify({"error": "Video not found"}), 404
    return send_file(filepath, mimetype='video/mp4')


YT_TOKEN_FILE = BASE_DIR / "youtube_token.json"


def save_yt_credentials(creds):
    """Persist YouTube OAuth credentials (including refresh token) to disk."""
    try:
        YT_TOKEN_FILE.write_text(creds.to_json())
    except Exception as e:
        print(f"Warning: could not save youtube_token.json: {e}")


def get_valid_yt_credentials():
    """Load and auto-refresh persisted YouTube OAuth credentials."""
    creds = app.config.get("YT_CREDENTIALS")
    if creds is None and YT_TOKEN_FILE.exists():
        try:
            from google.oauth2.credentials import Credentials
            creds = Credentials.from_authorized_user_file(
                str(YT_TOKEN_FILE),
                scopes=["https://www.googleapis.com/auth/youtube.upload"]
            )
            app.config["YT_CREDENTIALS"] = creds
        except Exception as e:
            print(f"Warning: could not load youtube_token.json: {e}")
            return None

    if creds and creds.expired and creds.refresh_token:
        try:
            from google.auth.transport.requests import Request
            creds.refresh(Request())
            app.config["YT_CREDENTIALS"] = creds
            save_yt_credentials(creds)
        except Exception as e:
            print(f"Warning: could not refresh YouTube token: {e}")
            return None

    return creds if (creds and creds.valid) else None


@app.route("/api/youtube/auth", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/youtube/auth", methods=["POST"])
def youtube_auth():
    """Start YouTube OAuth2 flow."""
    import signal
    data = request.json
    client_id = data.get("client_id", "").strip()
    client_secret = data.get("client_secret", "").strip()

    if not client_id or not client_secret:
        return jsonify({"error": "Client ID and Secret required"}), 400

    # Clear any previous auth state
    app.config.pop("YT_AUTH_ERROR", None)
    app.config.pop("YT_CREDENTIALS", None)
    app.config["YT_CLIENT_ID"] = client_id
    app.config["YT_CLIENT_SECRET"] = client_secret

    OAUTH_PORT = 8585

    # Kill any leftover process on the OAuth port
    try:
        result = subprocess.run(
            ["lsof", "-ti", f":{OAUTH_PORT}"],
            capture_output=True, text=True, timeout=5
        )
        if result.stdout.strip():
            for pid in result.stdout.strip().split('\n'):
                try:
                    os.kill(int(pid), signal.SIGKILL)
                except Exception:
                    pass
            import time
            time.sleep(0.5)
    except Exception:
        pass

    try:
        from google_auth_oauthlib.flow import InstalledAppFlow
        import threading

        client_config = {
            "installed": {
                "client_id": client_id,
                "client_secret": client_secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
                "redirect_uris": [f"http://localhost:{OAUTH_PORT}"]
            }
        }

        flow = InstalledAppFlow.from_client_config(
            client_config,
            scopes=["https://www.googleapis.com/auth/youtube.upload"]
        )

        def run_flow():
            try:
                creds = flow.run_local_server(
                    port=OAUTH_PORT,
                    open_browser=True,
                    access_type="offline",
                    prompt="consent",
                    success_message="✅ Authorization complete! You can close this tab and go back to ShortsCut AI."
                )
                app.config["YT_CREDENTIALS"] = creds
                save_yt_credentials(creds)
            except Exception as e:
                app.config["YT_AUTH_ERROR"] = str(e)

        thread = threading.Thread(target=run_flow, daemon=True)
        thread.start()

        return jsonify({
            "status": "auth_started",
            "message": "Check your browser to authorize",
            "redirect_uri": f"http://localhost:{OAUTH_PORT}"
        })

    except ImportError:
        return jsonify({"error": "google-auth-oauthlib not installed. Run: pip install google-auth-oauthlib google-api-python-client"}), 500
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/youtube/status")
@app.route(f"{URL_PREFIX}/api/youtube/status")
def youtube_status():
    """Check if YouTube is authenticated."""
    error = app.config.get("YT_AUTH_ERROR")
    if error:
        return jsonify({"authenticated": False, "error": error})
    creds = get_valid_yt_credentials()
    if creds:
        return jsonify({"authenticated": True})
    return jsonify({"authenticated": False})


@app.route("/api/youtube/upload", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/youtube/upload", methods=["POST"])
def youtube_upload():
    """Upload a generated short to YouTube."""
    creds = get_valid_yt_credentials()
    if not creds:
        return jsonify({"error": "Not authenticated with YouTube"}), 401

    data = request.json
    filename = data.get("filename", "")
    title = data.get("title", "Short Video")
    description = data.get("description", "")
    tags = data.get("tags", [])

    filepath = DOWNLOADS_DIR / filename
    if not filepath.exists():
        return jsonify({"error": "File not found"}), 404

    try:
        from googleapiclient.discovery import build
        from googleapiclient.http import MediaFileUpload

        youtube = build("youtube", "v3", credentials=creds)

        body = {
            "snippet": {
                "title": title[:100],
                "description": description[:5000],
                "tags": tags[:30],
                "categoryId": "22"
            },
            "status": {
                "privacyStatus": "public",
                "selfDeclaredMadeForKids": False,
                "shorts": {"shortsEligibility": "ELIGIBLE"}
            }
        }

        media = MediaFileUpload(
            str(filepath), mimetype="video/mp4", resumable=True
        )

        req = youtube.videos().insert(
            part="snippet,status", body=body, media_body=media
        )

        response = None
        while response is None:
            status, response = req.next_chunk()

        video_id = response.get("id")
        return jsonify({
            "status": "uploaded",
            "video_id": video_id,
            "url": f"https://youtube.com/shorts/{video_id}"
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/download/<filename>")
@app.route(f"{URL_PREFIX}/api/download/<filename>")
def download_file(filename):
    """Download a generated clip."""
    filepath = DOWNLOADS_DIR / filename
    if not filepath.exists():
        return jsonify({"error": "File not found"}), 404
    return send_file(str(filepath), as_attachment=True, download_name=filename)


@app.route("/api/status/<job_id>")
@app.route(f"{URL_PREFIX}/api/status/<job_id>")
def job_status(job_id):
    """Check job status."""
    if job_id not in jobs:
        return jsonify({"error": "Job not found"}), 404
    return jsonify(jobs[job_id])


@app.route("/api/cleanup/<job_id>", methods=["POST"])
@app.route(f"{URL_PREFIX}/api/cleanup/<job_id>", methods=["POST"])
def cleanup(job_id):
    """Clean up temp files for a job."""
    for f in TEMP_DIR.glob(f"{job_id}.*"):
        f.unlink(missing_ok=True)
    return jsonify({"status": "cleaned"})


@app.route("/")
@app.route("/index.html")
@app.route("/static/index.html")
@app.route(f"{URL_PREFIX}")
@app.route(f"{URL_PREFIX}/")
@app.route(f"{URL_PREFIX}/static/index.html")
def root_redirect():
    return send_file(BASE_DIR / "static" / "index.html")


@app.route("/static/<path:filename>")
@app.route(f"{URL_PREFIX}/static/<path:filename>")
def serve_static(filename):
    return send_from_directory(BASE_DIR / "static", filename)


@app.route("/<path:filename>")
def serve_root_file(filename):
    static_file = BASE_DIR / "static" / filename
    if static_file.exists():
        return send_file(static_file)
    return jsonify({"error": "Not found"}), 404


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5555))
    print(f"🎬 YouTube Shorts Generator running at http://localhost:{port}")
    app.run(host="0.0.0.0", port=port, debug=False, use_reloader=False)
