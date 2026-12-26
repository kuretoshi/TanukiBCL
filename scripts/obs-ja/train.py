"""Fit an additive output projection using the CTC forward-backward algorithm."""
import argparse
import json
import subprocess
from collections import Counter
from itertools import groupby
from pathlib import Path

import numpy as np

from features import BASE_HASH, tokens


def posteriors(logp, labels, lengths):
    """Batch CTC. States alternate blank and target. Repeated labels need a blank."""
    batch, steps, _ = logp.shape
    width = 2 * max(map(len, labels)) + 1
    states = np.zeros((batch, width), dtype=np.int32)
    for i, seq in enumerate(labels):
        states[i, 1:2*len(seq):2] = seq
    ends = np.array([2*len(seq) for seq in labels])
    valid = np.arange(width) <= ends[:, None]
    skip = (states[:, 2:] != 0) & (states[:, 2:] != states[:, :-2])
    row = np.arange(batch)
    prob = logp[row[:, None, None], np.arange(steps)[None, :, None], states[:, None, :]]

    def step(x, mask):
        y = x.copy()
        y[:, 1:] = np.logaddexp(y[:, 1:], x[:, :-1])
        y[:, 2:] = np.logaddexp(y[:, 2:], np.where(mask, x[:, :-2], -np.inf))
        return y

    forward = np.full_like(prob, -np.inf)
    forward[:, 0, :2] = prob[:, 0, :2]
    for t in range(1, steps):
        forward[:, t] = np.where(valid, step(forward[:, t-1], skip) + prob[:, t], -np.inf)
    last = forward[row, lengths-1]
    log_z = np.logaddexp(last[row, ends], last[row, ends-1])
    if not np.isfinite(log_z).all():
        raise ValueError("CTC target too long for clip")
    beta = np.full_like(last, -np.inf)
    terminal = beta.copy()
    terminal[row, ends] = terminal[row, ends-1] = 0
    posterior = np.zeros_like(logp)
    for t in reversed(range(steps)):
        beta = np.where((lengths == t+1)[:, None], terminal, beta)
        weights = np.exp(forward[:, t] + beta - log_z[:, None])
        np.add.at(posterior[:, t], (row[:, None], states), weights)
        beta = step((beta + prob[:, t])[:, ::-1], skip[:, ::-1])[:, ::-1]
    return posterior, -log_z


def distance(a, b):
    row = list(range(len(b)+1))
    for i, x in enumerate(a):
        nxt = [i+1]
        for j, y in enumerate(b):
            nxt.append(min(row[j]+1, nxt[-1]+1, row[j]+(x != y)))
        row = nxt
    return row[-1]


def decode(scores, vocab, other, alphabet):
    # Compare the best frozen logit (not their summed mass) with trained classes.
    top = scores.argmax(axis=1)
    indices = np.where(top == len(vocab), other, vocab[top.clip(max=len(vocab)-1)])
    return "".join(alphabet[k] for k, _ in groupby(indices) if k).replace("▁", "").strip()


def evaluate(rows, vocab, alphabet, weights, verbose=False):
    edits = total = exact = 0
    for text, h, s, other in rows:
        scores = np.column_stack([s[:, :-2] + h @ weights, s[:, -1]])
        out = decode(scores, vocab, other, alphabet)
        edits += distance(text, out)
        total += len(text)
        exact += int(text == out)
        if verbose and text != out:
            print(text, out)
    return edits, total, exact, len(rows)


def corrections(manifest, vocab, ids):
    # Only decode manually selected intervals. Do not write recordings or features to disk.
    from collect import reduce_scores
    from features import Encoder, Worker
    encoder = Encoder()
    worker = Worker()
    try:
        for item in json.loads(manifest.read_text(encoding="utf-8-sig")):
            target = item["text"]
            start, end = item["start"], item["end"]
            source = manifest.parent / item["file"]
            if (not source.is_file() or not 0 <= start < end <= start + 8 or
                    not target or not all(ids.get(c) in vocab for c in target)):
                raise ValueError("Need a local file, 0-8s clip and in-vocabulary target")
            audio = subprocess.check_output([
                "ffmpeg", "-nostdin", "-loglevel", "error", "-ss", str(start), "-i", str(source),
                "-t", str(end-start), "-ar", "16000", "-ac", "1", "-f", "s16le", "-"])
            pcm = bytes(4800) + audio + bytes(9600)
            ranges = worker.run(pcm, "vad-only").get("segments", [])
            if len(ranges) != 1:
                raise ValueError("Review clips with silence or multiple turns")
            a, b = ranges[0]
            hidden, logits = encoder.encode(pcm[2*a:2*b])
            reduced, frozen = reduce_scores(logits, vocab)
            yield target, hidden, reduced, frozen
    finally:
        worker.close()


