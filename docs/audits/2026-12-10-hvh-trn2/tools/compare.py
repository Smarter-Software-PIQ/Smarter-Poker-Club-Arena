import pickle, sys, json, numpy as np
A = {(r['hand'], r['seat'], r['k']): r for r in pickle.load(open(sys.argv[1], 'rb')) if r['cls'] != 'unjudged'}
B = {(r['hand'], r['seat'], r['k']): r for r in pickle.load(open(sys.argv[2], 'rb')) if r['cls'] != 'unjudged'}
ks = [k for k in B if k in A]
agree = sum(A[k]['cls'] == B[k]['cls'] for k in ks)
d = [abs(A[k]['kinds'][a] - B[k]['kinds'][a]) for k in ks for a in A[k]['kinds'] if a in B[k]['kinds']]
dr = [abs(A[k]['ev_loss_bb'] - B[k]['ev_loss_bb']) for k in ks]
bestsame = sum(max(A[k]['kinds'], key=A[k]['kinds'].get) == max(B[k]['kinds'], key=B[k]['kinds'].get) for k in ks)
out = dict(n=len(ks), verdict_agree=agree, verdict_agree_pct=round(100 * agree / len(ks), 1), best_action_agree=bestsame,
           mean_abs_dEV_bb=round(float(np.mean(d)), 4), p95_abs_dEV_bb=round(float(np.percentile(d, 95)), 4),
           mean_abs_d_evloss_bb=round(float(np.mean(dr)), 4),
           flips_bad_to_ok=sum(A[k]['cls'] == 'bad' and B[k]['cls'] == 'ok' for k in ks), flips_ok_to_bad=sum(A[k]['cls'] == 'ok' and B[k]['cls'] == 'bad' for k in ks))
print(json.dumps(out)); json.dump(out, open(sys.argv[3], 'w'))
