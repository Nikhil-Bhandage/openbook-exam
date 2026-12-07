import { useState, type DragEvent } from 'react'
import { navigate, useRoute } from '../../app/route'
import { api, useResource, useAction } from '../../app/api'
import { Icon } from '../../app/Icon'
import { Library } from '../references/Resources'
import { LecturerResults } from '../results/Results'
import { Editor } from './Editor'
import type { Course, Exam, Roster } from './model'

export function Lecturer() {
  const route =
    /^\/courses\/(\d+)(?:\/(references)|\/exams\/(\d+)(\/results)?)?$/.exec(
      useRoute(),
    )
  const cid = Number(route?.[1])
  const [name, setName] = useState('')
  const [refresh, reload] = useState(0)
  const list = useResource<Course[]>('/courses', refresh)
  const { run, busy, error } = useAction()
  if (cid && route?.[4]) {
    const examPath = '/courses/' + cid + '/exams/' + route[3]
    return (
      <LecturerResults
        key={route[3]}
        eid={Number(route[3])}
        back={() => navigate(examPath)}
      />
    )
  }
  if (cid)
    return (
      <CourseView
        key={cid}
        cid={cid}
        library={Boolean(route?.[2])}
        examId={Number(route?.[3])}
      />
    )
  return (
    <section className="lecturer-dashboard">
      <h1>Lecturer dashboard</h1>
      <div className="lecturer-grid">
        <div className="lecturer-card">
        <h3>Courses</h3>
        {list.error ||
          (!list.data
            ? 'Loading courses…'
            : !list.data.length && 'No courses yet.')}
        {list.data?.map((c) => (
          <button className="course-link button-secondary" key={c.id} onClick={() => navigate('/courses/' + c.id)}>
            <Icon name="book" /> <span>{c.name}</span><Icon name="right" />
          </button>
        ))}
        </div>
        <form className="lecturer-card"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              const c = await api<Course>('/courses', 'POST', { name })
              reload((n) => n + 1)
              navigate('/courses/' + c.id)
              setName('')
            })
          }}
        >
          <label>
            Course name
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button disabled={busy}><Icon name="plus" /> Create course</button>
        </form>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

