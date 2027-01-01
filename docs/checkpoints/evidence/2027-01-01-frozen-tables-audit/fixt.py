import re,sys
o='/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit/undo/'
s=open('tests/fixtures/diamond-prize-splits/production-2026-12-31.sql').read()
for n in ['add_diamonds_to_balance','settle_diamond_card_purchase_atomic','fn_micro_task_convert_diamonds','fn_diamond_game_take_bet','fn_wheel_award_receipt','fn_wheel_bonus_public_award','fn_diamond_game_pay_chips','fn_ca_commerce_refund','deduct_diamonds','fn_diamond_purchase_refund','fn_ca_promo_untracked_leak_check','fn_poker_diamond_release','fn_ca_promo_play_through_on_ledger','fn_wheel_spin_v7_core']:
    ms=[m.start() for m in re.finditer(r'(?m)^CREATE (?:OR REPLACE )?FUNCTION public\.%s\('%n,s)]
    print(n,len(ms))
    for i in ms[-1:]:
        b=s[i:]; m=re.search(r'AS\s+(\$\w*\$)',b); e=b.index(m[1],m.end())+len(m[1])
        open(o+'20270101034500-'+n+'.sql','w').write(re.sub('^CREATE (OR REPLACE )?FUNCTION','CREATE OR REPLACE FUNCTION',b[:e])+';\n')
# new function of the file made to do nothing
m=open(__import__('glob').glob('supabase/migrations/20270101034500*')[0]).read()
i=m.index('CREATE FUNCTION public.fn_ca_return_entry_lots'); b=m[i:]; e=b.index('$function$;')+11
open(o+'20270101034500-X_return_entry_lots.sql','w').write(b[:e].replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1).replace('\nBEGIN\n','\nBEGIN\n  RETURN 0;\n',1))
i=m.index('CREATE FUNCTION public.fn_diamond_restricted_chips'); b=m[i:]; e=b.index('$function$;')+11
open(o+'20270101034500-X_restricted_rounds_down.sql','w').write(b[:e].replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1).replace('+ p_purchased + COALESCE(p_reward, 0) - 1',''))
