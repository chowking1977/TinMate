"""生成 8 节初高中同步演示课：微软神经网络语音，每课 6 套音色可切换。

运行：python tools/build_demo.py
产物：demo_data/audio/{lesson}_{voice}.mp3、demo_data/lessons.json

发音方案：
- edge-tts 神经语音（美音 Aria / Jenny / Guy / Andrew，英音 Sonia / Ryan），
  仅构建时联网，运行时完全离线。
- 每课每音色独立拼接，记录各自句级时间轴（times），播放时随音色切换。
- 某句合成失败（网络异常）自动回退 Windows SAPI，保证可构建。
- 统一 24kHz 单声道：逐句峰值归一 + 15ms 淡入淡出，最终编码 64kbps MP3。
"""
from __future__ import annotations

import array
import asyncio
import json
import subprocess
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from demo_content import LESSONS  # noqa: E402
from core.voices import VOICES, VOICE_MAP, DEFAULT_VOICE  # noqa: E402

DEMO = ROOT / "demo_data"
TMP = DEMO / "_tts"
SAMPLE_RATE = 24000
TARGET_PEAK = 0.82
FADE_MS = 15


def ffmpeg() -> str:
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def _silence_run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(
        args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=0x08000000 if sys.platform == "win32" else 0,
    )


def to_wav(src: Path, dst: Path) -> None:
    proc = _silence_run(
        [ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
         "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", str(dst)]
    )
    if proc.returncode != 0 or not dst.exists():
        raise RuntimeError(f"转码失败：{src}")


def encode_mp3(src: Path, dst: Path) -> bool:
    proc = _silence_run(
        [ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-i", str(src),
         "-ac", "1", "-ar", str(SAMPLE_RATE), "-codec:a", "libmp3lame", "-b:a", "64k", str(dst)]
    )
    return proc.returncode == 0 and dst.exists()


