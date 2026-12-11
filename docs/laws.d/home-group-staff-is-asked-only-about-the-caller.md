# tests/home-group-staff-is-asked-only-about-the-caller.law.test.ts

The 15 home-games policies and the home_game_members view call fn_home_caller_is_group_staff(group) (auth.uid() only); fn_home_is_group_staff(caller, group) is service-only and no later migration grants it back to a browser role or calls it from a policy or view (20261211034150).
