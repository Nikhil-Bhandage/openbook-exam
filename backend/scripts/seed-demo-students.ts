import { supabase } from '../src/supabase.js'

const sections = ['A', 'B', 'C', 'D'] as const
const expectedGate = 'OPENBOOK_SEED_DEMO_STUDENTS'

if (process.env[expectedGate] !== '1') {
  throw new Error(`Set ${expectedGate}=1 to confirm that you are creating demo-only accounts.`)
}

const args = process.argv.slice(2)
const courseIndex = args.indexOf('--course-id')
const courseApiId = Number(args[courseIndex + 1])
if (courseIndex < 0 || !Number.isSafeInteger(courseApiId) || courseApiId < 1) {
  throw new Error('Usage: npm run seed:demo -- --course-id <course-api-id>')
}

const { data: course, error: courseError } = await supabase
  .from('courses')
  .select('id, api_id, name')
  .eq('api_id', courseApiId)
  .maybeSingle()
if (courseError) throw courseError
if (!course) throw new Error(`Course ${courseApiId} was not found.`)

const { data: profiles, error: profileError } = await supabase
  .from('profiles')
  .select('id, role, username')
if (profileError) throw profileError

const userByEmail = new Map<string, { id: string; isDemo: boolean }>()
for (let page = 1; ; page += 1) {
  const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 })
  if (error) throw error
  for (const user of data.users) {
    if (user.email) userByEmail.set(user.email.toLowerCase(), { id: user.id, isDemo: user.user_metadata?.openbook_demo_seed === true })
  }
  if (data.users.length < 1000) break
}

const profileById = new Map((profiles ?? []).map((profile) => [profile.id, profile]))
const profileByUsername = new Map((profiles ?? []).filter((profile) => profile.username).map((profile) => [profile.username!.toLowerCase(), profile]))
const seeds = Array.from({ length: 40 }, (_, index) => {
  const number = index + 1
  const username = `student_${String(number).padStart(2, '0')}`
  return {
    username,
    email: `${username}@example.com`,
    password: username,
    section: sections[Math.floor(index / 10)],
    displayName: `Demo Student ${String(number).padStart(2, '0')}`,
  }
})

for (const seed of seeds) {
  const existing = profileByUsername.get(seed.username.toLowerCase())
  const existingAuth = userByEmail.get(seed.email)
  if (existingAuth && !existingAuth.isDemo) throw new Error(`Email ${seed.email} already belongs to a non-demo Auth account.`)
  if (existing && (!existingAuth || existing.id !== existingAuth.id || existing.role !== 'student')) {
    throw new Error(`Username ${seed.username} is already used by another profile.`)
  }
  if (existingAuth) {
    const authProfile = profileById.get(existingAuth.id)
    if (authProfile && (authProfile.role !== 'student' || (authProfile.username ?? '').toLowerCase() !== seed.username.toLowerCase())) {
      throw new Error(`Demo Auth account ${seed.email} is linked to a different profile.`)
    }
  }
}

const profileRows: Array<{ id: string; role: 'student'; display_name: string; username: string }> = []
const enrolmentRows: Array<{ course_id: string; student_id: string; section: string }> = []
for (const seed of seeds) {
  const existingAuth = userByEmail.get(seed.email)
  let userId = existingAuth?.id
  if (existingAuth) {
    const { error } = await supabase.auth.admin.updateUserById(userId!, {
      password: seed.password,
      email_confirm: true,
      user_metadata: { openbook_demo_seed: true },
    })
    if (error) throw error
  } else {
    const { data, error } = await supabase.auth.admin.createUser({
      email: seed.email,
      password: seed.password,
      email_confirm: true,
      user_metadata: { openbook_demo_seed: true },
    })
    if (error) throw error
    userId = data.user.id
    userByEmail.set(seed.email, { id: userId, isDemo: true })
  }
  if (!userId) throw new Error(`Unable to resolve Auth user for ${seed.username}.`)
  profileRows.push({ id: userId, role: 'student', display_name: seed.displayName, username: seed.username })
  enrolmentRows.push({ course_id: course.id, student_id: userId, section: seed.section })
}

const { error: upsertProfilesError } = await supabase.from('profiles').upsert(profileRows, { onConflict: 'id' })
if (upsertProfilesError) throw upsertProfilesError
const { error: enrolmentsError } = await supabase
  .from('course_enrolments')
  .upsert(enrolmentRows, { onConflict: 'course_id,student_id' })
if (enrolmentsError) throw enrolmentsError

console.log(`Created or refreshed 40 demo students and enrolled them in ${course.name}:`)
for (const seed of seeds) console.log(`Section ${seed.section}\t${seed.username}\t${seed.password}`)
console.log('These predictable passwords are for demo accounts only.')
