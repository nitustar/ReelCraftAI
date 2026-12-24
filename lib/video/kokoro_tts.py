"""Offline Kokoro-82M local TTS worker with persistent character profiles and GPU/CPU support."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

# Force offline HuggingFace / Transformers operation before importing kokoro.
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MODEL_DIR = ROOT / "models" / "tts" / "kokoro-82m"
DEFAULT_PROFILES_PATH = ROOT / "tts-profiles.json"
DEFAULT_SAMPLE_RATE = 24000


def _ensure_windows_espeak_in_path() -> None:
    """Ensure standard Windows eSpeak NG install directory is on PATH if present."""
    if sys.platform != "win32":
        return
    espeak_dir = Path("C:/Program Files/eSpeak NG")
    if espeak_dir.is_dir():
        cur_path = os.environ.get("PATH", "")
        if str(espeak_dir) not in cur_path.split(os.pathsep):
            os.environ["PATH"] = f"{espeak_dir}{os.pathsep}{cur_path}"


def resolve_model_dir(model_dir: str | Path | None = None) -> Path:
    """Resolve the local Kokoro-82M model directory."""
    raw = model_dir or os.environ.get("REELCRAFT_KOKORO_DIR")
    return Path(raw).expanduser().resolve() if raw else DEFAULT_MODEL_DIR


def load_profiles(profiles_path: str | Path | None = None) -> dict[str, Any]:
    """Load persistent character voice profiles from JSON."""
    raw = profiles_path or os.environ.get("REELCRAFT_TTS_PROFILES")
    path = Path(raw).expanduser().resolve() if raw else DEFAULT_PROFILES_PATH
    if not path.is_file():
        return {"provider": "kokoro", "sampleRate": DEFAULT_SAMPLE_RATE, "profiles": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def list_local_voices(model_dir: Path) -> list[str]:
    """List verified local voice IDs present under model_dir/voices/*.pt."""
    voices_dir = model_dir / "voices"
    if not voices_dir.is_dir():
        return []
    return sorted(p.stem for p in voices_dir.glob("*.pt") if p.is_file())


def normalize_language(language: str) -> str:
    """Map language input ('en', 'hi', 'en-us', 'en-gb') to 'en' or 'hi'."""
    lang = str(language or "en").strip().lower()
    if lang.startswith("hi"):
        return "hi"
    return "en"


def default_lang_code_for_voice(voice_id: str, language: str) -> str:
    """Determine Kokoro KPipeline lang_code ('a', 'b', 'h') from voice prefix and language."""
    norm_lang = normalize_language(language)
    if norm_lang == "hi":
        return "h"
    v = str(voice_id or "").lower()
    if v.startswith("b"):
        return "b"
    if v.startswith("h"):
        return "h"
    return "a"


def resolve_voice_spec(
    profiles_cfg: dict[str, Any],
    model_dir: Path,
    *,
    language: str = "en",
    profile: str | None = None,
    voice: str | None = None,
    speed: float | None = None,
) -> dict[str, Any]:
    """Resolve concrete Kokoro voice ID, lang_code, speed, and local .pt path."""
    norm_lang = normalize_language(language)
    profiles = profiles_cfg.get("profiles") or {}
    profile_name = profile or "narrator"
    profile_entry = profiles.get(profile_name) or profiles.get("narrator") or {}
    lang_entry = profile_entry.get(norm_lang) or {}

    resolved_voice = (voice or lang_entry.get("voice") or ("hm_omega" if norm_lang == "hi" else "am_michael")).strip()
    resolved_speed = float(speed if speed is not None else lang_entry.get("speed", 1.0))
    resolved_speed = max(0.5, min(2.0, resolved_speed))
    lang_code = lang_entry.get("langCode") if not voice else default_lang_code_for_voice(resolved_voice, norm_lang)
    if not lang_code:
        lang_code = default_lang_code_for_voice(resolved_voice, norm_lang)

    voice_pt = model_dir / "voices" / f"{resolved_voice}.pt"
    if not voice_pt.is_file():
        available = list_local_voices(model_dir)
        raise FileNotFoundError(
            f"Kokoro voice pack '{resolved_voice}' not found at {voice_pt}. "
            f"Available local voices: {available}"
        )

    return {
        "profile": profile_name if profile in profiles or not profile else profile,
        "language": norm_lang,
        "lang_code": lang_code,
        "voice": resolved_voice,
        "voice_path": voice_pt,
        "speed": resolved_speed,
    }


class OfflineKokoroEngine:
    """Reusable single-model Kokoro TTS engine supporting CUDA with CPU fallback."""

    def __init__(self, model_dir: Path, requested_device: str = "auto") -> None:
        _ensure_windows_espeak_in_path()
        import psutil
        import torch
        from kokoro import KModel, KPipeline

        self._psutil = psutil
        self._torch = torch
        self._KPipeline = KPipeline
        self.model_dir = model_dir
        self.process = psutil.Process(os.getpid())
        self.peak_ram_bytes = self.process.memory_info().rss

        config_path = model_dir / "config.json"
        weights_path = model_dir / "kokoro-v1_0.pth"
        if not config_path.is_file() or not weights_path.is_file():
            raise FileNotFoundError(
                f"Kokoro-82M files missing in {model_dir}. Expected config.json and kokoro-v1_0.pth."
            )

        self.device = self._select_device(requested_device)
        try:
            self.model = KModel(
                repo_id="hexgrad/Kokoro-82M",
                config=str(config_path),
                model=str(weights_path),
            ).to(self.device).eval()
        except RuntimeError:
            if self.device == "cuda" and requested_device == "auto":
                self.device = "cpu"
                self.model = KModel(
                    repo_id="hexgrad/Kokoro-82M",
                    config=str(config_path),
                    model=str(weights_path),
                ).to("cpu").eval()
            else:
                raise

        self.pipelines: dict[str, Any] = {}
        self._update_peak_ram()

    def _select_device(self, requested: str) -> str:
        req = str(requested or "auto").strip().lower()
        if req == "cpu":
            return "cpu"
        if req == "cuda":
            if not self._torch.cuda.is_available():
                raise RuntimeError("CUDA requested but torch.cuda.is_available() is False.")
            return "cuda"
        return "cuda" if self._torch.cuda.is_available() else "cpu"

    def _update_peak_ram(self) -> float:
        rss = self.process.memory_info().rss
        if rss > self.peak_ram_bytes:
            self.peak_ram_bytes = rss
        return round(self.peak_ram_bytes / (1024 * 1024), 2)

    def _get_pipeline(self, lang_code: str) -> Any:
        if lang_code not in self.pipelines:
            self.pipelines[lang_code] = self._KPipeline(
                lang_code=lang_code,
                repo_id="hexgrad/Kokoro-82M",
                model=self.model,
            )
            self._update_peak_ram()
        return self.pipelines[lang_code]

    def synthesize(
        self,
        *,
        text: str,
        out_wav: Path,
        voice_path: Path,
        voice_id: str,
        lang_code: str,
        speed: float = 1.0,
        overwrite: bool = False,
    ) -> dict[str, Any]:
        """Generate a 24kHz PCM16 WAV file and collect timing and memory metrics."""
        import numpy as np
        import soundfile as sf

        if out_wav.exists() and not overwrite:
            raise FileExistsError(f"Refusing to overwrite existing WAV file: {out_wav}")

        out_wav.parent.mkdir(parents=True, exist_ok=True)
        pipeline = self._get_pipeline(lang_code)

        if self.device == "cuda":
            self._torch.cuda.reset_peak_memory_stats()

        t0 = time.perf_counter()
        chunks: list[np.ndarray] = []
        for _, _, audio in pipeline(text, voice=str(voice_path), speed=speed, split_pattern=r"\n+"):
            if audio is not None:
                arr = audio.detach().cpu().numpy() if hasattr(audio, "detach") else np.asarray(audio)
                if arr.size > 0:
                    chunks.append(arr.astype(np.float32, copy=False))
            self._update_peak_ram()

        if not chunks:
            raise RuntimeError(f"Kokoro produced no audio chunks for text: {text[:80]!r}")

        waveform = np.concatenate(chunks) if len(chunks) > 1 else chunks[0]
        sf.write(str(out_wav), waveform, DEFAULT_SAMPLE_RATE, subtype="PCM_16")
        elapsed = round(time.perf_counter() - t0, 3)

        peak_ram_mb = self._update_peak_ram()
        peak_vram_mb = (
            round(self._torch.cuda.max_memory_allocated() / (1024 * 1024), 2)
            if self.device == "cuda"
            else 0.0
        )
        duration_sec = round(float(len(waveform)) / DEFAULT_SAMPLE_RATE, 3)

        return {
            "model": "hexgrad/Kokoro-82M",
            "device": self.device,
            "voice": voice_id,
            "langCode": lang_code,
            "speed": speed,
            "sampleRate": DEFAULT_SAMPLE_RATE,
            "durationSec": duration_sec,
            "generationTimeSec": elapsed,
            "peakRamMB": peak_ram_mb,
            "peakVramMB": peak_vram_mb,
            "outWav": str(out_wav),
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Offline Kokoro-82M TTS runner for ReelCraftAI.")
    parser.add_argument("--model-dir", help="Local Kokoro-82M directory.")
    parser.add_argument("--profiles", help="Path to tts-profiles.json.")
    parser.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    parser.add_argument("--list-voices", action="store_true", help="List available local voices and profiles.")
    parser.add_argument("--text", help="Input text to synthesize.")
    parser.add_argument("--language", default="en", help="Language code ('en' or 'hi').")
    parser.add_argument("--profile", default="narrator", help="Character profile name.")
    parser.add_argument("--voice", help="Explicit Kokoro voice ID override.")
    parser.add_argument("--speed", type=float, help="Speaking speed override (0.5 - 2.0).")
    parser.add_argument("--out", help="Output WAV file path.")
    parser.add_argument("--overwrite", action="store_true", help="Overwrite existing output WAV.")
    parser.add_argument("--batch-json", help="Path to JSON file containing synthesis items.")
    args = parser.parse_args(argv)

    model_dir = resolve_model_dir(args.model_dir)
    profiles_cfg = load_profiles(args.profiles)

    if args.list_voices:
        print(
            json.dumps(
                {
                    "modelDir": str(model_dir),
                    "voices": list_local_voices(model_dir),
                    "profiles": profiles_cfg.get("profiles", {}),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    if args.batch_json:
        items = json.loads(Path(args.batch_json).read_text(encoding="utf-8"))
        engine = OfflineKokoroEngine(model_dir=model_dir, requested_device=args.device)
        results = []
        for item in items:
            spec = resolve_voice_spec(
                profiles_cfg,
                model_dir,
                language=item.get("language", args.language),
                profile=item.get("profile", args.profile),
                voice=item.get("voice"),
                speed=item.get("speed"),
            )
            res = engine.synthesize(
                text=item["text"],
                out_wav=Path(item["out"]).resolve(),
                voice_path=spec["voice_path"],
                voice_id=spec["voice"],
                lang_code=spec["lang_code"],
                speed=spec["speed"],
                overwrite=bool(item.get("overwrite", args.overwrite)),
            )
            res["profile"] = spec["profile"]
            res["language"] = spec["language"]
            results.append(res)
        print(json.dumps({"results": results}, ensure_ascii=False, indent=2))
        return 0

    if not args.text or not args.out:
        parser.error("Provide --text and --out, --batch-json, or --list-voices.")

    spec = resolve_voice_spec(
        profiles_cfg,
        model_dir,
        language=args.language,
        profile=args.profile,
        voice=args.voice,
        speed=args.speed,
    )
    engine = OfflineKokoroEngine(model_dir=model_dir, requested_device=args.device)
    res = engine.synthesize(
        text=args.text,
        out_wav=Path(args.out).resolve(),
        voice_path=spec["voice_path"],
        voice_id=spec["voice"],
        lang_code=spec["lang_code"],
        speed=spec["speed"],
        overwrite=args.overwrite,
    )
    res["profile"] = spec["profile"]
    res["language"] = spec["language"]
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
