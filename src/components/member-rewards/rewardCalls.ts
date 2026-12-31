import { supabase } from '../../lib/supabase';

export type Switches = Record<
  'extras' | 'chests' | 'missions' | 'club_goals' | 'reminders',
  boolean
>;
export type ClubWeek = {
  club: string;
  name: string;
  week: string;
  ends: string;
  goal: number;
  count: number;
  mine: boolean;
  reached: boolean;
  claimed: boolean;
};
export type ReturnState = {
  today: string;
  switches: Switches;
  best: number;
  marks: { item: string; days: number; reached: boolean; owned: boolean }[];
  clubs: ClubWeek[];
  crests: { name: string | null; week: string }[];
  reminders: { ready: number | null; streak: number | null; tz: string | null };
};
const refusals: Record<string, string> = {
  not_reached: 'That Goal Has Not Been Reached Yet.',
  not_available: 'Daily Rewards Are Paused. Please Try Again Later.',
  invalid_hour: 'Choose An Hour Of The Day.',
  group_changed: 'This Group Changed. Refresh And Look Again.',
  plan_changed: 'This Plan Changed. Refresh And Look Again.',
  invalid_plan: 'This Plan Could Not Be Read.',
  wrong_item_count: 'A Calendar Needs 30 Items And A Chest Set Needs 4.',
  repeated_item: 'Each Item Can Appear Once.',
  item_not_allowed: 'One Of These Items Cannot Be Used Here.',
  unknown_mission: 'That Mission Does Not Exist.',
  too_many_table_features: 'This Gives Away More Table Features Than The Calendar Does Now.',
  date_must_be_ahead: 'Choose A Start Date From Tomorrow Onward.',
  date_already_planned: 'Another Plan Is Already Published For That Date.',
  date_already_begun: 'That Date Has Already Begun.',
  too_many_drafts: 'Withdraw An Old Draft First.',
};
/** One signed-in reward call. `member` is checked when the page knows whose rewards it shows. */
export async function rewardCall<T>(
  fn: 'sp_reward_return_v1' | 'sp_reward_desk_v1' | 'sp_reward_report_v1',
  action = 'status',
  input: Record<string, unknown> = {},
  member?: string
): Promise<T> {
  const {
    data: { session },
    error: authError,
  } = await supabase.auth.getSession();
  if (authError || !session || (member !== undefined && member !== session.user.id))
    throw new Error('Sign In Again');
  const { data, error } = await supabase
    .rpc(fn, { p_action: action, p_input: input })
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error || !data || typeof data !== 'object')
    throw new Error('Could Not Confirm That. Try Again.');
  const answer = data as { error?: string };
  if (answer.error) throw new Error(refusals[answer.error] ?? 'Not Available For This Account.');
  return data as T;
}
export const hourCopy = (hour: number) => (hour % 12 || 12) + ':00 ' + (hour < 12 ? 'AM' : 'PM');
