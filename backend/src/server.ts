import cors from '@fastify/cors'
import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import type { ServerResponse } from 'node:http'
import { readSheet } from 'read-excel-file/node'
import { currentUser, requireRole } from './auth.js'
import { config } from './config.js'
import { cleanTitle, extractPdfPages, isPdf, PDF_BUCKET, storagePath } from './pdf.js'
import { supabase, supabaseAuth, supabaseSignup } from './supabase.js'

const app = Fastify({ logger: true, bodyLimit: config.pdfMaxBytes })
const examActivityClients = new Map<number, Set<ServerResponse>>()

function notifyExamAttemptCompleted(examId: number) {
  for (const response of examActivityClients.get(examId) ?? []) {
    response.write('event: attempt-completed\ndata: {}\n\n')
  }
}

await app.register(cors, {
  origin: config.frontendOrigins,
  credentials: true,
})
await app.register(cookie)
app.addContentTypeParser('application/pdf', { parseAs: 'buffer', bodyLimit: config.pdfMaxBytes }, (_req, body, done) => done(null, body))
app.addContentTypeParser('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', { parseAs: 'buffer', bodyLimit: 5 * 1024 * 1024 }, (_req, body, done) => done(null, body))
app.addHook('onSend', async (_request, reply, payload) => {
  reply.header('cache-control', 'no-store')
  return payload
})

app.addHook('onRequest', async (request, reply) => {
  const origin=request.headers.origin
  if(request.method!=='GET'&&request.method!=='HEAD'&&request.method!=='OPTIONS'){
    if(request.headers['x-openbook-request']!=='1'||request.headers['sec-fetch-site']==='cross-site'||(origin&&!config.frontendOrigins.includes(origin))){
      return reply.code(403).send({detail:'Same-origin application request required'})
    }
  }
})

app.get('/api/health', async (_request, reply) => {
  const requiredTables = [
    'profiles',
    'courses',
    'course_enrolments',
    'course_documents',
    'exams',
    'attempts',
    'exam_assignments',
    'exam_releases',
    'exam_tab_switch_events',
    'course_marks',
    'document_pages',
  ]
  const checks = await Promise.all([
    ...requiredTables.map((table) => supabase.from(table).select('*').limit(0)),
    supabase.from('course_enrolments').select('section').limit(0),
  ])
  if (checks.some((check) => check.error)) return reply.code(503).send({ status: 'unavailable', database: 'unavailable' })
  return { status: 'ok', database: 'available' }
})

app.get('/api/me', async (request) => {const user=await currentUser(request);return {id:user.apiId,role:user.role,username:user.username}})

async function courseByApiId(apiId: string) {
  const { data, error } = await supabase.from('courses').select('id, api_id, name, lecturer_id').eq('api_id', apiId).maybeSingle()
  if (error) throw error
  return data
}
async function examByApiId(apiId: string) {
  const { data, error } = await supabase.from('exams').select('*').eq('id', apiId).maybeSingle()
  if (error) throw error
  return data
}
function emptyDraft(title = '') {
  return { title, instructions: '', rules: '', reference_versions: [], pre_release: false, allow_reference_export: false, calculator: false, opens_at: null, closes_at: null, duration: null, students: [], questions: [] }
}

app.post('/api/login', async (request, reply) => {
  const body = request.body as { username?: string; password?: string } | undefined
  const username = body?.username?.trim()
  if (!username || !body?.password) return reply.code(422).send({ detail: 'Username and password are required' })
  if (!username.includes('@') && !/^[a-zA-Z0-9._-]{1,120}$/.test(username)) return reply.code(401).send({ detail: 'Invalid username or password' })
  let email = username
  if (!username.includes('@')) {
    const { data: profile } = await supabase.from('profiles').select('id').ilike('username', username).maybeSingle()
    if (!profile) return reply.code(401).send({ detail: 'Invalid username or password' })
    const { data: authUser, error: authError } = await supabase.auth.admin.getUserById(profile.id)
    if (authError || !authUser.user?.email) return reply.code(401).send({ detail: 'Invalid username or password' })
    email = authUser.user.email
  }
  const { data, error } = await supabaseAuth.auth.signInWithPassword({ email, password: body.password })
  if (error || !data.user) return reply.code(401).send({ detail: 'Invalid username or password' })
  const { data: profile, error: profileError } = await supabase.from('profiles').select('api_id, role, username').eq('id', data.user.id).maybeSingle()
  if (profileError || !profile) return reply.code(401).send({ detail: 'User profile is not configured' })
  reply.setCookie('openbook_session', data.session.access_token, { httpOnly: true, sameSite: 'strict', secure: config.frontendOrigins.every((origin)=>origin.startsWith('https://')), path: '/api', maxAge: data.session.expires_in })
  return { id: profile.api_id, role: profile.role, username: profile.username ?? username }
})

app.post('/api/register', async (request, reply) => {
  const body = request.body as { email?: string; username?: string; display_name?: string; password?: string } | undefined
  const email = body?.email?.trim().toLowerCase()
  const username = body?.username?.trim()
  const displayName = body?.display_name?.trim()
  const password = body?.password
  if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply.code(422).send({ detail: 'Enter a valid email address.' })
  if (!username || !/^[a-zA-Z0-9._-]{3,40}$/.test(username)) return reply.code(422).send({ detail: 'Use a username with 3–40 letters, numbers, dots, underscores, or hyphens.' })
  if (!displayName || displayName.length > 120) return reply.code(422).send({ detail: 'Enter a display name of up to 120 characters.' })
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return reply.code(422).send({ detail: 'Password must be 8–128 characters.' })
  const usernamePattern = username.replace(/[\\%_]/g, (character) => '\\' + character)
  const { data: existing, error: usernameError } = await supabase.from('profiles').select('id').ilike('username', usernamePattern).maybeSingle()
  if (usernameError) throw usernameError
  if (existing) return reply.code(409).send({ detail: 'That username is already taken.' })
  const { data, error } = await supabaseSignup.auth.signUp({ email, password })
  if (error || !data.user) {
    const code = error?.code ?? ''
    const message = error?.message.toLowerCase() ?? ''
    request.log.warn({ status: error?.status, code }, 'Student signup rejected by Supabase Auth')
    if (code === 'signup_disabled') return reply.code(403).send({ detail: 'Student sign-up is disabled in Supabase. In the Supabase dashboard, open Authentication → Settings and enable new user sign-ups.' })
    if (code === 'email_exists' || code === 'user_already_exists') return reply.code(409).send({ detail: 'An account with that email may already exist. Sign in or use a different email.' })
    if (code === 'over_email_send_rate_limit' || code === 'email_rate_limit_exceeded') return reply.code(429).send({ detail: 'Supabase has reached its email sending limit. Wait before trying again. For frequent testing, configure custom SMTP in Supabase Authentication settings.' })
    if (error?.status === 429 || code.includes('rate_limit')) return reply.code(429).send({ detail: 'Supabase is temporarily limiting sign-up attempts from this network. Wait a few minutes before trying once more.' })
    if (message.includes('password') || code.includes('password')) return reply.code(422).send({ detail: 'Supabase rejected that password. Choose a stronger password and try again.' })
    if (message.includes('email') || code.includes('email')) return reply.code(422).send({ detail: 'Supabase rejected that email address. Check it and try again.' })
    return reply.code(400).send({ detail: 'Supabase could not create the account. Check that email sign-up is enabled in Authentication settings, then try again.' })
  }
  if (!data.user.identities?.length) return reply.code(409).send({ detail: 'An account with those details may already exist.' })
  const { error: profileError } = await supabase.from('profiles').insert({ id: data.user.id, role: 'student', display_name: displayName, username })
  if (profileError) {
    await supabaseSignup.auth.admin.deleteUser(data.user.id)
    if (profileError.code === '23505') return reply.code(409).send({ detail: 'That username is already taken.' })
    throw profileError
  }
  if (data.session) {
    reply.setCookie('openbook_session', data.session.access_token, { httpOnly: true, sameSite: 'strict', secure: config.frontendOrigins.every((origin)=>origin.startsWith('https://')), path: '/api', maxAge: data.session.expires_in })
    const {data:profile,error:profileSelectError}=await supabase.from('profiles').select('api_id').eq('id',data.user.id).single()
    if(profileSelectError)throw profileSelectError
    return reply.code(201).send({ id: profile.api_id, role: 'student', username, needs_email_confirmation: false })
  }
  return reply.code(201).send({ needs_email_confirmation: true, message: 'Account created. Check your email to confirm it, then sign in.' })
})

app.post('/api/logout', async (_request, reply) => {
  reply.clearCookie('openbook_session', { path: '/api' })
  return { status: 'ok' }
})

app.post('/api/courses', async (request, reply) => {
  const user = await currentUser(request)
  requireRole(user, 'lecturer')
  const body = request.body as { name?: string } | undefined
  const name = body?.name?.trim()
  if (!name || name.length > 200) return reply.code(422).send({ detail: 'A course name of up to 200 characters is required' })

  const { data, error } = await supabase
    .from('courses')
    .insert({ name, lecturer_id: user.id })
    .select('id, api_id, name, created_at')
    .single()
  if (error) throw error
  return reply.code(201).send({ id: data.api_id, name: data.name })
})

app.get('/api/courses', async (request) => {
  const user = await currentUser(request)
  if (user.role === 'lecturer') {
    const { data, error } = await supabase.from('courses').select('api_id, name').eq('lecturer_id', user.id).order('created_at')
    if (error) throw error
    return data.map((course) => ({ id: course.api_id, name: course.name }))
  }
  const { data, error } = await supabase.from('course_enrolments').select('courses(api_id, name)').eq('student_id', user.id)
  if (error) throw error
  return data.map((row: any) => ({ id: row.courses.api_id, name: row.courses.name }))
})

