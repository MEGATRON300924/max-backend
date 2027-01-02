from __future__ import annotations

import hmac
import io
import os
import re
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

import numpy as np
import soundfile as sf
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from typing_extensions import Annotated

MODEL_PATH = os.getenv("MAX_VOICE_MODEL_PATH", "/models/kokoro-v1.0.int8.onnx")
VOICES_PATH = os.getenv("MAX_VOICE_VOICES_PATH", "/models/voices-v1.0.bin")
API_KEY = os.getenv("MAX_VOICE_API_KEY", "")
DEFAULT_VOICE = os.getenv("MAX_VOICE_ID", "am_eric")
MAX_TEXT_CHARS = int(os.getenv("MAX_VOICE_MAX_TEXT_CHARS", "10000"))
MAX_CHUNK_CHARS = 3500
CHUNK_PAUSE_SECONDS = 0.18
MAX_SPEED = 1.2
MIN_SPEED = 0.8

_engine: Any | None = None
_available_voices: set[str] = set()
_nonverbal_assets: dict[str, tuple[np.ndarray, int]] = {}
_synthesis_lock = threading.Lock()


class SpeechSegment(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["text", "event"]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TEXT_CHARS)] | None = None
    event: Literal["laugh"] | None = None


class SpeechRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    input: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_TEXT_CHARS)]
    voice: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)] | None = None
    speed: float = Field(default=1.0, ge=MIN_SPEED, le=MAX_SPEED)
    language: Literal["en-us", "en-gb"] = "en-us"
    segments: list[SpeechSegment] | None = Field(default=None, max_length=64)


def _split_long_sentence(sentence: str, max_chars: int) -> list[str]:
    words = sentence.split()
    chunks: list[str] = []
    current: list[str] = []
    current_length = 0

    for word in words:
        if len(word) > max_chars:
            if current:
                chunks.append(" ".join(current))
                current = []
                current_length = 0
            chunks.extend(word[index:index + max_chars] for index in range(0, len(word), max_chars))
            continue

        next_length = current_length + (1 if current else 0) + len(word)
        if current and next_length > max_chars:
            chunks.append(" ".join(current))
            current = [word]
            current_length = len(word)
        else:
            current.append(word)
            current_length = next_length

    if current:
        chunks.append(" ".join(current))
    return chunks


def split_text(text: str, max_chars: int = MAX_CHUNK_CHARS) -> list[str]:
    normalized = text.strip()
    if not normalized:
        return []
    if max_chars < 1:
        raise ValueError("max_chars must be positive")

    sentences = re.split(r"(?<=[.!?])\s+", normalized)
    chunks: list[str] = []
    current = ""

    for sentence in sentences:
        if not sentence:
            continue
        if len(sentence) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            chunks.extend(_split_long_sentence(sentence, max_chars))
            continue

        candidate = f"{current} {sentence}".strip()
        if current and len(candidate) > max_chars:
            chunks.append(current)
            current = sentence
        else:
            current = candidate

    if current:
        chunks.append(current)
    return chunks


def _load_nonverbal_assets() -> None:
    global _nonverbal_assets
    asset_path = Path(__file__).resolve().parent.parent / "assets" / "nonverbal" / "laugh.ogg"
    if not asset_path.is_file():
        _nonverbal_assets = {}
        return
    samples, sample_rate = sf.read(asset_path, dtype="float32")
    if samples.ndim > 1:
        samples = samples.mean(axis=1)
    _nonverbal_assets = {"laugh": (np.asarray(samples, dtype=np.float32).reshape(-1), int(sample_rate))}


def _resample_audio(samples: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate:
        return samples
    if samples.size < 2:
        return np.repeat(samples, max(1, int(round(target_rate / source_rate)))).astype(np.float32)
    target_length = max(1, int(round(samples.size * target_rate / source_rate)))
    source_positions = np.arange(samples.size, dtype=np.float32)
    target_positions = np.linspace(0, samples.size - 1, target_length, dtype=np.float32)
    return np.interp(target_positions, source_positions, samples).astype(np.float32)


def _load_engine() -> None:
    global _engine, _available_voices
    if len(API_KEY) < 32:
        raise RuntimeError("MAX_VOICE_API_KEY must be a 32+ character secret before starting the voice engine")
    if not os.path.isfile(MODEL_PATH) or not os.path.isfile(VOICES_PATH):
        raise RuntimeError("Kokoro model assets are missing; check MAX_VOICE_MODEL_PATH and MAX_VOICE_VOICES_PATH")

    from kokoro_onnx import Kokoro

    instance = Kokoro(MODEL_PATH, VOICES_PATH)
    voices = set(instance.get_voices())
    if not voices:
        raise RuntimeError("Kokoro loaded without any available voice profiles")
    if DEFAULT_VOICE not in voices:
        raise RuntimeError("MAX_VOICE_ID is not present in the installed voice pack")
    _engine = instance
    _available_voices = voices
    _load_nonverbal_assets()


@asynccontextmanager
async def lifespan(_: FastAPI):
    if _engine is None:
        _load_engine()
    yield


app = FastAPI(
    title="MAX Voice Engine",
    version="0.1.0",
    description="Private, authenticated Kokoro ONNX speech synthesis service for the MAX AI Ecosystem.",
    lifespan=lifespan,
)


def require_service_token(x_max_voice_token: str | None = Header(default=None)) -> None:
    if len(API_KEY) < 32:
        raise HTTPException(status_code=503, detail="Voice engine authentication is not configured")
    if not x_max_voice_token or not hmac.compare_digest(x_max_voice_token, API_KEY):
        raise HTTPException(status_code=401, detail="Invalid voice engine token")


@app.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "engine": "max-kokoro-onnx", "loaded": _engine is not None}


