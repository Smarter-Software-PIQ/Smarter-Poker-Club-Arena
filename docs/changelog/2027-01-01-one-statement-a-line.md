# One statement a line (2027-01-01)

**What was seen.** The PL/pgSQL body check refuses two live bodies that are right, `fn_ca_promo_custody_is_conserved` and `smarter_private.hg_event_alert`, if a migration replaces them as they are written. Each has its table question and both answers on one line.

**Why.** The checker names a line, not a statement, so a line is judged as one statement.

**What was decided.** The judge stays as it is. Telling statements apart by the words of a line, or by the checker's messages, let through `v := CASE WHEN TG_TABLE_NAME = ... THEN NEW.amount ELSE NEW.delta END;`, which fails on every write. A refusal of a right line is loud and is cured by a line break; a wrong body that passes is neither. The refusal now says so.

**No live function was rewritten.** A change to one of their tables is not refused: what the two bodies already showed is in the baseline.

**What keeps it so.** The check's self-test refuses the live line with that remedy, passes both bodies written one statement a line, and refuses four bodies that are wrong on one line.