app.get('/api/courses/:courseId', async (request, reply) => {
  const user = await currentUser(request)
  const { courseId } = request.params as { courseId: string }
  const course = await courseByApiId(courseId)
  if (!course) return reply.code(404).send({ detail: 'Course not found' })
  const allowed = course.lecturer_id === user.id
  if (user.role === 'lecturer' && !allowed) return reply.code(404).send({ detail: 'Course not found' })
  if(user.role==='student'){
    const {data:enrolment,error}=await supabase.from('course_enrolments').select('course_id').eq('course_id',course.id).eq('student_id',user.id).maybeSingle()
    if(error)throw error;if(!enrolment)return reply.code(404).send({detail:'Course not found'})
    return {id:course.api_id,name:course.name,students:[],labels:[]}
  }
  const [students, labels] = await Promise.all([
    supabase.from('course_enrolments').select('section, profiles(api_id, username)').eq('course_id', course.id),
    supabase.from('exams').select('draft').eq('course_id', course.id),
  ])
  if (students.error) throw students.error
  if (labels.error) throw labels.error
  const terms = new Map<string, {kind:string;name:string}>()
  for (const exam of labels.data) for (const question of exam.draft.questions ?? []) {
    for (const name of question.topics ?? []) terms.set(`topic:${name}`, {kind:'topic',name})
    for (const name of question.objectives ?? []) terms.set(`objective:${name}`, {kind:'objective',name})
  }
  return { id: course.api_id, name: course.name, students: students.data.map((x:any) => ({id:x.profiles.api_id, username:x.profiles.username, section:x.section})), labels:[...terms.values()] }
})

app.post('/api/lecturer/courses/:courseId/exams', async (request, reply) => {
  const user = await currentUser(request); requireRole(user, 'lecturer')
  const { courseId } = request.params as { courseId:string }; const course=await courseByApiId(courseId)
  if (!course || course.lecturer_id !== user.id) return reply.code(404).send({detail:'Course not found'})
  const title=String((request.body as {title?:string})?.title ?? '').trim()
  if (!title || title.length>200) return reply.code(422).send({detail:'Exam title is required'})
  const {data,error}=await supabase.from('exams').insert({course_id:course.id,title,draft:emptyDraft(title)}).select('id,title,published_number,draft,edit_number').single()
  if(error) throw error
  return reply.code(201).send(data)
})

app.get('/api/lecturer/courses/:courseId/exams', async (request,reply) => {
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {courseId}=request.params as {courseId:string};const course=await courseByApiId(courseId)
  if(!course || course.lecturer_id!==user.id)return reply.code(404).send({detail:'Course not found'})
  const {data,error}=await supabase.from('exams').select('id,title,published_number').eq('course_id',course.id).order('created_at')
  if(error)throw error;return data
})

app.get('/api/lecturer/exams/:examId', async (request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {examId}=request.params as {examId:string};const exam=await examByApiId(examId)
  if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const course=await courseByApiId(String((await supabase.from('courses').select('api_id').eq('id',exam.course_id).single()).data?.api_id ?? ''))
  if(!course || course.lecturer_id!==user.id)return reply.code(404).send({detail:'Exam not found'})
  const frozen=!!exam.published && Date.parse(exam.published.opens_at ?? '9999-12-31')<=Date.now()
  if(exam.published){
    const {data:assignments,error}=await supabase.from('exam_assignments').select('profiles(api_id)').eq('exam_id',examId)
    if(error)throw error
    const students=(assignments??[]).map((row:any)=>row.profiles.api_id)
    return {...exam,draft:{...exam.draft,students},published:{...exam.published,students},frozen}
  }
  return {...exam, frozen}
})

app.delete('/api/lecturer/exams/:examId',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {examId}=request.params as {examId:string};const exam=await lecturerExam(examId,user.id)
  if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const {count,error:attemptError}=await supabase.from('attempts').select('id',{count:'exact',head:true}).eq('exam_id',examId)
  if(attemptError)throw attemptError
  if((count??0)>0)return reply.code(409).send({detail:'This exam has student attempts, so it cannot be deleted. Keep it to preserve grades and history.'})
  const result=exam.published_number===null
    ? await supabase.from('exams').delete().eq('id',exam.id).is('published',null).is('published_number',null).select('id').maybeSingle()
    : await supabase.from('exams').delete().eq('id',exam.id).eq('published_number',exam.published_number).select('id').maybeSingle()
  if(result.error){if(result.error.code==='23503')return reply.code(409).send({detail:'A student started this exam while it was being deleted. Refresh; exams with attempts cannot be deleted.'});throw result.error}
  if(!result.data)return reply.code(409).send({detail:'The exam changed while you were deleting it. Refresh and try again.'})
  return {ok:true}
})

app.put('/api/lecturer/exams/:examId', async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {examId}=request.params as {examId:string};const exam=await examByApiId(examId)
  if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const courseResult=await supabase.from('courses').select('lecturer_id').eq('id',exam.course_id).single()
  if(courseResult.error||courseResult.data.lecturer_id!==user.id)return reply.code(404).send({detail:'Exam not found'})
  const body=request.body as {edit_number?:number;draft?:Record<string,any>}
  if(body.edit_number!==exam.edit_number)return reply.code(409).send({detail:'Draft changed elsewhere. Reload before editing.'})
  const draft=body.draft
  if(!draft || !Array.isArray(draft.questions)||!Array.isArray(draft.students))return reply.code(422).send({detail:'Invalid exam draft'})
  if(exam.published && Date.parse(exam.published.opens_at??'9999-12-31')<=Date.now())return reply.code(409).send({detail:'Published exam is frozen'})
  const {data,error}=await supabase.from('exams').update({title:draft.title,draft,edit_number:exam.edit_number+1,updated_at:new Date().toISOString()}).eq('id',examId).eq('edit_number',exam.edit_number).select('*').maybeSingle()
  if(error)throw error;if(!data)return reply.code(409).send({detail:'Draft changed elsewhere'})
  return data
})

app.post('/api/lecturer/exams/:examId/publish',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {examId}=request.params as {examId:string};const exam=await examByApiId(examId)
  if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const {data:course}=await supabase.from('courses').select('lecturer_id').eq('id',exam.course_id).single()
  if(course?.lecturer_id!==user.id)return reply.code(404).send({detail:'Exam not found'})
  if((request.body as any)?.edit_number!==exam.edit_number)return reply.code(409).send({detail:'Draft changed elsewhere'})
  const d=exam.draft;const now=Date.now()
  const opensAt=Date.parse(String(d.opens_at??''));const closesAt=Date.parse(String(d.closes_at??''))
  const questions=Array.isArray(d.questions)?d.questions:[];const students=Array.isArray(d.students)?d.students:[];const refs=Array.isArray(d.reference_versions)?d.reference_versions:[]
  const invalidQuestion=questions.some((q:any)=>{if(!q||typeof q.stem!=='string'||!q.stem.trim()||!Array.isArray(q.topics)||!q.topics.length||q.topics.some((x:any)=>typeof x!=='string'||!x.trim())||(q.type!==undefined&&!['mcq','numerical','written'].includes(q.type))||(q.points!==undefined&&(!Number.isInteger(q.points)||q.points<1||q.points>100)))return true;const type=questionType(q);if(type==='mcq')return !Array.isArray(q.options)||q.options.length<2||q.options.some((x:any)=>typeof x!=='string'||!x.trim())||!Number.isInteger(q.correct)||q.correct<0||q.correct>=q.options.length;return typeof q.expected_answer!=='string'||!q.expected_answer.trim()||typeof q.rubric!=='string'||!q.rubric.trim()})
  const invalidAssignments=!students.length||students.some((id:any)=>!Number.isInteger(Number(id))||Number(id)<1)||new Set(students.map(Number)).size!==students.length
  const invalidReferences=refs.some((id:any)=>!Number.isInteger(Number(id))||Number(id)<1)||new Set(refs.map(Number)).size!==refs.length
  if(typeof d.title!=='string'||!d.title.trim()||d.title.length>200||!d.instructions?.trim()||!d.rules?.trim()||!Number.isInteger(Number(d.duration))||Number(d.duration)<1||Number(d.duration)>600||invalidAssignments||!questions.length||questions.length>200||invalidQuestion||invalidReferences||!Number.isFinite(opensAt)||!Number.isFinite(closesAt)||opensAt<=now||closesAt<=opensAt)return reply.code(422).send({detail:'Complete exam rules, future schedule, student assignments, and valid tagged questions before publishing'})
  const {data:assignedProfiles,error:assignedError}=await supabase.from('profiles').select('id,api_id,role').in('api_id',students.map(Number))
  if(assignedError)throw assignedError
  if(assignedProfiles.length!==students.length||assignedProfiles.some((p:any)=>p.role!=='student'))return reply.code(422).send({detail:'One or more assigned student profiles do not exist'})
  const {data:enrolled,error:enrolError}=await supabase.from('course_enrolments').select('student_id').eq('course_id',exam.course_id).in('student_id',assignedProfiles.map(p=>p.id))
  if(enrolError)throw enrolError
  if((enrolled??[]).length!==assignedProfiles.length)return reply.code(422).send({detail:'All assigned students must be enrolled in this course'})
  const refIds=(d.reference_versions??[]).map(Number)
  if(refIds.length){const {data:refs,error:refError}=await supabase.from('course_documents').select('api_id').eq('course_id',exam.course_id).in('api_id',refIds);if(refError)throw refError;if(refs.length!==new Set(refIds).size)return reply.code(422).send({detail:'One or more selected PDF versions do not belong to this course'})}
  const {data,error}=await supabase.rpc('publish_exam',{p_exam_id:Number(examId),p_expected_edit_number:exam.edit_number,p_student_ids:assignedProfiles.map(p=>p.id)})
  if(error){if(error.message.includes('draft_changed'))return reply.code(409).send({detail:'Draft changed elsewhere'});if(error.message.includes('exam_frozen'))return reply.code(409).send({detail:'Published exam is frozen'});throw error}
  return data
})

