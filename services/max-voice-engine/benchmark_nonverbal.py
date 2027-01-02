from __future__ import annotations

import argparse
import json
import os
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf
from chatterbox.tts_turbo import ChatterboxTurboTTS
from kokoro_onnx import Kokoro

PROMPT_TEXT = (
    "Hey, I'm MAX. It's good to hear from you. I can help you think through "
    "problems, explore new ideas, and build useful things. Tell me what you're "
    "working on, and we'll figure it out together."
)

EVENT_PROMPTS = {
    "laugh-standalone": "[laugh]",
    "chuckle-standalone": "[chuckle]",
    "laugh-context": "Oh wow. [laugh] I didn't expect that.",
    "chuckle-context": "That's actually funny. [chuckle] Let's keep going.",
    "sigh-standalone": "[sigh]",
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Audition non-verbal Chatterbox Nano events with the synthetic MAX voice prompt.")
    parser.add_argument("--output-dir", type=Path, default=Path("nonverbal-audition"))
    parser.add_argument("--kokoro-model", default=os.getenv("MAX_VOICE_MODEL_PATH", "/tmp/max-voice-models/kokoro-v1.0.int8.onnx"))
    parser.add_argument("--kokoro-voices", default=os.getenv("MAX_VOICE_VOICES_PATH", "/tmp/max-voice-models/voices-v1.0.bin"))
    parser.add_argument("--voice", default="am_eric")
    args = parser.parse_args()

    args.output_dir.mkdir(parents=True, exist_ok=True)
    kokoro = Kokoro(args.kokoro_model, args.kokoro_voices)
    prompt_samples, prompt_rate = kokoro.create(
        PROMPT_TEXT,
        voice=args.voice,
        speed=0.95,
        lang="en-us",
    )
    prompt_samples = np.asarray(prompt_samples, dtype=np.float32).reshape(-1)
    prompt_duration = prompt_samples.size / prompt_rate
    if prompt_duration <= 5.0:
        raise RuntimeError(f"The synthetic voice prompt must exceed 5 seconds; got {prompt_duration:.2f}s")

    with tempfile.TemporaryDirectory(prefix="max-voice-prompt-") as temp_dir:
        prompt_path = Path(temp_dir) / "max-eric-prompt.wav"
        sf.write(prompt_path, prompt_samples, prompt_rate, format="WAV", subtype="PCM_16")

        model = ChatterboxTurboTTS.from_pretrained(device="cpu", nano=True)
        model.prepare_conditionals(str(prompt_path))

        manifest = {
            "model": "ResembleAI/chatterbox-nano",
            "model_parameters": "110M",
            "device": "cpu",
            "speaker_prompt": f"Kokoro {args.voice} synthetic voice; no user reference recording used",
            "speaker_prompt_duration_seconds": round(float(prompt_duration), 3),
            "sample_rate_hz": int(model.sr),
            "samples": [],
        }

        for name, text in EVENT_PROMPTS.items():
            started = time.perf_counter()
            waveform = model.generate(text)
            elapsed = time.perf_counter() - started
            samples = waveform.squeeze(0).detach().cpu().numpy().astype(np.float32)
            filename = f"{name}.wav"
            destination = args.output_dir / filename
            sf.write(destination, samples, model.sr, format="WAV", subtype="PCM_16")
            manifest["samples"].append({
                "name": name,
                "text": text,
                "file": filename,
                "duration_seconds": round(float(samples.size / model.sr), 3),
                "generation_seconds": round(float(elapsed), 3),
            })

    (args.output_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({
        "voice": args.voice,
        "sample_count": len(manifest["samples"]),
        "prompt_duration_seconds": manifest["speaker_prompt_duration_seconds"],
        "output_dir": str(args.output_dir),
    }, indent=2))


if __name__ == "__main__":
    main()
