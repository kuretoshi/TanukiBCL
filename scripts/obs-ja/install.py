"""Build the shared Japanese speech graph whose frozen tensors are read from the installed model."""
import argparse
import hashlib
import json
import mmap
from pathlib import Path
import shutil
import tempfile

import numpy as np
import onnx
from onnx import helper, numpy_helper

from features import BASE_HASH, HERE, HIDDEN, MODEL, ROOT, Worker, verify_base

CAPTION_ROOT = ROOT.parent.parent / "ObsCaptions" / "ja-v1"


def graph(adapter):
    verify_base()
    with np.load(adapter, allow_pickle=False) as data:
        ids = data["ids"].astype(np.int64)
        delta = data["delta"].astype(np.float32)
        if (str(data["model"]) != BASE_HASH or delta.shape != (512, len(ids)) or
                not 0 < len(ids) <= 1024 or not np.all(np.diff(ids) > 0) or
                ids[0] <= 0 or ids[-1] >= 24880 or not np.isfinite(delta).all()):
            raise ValueError("Unexpected caption parameters")
    model = onnx.load(MODEL)
    g = model.graph
    # Each external tensor points at its unmodified bytes in the original protobuf.
    # Verify the entire match before recording an offset. Keep tiny constants inline.
    with MODEL.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as blob:
        cursor = 0
        for tensor in g.initializer:
            raw = tensor.raw_data
            if len(raw) < 1024:
                continue
            offset = blob.find(raw[:64], cursor)
            if offset < 0 or blob[offset:offset+len(raw)] != raw:
                offset = blob.find(raw)
            if offset < 0:
                raise ValueError(f"No original bytes for {tensor.name}")
            cursor = offset + len(raw)
            onnx.external_data_helper.set_external_data(tensor, "shared.onnx", offset, len(raw))
            tensor.ClearField("raw_data")
    # Compute deltas only for selected characters, preserving all other logits.
    if list(g.node[-1].output) != ["logits"]:
        raise ValueError("Unexpected SenseVoice output graph")
    g.node[-1].output[0] = "base_logits"
    g.initializer.extend([numpy_helper.from_array(ids, "ja_ids"), numpy_helper.from_array(delta, "ja_delta")])
    g.node.extend([
        helper.make_node("MatMul", [HIDDEN, "ja_delta"], ["ja_adjustment"]),
        helper.make_node("Gather", ["base_logits", "ja_ids"], ["ja_base"], axis=2),
        helper.make_node("Add", ["ja_base", "ja_adjustment"], ["ja_values"]),
        helper.make_node("Shape", ["ja_values"], ["ja_shape"]),
        helper.make_node("Expand", ["ja_ids", "ja_shape"], ["ja_indices"]),
        helper.make_node("ScatterElements", ["base_logits", "ja_indices", "ja_values"], ["logits"], axis=2),
    ])
    return model.SerializeToString()


def install(adapter, dest):
    if dest.exists():
        raise FileExistsError(f"Refusing to overwrite an existing installation: {dest}")
    payload = graph(adapter)
    dest.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix="obs-ja-", dir=dest.parent))
    try:
        files = stage / "sensevoice"
        files.mkdir()
        (files / "shared.onnx").hardlink_to(MODEL)
        (files / "tokens.txt").hardlink_to(ROOT / "sensevoice/tokens.txt")
        (stage / "silero_vad.onnx").hardlink_to(ROOT / "silero_vad.onnx")
        target = files / "model.int8.onnx"
        target.write_bytes(payload)
        onnx.checker.check_model(str(target))
        # Exercise the actual shared C API, not just the Python graph checker.
        worker = Worker(stage)
        try:
            worker.run(b"\x00\x02\x00\xfe"*1600, vad=False)
        finally:
            worker.close()
        info = {"model": BASE_HASH, "graph": hashlib.sha256(payload).hexdigest(),
                "adapter": hashlib.sha256(adapter.read_bytes()).hexdigest()}
        (stage / "ready.json").write_text(json.dumps(info), encoding="utf-8")
        stage.rename(dest)
        print(dest, info, len(payload))
    finally:
        if stage.exists():
            shutil.rmtree(stage)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--adapter", type=Path, default=HERE / "ja-v1.npz")
    parser.add_argument("--dest", type=Path, default=CAPTION_ROOT)
    args = parser.parse_args()
    install(args.adapter, args.dest)