async function studentExam(examId:string,userId:string){
  const {data:assignment,error:assignmentError}=await supabase.from('exam_assignments').select('exam_id').eq('exam_id',examId).eq('student_id',userId).maybeSingle()
  if(assignmentError)throw assignmentError;if(!assignment)return null
  return examByApiId(examId)
}
function examAvailability(d:any){const now=Date.now();if(now<Date.parse(d.opens_at))return 'upcoming';if(now>=Date.parse(d.closes_at))return 'closed';return 'open'}
const manualGradesKey = '__openbook_manual_grades'
const questionType = (question:any) => question.type === 'written' || question.type === 'numerical' ? question.type : 'mcq'
const questionPoints = (question:any) => Number.isInteger(Number(question.points)) && Number(question.points) >= 1 && Number(question.points) <= 100 ? Number(question.points) : 1
const isManualQuestion = (question:any) => questionType(question) !== 'mcq'
function attemptShape(a:any,d:any){const responses=Object.fromEntries(Object.entries(a.responses??{}).filter(([key])=>key!==manualGradesKey));return {id:a.id,deadline:a.deadline,server_time:new Date().toISOString(),revision:a.revision,responses,scratchpad:a.scratchpad,final_reason:a.final_reason,finalized_at:a.finalized_at,questions:(d.questions??[]).map((q:any)=>({type:questionType(q),stem:q.stem,options:q.options??[],points:questionPoints(q)}))}}
app.get('/api/student/exams',async(request)=>{
  const user=await currentUser(request);requireRole(user,'student')
  const {data:assignments,error}=await supabase.from('exam_assignments').select('exam_id').eq('student_id',user.id);if(error)throw error
  const rows=await Promise.all(assignments.map(x=>examByApiId(String(x.exam_id))))
  return rows.filter((x:any)=>x?.published).map((x:any)=>({id:x.id,title:x.published.title,availability:examAvailability(x.published),duration:x.published.duration,opens_at:x.published.opens_at,closes_at:x.published.closes_at}))
})
app.get('/api/student/exams/:examId',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string}
  const exam=await studentExam(examId,user.id);if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const d=exam.published
  const out={id:exam.id,title:d.title,availability:examAvailability(d),instructions:d.instructions,rules:d.rules,duration:d.duration,calculator:d.calculator,opens_at:d.opens_at,closes_at:d.closes_at}
  if((d.pre_release && Date.now()<Date.parse(d.opens_at))||examAvailability(d)==='open')Object.assign(out,{pre_release:true})
  return out
})
app.get('/api/student/exams/:examId/attempt',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string}
  const exam=await studentExam(examId,user.id);if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data,error}=await supabase.from('attempts').select('*').eq('exam_id',examId).eq('student_id',user.id).maybeSingle();if(error)throw error
  if(!data)return reply.code(404).send({detail:'No attempt started'})
  if(!data.final_reason && Date.now()>=Date.parse(data.deadline))return await finalizeAttempt(data,exam.published,'expired')
  return attemptShape(data,exam.published)
})
app.post('/api/student/exams/:examId/start',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string}
  const exam=await studentExam(examId,user.id);if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  if(examAvailability(exam.published)!=='open')return reply.code(403).send({detail:'Exam is not open'})
  const existing=await supabase.from('attempts').select('*').eq('exam_id',examId).eq('student_id',user.id).maybeSingle()
  if(existing.error)throw existing.error
  if(existing.data){if(!existing.data.final_reason&&Date.now()>=Date.parse(existing.data.deadline))return finalizeAttempt(existing.data,exam.published,'expired');return attemptShape(existing.data,exam.published)}
  const deadline=new Date(Math.min(Date.now()+Number(exam.published.duration)*60000,Date.parse(exam.published.closes_at))).toISOString()
  const {data,error}=await supabase.from('attempts').insert({exam_id:Number(examId),student_id:user.id,deadline}).select('*').single()
  if(error){const retry=await supabase.from('attempts').select('*').eq('exam_id',examId).eq('student_id',user.id).single();if(retry.error)throw error;return attemptShape(retry.data,exam.published)}
  return attemptShape(data,exam.published)
})
app.post('/api/student/exams/:examId/tab-switches',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string}
  const eventType=(request.body as {event_type?:string}|undefined)?.event_type??'tab_switch'
  if(eventType!=='tab_switch'&&eventType!=='fullscreen_exit')return reply.code(422).send({detail:'Invalid exam activity event'})
  const exam=await studentExam(examId,user.id);if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data:attempt,error:attemptError}=await supabase.from('attempts').select('id,deadline,final_reason').eq('exam_id',examId).eq('student_id',user.id).maybeSingle()
  if(attemptError)throw attemptError
  if(!attempt||attempt.final_reason||Date.now()>=Date.parse(attempt.deadline))return reply.code(409).send({detail:'No active exam attempt'})
  const {data,error}=await supabase.from('exam_tab_switch_events').insert({exam_id:Number(examId),attempt_id:attempt.id,student_id:user.id,event_type:eventType}).select('id,occurred_at').single()
  if(error)throw error
  return reply.code(201).send(data)
})
async function finalizeAttempt(attempt:any,d:any,reason:'submitted'|'expired'){
  const hasManual=(d.questions??[]).some(isManualQuestion)
  const score=hasManual?null:(d.questions??[]).reduce((n:number,q:any,i:number)=>n+(attempt.responses?.[i]?.answer===q.correct?questionPoints(q):0),0)
  const {data,error}=await supabase.from('attempts').update({final_reason:reason,finalized_at:new Date().toISOString(),score,revision:attempt.revision+1}).eq('id',attempt.id).eq('revision',attempt.revision).is('final_reason',null).select('*').maybeSingle()
  if(error)throw error
  if(data){notifyExamAttemptCompleted(Number(attempt.exam_id));return attemptShape(data,d)}
  const latest=await supabase.from('attempts').select('*').eq('id',attempt.id).single();if(latest.error)throw latest.error
  if(latest.data.final_reason)return attemptShape(latest.data,d)
  return finalizeAttempt(latest.data,d,reason)
}
function manualGradesFor(attempt:any){return attempt.responses?.[manualGradesKey]??{}}
function allManualQuestionsGraded(attempt:any,d:any){const grades=manualGradesFor(attempt);return (d.questions??[]).every((q:any,position:number)=>!isManualQuestion(q)||Number.isFinite(grades[String(position)]?.score))}
function automaticScore(attempt:any,d:any){return (d.questions??[]).reduce((sum:number,q:any,position:number)=>sum+(!isManualQuestion(q)&&attempt.responses?.[position]?.answer===q.correct?questionPoints(q):0),0)}
async function saveAttempt(request:import('fastify').FastifyRequest,reply:import('fastify').FastifyReply,kind:'question'|'scratchpad'){
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string}
  const exam=await studentExam(examId,user.id);if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data:attempt,error}=await supabase.from('attempts').select('*').eq('exam_id',examId).eq('student_id',user.id).maybeSingle();if(error)throw error
  if(!attempt)return reply.code(404).send({detail:'Attempt not found'})
  if(attempt.final_reason)return reply.code(409).send({detail:'Attempt is finalized'})
  if(Date.now()>=Date.parse(attempt.deadline)){await finalizeAttempt(attempt,exam.published,'expired');return reply.code(409).send({detail:'Attempt deadline passed'})}
  const body=request.body as any
  if(body.revision!==attempt.revision)return reply.code(409).send({detail:'Attempt changed elsewhere. Reload saved work.'})
  let responses=attempt.responses;let scratchpad=attempt.scratchpad
  if(kind==='question'){
    const {position}=request.params as {position:string};const p=Number(position);const q=exam.published.questions?.[p]
    if(!q)return reply.code(404).send({detail:'Question not found'})
    const type=questionType(q)
    if(type==='mcq'&&body.answer!==null&&(!Number.isInteger(body.answer)||body.answer<0||body.answer>=(q.options??[]).length))return reply.code(422).send({detail:'Invalid answer'})
    if(type==='numerical'&&body.answer!==null&&(typeof body.answer!=='string'||body.answer.length>100||!Number.isFinite(Number(body.answer))))return reply.code(422).send({detail:'Enter a valid numerical answer'})
    if(type==='numerical'&&body.work!==undefined&&(typeof body.work!=='string'||body.work.length>12000))return reply.code(422).send({detail:'Working must be under 12,000 characters'})
    if(type==='written'&&body.answer!==null&&(typeof body.answer!=='string'||body.answer.length>12000))return reply.code(422).send({detail:'Written answers must be under 12,000 characters'})
    if(typeof body.flagged!=='boolean')return reply.code(422).send({detail:'Flag state is required'})
    responses={...responses,[p]:{answer:body.answer,flagged:body.flagged,...(type==='numerical'?{work:body.work??''}:{})}}
  }else{
    if(typeof body.scratchpad!=='string'||body.scratchpad.length>20000)return reply.code(422).send({detail:'Invalid scratchpad'})
    scratchpad=body.scratchpad
  }
  const {data:updated,error:updateError}=await supabase.from('attempts').update({responses,scratchpad,revision:attempt.revision+1}).eq('id',attempt.id).eq('revision',attempt.revision).is('final_reason',null).select('*').maybeSingle()
  if(updateError)throw updateError;if(!updated)return reply.code(409).send({detail:'Attempt changed elsewhere; retry saving'})
  return attemptShape(updated,exam.published)
}
app.put('/api/student/exams/:examId/attempt/questions/:position',(req,reply)=>saveAttempt(req,reply,'question'))
app.put('/api/student/exams/:examId/attempt/scratchpad',(req,reply)=>saveAttempt(req,reply,'scratchpad'))
app.post('/api/student/exams/:examId/attempt/submit',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string};const exam=await studentExam(examId,user.id)
  if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data:attempt,error}=await supabase.from('attempts').select('*').eq('exam_id',examId).eq('student_id',user.id).single();if(error)throw error
  if(attempt.final_reason)return attemptShape(attempt,exam.published)
  if((request.body as any)?.revision!==attempt.revision)return reply.code(409).send({detail:'Attempt changed elsewhere'})
  if(Date.now()>=Date.parse(attempt.deadline)){return finalizeAttempt(attempt,exam.published,'expired')}
  return finalizeAttempt(attempt,exam.published,'submitted')
})

