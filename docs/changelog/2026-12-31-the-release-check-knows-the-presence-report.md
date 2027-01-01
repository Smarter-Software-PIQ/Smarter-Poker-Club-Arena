# The release check knows the presence report

#15509 made every page say where an online member is, through `fn_report_presence_location`. The Financial Admin release check stops every write it does not know and fails, so it failed on the first release that had the call. The call is now listed with the app's other background writes: still stopped, no longer counted against the page. A unit test reads the presence files and fails when they make a write the list lacks.
