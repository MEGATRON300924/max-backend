import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import main


class FakeEngine:
    def __init__(self):
        self.calls = []

    def get_voices(self):
        return ["af_sarah", "am_adam", "am_eric", "am_michael"]

    def create(self, text, voice, speed, lang):
        self.calls.append({"text": text, "voice": voice, "speed": speed, "lang": lang})
        assert voice in {"am_adam", "am_eric", "am_michael"}
        assert speed == 1.0
        assert lang == "en-us"
        return np.zeros(2400, dtype=np.float32), 24000


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(main, "API_KEY", "test-service-token-with-at-least-32-characters")
    monkeypatch.setattr(main, "DEFAULT_VOICE", "am_eric")
    monkeypatch.setattr(main, "_engine", FakeEngine())
    monkeypatch.setattr(main, "_available_voices", {"af_sarah", "am_adam", "am_eric", "am_michael"})
    monkeypatch.setattr(main, "_nonverbal_assets", {"laugh": (np.zeros(2400, dtype=np.float32), 24000)})
    with TestClient(main.app) as test_client:
        yield test_client


def test_health_is_public_and_reports_loaded_engine(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["loaded"] is True


def test_readiness_reports_loaded_nonverbal_events(client):
    response = client.get("/ready")
    assert response.status_code == 200
    assert "laugh" in response.json()["nonverbalEvents"]


def test_voice_inventory_requires_service_token(client):
    assert client.get("/v1/audio/voices").status_code == 401
    response = client.get("/v1/audio/voices", headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"})
    assert response.status_code == 200
    assert "am_eric" in response.json()["voices"]
    assert response.json()["defaultVoice"] == "am_eric"


def test_speech_returns_wav_and_requires_service_token(client):
    payload = {"input": "Hello from MAX", "voice": "am_adam", "speed": 1.0}
    assert client.post("/v1/audio/speech", json=payload).status_code == 401

    response = client.post(
        "/v1/audio/speech",
        json=payload,
        headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content[:4] == b"RIFF"
    assert response.content[8:12] == b"WAVE"
    assert response.headers["x-sample-rate"] == "24000"


def test_unknown_voice_is_rejected(client):
    response = client.post(
        "/v1/audio/speech",
        json={"input": "Hello from MAX", "voice": "not-a-real-voice"},
        headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"},
    )
    assert response.status_code == 422


def test_invalid_speed_is_rejected(client):
    response = client.post(
        "/v1/audio/speech",
        json={"input": "Hello from MAX", "speed": 2.0},
        headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"},
    )
    assert response.status_code == 422


def test_split_text_keeps_chunks_within_limit_and_preserves_words():
    text = ("MAX can help you build things. " * 180).strip()
    chunks = main.split_text(text, max_chars=3500)
    assert len(chunks) > 1
    assert all(0 < len(chunk) <= 3500 for chunk in chunks)
    assert " ".join(chunks).replace("  ", " ") == text


def test_long_speech_is_chunked_and_returned_as_one_wav(client):
    text = ("MAX can help you build things. " * 180).strip()
    response = client.post(
        "/v1/audio/speech",
        json={"input": text, "voice": "am_eric", "speed": 1.0},
        headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"},
    )
    assert response.status_code == 200
    assert int(response.headers["x-max-voice-chunks"]) > 1
    assert response.headers["content-type"] == "audio/wav"
    assert response.content[:4] == b"RIFF"
    assert len(main._engine.calls) > 1
    assert all(len(call["text"]) <= main.MAX_CHUNK_CHARS for call in main._engine.calls)



def test_laughter_event_is_inserted_into_the_wav(client):
    response = client.post(
        "/v1/audio/speech",
        json={
            "input": "Haha, that is funny!",
            "voice": "am_eric",
            "segments": [
                {"type": "event", "event": "laugh"},
                {"type": "text", "text": "That is funny!"},
            ],
        },
        headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"},
    )
    assert response.status_code == 200
    assert response.headers["x-max-voice-events"] == "1"
    assert response.headers["x-max-voice-chunks"] == "1"
    assert response.content[:4] == b"RIFF"


def test_unavailable_nonverbal_event_is_rejected(client, monkeypatch):
    monkeypatch.setattr(main, "_nonverbal_assets", {})
    response = client.post(
        "/v1/audio/speech",
        json={
            "input": "Haha",
            "segments": [{"type": "event", "event": "laugh"}],
        },
        headers={"X-MAX-Voice-Token": "test-service-token-with-at-least-32-characters"},
    )
    assert response.status_code == 422