def train(cache, output, epochs, manifest):
    ids = tokens()
    alphabet = {index: char for char, index in ids.items()}
    samples = {"train": [], "validation": []}
    with np.load(cache, allow_pickle=False) as data:
        vocab = data["vocab"]
        hidden, scores, other = data["hidden"], data["logits"], data["other"]
        offset = 0
        for split, text, n in data["samples"]:
            span = slice(offset, offset + int(n))
            offset += int(n)
            if split in samples:
                samples[split].append((text, hidden[span], scores[span], other[span]))
    if manifest:
        examples = list(corrections(manifest, vocab, ids))
        print("Added", len(examples), "reviewed clips")
        samples["train"].extend(examples * 6)
    by_id = {n: i for i, n in enumerate(vocab)}
    freq = Counter(c for text, *_ in samples["train"] for c in text)
    # Do not adapt arbitrary common kanji or particles on a small, game-specific corpus.
    # These are trainable CTC columns, not word replacements.
    domain = set("死体発見吊り釣撃追盤面キルベントインポスターラバーズミーティングルームジャッカルシェリフクルー"
                 "タスクアーカイブエレキシャワーメイン電気室宿舎貨物庫診察昇降機波動砲通報投票陣営")
    allowed = np.array([freq[alphabet[i]] >= 3 and alphabet[i] in domain for i in vocab])
    rng = np.random.default_rng(176)
    weights = np.zeros((512, len(vocab)), dtype=np.float32)
    first, second = np.zeros_like(weights), np.zeros_like(weights)
    best, _, exact, count = evaluate(samples["validation"], vocab, alphabet, weights)
    best_score = best, -exact, 0
    print("Initial validation:", best, "edits;", exact, "exact of", count, flush=True)
    best_weights = weights.copy()
    updates = 0
    train_rows = samples["train"]
    for epoch in range(epochs):
        indices = rng.permutation(len(train_rows))
        losses = []
        for start in range(0, len(indices), 32):
            rows = [train_rows[i] for i in indices[start:start+32]]
            labels = [[by_id[ids[c]] for c in text] for text, *_ in rows]
            lengths = np.array([len(h) for _, h, *_ in rows])
            mask = np.arange(lengths.max()) < lengths[:, None]
            h = np.concatenate([item[1] for item in rows])
            s = np.concatenate([item[2][:, :-1] for item in rows])
            teacher = np.exp(s)
            teacher /= teacher.sum(axis=1, keepdims=True)
            s[:, :-1] += h @ weights
            s -= s.max(axis=1, keepdims=True)
            logp = s - np.log(np.exp(s).sum(axis=1, keepdims=True))
            padded = np.zeros((*mask.shape, s.shape[1]), dtype=np.float32)
            padded[mask] = logp
            gamma, losses_batch = posteriors(padded, labels, lengths)
            losses.extend(losses_batch)
            # Distill the original distribution alongside supervised CTC to limit drift.
            prob = np.exp(logp)
            grad = prob - gamma[mask] + 0.3 * (prob - teacher)
            dw = h.T @ grad[:, :-1] / len(rows) + 0.3 * weights
            dw[:, ~allowed] = 0
            updates += 1
            first = 0.9 * first + 0.1 * dw
            second = 0.999 * second + 0.001 * dw**2
            rate = 0.0008 * np.sqrt(1 - 0.999**updates) / (1 - 0.9**updates)
            weights -= rate * first / (np.sqrt(second) + 1e-6)
        edits, total, exact, count = evaluate(samples["validation"], vocab, alphabet, weights)
        print(epoch+1, "CTC", round(float(np.mean(losses)), 3), "validation", edits, "/", total,
              "exact", exact, "/", count, flush=True)
        score = edits, -exact, float(np.mean(losses))
        if score < best_score:
            best_score = score
            best_weights = weights.copy()
    if not best_weights.any():
        raise ValueError("No improvement on validation; no adapter exported")
    # Keep the learned residual only. The encoder and initial projection remain in the shared file.
    np.savez_compressed(output, model=BASE_HASH, ids=vocab[allowed],
                        delta=best_weights[:, allowed].astype(np.float16))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--epochs", type=int, default=15)
    parser.add_argument("--clips", type=Path)
    args = parser.parse_args()
    train(args.cache, args.output, args.epochs, args.clips)