async function enrolStudent(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) {
  const user = await currentUser(request)
  requireRole(user, 'lecturer')
  const { courseId } = request.params as { courseId: string }
  const body = request.body as { username?: string; studentEmail?: string; section?: string } | undefined
  const studentUsername = body?.username?.trim()
  const studentEmail = body?.studentEmail?.trim().toLowerCase()
  const section = body?.section ?? 'A'
  if ((!studentUsername && !studentEmail) || (studentUsername?.length ?? 0) > 120 || (studentEmail?.length ?? 0) > 320) {
    return reply.code(422).send({ detail: 'A student username is required' })
  }
  if (studentUsername && !/^[a-zA-Z0-9._-]{1,120}$/.test(studentUsername)) return reply.code(422).send({ detail: 'Use a username with letters, numbers, dots, underscores, or hyphens' })
  if (!['A', 'B', 'C', 'D'].includes(section)) return reply.code(422).send({ detail: 'Choose section A, B, C, or D' })

  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('id, lecturer_id')
    .eq('api_id', courseId)
    .maybeSingle()
  if (courseError) throw courseError
  if (!course) return reply.code(404).send({ detail: 'Course not found' })
  if (course.lecturer_id !== user.id) return reply.code(404).send({ detail: 'Course not found' })

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, role, display_name, username, api_id')
    .ilike('username', studentUsername ?? '')
    .maybeSingle()
  if (profileError) throw profileError
  if (!profile || profile.role !== 'student') {
    return reply.code(404).send({ detail: 'Student profile not found. Check the username.' })
  }

  const { error: enrolmentError } = await supabase
    .from('course_enrolments')
    .upsert({ course_id: course.id, student_id: profile.id, section }, { onConflict: 'course_id,student_id' })
  if (enrolmentError) throw enrolmentError
  return reply.code(201).send({ studentId: profile.api_id, username: profile.username, displayName: profile.display_name, section })
}

app.post('/api/courses/:courseId/enroll', enrolStudent)
app.post('/api/courses/:courseId/enrolments', enrolStudent)

app.post('/api/courses/:courseId/enrollments/import', async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {courseId}=request.params as {courseId:string}
  const course=await courseByApiId(courseId)
  if(!course||course.lecturer_id!==user.id)return reply.code(404).send({detail:'Course not found'})
  const bytes=request.body
  if(!Buffer.isBuffer(bytes)||bytes.length<4||bytes.length>5*1024*1024||bytes[0]!==0x50||bytes[1]!==0x4b)return reply.code(415).send({detail:'Upload a valid .xlsx Excel workbook up to 5 MB.'})
  let sheet
  try{sheet=await readSheet(bytes)}catch{return reply.code(422).send({detail:'Could not read the Excel workbook. Check that it is a valid .xlsx file.'})}
  if(!sheet.length)return reply.code(422).send({detail:'The workbook has no worksheet data.'})
  if(sheet.length>501)return reply.code(413).send({detail:'A single upload can contain up to 500 students.'})
  const headers=new Map<string,number>()
  sheet[0].forEach((cell,column)=>headers.set(String(cell??'').toLowerCase().replace(/[^a-z0-9]/g,''),column))
  const usernameColumn=headers.get('username')??headers.get('studentusername')??headers.get('loginusername')
  const sectionColumn=headers.get('section')??headers.get('studentsection')
  if(usernameColumn===undefined||sectionColumn===undefined)return reply.code(422).send({detail:'Add header columns named Username and Section to the first worksheet.'})
  const rows:{row:number;username:string;section:string}[]=[]
  const errors:{row:number;username:string;message:string}[]=[]
  const seen=new Set<string>()
  for(let rowIndex=1;rowIndex<sheet.length;rowIndex++){
    const row=sheet[rowIndex]
    const rowNumber=rowIndex+1
    const username=String(row[usernameColumn]??'').trim()
    const section=String(row[sectionColumn]??'').trim().toUpperCase().replace(/^SECTION\s*/,'')
    if(!username&&!section)continue
    if(!/^[a-zA-Z0-9._-]{1,120}$/.test(username)){errors.push({row:rowNumber,username,message:'Enter a valid student username.'});continue}
    if(!['A','B','C','D'].includes(section)){errors.push({row:rowNumber,username,message:'Section must be A, B, C, or D.'});continue}
    const key=username.toLowerCase()
    if(seen.has(key)){errors.push({row:rowNumber,username,message:'This username appears more than once in the sheet.'});continue}
    seen.add(key);rows.push({row:rowNumber,username,section})
  }
  if(!rows.length)return {enrolled:0,updated:0,unchanged:0,errors}
  const profiles:{id:string;api_id:number;role:string;username:string}[]=[]
  for(const row of rows){
    const escaped=row.username.replace(/[\\%_]/g,(character)=>'\\'+character)
    const {data:profile,error}=await supabase.from('profiles').select('id,api_id,role,username').ilike('username',escaped).maybeSingle()
    if(error)throw error
    if(!profile||profile.role!=='student'){errors.push({row:row.row,username:row.username,message:'Student account not found. Ask the student to create an account first.'});continue}
    profiles.push({...profile,role:profile.role,username:row.username})
  }
  if(!profiles.length)return {enrolled:0,updated:0,unchanged:0,errors}
  const studentIds=profiles.map((profile)=>profile.id)
  const {data:existing,error:existingError}=await supabase.from('course_enrolments').select('student_id,section').eq('course_id',course.id).in('student_id',studentIds)
  if(existingError)throw existingError
  const oldSections=new Map((existing??[]).map((entry:any)=>[entry.student_id,entry.section]))
  const sourceRows=new Map(rows.map((row)=>[row.username.toLowerCase(),row]))
  const enrollments=profiles.map((profile)=>({course_id:course.id,student_id:profile.id,section:sourceRows.get(profile.username.toLowerCase())!.section}))
  const {error:upsertError}=await supabase.from('course_enrolments').upsert(enrollments,{onConflict:'course_id,student_id'})
  if(upsertError)throw upsertError
  const enrolled=enrollments.filter((entry)=>!oldSections.has(entry.student_id)).length
  const updated=enrollments.filter((entry)=>oldSections.has(entry.student_id)&&oldSections.get(entry.student_id)!==entry.section).length
  const unchanged=enrollments.length-enrolled-updated
  return {enrolled,updated,unchanged,errors}
})

