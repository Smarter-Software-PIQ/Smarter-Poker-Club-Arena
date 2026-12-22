"""Features shared by the fit, the gate and the engine (HorseHoldemFirstInShortStackPrice.ts holds the same list: law pins equality on fixtures)."""
import json, numpy as np
from cards import CLASSES
_Q = json.load(open('class-equity.json')); E0, E10, E30 = (np.array(_Q[k]) for k in ('any', 'best10', 'best30'))
CF = np.array([[1, E0[i], E10[i], E30[i], a == b, s, a == 12, (a >= 8) + (b >= 8), a != b and a - b <= 2, a == b and a <= 6, a == b and a >= 8, a == 12 and b >= 10, max(0, a + b - 16) / 4] for i, (a, b, s) in enumerate(CLASSES)], float)
MU, SD = CF[:, 1:4].mean(0), CF[:, 1:4].std(0); CF[:, 1:4] = (CF[:, 1:4] - MU) / SD; CF = np.column_stack([CF, CF[:, 2] ** 2])
def sit(eff, nb, sb, hu, cov, own):
    """eff, own: big blinds; nb players behind; sb small blind; hu two dealt; cov covers everyone behind"""
    e = np.asarray(eff, float); o = np.minimum(np.asarray(own, float), 40)
    return np.column_stack([np.ones(len(e)), e / 10 - 1.5, np.log(np.asarray(nb, float)), sb, cov]), np.column_stack([(e / 10 - 1.5) ** 2, hu, (o - e) / 10 * cov])
def X(ci, *a):
    A, B = sit(*a); C = CF[np.asarray(ci)]; return np.concatenate([(C[:, :, None] * A[:, None, :]).reshape(len(C), -1), B], 1)
