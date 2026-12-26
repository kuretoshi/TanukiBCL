"""Only synthetic audio is passed to this feature cache. Real recordings are not required."""
import argparse
from pathlib import Path
import numpy as np

from features import Encoder, Worker, sentences, synthesize, tokens


def reduce_scores(scores, selected):
    # The untrained classes need one total mass for CTC and one maximum for decoding.
    scores -= scores.max(axis=1, keepdims=True)
    chosen = scores[:, selected]
    scores[:, selected] = -np.inf
    frozen = scores.argmax(axis=1)
    mass = np.exp(scores).sum(axis=1)
    return np.column_stack([chosen, np.log(mass.clip(1e-35)), scores.max(axis=1)]), frozen


def collect(path):
    ids = tokens()
    vocabulary = sorted({ids[c] for split, text, *_ in sentences() if split == "train" for c in text})
    selected = np.array([0] + vocabulary, dtype=np.int32)
    encoder = Encoder()
    worker = Worker()
    hidden, logits, other, samples = [], [], [], []
    try:
        for index, (split, text, pcm) in enumerate(synthesize(only={"train", "validation"})):
            if index % 50 == 0:
                print("Extracting", index, split, flush=True)
            ranges = worker.run(pcm, "vad-only").get("segments", [])
            if len(ranges) != 1:
                print("Non-single segment, excluded from fitting:", split, text, flush=True)
                continue
            start, end = ranges[0]
            h, scores = encoder.encode(pcm[2*start:2*end])
            reduced, frozen = reduce_scores(scores, selected)
            hidden.append(h)
            logits.append(reduced)
            other.append(frozen)
            samples.append((split, text, len(h)))
    finally:
        worker.close()
    np.savez(path, vocab=selected, hidden=np.concatenate(hidden), logits=np.concatenate(logits),
             other=np.concatenate(other), samples=np.array(samples))
    print("Collected", len(samples), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    collect(parser.parse_args().output)
