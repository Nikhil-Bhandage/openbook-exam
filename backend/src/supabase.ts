import { createClient } from '@supabase/supabase-js'
import { config } from './config.js'

const authOptions = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }

// This client has elevated access and must only ever run in this Node server.
// Keep it separate from password sign-in: a successful sign-in changes the
// client's authorization header to the user's JWT instead of the service key.
export const supabase = createClient(config.supabaseUrl, config.supabaseSecretKey, { auth: authOptions })

// Auth responses and sessions stay on this client; database queries always use
// the isolated service-role client above.
export const supabaseAuth = createClient(config.supabaseUrl, config.supabaseSecretKey, { auth: authOptions })
// Isolated client for public student registration so it cannot replace the
// authorization state used by password sign-in.
export const supabaseSignup = createClient(config.supabaseUrl, config.supabaseSecretKey, { auth: authOptions })
