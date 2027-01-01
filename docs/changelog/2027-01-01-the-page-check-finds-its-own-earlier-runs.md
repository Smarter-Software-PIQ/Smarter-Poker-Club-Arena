# The page check finds its own earlier runs

Two changes merged a minute apart at 11:22 and 11:23 AM Chicago. #15662 corrected the name the failure streak looks for
to "Open every club page on the published app"; #15723 split that job in two and named the one that decides "pages".
Each was green alone. Together the streak looked for a job that no longer exists, and two tests were red on main for
every pull request.

`club-pages-after-publish.yml` now looks for "pages". Both tests already hold the name to the job it is read from.
