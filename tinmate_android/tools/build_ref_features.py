"""为手机版离线跟读 / 复盘评分预计算原声声学特征。

手机版在 WebView 里没有可用的语音识别接口，因此评分改为“原声对比”：
把用户录音和原声都转成 MFCC 帧序列，用 DTW 做时间对齐，依据音形相似度、
节奏和覆盖情况给出分数。本脚本把每节课、每套音色的原声特征压缩成 base64
写入 assets/www/js/ref-features.js，运行时无需联网、无需识别模型。

用法（需要 ffmpeg，可来自 imageio-ffmpeg）：
    python tools/build_ref_features.py
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
WWW = ROOT / "assets" / "www"
DATA_JS = WWW / "js" / "data.js"
OUT_JS = WWW / "js" / "ref-features.js"

SR = 16000
WIN = 400          # 25ms
HOP = 400          # 25ms
NFFT = 512
NMELS = 26
NCEPS = 13         # 保留第 1..12 阶
NFEAT = NCEPS - 1
FMEL_MIN = 80.0
FMEL_MAX = 7600.0


def ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:  # noqa: BLE001
        return os.environ.get("FFMPEG_PATH", "ffmpeg")


def load_audio(path: Path) -> np.ndarray:
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "decode.wav"
        subprocess.run(
            [ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y", "-i", str(path),
             "-ac", "1", "-ar", str(SR), "-acodec", "pcm_s16le", "-f", "wav", str(wav)],
            check=True,
        )
        with wave.open(str(wav), "rb") as wf:
            raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0


def mel_filterbank() -> np.ndarray:
    def hz2mel(f):
        return 2595.0 * np.log10(1.0 + f / 700.0)

    def mel2hz(m):
        return 700.0 * (10.0 ** (m / 2595.0) - 1.0)

    mels = np.linspace(hz2mel(FMEL_MIN), hz2mel(FMEL_MAX), NMELS + 2)
    hz = mel2hz(mels)
    bins = np.floor((NFFT + 1) * hz / SR).astype(int)
    bins = np.clip(bins, 0, NFFT // 2)
    fb = np.zeros((NMELS, NFFT // 2 + 1), dtype=np.float64)
    for m in range(1, NMELS + 1):
        left, center, right = int(bins[m - 1]), int(bins[m]), int(bins[m + 1])
        center = max(center, left + 1)
        right = max(right, center + 1)
        for k in range(left, min(center, NFFT // 2 + 1)):
            fb[m - 1, k] = (k - left) / max(1, center - left)
        for k in range(center, min(right, NFFT // 2 + 1)):
            fb[m - 1, k] = (right - k) / max(1, right - center)
    return fb


FB = mel_filterbank()


def dct_matrix() -> np.ndarray:
    k = np.arange(NCEPS)[:, None]
    n = np.arange(NMELS)[None, :]
    mat = np.cos(np.pi / NMELS * (n + 0.5) * k)
    mat[0] *= np.sqrt(1.0 / NMELS)
    mat[1:] *= np.sqrt(2.0 / NMELS)
    return mat


DCT = dct_matrix()


def features(samples: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    x = samples.astype(np.float64)
    if x.size < WIN:
        x = np.pad(x, (0, WIN - x.size))
    count = 1 + (x.size - WIN) // HOP
    idx = np.arange(count)[:, None] * HOP + np.arange(WIN)[None, :]
    frames = x[idx]

    rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
    db = 20.0 * np.log10(rms + 1e-9)
    db -= db.max() if db.size else 0.0
    energy = np.clip((db + 45.0) / 45.0, 0.0, 1.0)
    energy = np.round(energy * 100.0).astype(np.uint8)

    window = np.hamming(WIN)
    spectrum = np.abs(np.fft.rfft(frames * window, NFFT)) ** 2
    logmel = np.log(spectrum @ FB.T + 1e-8)
    ceps = logmel @ DCT.T
    feat = ceps[:, 1:]

    feat = feat - feat.mean(axis=0, keepdims=True)
    norm = np.linalg.norm(feat, axis=1, keepdims=True)
    norm[norm < 1e-6] = 1.0
    feat = feat / norm
    quant = np.clip(np.round(feat * 127.0), -127, 127).astype(np.int8)
    return quant, energy


def b64(data: np.ndarray) -> str:
    return base64.b64encode(data.tobytes()).decode("ascii")


def main() -> None:
    raw = DATA_JS.read_text(encoding="utf-8")
    data = json.loads(raw[raw.index("{"): raw.rindex("}") + 1])
    lessons_out: dict[str, dict] = {}

    for lesson in data["lessons"]:
        voices_out: dict[str, dict] = {}
        for key, info in lesson["voicings"].items():
            audio_name = info.get("audio")
            if not audio_name:
                continue
            src = WWW / audio_name
            if not src.exists():
                print(f"跳过缺失音频：{src}")
                continue
            samples = load_audio(src)
            quant, energy = features(samples)
            voices_out[key] = {
                "duration": round(len(samples) / SR, 2),
                "frames": int(quant.shape[0]),
                "feat": b64(quant),
                "energy": b64(energy),
            }
            print(f"{lesson['id']} / {key}: {quant.shape[0]} 帧")
        lessons_out[lesson["id"]] = {"voicings": voices_out}

    payload = {
        "version": time_stamp(),
        "sr": SR,
        "win": WIN,
        "hop": HOP,
        "nceps": NFEAT,
        "lessons": lessons_out,
    }
    text = (
        "/* 自动生成文件：手机版离线跟读 / 复盘评分的原声声学特征。\n"
        "   生成脚本：tools/build_ref_features.py，请勿手动修改。 */\n"
        "window.TM_REF = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n"
    )
    OUT_JS.write_text(text, encoding="utf-8")
    print(f"\n已写入 {OUT_JS}（{OUT_JS.stat().st_size / 1024:.0f} KB）")


def time_stamp() -> str:
    from datetime import datetime

    return datetime.now().strftime("%Y%m%d%H%M")


if __name__ == "__main__":
    sys.exit(main())
