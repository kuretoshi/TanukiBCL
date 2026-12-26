"""Tiny reference cases covering blank transitions and unequal sequence lengths."""
from itertools import groupby, product
import unittest
import numpy as np

from train import posteriors, distance
from collect import reduce_scores


class CtcTest(unittest.TestCase):
    def test_posteriors_against_enumeration(self):
        scores = np.random.default_rng(4).normal(size=(3, 5, 4))
        probabilities = np.exp(scores) / np.exp(scores).sum(axis=-1, keepdims=True)
        labels = [[1, 2], [1, 1], [3]]
        lengths = np.array([5, 4, 2])
        gamma, losses = posteriors(np.log(probabilities), labels, lengths)
        for i, (seq, count) in enumerate(zip(labels, lengths)):
            expected = np.zeros_like(gamma[i])
            mass = 0
            for path in product(range(4), repeat=count):
                if [k for k, _ in groupby(path) if k] != seq:
                    continue
                p = probabilities[i, np.arange(count), path].prod()
                mass += p
                expected[np.arange(count), path] += p
            np.testing.assert_allclose(gamma[i], expected / mass)
            self.assertAlmostEqual(losses[i], -np.log(mass))

    def test_frozen_logits(self):
        raw = np.random.default_rng(17).normal(size=(4, 20))
        subset = np.array([0, 3, 11])
        reduced, top = reduce_scores(raw.copy(), subset)
        np.testing.assert_allclose(np.exp(reduced[:, :-1]).sum(axis=1),
                                   np.exp(raw - raw.max(axis=1, keepdims=True)).sum(axis=1))
        self.assertFalse(set(top) & set(subset))
        self.assertEqual(distance("ボイスストン", "ボイスストーン"), 1)
        self.assertEqual(distance("死体", "主体"), 1)


if __name__ == "__main__":
    unittest.main()
