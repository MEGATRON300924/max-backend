from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from benchmark_voices import audio_metrics, select_american_male_voices, synthesize_audition


class FakeEngine:
    def create(self, text, voice, speed, lang):
        assert voice.startswith("am_")
        assert speed == 1.0
        assert lang == "en-us"
        return np.zeros(2400, dtype=np.float32), 24000


def test_selects_all_available_american_male_profiles():
    assert select_american_male_voices(["af_sarah", "am_michael", "am_adam"]) == ["am_adam", "am_michael"]


def test_requested_voice_must_be_available_american_male():
    with pytest.raises(ValueError, match="Unavailable"):
        select_american_male_voices(["am_adam"], "am_missing")


def test_audio_metrics_reject_empty_samples():
    with pytest.raises(ValueError, match="empty"):
        audio_metrics(np.array([], dtype=np.float32), 24000)


def test_synthesizes_wav_auditions_and_manifest(tmp_path: Path):
    manifest = synthesize_audition(
        FakeEngine(),
        ["am_adam"],
        tmp_path,
        {"reference-line": "What will you use MAX AI for?"},
    )
    audio, sample_rate = sf.read(tmp_path / "am_adam-reference-line.wav")
    assert sample_rate == 24000
    assert audio.size == 2400
    assert manifest["samples"][0]["voice"] == "am_adam"
    assert (tmp_path / "manifest.json").is_file()
