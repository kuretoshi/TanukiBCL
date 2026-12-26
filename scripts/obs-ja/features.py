"""Training-only extraction from the pinned offline model. Never opens a microphone."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import wave

import numpy as np
import onnx

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ["LOCALAPPDATA"]) / "TanukiBCL/Speech/sherpa-2.0.2"
MODEL = ROOT / "sensevoice/model.int8.onnx"
HIDDEN = "/encoder/tp_norm/Add_1_output_0"
BASE_HASH = "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"
TOKEN_HASH = "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"


def verify_base():
    for path, digest in [(MODEL, BASE_HASH), (ROOT / "sensevoice/tokens.txt", TOKEN_HASH)]:
        with path.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                raise ValueError(f"Unsupported shared model: {path}")


def tokens():
    lines = (ROOT / "sensevoice/tokens.txt").read_text(encoding="utf-8").splitlines()
    return {word: int(index) for word, index in (line.rsplit(" ", 1) for line in lines)}


def sentences():
    voices = {
        "train": [("Haruka Desktop", 0), ("Ichiro", 1)],
        "validation": [("Ayumi", 0)],
        "check": [("Sayaka", 1), ("Ayumi", 2)],
        "test": [("Sayaka", 0), ("Sayaka", 2)],
    }
    seen = set()
    for line in (HERE / "sentences.txt").read_text(encoding="utf-8").splitlines():
        if line.startswith("["):
            split = line[1:-1]
        elif line:
            if line in seen:
                raise ValueError(f"Duplicate: {line}")
            seen.add(line)
            for voice, rate in voices[split]:
                yield split, line, "Microsoft " + voice, rate


class Encoder:
    def __init__(self):
        import kaldi_native_fbank as knf
        import onnxruntime as ort

        self.bank = knf.OnlineFbank
        verify_base()
        graph = onnx.load(MODEL)
        meta = {p.key: p.value for p in graph.metadata_props}
        self.mean, self.scale = [np.fromstring(meta[key], dtype=np.float32, sep=",")
                                 for key in ("neg_mean", "inv_stddev")]
        graph.graph.output.append(onnx.helper.make_tensor_value_info(
            HIDDEN, onnx.TensorProto.FLOAT, [1, None, 512]))
        settings = ort.SessionOptions()
        settings.intra_op_num_threads = 2
        self.session = ort.InferenceSession(graph.SerializeToString(), settings, providers=["CPUExecutionProvider"])
        self.opts = knf.FbankOptions()
        self.opts.frame_opts.dither = 0
        self.opts.frame_opts.window_type = "hamming"
        self.opts.frame_opts.snip_edges = True
        self.opts.mel_opts.num_bins = 80
        self.opts.mel_opts.high_freq = 0

    def encode(self, pcm):
        # Match sherpa-onnx 2.0.2 SenseVoice: int16 scale, 7 frames stacked every 6.
        bank = self.bank(self.opts)
        bank.accept_waveform(16000, np.frombuffer(pcm, "<i2").astype(np.float32))
        bank.input_finished()
        frames = np.stack([bank.get_frame(i) for i in range(bank.num_frames_ready)])
        indexes = np.arange(0, len(frames), 6)[:, None] + np.arange(-3, 4)
        x = frames[indexes.clip(0, len(frames)-1)].reshape(-1, 560)
        x = (x + self.mean) * self.scale
        logits, h = self.session.run(None, {
            "x": x[None], "x_length": np.array([len(x)], np.int32),
            "language": np.array([11], np.int32), "text_norm": np.array([15], np.int32)
        })
        # The first four frames are language, emotion, event and normalization.
        return h[0, 4:], logits[0, 4:]


class Worker:
    def __init__(self, root=ROOT):
        self.process = subprocess.Popen([ROOT / "runtime/TanukiSpeechWorker.exe", root],
                                        stdin=-1, stdout=-1, stderr=subprocess.DEVNULL)

    def run(self, pcm, engine="sensevoice", vad=True):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as w:
            w.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            w.writeframes(pcm)
        request = dict(id="eval", maximum=12, engine=engine, vad=vad,
                       wav=base64.b64encode(buffer.getvalue()).decode())
        self.process.stdin.write(json.dumps(request).encode() + b"\n")
        self.process.stdin.flush()
        result = json.loads(self.process.stdout.readline())
        if "error" in result:
            raise RuntimeError(result["error"])
        return result

    def close(self):
        self.process.stdin.close()
        self.process.wait(timeout=10)


def synthesize(only=None):
    with subprocess.Popen(["pwsh", "-NoProfile", "-NonInteractive", "-File", HERE / "synthesize.ps1"],
                          stdin=-1, stdout=-1) as synth:
        try:
            for split, line, voice, rate in sentences():
                if only and split not in only:
                    continue
                request = json.dumps(dict(voice=voice, rate=rate, text=line))
                synth.stdin.write(request.encode() + b"\n")
                synth.stdin.flush()
                audio = base64.b64decode(synth.stdout.readline(), validate=False)
                if not 3200 <= len(audio) <= 290000:
                    raise RuntimeError("Missing or oversized synthetic audio")
                yield split, line, b"\0"*6400 + audio + b"\0"*12800
        finally:
            synth.stdin.close()