@app.get("/ready")
def readiness() -> dict[str, Any]:
    if _engine is None:
        raise HTTPException(status_code=503, detail="Voice model is not ready")
    return {"status": "ready", "engine": "max-kokoro-onnx", "voiceCount": len(_available_voices), "nonverbalEvents": sorted(_nonverbal_assets)}


@app.get("/v1/audio/voices", dependencies=[Depends(require_service_token)])
def list_voices() -> dict[str, Any]:
    if _engine is None:
        raise HTTPException(status_code=503, detail="Voice model is not ready")
    return {"voices": sorted(_available_voices), "defaultVoice": DEFAULT_VOICE}


@app.post("/v1/audio/speech", dependencies=[Depends(require_service_token)])
def synthesize(request: SpeechRequest) -> Response:
    if _engine is None:
        raise HTTPException(status_code=503, detail="Voice model is not ready")

    voice = request.voice or DEFAULT_VOICE
    if voice not in _available_voices:
        raise HTTPException(status_code=422, detail="Requested voice is not available")

    segments = request.segments or [SpeechSegment(type="text", text=request.input)]
    text_length = sum(len(segment.text or "") for segment in segments if segment.type == "text")
    if text_length > MAX_TEXT_CHARS:
        raise HTTPException(status_code=422, detail="Speech segments exceed the text limit")

    try:
        audio_parts: list[np.ndarray] = []
        sample_rate: int | None = None
        text_chunks = 0
        event_count = 0

        # The ONNX session is shared by requests. Serialize inference until concurrency
        # benchmarks prove a higher parallelism level is safe for the selected CPU plan.
        with _synthesis_lock:
            for segment in segments:
                if segment.type == "text":
                    for chunk in split_text(segment.text or ""):
                        samples, chunk_sample_rate = _engine.create(
                            chunk,
                            voice=voice,
                            speed=request.speed,
                            lang=request.language,
                        )
                        if sample_rate is not None and chunk_sample_rate != sample_rate:
                            raise RuntimeError("The speech engine changed sample rate between chunks")
                        sample_rate = chunk_sample_rate
                        if audio_parts:
                            audio_parts.append(
                                np.zeros(int(sample_rate * CHUNK_PAUSE_SECONDS), dtype=np.float32)
                            )
                        audio_parts.append(np.asarray(samples, dtype=np.float32).reshape(-1))
                        text_chunks += 1
                elif segment.type == "event":
                    if not segment.event or segment.event not in _nonverbal_assets:
                        raise HTTPException(status_code=422, detail="Requested non-verbal event is unavailable")
                    event_samples, event_rate = _nonverbal_assets[segment.event]
                    target_rate = sample_rate or 24000
                    event_samples = _resample_audio(event_samples, event_rate, target_rate)
                    if sample_rate is None:
                        sample_rate = target_rate
                    if audio_parts:
                        audio_parts.append(
                            np.zeros(int(sample_rate * 0.10), dtype=np.float32)
                        )
                    audio_parts.append(event_samples)
                    event_count += 1

        if not audio_parts or sample_rate is None:
            raise RuntimeError("The speech engine returned no audio segments")
        combined_samples = np.concatenate(audio_parts)
        output = io.BytesIO()
        sf.write(output, combined_samples, sample_rate, format="WAV", subtype="PCM_16")
        audio = output.getvalue()
        if not audio:
            raise RuntimeError("The speech engine returned an empty audio buffer")
    except HTTPException:
        raise
    except Exception as error:
        # Do not include user text, audio, model internals, or secrets in the response.
        raise HTTPException(status_code=502, detail="Speech synthesis failed") from error

    return Response(
        content=audio,
        media_type="audio/wav",
        headers={
            "Cache-Control": "no-store",
            "X-Sample-Rate": str(sample_rate),
            "X-MAX-Voice-Chunks": str(text_chunks),
            "X-MAX-Voice-Events": str(event_count),
            "X-MAX-Voice-Engine": "kokoro-onnx-int8",
        },
    )