function referenceProjection(row:any){return {id:row.api_id,document_id:row.document_id,number:row.version_number,title:row.title,filename:row.original_filename,pages:row.page_count,size:Number(row.byte_size),status:row.status,folder:row.folder,topics:row.topics??[]}}
async function sendStoredPdf(storagePath:string,reply:import('fastify').FastifyReply){
  const {data,error}=await supabase.storage.from(PDF_BUCKET).download(storagePath)
  if(error)throw error
  const bytes=Buffer.from(await data.arrayBuffer())
  return reply.type('application/pdf').header('content-length',String(bytes.byteLength)).send(bytes)
}
async function ownedCourse(courseId:string,uid:string){const c=await courseByApiId(courseId);return c?.lecturer_id===uid?c:null}
app.get('/api/lecturer/courses/:courseId/references',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId}=request.params as {courseId:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data,error}=await supabase.from('course_documents').select('*').eq('course_id',course.id).order('created_at',{ascending:false});if(error)throw error
  return data.map(referenceProjection)
})
app.post('/api/lecturer/courses/:courseId/references',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId}=request.params as {courseId:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const query=request.query as {title?:string;filename?:string;folder?:string;document_id?:string}
  const bytes=request.body as Buffer
  if(!Buffer.isBuffer(bytes)||bytes.length<8||bytes.length>config.pdfMaxBytes||!isPdf(bytes))return reply.code(415).send({detail:'Upload a valid PDF file within the size limit'})
  const title=cleanTitle(query.title,query.filename??'Reference.pdf');const path=storagePath(String(course.api_id))
  let pageTexts:string[]
  try{pageTexts=await extractPdfPages(bytes)}catch(error){return reply.code(415).send({detail:error instanceof Error?error.message:'Unable to read PDF'})}
  const {error:uploadError}=await supabase.storage.from(PDF_BUCKET).upload(path,bytes,{contentType:'application/pdf',upsert:false});if(uploadError)throw uploadError
  const logical=Number(query.document_id)||undefined
  const prior=logical?await supabase.from('course_documents').select('version_number,logical_document_id,folder,topics').eq('document_id',logical).eq('course_id',course.id).order('version_number',{ascending:false}).limit(1).maybeSingle():{data:null,error:null}
  if(prior.error)throw prior.error
  if(logical&&!prior.data){await supabase.storage.from(PDF_BUCKET).remove([path]);return reply.code(404).send({detail:'Reference document not found'})}
  const insert={course_id:course.id,title,original_filename:query.filename??'upload.pdf',storage_path:path,uploaded_by:user.id,byte_size:bytes.length,folder:query.folder||prior.data?.folder||'General',topics:prior.data?.topics??[],status:pageTexts.some((t)=>t.trim())?'searchable':'view-only',page_count:pageTexts.length,version_number:(prior.data?.version_number??0)+1,...(prior.data?{document_id:prior.data.logical_document_id}:{})}
  const {data,error}=await supabase.from('course_documents').insert(insert).select('*').single()
  if(error){await supabase.storage.from(PDF_BUCKET).remove([path]);throw error}
  if(pageTexts.some((t)=>t.trim())){
    const indexed=await supabase.from('document_pages').insert(pageTexts.map((text_content,index)=>({document_id:data.id,page:index+1,text_content})))
    if(indexed.error){await supabase.from('course_documents').delete().eq('id',data.id);await supabase.storage.from(PDF_BUCKET).remove([path]);throw indexed.error}
  }
  return reply.code(201).send(referenceProjection(data))
})
app.put('/api/lecturer/courses/:courseId/references/documents/:documentId',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId,documentId}=request.params as {courseId:string;documentId:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const body=request.body as {folder?:string;topics?:string[]}
  const {data,error}=await supabase.from('course_documents').update({folder:body.folder,topics:body.topics??[]}).eq('course_id',course.id).eq('document_id',documentId).select('id').limit(1)
  if(error)throw error;if(!data?.length)return reply.code(404).send({detail:'Reference not found'});return {status:'ok'}
})
app.get('/api/lecturer/courses/:courseId/references/:versionId/file',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId,versionId}=request.params as {courseId:string;versionId:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data:doc,error}=await supabase.from('course_documents').select('storage_path').eq('course_id',course.id).eq('api_id',versionId).maybeSingle();if(error)throw error;if(!doc)return reply.code(404).send({detail:'Reference not found'})
  return sendStoredPdf(doc.storage_path,reply)
})
app.get('/api/lecturer/courses/:courseId/references/export-policy',async(request)=>{const user=await currentUser(request);requireRole(user,'lecturer');return {allowed:true}})
app.get('/api/lecturer/courses/:courseId/references/marks',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const course=await ownedCourse((request.params as any).courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data:docs,error:docsError}=await supabase.from('course_documents').select('id,api_id').eq('course_id',course.id);if(docsError)throw docsError;if(!docs.length)return []
  const {data,error}=await supabase.from('course_marks').select('document_id,page,name,pinned').eq('student_id',user.id).in('document_id',docs.map((d:any)=>d.id));if(error)throw error
  const ids=new Map(docs.map((d:any)=>[d.id,d.api_id]));return data.map((m:any)=>({version_id:ids.get(m.document_id),page:m.page,name:m.name,pinned:m.pinned}))
})
app.put('/api/lecturer/courses/:courseId/references/marks/:versionId/:page',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId,versionId,page}=request.params as {courseId:string;versionId:string;page:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data:doc,error:docError}=await supabase.from('course_documents').select('id,page_count').eq('course_id',course.id).eq('api_id',versionId).maybeSingle();if(docError)throw docError
  if(!doc)return reply.code(404).send({detail:'Reference not found'})
  const p=Number(page);const body=request.body as {name?:string;pinned?:boolean}
  if(!Number.isInteger(p)||p<1||(doc.page_count>0&&p>doc.page_count))return reply.code(422).send({detail:'Invalid PDF page'})
  const {error}=await supabase.from('course_marks').upsert({student_id:user.id,document_id:doc.id,page:p,name:(body.name??'').slice(0,100),pinned:body.pinned===true},{onConflict:'student_id,document_id,page'});if(error)throw error;return {status:'ok'}
})
app.delete('/api/lecturer/courses/:courseId/references/marks/:versionId/:page',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId,versionId,page}=request.params as {courseId:string;versionId:string;page:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data:doc,error:docError}=await supabase.from('course_documents').select('id').eq('course_id',course.id).eq('api_id',versionId).maybeSingle();if(docError)throw docError
  if(!doc)return reply.code(404).send({detail:'Reference not found'})
  const p=Number(page);if(!Number.isInteger(p)||p<1)return reply.code(422).send({detail:'Invalid PDF page'})
  const {error}=await supabase.from('course_marks').delete().eq('student_id',user.id).eq('document_id',doc.id).eq('page',p);if(error)throw error;return {status:'ok'}
})
app.get('/api/lecturer/courses/:courseId/references/search',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const course=await ownedCourse((request.params as any).courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data:docs,error:docsError}=await supabase.from('course_documents').select('*').eq('course_id',course.id).eq('status','searchable');if(docsError)throw docsError
  const query=request.query as {q?:string;offset?:string};const q=(query.q??'').trim().slice(0,160);if(!q)return []
  const {data,error}=await supabase.from('document_pages').select('document_id,page,text_content').in('document_id',docs.map((d:any)=>d.id)).textSearch('search_vector',q,{type:'plain',config:'simple'}).range(Math.max(0,Number(query.offset)||0),Math.max(0,Number(query.offset)||0)+29);if(error)throw error
  const byId=new Map(docs.map((d:any)=>[d.id,d]));return data.map((row:any)=>{const d:any=byId.get(row.document_id);return {...referenceProjection(d),page:row.page,snippet:String(row.text_content).slice(0,240)}})
})
app.post('/api/lecturer/courses/:courseId/references/:versionId/retry',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {courseId,versionId}=request.params as {courseId:string;versionId:string};const course=await ownedCourse(courseId,user.id)
  if(!course)return reply.code(404).send({detail:'Course not found'})
  const {data:doc,error}=await supabase.from('course_documents').select('id,storage_path').eq('course_id',course.id).eq('api_id',versionId).maybeSingle();if(error)throw error;if(!doc)return reply.code(404).send({detail:'Reference not found'})
  const {data:file,error:downloadError}=await supabase.storage.from(PDF_BUCKET).download(doc.storage_path);if(downloadError)throw downloadError
  let pages:string[];try{pages=await extractPdfPages(Buffer.from(await file.arrayBuffer()))}catch(e){await supabase.from('course_documents').update({status:'failed'}).eq('id',doc.id);return reply.code(422).send({detail:e instanceof Error?e.message:'Unable to index PDF'})}
  await supabase.from('document_pages').delete().eq('document_id',doc.id)
  if(pages.some(t=>t.trim())){const {error:indexError}=await supabase.from('document_pages').insert(pages.map((text_content,i)=>({document_id:doc.id,page:i+1,text_content})));if(indexError){await supabase.from('course_documents').update({status:'failed'}).eq('id',doc.id);throw indexError}}
  const {error:updateError}=await supabase.from('course_documents').update({page_count:pages.length,status:pages.some(t=>t.trim())?'searchable':'view-only'}).eq('id',doc.id);if(updateError)throw updateError
  return {status:pages.some(t=>t.trim())?'searchable':'view-only'}
})

async function allowedStudentRefs(examId:string,userId:string){
  const exam=await studentExam(examId,userId);if(!exam?.published)return null
  const d=exam.published;const availability=examAvailability(d)
  if(availability==='closed')return null
  if(availability==='upcoming'&&!d.pre_release)return null
  if(availability==='open'){
    const {data:attempt,error}=await supabase.from('attempts').select('id,deadline,final_reason').eq('exam_id',examId).eq('student_id',userId).maybeSingle();if(error)throw error
    if(!attempt||attempt.final_reason||Date.now()>Date.parse(attempt.deadline))return null
  }
  const ids=(d.reference_versions??[]).map(String)
  if(!ids.length)return []
  const {data,error}=await supabase.from('course_documents').select('*').in('api_id',ids);if(error)throw error
  return data
}
app.get('/api/student/exams/:examId/references',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string};const docs=await allowedStudentRefs(examId,user.id)
  if(docs===null)return reply.code(403).send({detail:'Reference access is not available'})
  return docs.map(referenceProjection)
})
app.get('/api/student/exams/:examId/references/export-policy',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const exam=await studentExam((request.params as any).examId,user.id)
  if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  return {allowed:exam.published.allow_reference_export===true}
})
app.get('/api/student/exams/:examId/references/:versionId/file',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId,versionId}=request.params as {examId:string;versionId:string};const docs=await allowedStudentRefs(examId,user.id)
  const doc=docs?.find((x:any)=>String(x.api_id)===versionId);if(!doc)return reply.code(403).send({detail:'Reference is not permitted for this exam'})
  return sendStoredPdf(doc.storage_path,reply)
})
app.get('/api/student/exams/:examId/references/marks',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string};const docs=await allowedStudentRefs(examId,user.id)
  if(docs===null)return reply.code(403).send({detail:'Reference access is not available'})
  if(!docs.length)return []
  const {data,error}=await supabase.from('course_marks').select('document_id,page,name,pinned').eq('student_id',user.id).in('document_id',docs.map((x:any)=>x.id));if(error)throw error
  const ids=new Map(docs.map((x:any)=>[x.id,x.api_id]));return data.map((x:any)=>({version_id:ids.get(x.document_id),page:x.page,name:x.name,pinned:x.pinned}))
})
app.put('/api/student/exams/:examId/references/marks/:versionId/:page',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId,versionId,page}=request.params as {examId:string;versionId:string;page:string};const docs=await allowedStudentRefs(examId,user.id)
  const doc=docs?.find((x:any)=>String(x.api_id)===versionId);const p=Number(page);const body=request.body as {name?:string;pinned?:boolean}
  if(!doc)return reply.code(403).send({detail:'Reference is not permitted'})
  if(!Number.isInteger(p)||p<1||(doc.page_count>0&&p>doc.page_count))return reply.code(422).send({detail:'Invalid PDF page'})
  const {error}=await supabase.from('course_marks').upsert({student_id:user.id,document_id:doc.id,page:p,name:(body.name??'').slice(0,100),pinned:body.pinned===true},{onConflict:'student_id,document_id,page'});if(error)throw error;return {status:'ok'}
})
app.delete('/api/student/exams/:examId/references/marks/:versionId/:page',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId,versionId,page}=request.params as {examId:string;versionId:string;page:string};const docs=await allowedStudentRefs(examId,user.id);const doc=docs?.find((x:any)=>String(x.api_id)===versionId)
  if(!doc)return reply.code(403).send({detail:'Reference is not permitted'})
  const {error}=await supabase.from('course_marks').delete().eq('student_id',user.id).eq('document_id',doc.id).eq('page',Number(page));if(error)throw error;return {status:'ok'}
})
app.get('/api/student/exams/:examId/references/search',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string};const docs=await allowedStudentRefs(examId,user.id);if(docs===null)return reply.code(403).send({detail:'Reference access is not available'})
  const query=request.query as {q?:string;offset?:string};const q=(query.q??'').trim().slice(0,160);if(!q)return []
  const searchable=docs.filter((x:any)=>x.status==='searchable');if(!searchable.length)return []
  const {data,error}=await supabase.from('document_pages').select('document_id,page,text_content').in('document_id',searchable.map((x:any)=>x.id)).textSearch('search_vector',q,{type:'plain',config:'simple'}).range(Number(query.offset)||0,(Number(query.offset)||0)+29);if(error)throw error
  const byId=new Map(searchable.map((x:any)=>[x.id,x]));return data.map((row:any)=>{const d:any=byId.get(row.document_id);const text=String(row.text_content);return {id:d.api_id,document_id:d.document_id,number:d.version_number,title:d.title,filename:d.original_filename,pages:d.page_count,size:Number(d.byte_size),status:d.status,folder:d.folder,topics:d.topics,page:row.page,snippet:text.slice(0,240)}})
})
app.get('/api/student/exams/:examId/result',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'student');const {examId}=request.params as {examId:string};const exam=await studentExam(examId,user.id);if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data:attempt,error}=await supabase.from('attempts').select('*').eq('exam_id',examId).eq('student_id',user.id).maybeSingle();if(error)throw error
  if(!attempt)return {status:'not_started',released:false}
  const {data:release,error:releaseError}=await supabase.from('exam_releases').select('released_at').eq('exam_id',examId).maybeSingle();if(releaseError)throw releaseError
  if(!release)return {status:attempt.final_reason??'in_progress',released:false}
  if(!attempt.final_reason)return {status:'in_progress',released:true}
  const d=exam.published;return {status:attempt.final_reason,released:true,feedback:feedback(attempt,d,false)}
})

