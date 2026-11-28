import { createClient } from '@supabase/supabase-js'
import { config } from './config.js'

// This client has elevated access and must only ever run in this Node server.
export const supabase = createClient(config.supabaseUrl, config.supabaseSecretKey, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
})
