# A tournament stuck while starting keeps its full entry time

QUICKSHOP POKER 2027 began its launch at 4:05 PM Chicago on December 30 and
could not finish it until 6:34 PM. Each new attempt picked up the first one's
record, including its start time, so the event began with a start more than three
hours old. Late registration and rebuys count their minutes from that start.

Migration `20261231043500` moves the start to the moment a new attempt resumes
the launch, when no hand has been dealt and the recorded start is more than five
minutes old. An event that has dealt a hand, a Spin, a finished launch and a
quick retry all keep the start they have.
