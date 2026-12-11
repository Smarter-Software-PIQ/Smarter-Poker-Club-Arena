/**
 * Side-effect module: imported FIRST by every engine entry point so that every
 * later module-load read of SUPABASE_SERVICE_ROLE_KEY sees this app's own
 * named secret key when one is configured (config/supabaseSecretKey.ts).
 */
import { installSupabaseSecretKey } from './config/supabaseSecretKey.js';

installSupabaseSecretKey(process.env);
