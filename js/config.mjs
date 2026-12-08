// Public client config for automatic result saving (Supabase REST).
// Only the project URL and the publishable/anon key belong here. The anon key is public by
// design: the database allows INSERT only (no select/update/delete). NEVER put a service-role
// or secret key in this file. Leave both empty to turn result saving off.
export const SUPABASE_URL = '';
export const SUPABASE_ANON_KEY = '';
export const RESULTS_TABLE = 'practice_results';
