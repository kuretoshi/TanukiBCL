"""Paired, held-out evaluation using both native workers with identical synthetic PCM."""
from collections import Counter
import argparse
from pathlib import Path
import statistics

from features import Worker, synthesize
from install import CAPTION_ROOT
from train import distance


def evaluate(root, section):
    old, new = Worker(), Worker(root)
    stats = Counter()
    times = [[], []]
    try:
        for _, text, pcm in synthesize(only={section}):
            before, after = old.run(pcm), new.run(pcm)
            labels = []
            for i, (name, result) in enumerate([("base", before), ("adapted", after)]):
                recognized = "".join(result["text"].split())
                edits = distance(text, recognized)
                labels.append(edits)
                stats[name + "_edits"] += edits
                stats[name + "_exact"] += edits == 0
                times[i].append(result["ms"])
            stats["utterances"] += 1
            stats["characters"] += len(text)
            stats["better"] += labels[0] > labels[1]
            stats["worse"] += labels[0] < labels[1]
            if before["text"] != after["text"]:
                print(text, "|", before["text"], "->", after["text"], flush=True)
        for worker in (old, new):
            assert not worker.run(bytes(32000))["text"]
    finally:
        old.close()
        new.close()
    print(dict(stats))
    print("Median ms after initial load:", [statistics.median(t[1:]) for t in times])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=CAPTION_ROOT)
    parser.add_argument("--section", choices=("validation", "test", "check"), default="check")
    args = parser.parse_args()
    evaluate(args.root, args.section)
