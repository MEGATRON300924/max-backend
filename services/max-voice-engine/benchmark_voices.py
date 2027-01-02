from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
from typing import Iterable

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

REFERENCE_PHRASE = "What will you use MAX AI for?"
CONVERSATIONAL_PHRASE = "I'm here to help. Tell me what you're working on, and we'll figure it out together."
PHRASES = {
    "reference-line": REFERENCE_PHRASE,
    "conversation": CONVERSATIONAL_PHRASE,
}


def select_american_male_voices(available: Iterable[str], requested: str | None = None) -> list[str]:
    candidates = sorted(voice for voice in set(available) if voice.startswith("am_"))
    if requested:
        selected = [item.strip() for item in requested.split(",") if item.strip()]
        missing = [voice for voice in selected if voice not in candidates]
        if missing:
            raise ValueError(f"Unavailable American male voice profile(s): {', '.join(missing)}")
        return selected
    if not candidates:
        raise RuntimeError("The loaded Kokoro voice pack contains no American male (am_*) profiles")
    return candidates


def audio_metrics(samples: np.ndarray, sample_rate: int) -> dict[str, float | int]:
    audio = np.asarray(samples, dtype=np.float64).reshape(-1)
    if audio.size == 0:
        raise ValueError("The speech engine returned an empty sample")
    return {
        "sample_rate_hz": int(sample_rate),
        "duration_seconds": round(float(audio.size / sample_rate), 3),
        "peak_amplitude": round(float(np.max(np.abs(audio))), 5),
        "rms_amplitude": round(float(np.sqrt(np.mean(np.square(audio)))), 5),
    }


def synthesize_audition(
    engine: object,
    voices: Iterable[str],
    output_dir: Path,
    phrases: dict[str, str] | None = None,
) -> dict[str, object]:
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, object] = {
        "engine": "kokoro-onnx-int8",
        "language": "en-us",
        "speed": 1.0,
        "phrases": phrases or PHRASES,
        "samples": [],
    }
    for voice in voices:
        for phrase_name, text in (phrases or PHRASES).items():
            samples, sample_rate = engine.create(text, voice=voice, speed=1.0, lang="en-us")
            filename = f"{voice}-{phrase_name}.wav"
            destination = output_dir / filename
            sf.write(destination, samples, sample_rate, format="WAV", subtype="PCM_16")
            manifest["samples"].append({
                "voice": voice,
                "phrase": phrase_name,
                "text": text,
                "file": filename,
                **audio_metrics(samples, sample_rate),
            })
    (output_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate comparable MAX Voice male-profile audition clips.")
    parser.add_argument("--output-dir", type=Path, default=Path("voice-audition"))
    parser.add_argument("--voices", help="Optional comma-separated Kokoro am_* voice IDs; defaults to every available am_* profile.")
    parser.add_argument("--model", default=os.getenv("MAX_VOICE_MODEL_PATH", "/models/kokoro-v1.0.int8.onnx"))
    parser.add_argument("--voices-file", default=os.getenv("MAX_VOICE_VOICES_PATH", "/models/voices-v1.0.bin"))
    args = parser.parse_args()

    engine = Kokoro(args.model, args.voices_file)
    voice_ids = select_american_male_voices(engine.get_voices(), args.voices)
    manifest = synthesize_audition(engine, voice_ids, args.output_dir)
    print(json.dumps({
        "voices": voice_ids,
        "sample_count": len(manifest["samples"]),
        "output_dir": str(args.output_dir),
    }, indent=2))


if __name__ == "__main__":
    main()
