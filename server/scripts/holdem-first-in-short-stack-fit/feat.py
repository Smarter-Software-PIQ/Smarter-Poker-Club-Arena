"""Features shared by the fit, the gate and the engine (HorseHoldemFirstInShortStackPrice.ts holds the same list: law pins equality on fixtures)."""
import numpy as np
from cards import CLASSES
E = np.load('eq169_16k.npy'); NC = np.array([6 if a == b else 4 if s else 12 for a, b, s in CLASSES], float)
E0 = (E * NC).sum(1) / NC.sum(); order = np.argsort(-E0); cw = np.cumsum(NC[order]) / 1326
def vs(top): w = np.zeros(169); w[order[cw <= top + 1e-9]] = NC[order[cw <= top + 1e-9]]; return (E * w).sum(1) / w.sum()
E10, E30 = vs(.10), vs(.30)
CF = np.array([[1, E0[i], E10[i], E30[i], a == b, s, a == 12, (a >= 8) + (b >= 8), a != b and a - b <= 2, a == b and a <= 6, a == b and a >= 8, a == 12 and b >= 10, max(0, a + b - 16) / 4] for i, (a, b, s) in enumerate(CLASSES)], float)
MU, SD = CF[:, 1:4].mean(0), CF[:, 1:4].std(0); CF[:, 1:4] = (CF[:, 1:4] - MU) / SD; CF = np.column_stack([CF, CF[:, 2] ** 2])
def sit(eff, nb, sb, hu, cov, own):
    """eff, own: big blinds; nb players behind; sb small blind; hu two dealt; cov covers everyone behind"""
    e = np.asarray(eff, float); o = np.minimum(np.asarray(own, float), 40)
    return np.column_stack([np.ones(len(e)), e / 10 - 1.5, np.log(np.asarray(nb, float)), sb, cov]), np.column_stack([(e / 10 - 1.5) ** 2, hu, (o - e) / 10 * cov])
def X(ci, *a):
    A, B = sit(*a); C = CF[np.asarray(ci)]; return np.concatenate([(C[:, :, None] * A[:, None, :]).reshape(len(C), -1), B], 1)
