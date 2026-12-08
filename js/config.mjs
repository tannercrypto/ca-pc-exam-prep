// Public client config for automatic result saving (Supabase REST).
// Only the project URL and the publishable key belong here. The publishable key is public by
// design: the database allows INSERT only on practice_results (no select/update/delete).
// NEVER put a service-role or secret key in this file. Leave both empty to turn saving off.
export const SUPABASE_URL = 'https://oszuvidwlvzzllwreruu.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_PkgMUwvDt9IhPWBQbhNm5w_31tRhlAR';
export const RESULTS_TABLE = 'practice_results';
