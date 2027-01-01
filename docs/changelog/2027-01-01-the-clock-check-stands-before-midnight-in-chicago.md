# The clock check stands before midnight in Chicago (2027-01-01)

Tests that read the clock are run again at the hours that break them: midnight in UTC, midnight Pacific, the turn of a month. Midnight in Chicago, where the product's day ends, was not one of them. On December 31 a reminder test failed from 23:40 Chicago and stopped two client publications (alert 467027). #15635 corrected that test. The check now also runs at 23:56 Chicago, in summer and in winter. With the old test it fails at that hour.
