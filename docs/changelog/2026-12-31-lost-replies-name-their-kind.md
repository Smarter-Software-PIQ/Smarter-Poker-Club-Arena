# The lost-reply alert says which kind of reply was lost

`DatabaseRepliesLost` said how many replies were lost and told the reader to look in Prometheus for the kind. The lane that investigates stored alerts cannot reach Prometheus, so ten alerts from November 17 to December 31 stayed open for want of that one fact. The alert now carries the count of each kind. When it fires has not changed.