function feedback(attempt:any,d:any,lecturer=true){
  const grades=manualGradesFor(attempt)
  const questions=(d.questions??[]).map((q:any,position:number)=>{const type=questionType(q);const selected=attempt.responses?.[position]?.answer??null;const grade=grades[String(position)];const autoCorrect=type==='mcq'&&selected!==null&&selected===q.correct;const outcome=type==='mcq'?(selected===null?'unanswered':autoCorrect?'correct':'incorrect'):grade?'graded':'awaiting grading';return {position,type,stem:q.stem,options:q.options??[],correct:type==='mcq'?q.correct:null,selected,...(lecturer&&type==='numerical'?{work:attempt.responses?.[position]?.work??''}:{}),outcome,points:questionPoints(q),points_earned:type==='mcq'?(autoCorrect?questionPoints(q):0):(grade?.score??null),manual_feedback:grade?.feedback??'',explanation:q.explanation,...(lecturer&&isManualQuestion(q)?{expected_answer:q.expected_answer,rubric:q.rubric}:{})}})
  const score=attempt.score===null?null:Number(attempt.score);const maximum=questions.reduce((n:number,q:any)=>n+q.points,0)
  return {score,maximum,percentage:score===null?null:maximum?Math.round(100*score/maximum):0,correct:questions.filter((q:any)=>q.type==='mcq'&&q.outcome==='correct').length,incorrect:questions.filter((q:any)=>q.type==='mcq'&&q.outcome==='incorrect').length,unanswered:questions.filter((q:any)=>q.selected===null).length,questions}
}
async function lecturerExam(examId:string,userId:string){const exam=await examByApiId(examId);if(!exam)return null;const {data,error}=await supabase.from('courses').select('lecturer_id').eq('id',exam.course_id).single();if(error||data?.lecturer_id!==userId)return null;return exam}
app.post('/api/lecturer/exams/:examId/assignments',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer')
  const {examId}=request.params as {examId:string};const exam=await lecturerExam(examId,user.id)
  if(!exam?.published)return reply.code(404).send({detail:'Published exam not found'})
  const opensAt=Date.parse(exam.published.opens_at??'');const closesAt=Date.parse(exam.published.closes_at??'')
  if(!Number.isFinite(opensAt)||!Number.isFinite(closesAt)||Date.now()<opensAt||Date.now()>=closesAt)return reply.code(409).send({detail:'Students can be added here only while the published exam is open.'})
  const body=request.body as {students?:number[]}|undefined
  const studentIds=body?.students
  if(!Array.isArray(studentIds)||!studentIds.length||studentIds.some((id)=>!Number.isInteger(Number(id))||Number(id)<1)||new Set(studentIds.map(Number)).size!==studentIds.length)return reply.code(422).send({detail:'Select at least one valid student.'})
  const {data:profiles,error:profileError}=await supabase.from('profiles').select('id,api_id,role').in('api_id',studentIds.map(Number))
  if(profileError)throw profileError
  if(profiles.length!==studentIds.length||profiles.some((profile:any)=>profile.role!=='student'))return reply.code(422).send({detail:'One or more selected student accounts could not be found.'})
  const {data:enrolled,error:enrolmentError}=await supabase.from('course_enrolments').select('student_id').eq('course_id',exam.course_id).in('student_id',profiles.map((profile:any)=>profile.id))
  if(enrolmentError)throw enrolmentError
  if((enrolled??[]).length!==profiles.length)return reply.code(422).send({detail:'Enroll every selected student in this course first.'})
  const {data:existing,error:existingError}=await supabase.from('exam_assignments').select('student_id').eq('exam_id',examId)
  if(existingError)throw existingError
  const existingIds=new Set((existing??[]).map((assignment:any)=>assignment.student_id))
  const additions=profiles.filter((profile:any)=>!existingIds.has(profile.id))
  if(additions.length){
    const {error}=await supabase.from('exam_assignments').upsert(additions.map((profile:any)=>({exam_id:Number(examId),student_id:profile.id})),{onConflict:'exam_id,student_id',ignoreDuplicates:true})
    if(error)throw error
  }
  return {added:additions.length}
})
app.get('/api/lecturer/exams/:examId/results',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId}=request.params as {examId:string};const exam=await lecturerExam(examId,user.id);if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const d=exam.published;if(!d)return reply.code(409).send({detail:'Exam has not been published'})
  const [assignments,attempts,release]=await Promise.all([
    supabase.from('exam_assignments').select('student_id,profiles(username,api_id)').eq('exam_id',examId),
    supabase.from('attempts').select('*').eq('exam_id',examId),
    supabase.from('exam_releases').select('released_at').eq('exam_id',examId).maybeSingle(),
  ])
  if(assignments.error)throw assignments.error;if(attempts.error)throw attempts.error;if(release.error)throw release.error
  const attemptMap=new Map(attempts.data.map(a=>[a.student_id,a]));const finalized=attempts.data.filter(a=>a.final_reason);const graded=finalized.filter(a=>a.score!==null)
  const scoreList=graded.map(a=>Number(a.score));const average=scoreList.length?scoreList.reduce((a,b)=>a+b,0)/scoreList.length:null
  const maximum=(d.questions??[]).reduce((sum:number,q:any)=>sum+questionPoints(q),0)
  const assignedStudents=assignments.data.map((a:any)=>{const at=attemptMap.get(a.student_id);return {username:a.profiles.username,attempt_id:at?.id??null,final_reason:at?.final_reason??null,score:at?.score??null,maximum}})
  const offset=Math.max(0,Number((request.query as any)?.offset)||0)
  const questions=(d.questions??[]).map((q:any,position:number)=>{let correct=0,incorrect=0,unanswered=0;for(const a of finalized){const answer=a.responses?.[position]?.answer;if(answer===null||answer===undefined)unanswered++;else if(isManualQuestion(q)){const points=manualGradesFor(a)[String(position)]?.score;if(points===null||points===undefined)unanswered++;else if(points===questionPoints(q))correct++;else incorrect++}else if(answer===q.correct)correct++;else incorrect++}return {position,stem:q.stem,correct,incorrect,unanswered,total:finalized.length}})
  const grouped=(key:'topics'|'objectives')=>{const groups=new Map<string,{name:string;correct:number;total:number}>();for(let i=0;i<(d.questions??[]).length;i++){const q=d.questions[i];for(const name of q[key]??[]){const g=groups.get(name)??{name,correct:0,total:0};for(const a of finalized){g.total++;if(isManualQuestion(q)){const mark=manualGradesFor(a)[String(i)]?.score;if(mark===questionPoints(q))g.correct++}else if(a.responses?.[i]?.answer===q.correct)g.correct++}groups.set(name,g)}}return [...groups.values()]}
  const releaseBlock=Date.now()<Date.parse(d.closes_at)?'Results can be released after the exam closes.':attempts.data.some(a=>!a.final_reason)?'Finalize all started attempts before releasing results.':attempts.data.some(a=>a.final_reason&&!allManualQuestionsGraded(a,d))?'Grade every numerical and written response before releasing results.':null
  const distributions=new Map<number,number>();for(const a of graded)distributions.set(Number(a.score),(distributions.get(Number(a.score))??0)+1)
  return {title:d.title,version:exam.published_number,release:release.data,release_block:releaseBlock,totals:{assigned:assignments.data.length,started:attempts.data.length,finalized:finalized.length,graded:graded.length,submitted:finalized.filter(a=>a.final_reason==='submitted').length,expired:finalized.filter(a=>a.final_reason==='expired').length,average,highest:scoreList.length?Math.max(...scoreList):null,lowest:scoreList.length?Math.min(...scoreList):null},students:assignedStudents.slice(offset,offset+30),distribution:[...distributions].map(([score,students])=>({score,students})),questions,topics:grouped('topics'),objectives:grouped('objectives')}
})
app.get('/api/lecturer/exams/:examId/tab-switches',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId}=request.params as {examId:string}
  const exam=await lecturerExam(examId,user.id);if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const [attemptsResult,eventsResult]=await Promise.all([
    supabase.from('attempts').select('student_id').eq('exam_id',examId).not('final_reason','is',null),
    supabase.from('exam_tab_switch_events').select('student_id,occurred_at,event_type').eq('exam_id',examId).order('occurred_at',{ascending:false}),
  ])
  if(attemptsResult.error)throw attemptsResult.error
  if(eventsResult.error)throw eventsResult.error
  const completedIds=new Set((attemptsResult.data??[]).map((attempt:any)=>attempt.student_id))
  const counts=new Map<string,{tab_switches:number;fullscreen_exits:number}>([...completedIds].map((id)=>[id,{tab_switches:0,fullscreen_exits:0}]))
  for(const event of eventsResult.data??[]){
    const entry=counts.get(event.student_id)
    if(!entry)continue
    if(event.event_type==='fullscreen_exit')entry.fullscreen_exits++
    else entry.tab_switches++
    counts.set(event.student_id,entry)
  }
  const studentIds=[...completedIds]
  const {data:profiles, error:profileError}=studentIds.length?await supabase.from('profiles').select('id,username').in('id',studentIds):{data:[],error:null}
  if(profileError)throw profileError
  const usernames=new Map((profiles??[]).map((profile:any)=>[profile.id,profile.username]))
  return {students:[...counts].map(([id,activity])=>({student:usernames.get(id)??'Student',...activity})).sort((a,b)=>(b.tab_switches+b.fullscreen_exits)-(a.tab_switches+a.fullscreen_exits)||a.student.localeCompare(b.student))}
})
app.get('/api/lecturer/exams/:examId/tab-switches/stream',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId}=request.params as {examId:string}
  const exam=await lecturerExam(examId,user.id);if(!exam)return reply.code(404).send({detail:'Exam not found'})
  const id=Number(examId);const response=reply.raw
  reply.hijack()
  response.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'})
  response.write(': connected\n\n')
  const clients=examActivityClients.get(id)??new Set<ServerResponse>()
  clients.add(response);examActivityClients.set(id,clients)
  const heartbeat=setInterval(()=>response.write(': keep-alive\n\n'),20_000)
  heartbeat.unref()
  response.on('close',()=>{
    clearInterval(heartbeat);clients.delete(response)
    if(!clients.size)examActivityClients.delete(id)
  })
})
app.get('/api/lecturer/exams/:examId/results/attempts/:attemptId',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId,attemptId}=request.params as {examId:string;attemptId:string};const exam=await lecturerExam(examId,user.id)
  if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data,error}=await supabase.from('attempts').select('*').eq('id',attemptId).eq('exam_id',examId).single();if(error)throw error
  return feedback(data,exam.published,true)
})
app.put('/api/lecturer/exams/:examId/results/attempts/:attemptId/grade',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId,attemptId}=request.params as {examId:string;attemptId:string};const exam=await lecturerExam(examId,user.id)
  if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  const {data:release,error:releaseError}=await supabase.from('exam_releases').select('exam_id').eq('exam_id',examId).maybeSingle();if(releaseError)throw releaseError
  if(release)return reply.code(409).send({detail:'Results have already been released; grades are locked.'})
  const {data:attempt,error:attemptError}=await supabase.from('attempts').select('*').eq('id',attemptId).eq('exam_id',examId).single();if(attemptError)throw attemptError
  if(!attempt.final_reason)return reply.code(409).send({detail:'The student must submit before grading.'})
  const body=request.body as {grades?:{position:number;score:number;feedback?:string}[]}
  const manualPositions=(exam.published.questions??[]).flatMap((q:any,position:number)=>isManualQuestion(q)?[position]:[])
  if(!Array.isArray(body?.grades)||body.grades.length!==manualPositions.length)return reply.code(422).send({detail:'Submit a score for every written and numerical question.'})
  const positions=new Set<number>();const grades={...manualGradesFor(attempt)}
  for(const grade of body.grades){const position=Number(grade.position);const q=exam.published.questions[position];if(!manualPositions.includes(position)||positions.has(position)||!Number.isFinite(grade.score)||grade.score<0||grade.score>questionPoints(q)||typeof(grade.feedback??'')!=='string'||(grade.feedback??'').length>4000)return reply.code(422).send({detail:'Check each manual score and feedback.'});positions.add(position);grades[String(position)]={score:Number(grade.score),feedback:(grade.feedback??'').trim(),graded_by:user.id,graded_at:new Date().toISOString()}}
  const complete=manualPositions.every((position:number)=>Number.isFinite(grades[String(position)]?.score))
  const score=complete?automaticScore(attempt,exam.published)+manualPositions.reduce((sum:number,position:number)=>sum+Number(grades[String(position)].score),0):null
  const responses={...(attempt.responses??{}),[manualGradesKey]:grades}
  const {data,error}=await supabase.from('attempts').update({responses,score,revision:attempt.revision+1}).eq('id',attempt.id).eq('revision',attempt.revision).select('*').maybeSingle()
  if(error)throw error;if(!data)return reply.code(409).send({detail:'The attempt changed. Reload the grade form and try again.'})
  return feedback(data,exam.published,true)
})
app.post('/api/lecturer/exams/:examId/results/release',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId}=request.params as {examId:string};const exam=await lecturerExam(examId,user.id)
  if(!exam?.published)return reply.code(404).send({detail:'Exam not found'})
  if(Date.now()<Date.parse(exam.published.closes_at))return reply.code(409).send({detail:'Exam has not closed'})
  const {data:attempts,error:attemptError}=await supabase.from('attempts').select('id,final_reason').eq('exam_id',examId);if(attemptError)throw attemptError
  if(attempts.some(a=>!a.final_reason))return reply.code(409).send({detail:'Finalize all started attempts before releasing'})
  const {data:gradedAttempts,error:gradedError}=await supabase.from('attempts').select('*').eq('exam_id',examId);if(gradedError)throw gradedError
  if(gradedAttempts.some(a=>!allManualQuestionsGraded(a,exam.published)))return reply.code(409).send({detail:'Grade every numerical and written response before releasing'})
  const {data,error}=await supabase.from('exam_releases').upsert({exam_id:Number(examId),released_by:user.id},{onConflict:'exam_id',ignoreDuplicates:true}).select('released_at').single()
  if(error){const existing=await supabase.from('exam_releases').select('released_at').eq('exam_id',examId).single();if(existing.error)throw error;return existing.data}
  return data
})