function CourseView({
  cid,
  library,
  examId,
}: {
  cid: number
  library: boolean
  examId: number
}) {
  const base = '/courses/' + cid
  const [refresh, reload] = useState(0)
  const examResource = useResource<Exam>(
    examId ? '/lecturer/exams/' + examId : '',
  )
  const exam = examId ? examResource.data : undefined
  const [username, setUsername] = useState('')
  const [section, setSection] = useState('A')
  const [enrollmentFile, setEnrollmentFile] = useState<File>()
  const [fileInputVersion, resetFileInput] = useState(0)
  const [draggingFile, setDraggingFile] = useState(false)
  const [importReport, setImportReport] = useState<{enrolled:number;updated:number;unchanged:number;errors:{row:number;username:string;message:string}[]} | null>(null)
  const [title, setTitle] = useState('')
  const roster = useResource<Roster>('/courses/' + cid, refresh)
  const path = '/lecturer/courses/' + cid + '/exams'
  const exams = useResource<
    { id: number; title: string; published_number: number | null }[]
  >(path, refresh)
  const { run, busy, error } = useAction()
  function acceptEnrollmentFile(file?: File) {
    setImportReport(null)
    if (file) setEnrollmentFile(file)
  }
  function downloadEnrollmentTemplate() {
    const blob = new Blob(['Username,Section\nstudent_01,A\nstudent_02,B\n'], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'openbook-enrollment-template.csv'
    link.click()
    URL.revokeObjectURL(url)
  }
  function dropEnrollmentFile(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault()
    setDraggingFile(false)
    acceptEnrollmentFile(event.dataTransfer.files[0])
  }
  if (exam && roster.data)
    return (
      <Editor
        key={exam.id}
        initial={exam}
        roster={roster.data}
        back={() => {
          navigate(base)
          reload((n) => n + 1)
        }}
      />
    )
  return (
    <section className="course-dashboard">
      <button className="button-quiet" onClick={() => navigate('/')}><Icon name="left" /> All courses</button>
      <h1>{roster.data?.name || 'Loading course…'}</h1>
      <nav aria-label="Course navigation">
        <button aria-pressed={!library} onClick={() => navigate(base)}>
          Exams and enrollment
        </button>
        <button
          aria-pressed={library}
          onClick={() => navigate(base + '/references')}
        >
          Reference Library
        </button>
      </nav>
      {library ? (
        <Library cid={cid} />
      ) : (
        <div className="lecturer-grid course-grid">
          <div className="lecturer-card enrollment-card">
            <h3>Enrollment</h3>
            <details className="enrollment-roster">
              <summary>View enrolled students ({roster.data?.students.length ?? 0})</summary>
              <div className="enrollment-roster-list">
                {!roster.data?.students.length && <p className="muted">No enrolled students.</p>}
                {['A', 'B', 'C', 'D'].map((group) => {
                  const students = roster.data?.students.filter((student) => student.section === group) ?? []
                  if (!students.length) return null
                  return <div key={group}>
                    <h4>Section {group} · {students.length} students</h4>
                    <ul>{students.map((student) => <li key={student.username}>{student.username}</li>)}</ul>
                  </div>
                })}
              </div>
            </details>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  await api('/courses/' + cid + '/enroll', 'POST', { username, section })
                  setUsername('')
                  reload((n) => n + 1)
                })
              }}
            >
              <label>
                Student username
                <input
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </label>
              <label>
                Section
                <select value={section} onChange={(e) => setSection(e.target.value)}>
                  {['A', 'B', 'C', 'D'].map((value) => <option key={value} value={value}>Section {value}</option>)}
                </select>
              </label>
              <button disabled={busy}>Enroll student</button>
            </form>
            <div className="excel-enrollment">
              <h4>Enroll a whole class from Excel</h4>
              <p className="muted">Use one row per existing student account with <strong>Username</strong> and <strong>Section</strong>. Open the CSV template in Excel, then save it as an <strong>.xlsx Excel Workbook</strong> before uploading.</p>
              <button type="button" className="button-quiet" onClick={downloadEnrollmentTemplate}>Download CSV template (opens in Excel)</button>
              <label className={draggingFile ? 'excel-dropzone is-dragging' : 'excel-dropzone'}
                onDragOver={(event) => { event.preventDefault(); setDraggingFile(true) }}
                onDragLeave={() => setDraggingFile(false)}
                onDrop={dropEnrollmentFile}>
                <Icon name="file" />
                <span>{enrollmentFile ? enrollmentFile.name : 'Drop an .xlsx file here or choose a file'}</span>
                <input key={fileInputVersion} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => acceptEnrollmentFile(event.target.files?.[0])} />
              </label>
              <button type="button" disabled={busy || !enrollmentFile} onClick={() => void run(async () => {
                if (!enrollmentFile) return
                const response = await fetch('/api/courses/' + cid + '/enrollments/import', {
                  method: 'POST',
                  headers: { 'X-OpenBook-Request': '1', 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
                  body: enrollmentFile,
                })
                const result = await response.json().catch(() => ({}))
                if (!response.ok) throw Error(result.detail || `Upload failed (${response.status})`)
                setImportReport(result)
                setEnrollmentFile(undefined)
                resetFileInput((n) => n + 1)
                reload((n) => n + 1)
              })}>Upload and enroll</button>
              {importReport && <div className="excel-import-report" role="status">
                <p><strong>{importReport.enrolled}</strong> enrolled · <strong>{importReport.updated}</strong> section updated · <strong>{importReport.unchanged}</strong> already in that section · <strong>{importReport.errors.length}</strong> row{importReport.errors.length === 1 ? '' : 's'} need attention</p>
                {!!importReport.errors.length && <ul>{importReport.errors.map((item) => <li key={`${item.row}-${item.username}`}>Row {item.row}{item.username ? ` (${item.username})` : ''}: {item.message}</li>)}</ul>}
              </div>}
            </div>
          </div>
          <div className="lecturer-card examinations-card">
            <h3>Examinations</h3>
            {!exams.data
              ? 'Loading exams…'
              : !exams.data.length && 'No examinations yet.'}
            {exams.data?.map((x) => (
              <div className="exam-row" key={x.id}>
                <button className="button-quiet" onClick={() => navigate(base + '/exams/' + x.id)}>
                  <Icon name="file" />
                  {x.title}
                </button>
                <span className="processing-status">{x.published_number ? 'Published' : 'Draft'}</span>
                <button className="button-quiet" disabled={busy} aria-label={'Delete exam ' + x.title}
                  onClick={() => {
                    const published = x.published_number !== null
                    const message = published
                      ? `Delete the published exam “${x.title}”? It will be removed from assigned students. This cannot be undone.`
                      : `Delete the unpublished draft “${x.title}”? This cannot be undone.`
                    if (!window.confirm(message)) return
                    void run(async () => {
                      await api('/lecturer/exams/' + x.id, 'DELETE')
                      reload((n) => n + 1)
                    })
                  }}>{x.published_number === null ? 'Delete draft' : 'Delete published'}</button>
              </div>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  const created = await api<Exam>(path, 'POST', { title })
                  navigate(base + '/exams/' + created.id)
                  setTitle('')
                })
              }}
            >
              <label>
                New exam title
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <button disabled={busy}><Icon name="plus" /> Create draft</button>
            </form>
          </div>
        </div>
      )}
      {examId > 0 && examResource.error && (
        <p role="alert">{examResource.error}</p>
      )}
      {(error || roster.error || exams.error) && (
        <p role="alert">{error || roster.error || exams.error}</p>
      )}
    </section>
  )
}
