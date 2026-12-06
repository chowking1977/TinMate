"""音频处理：格式解码、时长、波形峰值。依赖 ffmpeg（随包内置）。"""
from __future__ import annotations

import array
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

_CREATE_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0
_FFMPEG: str | None = None


class AudioError(RuntimeError):
    pass


def ffmpeg_exe() -> str:
    global _FFMPEG
    if _FFMPEG and Path(_FFMPEG).exists():
        return _FFMPEG
    candidates: list[Path] = []
    if os.environ.get("FFMPEG_PATH"):
        candidates.append(Path(os.environ["FFMPEG_PATH"]))
    try:
        import imageio_ffmpeg

        candidates.append(Path(imageio_ffmpeg.get_ffmpeg_exe()))
    except Exception:  # noqa: BLE001
        pass
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
    candidates += [base / "ffmpeg.exe", base / "tools" / "ffmpeg.exe"]
    for item in candidates:
        if item and item.exists():
            _FFMPEG = str(item)
            return _FFMPEG
    raise AudioError("未找到 ffmpeg，无法解码该音频格式")


def _run(args: list[str]) -> None:
    proc = subprocess.run(
        args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=_CREATE_NO_WINDOW
    )
    if proc.returncode != 0:
        tail = proc.stderr.decode("utf-8", "ignore").strip().splitlines()[-3:]
        raise AudioError("音频解码失败：" + " / ".join(tail))


def to_wav(src: str | Path, dst: str | Path, sr: int = 16000) -> str:
    """任意格式 → 单声道 16bit PCM WAV。"""
    _run(
        [
            ffmpeg_exe(), "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(src), "-ac", "1", "-ar", str(sr), "-acodec", "pcm_s16le", "-f", "wav", str(dst),
        ]
    )
    return str(dst)


def wav_info(path: str | Path) -> tuple[float, int]:
    with wave.open(str(path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate() or 1
        return frames / float(rate), rate


def peaks_from_wav(path: str | Path, buckets: int = 720) -> list[float]:
    with wave.open(str(path), "rb") as wf:
        n = wf.getnframes()
        raw = wf.readframes(n)
    samples = array.array("h")
    samples.frombytes(raw[: (len(raw) // 2) * 2])
    if not samples:
        return [0.0] * buckets
    step = max(1, len(samples) // buckets)
    out: list[float] = []
    for i in range(0, len(samples), step):
        chunk = samples[i : i + step]
        peak = max(max(chunk), -min(chunk)) if chunk else 0
        out.append(round(min(1.0, peak / 32768.0), 3))
    if len(out) > buckets:
        out = out[:buckets]
    elif len(out) < buckets:
        out += [0.0] * (buckets - len(out))
    return out


def analyze_audio(src: str | Path, buckets: int = 720) -> tuple[float, list[float]]:
    """返回 (时长秒, 波形峰值列表)。WAV 直接读取，其余格式先用 ffmpeg 转码。"""
    src_path = Path(src)
    if src_path.suffix.lower() == ".wav":
        try:
            duration, _ = wav_info(src_path)
            peaks = peaks_from_wav(src_path, buckets)
            if duration > 0 and sum(peaks) > 0:
                return round(duration, 2), peaks
        except Exception:  # noqa: BLE001
            pass
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "decode.wav"
        to_wav(src_path, wav)
        duration, _ = wav_info(wav)
        peaks = peaks_from_wav(wav, buckets)
    return round(duration, 2), peaks