app.get('/api/lecturer/exams/:examId/assistance',async(request,reply)=>{const user=await currentUser(request);requireRole(user,'lecturer');if(!await lecturerExam((request.params as any).examId,user.id))return reply.code(404).send({detail:'Exam not found'});return {provider:config.geminiApiKey?'gemini':'disabled'}})
const aiRequestTimes=new Map<string,number[]>()
app.post('/api/lecturer/exams/:examId/assistance/question',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId}=request.params as {examId:string}
  if(!await lecturerExam(examId,user.id))return reply.code(404).send({detail:'Exam not found'})
  if(!config.geminiApiKey)return reply.code(503).send({detail:'AI is not configured. Add GEMINI_API_KEY to the backend environment.'})
  const now=Date.now();const recent=(aiRequestTimes.get(user.id)??[]).filter((time)=>now-time<60_000);if(recent.length>=8)return reply.code(429).send({detail:'AI question generation limit reached. Try again in a minute.'});recent.push(now);aiRequestTimes.set(user.id,recent)
  const body=request.body as {topic?:string;objective?:string;type?:string;difficulty?:string;context?:string;skill?:string}
  const topic=body?.topic?.trim();const objective=body?.objective?.trim();const type=body?.type
  const context=body?.context?.trim();const difficulty=body?.difficulty?.trim()??'Intermediate';const skill=body?.skill?.trim()??''
  if(!topic||topic.length>160||!objective||objective.length>240||!context||context.length>600||!['mcq','numerical','written'].includes(String(type)))return reply.code(422).send({detail:'Enter a topic, learning objective, real-world context, and valid question type.'})
  const schema={type:'object',additionalProperties:false,properties:{type:{type:'string',enum:['mcq','numerical','written']},stem:{type:'string'},options:{type:'array',items:{type:'string'}},correct:{type:'integer'},points:{type:'integer'},expected_answer:{type:'string'},rubric:{type:'string'},explanation:{type:'string'},topics:{type:'array',items:{type:'string'}},objectives:{type:'array',items:{type:'string'}}},required:['type','stem','options','correct','points','expected_answer','rubric','explanation','topics','objectives']}
  const prompt={topic,objective,type,difficulty,context,skill}
  let response:Response
  try{
    response=await fetch('https://generativelanguage.googleapis.com/v1beta/interactions',{method:'POST',headers:{'x-goog-api-key':config.geminiApiKey,'content-type':'application/json'},signal:AbortSignal.timeout(45_000),body:JSON.stringify({model:config.geminiModel,store:false,system_instruction:'Create one technically sound, real-world, application-level examination question for a lecturer. Focus on applying the stated learning objective in the stated context. Do not make up unsupported facts. Keep the question fair and self-contained. Provide a marking rubric and expected answer for numerical or written questions. For MCQ provide four plausible options and one correct option index. All generated content is a draft for human review; never claim that correctness is guaranteed.',input:JSON.stringify(prompt),generation_config:{max_output_tokens:1400},response_format:{type:'text',mime_type:'application/json',schema}})})
  }catch(error){
    const failure=error as Error&{cause?:Error&{code?:string}}
    request.log.warn({errorName:failure.name,causeCode:failure.cause?.code},'Could not connect to Gemini')
    const detail=failure.name==='TimeoutError'?'Gemini took too long to respond. Try again.':'The backend could not reach Gemini. Check the backend internet connection and try again.'
    return reply.code(502).send({detail})
  }
  if(!response.ok){
    const providerError:any=await response.json().catch(()=>undefined)
    const providerMessage=typeof providerError?.error?.message==='string'?providerError.error.message.slice(0,240):''
    request.log.warn({status:response.status,providerCode:providerError?.error?.status??providerError?.error?.code,message:providerMessage},'Gemini question generation request failed')
    const detail=response.status===401||response.status===403?'Gemini rejected the API key. Check GEMINI_API_KEY in backend/.env, then restart the backend.':response.status===404?'Gemini model not found. Set GEMINI_MODEL to a model available to your Google AI Studio project.':response.status===429?'Gemini usage limit reached. Check the project’s quota and billing in Google AI Studio.':response.status===503?'Gemini is temporarily busy. Wait a little and try generating the question again.':response.status===400?`Gemini rejected the request${providerMessage?`: ${providerMessage}`:''}.`:'Gemini could not generate a question. Check the backend terminal for its error status.'
    return reply.code(502).send({detail})
  }
  const result:any=await response.json().catch(()=>undefined)
  if(!result)return reply.code(502).send({detail:'Gemini returned an unreadable response. Try again.'})
  const outputText=typeof result.output_text==='string'?result.output_text:result.steps?.flatMap((step:any)=>step.content??[]).find((part:any)=>part.type==='text')?.text
  if(typeof outputText!=='string')return reply.code(502).send({detail:'AI returned no question draft. Try again.'})
  let question:any
  try{question=JSON.parse(outputText)}catch{return reply.code(502).send({detail:'AI returned an invalid question draft. Try again.'})}
  const validType=question?.type===type
  const validCommon=typeof question?.stem==='string'&&question.stem.trim().length>0&&Number.isInteger(question.points)&&question.points>=1&&question.points<=100&&Array.isArray(question.topics)&&question.topics.length>0
  const validTypeSpecific=type==='mcq'?Array.isArray(question.options)&&question.options.length>=2&&question.options.every((option:any)=>typeof option==='string'&&option.trim())&&Number.isInteger(question.correct)&&question.correct>=0&&question.correct<question.options.length:typeof question.expected_answer==='string'&&question.expected_answer.trim()&&typeof question.rubric==='string'&&question.rubric.trim()
  if(!validType||!validCommon||!validTypeSpecific)return reply.code(502).send({detail:'AI draft did not pass validation. Try again.'})
  return {provider:'gemini',question:{...question,topics:[topic,...(question.topics.filter((name:string)=>name.toLowerCase()!==topic.toLowerCase()))],objectives:objective?[objective,...(question.objectives??[]).filter((name:string)=>name.toLowerCase()!==objective.toLowerCase())]:[]}}
})

