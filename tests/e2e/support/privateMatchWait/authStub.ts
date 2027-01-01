import { HERO } from './supabaseStub';

const user = {
  id: HERO,
  email: 'hero@example.com',
  username: 'KingFish',
  display_name: 'KingFish',
};
export const useAuthUser = () => ({
  user,
  isAuthenticated: true,
  isHydrating: false,
  loading: false,
});
export default useAuthUser;
