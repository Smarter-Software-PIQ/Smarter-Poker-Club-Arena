/** The collection days that open a chest. sp_reward_collection holds the same list. */
export const chestDays = [3, 7, 14, 21, 28, 30] as const;
export const isChestDay = (slot: number) => (chestDays as readonly number[]).includes(slot);