app.post('/api/lecturer/exams/:examId/assistance/guidance',async(request,reply)=>{
  const user=await currentUser(request);requireRole(user,'lecturer');const {examId}=request.params as {examId:string}
  const exam=await lecturerExam(examId,user.id)
  if(!exam)return reply.code(404).send({detail:'Exam not found'})
  if(!config.geminiApiKey)return reply.code(503).send({detail:'AI is not configured. Add GEMINI_API_KEY to the backend environment.'})
  const now=Date.now();const recent=(aiRequestTimes.get(user.id)??[]).filter((time)=>now-time<60_000);if(recent.length>=8)return reply.code(429).send({detail:'AI request limit reached. Try again in a minute.'});recent.push(now);aiRequestTimes.set(user.id,recent)
  const body=request.body as {description?:string;context?:{title?:string;duration?:number|null;questionTypes?:string[];selectedReferenceIds?:number[]}}
  const description=body?.description?.trim();const context=body?.context
  if(!description||description.length>1000||!context||typeof context.title!=='string'||context.title.length>200||!(context.duration===null||Number.isInteger(context.duration))||!Array.isArray(context.questionTypes)||context.questionTypes.length>10||context.questionTypes.some((type)=>!['mcq','numerical','written'].includes(type))||!Array.isArray(context.selectedReferenceIds)||context.selectedReferenceIds.length>100||context.selectedReferenceIds.some((id)=>!Number.isInteger(id)||id<1))return reply.code(422).send({detail:'Describe the exam in up to 1,000 characters and retry.'})
  const {data:course,error:courseError}=await supabase.from('courses').select('name').eq('id',exam.course_id).single();if(courseError)throw courseError
  let permittedPdfs:string[]=[]
  if(context.selectedReferenceIds.length){
    const {data:resources,error:resourceError}=await supabase.from('course_documents').select('title,api_id').eq('course_id',exam.course_id).in('api_id',context.selectedReferenceIds)
    if(resourceError)throw resourceError
    permittedPdfs=(resources??[]).map((resource:any)=>resource.title)
  }
  const prompt={lecturer_description:description,exam:{course:course.name,title:context.title,duration_minutes:context.duration,question_types:[...new Set(context.questionTypes)]},selected_permitted_pdfs:permittedPdfs}
  const schema={type:'object',additionalProperties:false,properties:{instructions:{type:'string'},rules:{type:'string'},calculator:{type:'boolean'},calculator_reason:{type:'string'}},required:['instructions','rules','calculator','calculator_reason']}
  let response:Response
  try{
    response=await fetch('https://generativelanguage.googleapis.com/v1beta/interactions',{method:'POST',headers:{'x-goog-api-key':config.geminiApiKey,'content-type':'application/json'},signal:AbortSignal.timeout(45_000),body:JSON.stringify({model:config.geminiModel,store:false,system_instruction:'Draft concise, student-facing examination instructions and permitted-resource rules from the lecturer’s description. Use plain, clear language. Do not invent dates, duration, grading policy, collaboration rules, external-resource permissions, or other institutional rules not stated by the lecturer. Only name PDFs in selected_permitted_pdfs as permitted; if the list is empty, say no course PDFs are currently selected and the lecturer must choose permitted files in the exam settings. Recommend whether a calculator should be permitted based on the described questions and explain briefly. This is a draft for lecturer review; never publish or save it yourself.',input:JSON.stringify(prompt),generation_config:{max_output_tokens:1200},response_format:{type:'text',mime_type:'application/json',schema}})})
  }catch(error){
    const failure=error as Error&{cause?:Error&{code?:string}}
    request.log.warn({errorName:failure.name,causeCode:failure.cause?.code},'Could not connect to Gemini for exam guidance')
    return reply.code(502).send({detail:failure.name==='TimeoutError'?'Gemini took too long to respond. Try again.':'The backend could not reach Gemini. Check the backend internet connection and try again.'})
  }
  if(!response.ok){
    const providerError:any=await response.json().catch(()=>undefined)
    const providerMessage=typeof providerError?.error?.message==='string'?providerError.error.message.slice(0,240):''
    request.log.warn({status:response.status,providerCode:providerError?.error?.status??providerError?.error?.code,message:providerMessage},'Gemini exam guidance request failed')
    const detail=response.status===401||response.status===403?'Gemini rejected the API key. Check GEMINI_API_KEY and restart the backend.':response.status===429?'Gemini usage limit reached. Check Google AI Studio quota and billing.':response.status===503?'Gemini is temporarily busy. Wait a little and try again.':`Gemini could not draft exam guidance${providerMessage?`: ${providerMessage}`:''}.`
    return reply.code(502).send({detail})
  }
  const result:any=await response.json().catch(()=>undefined)
  const outputText=typeof result?.output_text==='string'?result.output_text:result?.steps?.flatMap((step:any)=>step.content??[]).find((part:any)=>part.type==='text')?.text
  if(typeof outputText!=='string')return reply.code(502).send({detail:'Gemini returned no exam guidance. Try again.'})
  let guidance:any
  try{guidance=JSON.parse(outputText)}catch{return reply.code(502).send({detail:'Gemini returned invalid exam guidance. Try again.'})}
  if(typeof guidance?.instructions!=='string'||!guidance.instructions.trim()||guidance.instructions.length>4000||typeof guidance?.rules!=='string'||!guidance.rules.trim()||guidance.rules.length>4000||typeof guidance.calculator!=='boolean'||typeof guidance.calculator_reason!=='string'||guidance.calculator_reason.length>500)return reply.code(502).send({detail:'Gemini exam guidance did not pass validation. Try again.'})
  return {provider:'gemini',guidance}
})

let expiryRunning=false
async function expireOverdueAttempts(){
  if(expiryRunning)return
  expiryRunning=true
  try{
    const {data:expired,error}=await supabase.from('attempts').select('*').is('final_reason',null).lte('deadline',new Date().toISOString()).limit(100)
    if(error){app.log.error({err:error},'Unable to scan overdue attempts');return}
    for(const attempt of expired??[]){const exam=await examByApiId(String(attempt.exam_id));if(exam?.published)await finalizeAttempt(attempt,exam.published,'expired')}
  }catch(error){app.log.error({err:error},'Unable to finalize overdue attempts')}finally{expiryRunning=false}
}
const expiryTimer=setInterval(()=>void expireOverdueAttempts(),15_000)
expiryTimer.unref()
void expireOverdueAttempts()

app.setErrorHandler((error, _request, reply) => {
  const problem = error as Error & { statusCode?: number }
  const statusCode = problem.statusCode ?? 500
  if (statusCode >= 500) app.log.error(problem)
  reply.code(statusCode).send({ detail: statusCode >= 500 ? 'Service request failed' : problem.message })
})

await app.listen({ port: config.port, host: config.host })
