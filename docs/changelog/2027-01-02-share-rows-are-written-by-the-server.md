# Share rows are written by the server

Permission corrected. `share_events` is written by the two server routes that record a share, and the database sets the date. Browsers still read it and no longer write it. No row was changed. Many shares in one day count as one day.
