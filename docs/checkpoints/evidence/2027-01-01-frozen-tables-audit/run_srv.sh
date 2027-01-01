export PATH=/opt/homebrew/bin:$PATH LC_ALL=en_US.UTF-8
X=/Volumes/SmarterWork/agent-work/shared-capacity/frozen-lead2/audit; export TMPDIR=$X/tmp; L=$X/run
cd ~/ca-agent-trees/audit2-scratch/server
t() { n=$1; shift; echo "## $n: $(git diff --stat -- . | tail -1)"; nice -n 10 npx vitest run "$@" > $L/$n.log 2>&1; echo "#$n exit $? $(grep -E 'Tests  ' $L/$n.log)"; grep -E "^ +×" $L/$n.log | sort -u | cut -c1-190 | head -7; git checkout -q -- src; }
E=src/engine/ServerTableEngineDealing.ts; S=src/services/supabase/seats.ts; C=src/services/supabase/cashHourlyTables.ts; EO=src/services/supabase/endedOccupancies.ts
H="src/engine/HourlyCashTableCaps.test.ts src/services/supabase/anUnansweredHourlyCloseIsWithdrawn.test.ts"
K=src/services/supabase/aLostCashOutAnswerIsRemembered.law.test.ts
P="src/tournament/aHeldKnockoutPauseHasAHardLimit.law.test.ts src/tournament/anEventOutOfRestartsTakesAnAnnouncedPause.law.test.ts src/aWatchdogNeverRestartsAnEventInALoop.law.test.ts"
Q="src/lib/keptImmutable.law.test.ts src/engine/runtimeSettings/aPublishedVersionIsReadOnce.law.test.ts"
HA=src/observability/theHealthAnswerIsCheap.law.test.ts
t base $H $K $P $Q $HA
perl -0pi -e 's/const settled = withdrawing\s*\? await withdrawHourlyCashClose\(this\.tableId, this\.hourlyCashOperationId\)\s*: null;/const settled = null as any;/' $E; t 15490-a-never-withdraws $H
perl -0pi -e 's/return this\.hourlyCashUnconfirmed > 0;/return false;/g' $E; t 15490-b-pause-deals-past $H
perl -0pi -e 's/if \(!withdrawing && hourlyCloseWasUndone/if (hourlyCloseWasUndone/' $E; t 15490-c-failed-withdraw-frees $H
perl -0pi -e "s/if \(data\?\.closed === false && \(data\.operation_id !== operationId \|\| data\.table_id !== tableId\)\)/if (false)/" $C; t 15490-d-any-receipt $H
perl -0pi -e 's/this\.hourlyCashRestUntil = Date\.now\(\) \+ ServerTableEngineDealing\.HOURLY_CASH_REST_MS;//' $E; t 15490-e-no-rest $H
perl -0pi -e 's/if \(\s*Date\.now\(\) - this\.hourlyCashDoubtSince <\s*ServerTableEngineDealing\.HOURLY_CASH_DOUBT_ALIVE_MS\s*\)\s*this\.markProgress/this.markProgress/' $E; t 15490-f-doubt-alive $H
perl -0pi -e 's/if \(inDoubt && opts\.occupancyId\)/if (false)/' $S; t 15620-a-no-note $K
perl -0pi -e 's/answered = occupancyAsked\(occupancyId\);//' $S; t 15620-b-no-count $K
perl -0pi -e 's/inDoubt = !isRolledBackStatementError\(error\);/inDoubt = false;/' $S; t 15620-c-every-error-is-answer $K
perl -0pi -e 's/export const KNOCKOUT_RECOVERY_LIMIT_MS = 7\.5/export const KNOCKOUT_RECOVERY_LIMIT_MS = 75/' src/tournament/knockoutRecoveryPause.ts; t 15471-a-no-limit $P
perl -0pi -e 's/recoveryPauses\.request\(tournamentId, manager, now, isMaintenanceFrozen\(\)\);//' src/GameServer.ts; t 15471-b-never-asked $P
perl -0pi -e "s/if \(recoveryPhase === 'announced' \|\| recoveryPhase === 'counting'\) continue;//" src/GameServer.ts; t 15471-c-handed-on-under-pause $P
perl -0pi -e 's/\(isMaintenanceFrozen\(\) \|\| !recoveryPauses\.isOpen\(tournamentId\)\)/true/' src/GameServer.ts; t 15471-d-alert-silenced $P
git diff 24c155c484^ 24c155c484 -- src ':!*.test.ts' | (cd ..; git apply -R --directory= ) ; t 15691 $HA
(cd ..; git diff 02124fe740^ 02124fe740 -- server/src ':!*.test.ts' | git apply -R); t 15690 $Q
echo DONE
