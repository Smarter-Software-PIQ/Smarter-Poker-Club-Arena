# Every Promo Job Step Reports Its Own Failure

**What was wrong.** Two of the five guarded steps of the 15 minute promo job kept a failure to themselves: the hourly zero-leak audit and the notification cleanup. Neither had failed; the audit ran every hour of the last day.

**Root cause.** The earlier fix added a report to the three steps it was about, not to every catch in the job, and its test called the reporter instead of breaking a step.

**Fix.** Both report like the others. The law breaks all five steps and requires five incidents.