def post_process(path: Path) -> None:
    with wave.open(str(path), "rb") as wf:
        params = wf.getparams()
        samples = array.array("h")
        raw = wf.readframes(wf.getnframes())
    samples.frombytes(raw[: (len(raw) // 2) * 2])
    if not samples:
        return
    peak = max(max(samples), -min(samples)) or 1
    scale = min(3.0, TARGET_PEAK * 32768 / peak)
    n = len(samples)
    fade = min(int(params.framerate * FADE_MS / 1000), n // 4)
    for i in range(n):
        v = samples[i] * scale
        if i < fade:
            v *= i / fade
        elif i >= n - fade:
            v *= (n - 1 - i) / fade
        samples[i] = max(-32768, min(32767, int(round(v))))
    with wave.open(str(path), "wb") as wf:
        wf.setparams(params)
        wf.writeframes(samples.tobytes())


def rate_value(base: str, extra: int) -> str:
    raw = int(str(base).strip().rstrip("%"))
    val = raw + extra
    return "" if val == 0 else f"{val:+d}%"


def pitch_for(text: str) -> str:
    """问句、感叹句抬高语调；陈述句不传 pitch（0Hz 会被服务端判为无效）。"""
    tail = text.rstrip()[-1:]
    if tail == "?":
        return "+8Hz"
    if tail == "!":
        return "+12Hz"
    return ""


async def synth_edge(items: list[dict], sem_size: int = 4) -> list[dict]:
    import edge_tts

    sem = asyncio.Semaphore(sem_size)
    failures: list[dict] = []

    async def one(item: dict) -> None:
        async with sem:
            kwargs = {}
            if item.get("edge_rate"):
                kwargs["rate"] = item["edge_rate"]
            if item.get("pitch"):
                kwargs["pitch"] = item["pitch"]
            try:
                await edge_tts.Communicate(item["text"], item["voice"], **kwargs).save(str(item["mp3"]))
            except Exception as exc:  # noqa: BLE001
                failures.append({**item, "error": str(exc)})

    await asyncio.gather(*[one(i) for i in items])
    return failures


def valid_mp3(path: Path) -> bool:
    try:
        return path.stat().st_size > 2000
    except OSError:
        return False


def synth_all(items: list[dict]) -> list[dict]:
    """分批合成，遇限流自动降速重试；仍失败的交给 SAPI 兜底。"""
    import time as _time

    pending = [i for i in items if not valid_mp3(i["mp3"])]
    for item in pending:
        item["mp3"].unlink(missing_ok=True)
    batch = 12
    for attempt in range(1, 4):
        todo = [i for i in pending if not valid_mp3(i["mp3"])]
        if not todo:
            break
        print(f"合成第 {attempt} 轮，待处理 {len(todo)} 句", flush=True)
        for start in range(0, len(todo), batch):
            chunk = todo[start:start + batch]
            for item in chunk:
                item["mp3"].unlink(missing_ok=True)
            try:
                failed = asyncio.run(synth_edge(chunk, sem_size=3))
            except Exception as exc:  # noqa: BLE001
                print(f"  批次异常：{exc}", flush=True)
                failed = chunk
            print(f"  进度 {min(start + batch, len(todo))}/{len(todo)}", flush=True)
            _time.sleep(1.2)
        _time.sleep(4)

    bad = [i for i in pending if not valid_mp3(i["mp3"])]
    for item in bad:
        print(f"  最终失败：{item['name']}，改用系统语音", flush=True)
    return bad


def build_sapi_script(items: list[dict], tmp: Path) -> Path:
    lines = [
        "Add-Type -AssemblyName System.Speech",
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
        "$s.SelectVoice('Microsoft Zira Desktop')",
        "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, "
        "[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, "
        "[System.Speech.AudioFormat.AudioChannel]::Mono)",
    ]
    for item in items:
        target = Path(item["wav16"]).as_posix()
        safe = item["text"].replace("'", "''")
        lines += [
            f"$s.Rate = {item['sapi_rate']}",
            f"$s.SetOutputToWaveFile('{target}', $fmt)",
            f"$s.Speak('{safe}')",
            "$s.SetOutputToNull()",
        ]
    lines.append("$s.Dispose()")
    script = tmp / "tts.ps1"
    script.write_text("\r\n".join(lines), encoding="utf-8")
    return script


def concat(
    parts: list[Path],
    out: Path,
    gaps: list[float] | None = None,
    lead: float = 0.25,
) -> tuple[float, list[list[float]]]:
    times: list[list[float]] = []
    with wave.open(str(parts[0]), "rb") as first:
        params = first.getparams()
    rate = params.framerate
    silence_intro = array.array("h", [0] * int(rate * lead))
    cursor = lead
    with wave.open(str(out), "wb") as wf:
        wf.setparams(params)
        wf.writeframes(silence_intro.tobytes())
        for i, part in enumerate(parts):
            with wave.open(str(part), "rb") as src:
                n = src.getnframes()
                data = src.readframes(n)
                dur = n / rate
            wf.writeframes(data)
            times.append([round(cursor, 3), round(cursor + dur, 3)])
            cursor += dur
            if i != len(parts) - 1:
                gap = gaps[i] if gaps and i < len(gaps) else 0.55
                wf.writeframes(array.array("h", [0] * int(rate * gap)).tobytes())
                cursor += gap
        wf.writeframes(silence_intro.tobytes())
    return round(cursor + lead, 2), times


def main() -> None:
    DEMO.mkdir(parents=True, exist_ok=True)
    TMP.mkdir(parents=True, exist_ok=True)
    audio_dir = DEMO / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)

    items: list[dict] = []
    for lesson in LESSONS:
        speakers = lesson.get("speakers") or ["A"] * len(lesson["lines"])
        base_rate = lesson.get("edge_rate", "0%")
        for v in VOICES:
            partner = VOICE_MAP.get(v.get("pair", ""), v)
            for i, line in enumerate(lesson["lines"]):
                name = f"{lesson['id']}_{v['key']}_{i:02d}"
                text = line[0]
                spk = speakers[i] if i < len(speakers) else "A"
                # A 角用主音色，B 角用搭档音色；换人说话语速略快，更像对话
                play = v if spk == "A" else partner
                extra = 2 if spk == "B" else 0
                if text.rstrip().endswith(("?", "!")):
                    extra += 1
                items.append(
                    {
                        "name": name,
                        "text": text,
                        "voice": play["voice"],
                        "edge_rate": rate_value(base_rate, extra),
                        "pitch": pitch_for(text),
                        "sapi_rate": int(lesson.get("rate", 0)),
                        "mp3": TMP / f"{name}.mp3",
                        "wav": TMP / f"{name}.wav",
                        "wav16": TMP / f"{name}_sapi.wav",
                    }
                )

    try:
        failures = synth_all(items)
    except Exception as exc:  # noqa: BLE001
        print("edge-tts 不可用，全部回退 SAPI：", exc, flush=True)
        failures = items
    print(f"edge-tts 完成 {len(items) - len(failures)}/{len(items)} 句", flush=True)
    if failures:
        script = build_sapi_script(failures, TMP)
        subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
            check=True,
        )

    from concurrent.futures import ThreadPoolExecutor

    def convert(item: dict) -> None:
        if valid_mp3(item["mp3"]):
            to_wav(item["mp3"], item["wav"])
            post_process(item["wav"])
        elif item["wav16"].exists():
            to_wav(item["wav16"], item["wav"])
            post_process(item["wav"])
        else:
            raise RuntimeError(f"缺少可用音频：{item['name']}")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(convert, items))
    print(f"已转码 {len(items)} 句", flush=True)

    out_lessons = []
    mp3_ok = True
    for lesson in LESSONS:
        voicings: dict[str, dict] = {}
        default_audio = ""
        default_duration = 0.0
        default_times: list[list[float]] = []
        for v in VOICES:
            parts = [TMP / f"{lesson['id']}_{v['key']}_{i:02d}.wav" for i in range(len(lesson["lines"]))]
            speakers = lesson.get("speakers") or ["A"] * len(lesson["lines"])
            gaps = []
            for i in range(len(parts) - 1):
                cur = speakers[i] if i < len(speakers) else "A"
                nxt = speakers[i + 1] if i + 1 < len(speakers) else "A"
                gaps.append(0.68 if cur != nxt else 0.42)
            joined = TMP / f"{lesson['id']}_{v['key']}.wav"
            duration, times = concat(parts, joined, gaps=gaps)
            target = audio_dir / f"{lesson['id']}_{v['key']}.mp3"
            if encode_mp3(joined, target):
                audio_name = target.name
            else:
                mp3_ok = False
                fallback = audio_dir / f"{lesson['id']}_{v['key']}.wav"
                joined.replace(fallback)
                audio_name = fallback.name
            voicings[v["key"]] = {"audio": audio_name, "duration": duration, "times": times}
            if v["key"] == DEFAULT_VOICE:
                default_audio, default_duration, default_times = audio_name, duration, times

        cues = []
        for i, line in enumerate(lesson["lines"]):
            en, zh, note, keywords = line
            start, end = default_times[i] if i < len(default_times) else (0, 0)
            cues.append(
                {
                    "start": start,
                    "end": end,
                    "en": en,
                    "zh": zh,
                    "note": note,
                    "keywords": [
                        {"word": w, "phonetic": p, "pos": pos, "meaning": m} for w, p, pos, m in keywords
                    ],
                }
            )
        out_lessons.append(
            {
                "id": lesson["id"],
                "title": lesson["title"],
                "series": lesson["series"],
                "level": lesson["level"],
                "cover": lesson["cover"],
                "intro": lesson["intro"],
                "audio": default_audio,
                "duration": default_duration,
                "cues": cues,
                "voicings": voicings,
            }
        )

    (DEMO / "lessons.json").write_text(
        json.dumps({"voices": VOICES, "default_voice": DEFAULT_VOICE, "lessons": out_lessons},
                   ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    total = sum(len(l["cues"]) for l in out_lessons)
    print(f"生成完成：{len(out_lessons)} 节课 × {len(VOICES)} 音色，{total} 句字幕，{'MP3' if mp3_ok else 'WAV'} 输出")


if __name__ == "__main__":
    sys.exit(main())
