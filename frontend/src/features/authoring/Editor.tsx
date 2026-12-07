/// <reference types="vite/client" />

import { useState } from 'react'
import { navigate } from '../../app/route'
import { api, useAction, useResource } from '../../app/api'
import { Icon } from '../../app/Icon'
import {
  localTime,
  moveQuestion,
  type Draft,
  type Exam,
  type Question,
  type Roster,
} from './model'

import { libraryPath, type Reference } from '../references/Resources'

import { Assistance, ExamGuidanceDraft } from './Assistance'

function Preview({ draft }: { draft: Draft }) {
  return (
    <article>
      <h3>{draft.title}</h3>
      <p>{draft.instructions}</p>
      <p>{draft.rules}</p>
      <p>
        {draft.opens_at && new Date(draft.opens_at).toLocaleString()} –{' '}
        {draft.closes_at && new Date(draft.closes_at).toLocaleString()} ·{' '}
        {draft.duration} minutes
      </p>
      <p>
        Calculator {draft.calculator ? 'permitted' : 'disabled'} ·{' '}
        {draft.students.length} assigned
      </p>
      {draft.questions.map((q, i) => (
        <div key={i}>
          <strong>
            {i + 1}. {q.stem}
          </strong>
          {q.type === 'written' || q.type === 'numerical' ? (
            <p>{q.type} response · {q.points ?? 1} points</p>
          ) : (
            <ol>
              {(q.options ?? []).map((o, j) => (
                <li key={j}>{o}{j === q.correct ? ' (correct)' : ''}</li>
              ))}
            </ol>
          )}
        </div>
      ))}
    </article>
  )
}

export function Editor({
  initial,
  roster,
  back,
}: {
  initial: Exam
  roster: Roster
  back: () => void
}) {
  const [exam, setExam] = useState(initial)
  const [draft, setDraft] = useState(initial.draft)
  const [notice, setNotice] = useState('')
  const [activeAssignments, setActiveAssignments] = useState<number[]>(initial.published?.students ?? initial.draft.students)
  const [pendingAdds, setPendingAdds] = useState<number[]>([])
  const { busy, error, run } = useAction()
  const refs = useResource<Reference[]>(libraryPath(roster.id))
  const selected = draft.reference_versions ?? []
  const dirty = JSON.stringify(draft) !== JSON.stringify(exam.draft)
  function change(patch: Partial<Draft>) {
    setDraft({ ...draft, ...patch })
    setNotice('')
  }
  function question(index: number, patch: Partial<Question>) {
    change({
      questions: draft.questions.map((q, i) =>
        i === index ? { ...q, ...patch } : q,
      ),
    })
  }
  const path = '/lecturer/exams/' + exam.id
  const openExamForAssignment = Boolean(exam.frozen && exam.published && exam.published.closes_at && Date.parse(exam.published.closes_at) > Date.now())
  async function addRunningExamStudents() {
    const result = await api<{added:number}>(path + '/assignments','POST',{students:pendingAdds})
    setActiveAssignments((current)=>[...new Set([...current,...pendingAdds])])
    setPendingAdds([])
    setNotice(result.added ? `Added ${result.added} student${result.added===1?'':'s'} to the running exam.` : 'Those students were already assigned.')
  }
  async function persist(publish: boolean) {
    const updated = publish
      ? await api<Exam>(path + '/publish', 'POST', {
          edit_number: exam.edit_number,
        })
      : await api<Exam>(path, 'PUT', { edit_number: exam.edit_number, draft })
    setExam({ ...updated, published: publish ? updated.draft : exam.published })
    setDraft(updated.draft)
    setNotice(
      publish
        ? 'Published revision ' + updated.published_number
        : 'Draft saved',
    )
  }
  return (
    <section className="exam-editor">
      <button
        className="button-quiet"
        onClick={() => {
          if (!dirty || window.confirm('Discard unsaved edits?')) back()
        }}
      >
        <Icon name="left" /> Back to course
      </button>
      <h1>{draft.title}</h1>
      {exam.published_number && (
        <button
          className="button-secondary"
          onClick={() => {
            if (!dirty || window.confirm('Discard unsaved edits?'))
              navigate(window.location.pathname + '/results')
          }}
        >
          View exam results
        </button>
      )}
      <p>
        {exam.published_number
          ? 'Published revision ' + exam.published_number
          : 'Unpublished draft'}
        {dirty && ' · Unsaved changes'}
      </p>
      {exam.published && (
        <details>
          <summary>View published exam</summary>
          <Preview draft={exam.published} />
        </details>
      )}
      {openExamForAssignment && (
        <section className="running-assignment-panel">
          <h2>Add students to this running exam</h2>
          <p>Exam questions and rules stay locked. Select enrolled students to give them access now.</p>
          {(['A','B','C','D'] as const).map((section)=>{
            const candidates=roster.students.filter((student)=>student.section===section&&!activeAssignments.includes(student.id))
            const selectedCount=candidates.filter((student)=>pendingAdds.includes(student.id)).length
            return <fieldset key={section}>
              <legend>Section {section}</legend>
              {!candidates.length ? <p>No unassigned enrolled students.</p> : <>
                <label>
                  <input type="checkbox" checked={selectedCount===candidates.length} onChange={(event)=>setPendingAdds((current)=>event.target.checked?[...new Set([...current,...candidates.map((student)=>student.id)])]:current.filter((id)=>!candidates.some((student)=>student.id===id)))} />{' '}
                  Add all in Section {section} ({candidates.length})
                </label>
                {selectedCount<candidates.length && <details>
                  <summary>Choose students manually ({selectedCount} selected)</summary>
                  {candidates.map((student)=><label key={student.id}>
                    <input type="checkbox" checked={pendingAdds.includes(student.id)} onChange={(event)=>setPendingAdds((current)=>event.target.checked?[...current,student.id]:current.filter((id)=>id!==student.id))} />{' '}{student.username}
                  </label>)}
                </details>}
              </>}
            </fieldset>
          })}
          <p>{activeAssignments.length} student{activeAssignments.length===1?'':'s'} currently assigned.</p>
          <button disabled={busy||!pendingAdds.length} onClick={()=>void run(addRunningExamStudents)}>Add selected students</button>
        </section>
      )}
      {!exam.frozen && import.meta.env.VITE_OPENBOOK_ASSISTANCE !== '0' && (
        <Assistance
          eid={exam.id}
          addQuestion={(newQuestion) => change({ questions: [...draft.questions, newQuestion] })}
        />
      )}
      <fieldset className="editor-settings" disabled={busy || exam.frozen}>
        <legend>Exam settings</legend>
        <label>
          Exam title
          <input
            value={draft.title}
            onChange={(e) => change({ title: e.target.value })}
          />
        </label>
        <fieldset>
          <legend>Permitted PDF versions</legend>
          {refs.error && <p role="alert">{refs.error}</p>}
          {!refs.data && !refs.error && <p>Loading references…</p>}
          {refs.data?.length === 0 && <p>No PDFs in this course library.</p>}
          {refs.data?.map((d) => (
            <label key={d.id}>
              <input
                type="checkbox"
                checked={selected.includes(d.id)}
                onChange={(e) =>
                  change({
                    reference_versions: e.target.checked
                      ? [...selected, d.id]
                      : selected.filter((v) => v !== d.id),
                  })
                }
              />
              {d.title} · v{d.number} · {d.status}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={draft.pre_release ?? false}
              onChange={(e) => change({ pre_release: e.target.checked })}
            />{' '}
            Release references to assigned students before opening
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.allow_reference_export ?? false}
              onChange={(e) =>
                change({ allow_reference_export: e.target.checked })
              }
            />{' '}
            Show PDF print and download controls
          </label>
          <p>During the examination, students need an active attempt.</p>
        </fieldset>
        <ExamGuidanceDraft
          eid={exam.id}
          context={{
            title: draft.title,
            duration: draft.duration,
            questionTypes: [...new Set(draft.questions.map((question) => question.type ?? 'mcq'))],
            selectedReferenceIds: selected,
          }}
          apply={(guidance) => change({
            instructions: guidance.instructions,
            rules: guidance.rules,
            calculator: guidance.calculator,
          })}
        />
        <label>
          Instructions
          <textarea
            value={draft.instructions}
            onChange={(e) => change({ instructions: e.target.value })}
          />
        </label>
        <label>
          Permitted resources and rules
          <textarea
            value={draft.rules}
            onChange={(e) => change({ rules: e.target.value })}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.calculator}
            onChange={(e) => change({ calculator: e.target.checked })}
          />{' '}
          Permit calculator
        </label>
        {(['opens_at', 'closes_at'] as const).map((key, i) => (
          <label key={key}>
            {i ? 'Closes' : 'Opens'} (local time)
            <input
              type="datetime-local"
              value={localTime(draft[key])}
              onChange={(e) =>
                change({
                  [key]: e.target.value
                    ? new Date(e.target.value).toISOString()
                    : null,
                })
              }
            />
          </label>
        ))}
        <label>
          Duration in minutes
          <input
            type="number"
            min="1"
            value={draft.duration ?? ''}
            onChange={(e) =>
              change({ duration: Number(e.target.value) || null })
            }
          />
        </label>
        <fieldset>
          <legend>Choose sections and students</legend>
          {!roster.students.length && (
            <p>Enroll a student in the course first.</p>
          )}
          {(['A', 'B', 'C', 'D'] as const).map((section) => {
            const sectionStudents = roster.students.filter((student) => student.section === section)
            const selectedCount = sectionStudents.filter((student) => draft.students.includes(student.id)).length
            const wholeSection = sectionStudents.length > 0 && selectedCount === sectionStudents.length
            return (
              <fieldset key={section}>
                <legend>Section {section}</legend>
                {sectionStudents.length === 0 ? <p>No students are enrolled in this section.</p> : (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={wholeSection}
                        onChange={(event) => change({
                          students: event.target.checked
                            ? [...new Set([...draft.students, ...sectionStudents.map((student) => student.id)])]
                            : draft.students.filter((id) => !sectionStudents.some((student) => student.id === id)),
                        })}
                      />{' '}
                      Assign to all students in Section {section} ({sectionStudents.length})
                    </label>
                    {!wholeSection && (
                      <details>
                        <summary>Choose students manually ({selectedCount} selected)</summary>
                        {sectionStudents.map((student) => (
                          <label key={student.id}>
                            <input
                              type="checkbox"
                              checked={draft.students.includes(student.id)}
                              onChange={(event) => change({
                                students: event.target.checked
                                  ? [...draft.students, student.id]
                                  : draft.students.filter((id) => id !== student.id),
                              })}
                            />{' '}
                            {student.username}
                          </label>
                        ))}
                      </details>
                    )}
                  </>
                )}
              </fieldset>
            )
          })}
        </fieldset>
        {draft.questions.map((q, i) => (
          <fieldset className="editor-question" key={i}>
          <legend>Question {i + 1} · {q.points ?? 1} points</legend>
          <label>
            Question type
            <select
              value={q.type ?? 'mcq'}
              onChange={(e) => {
                const type = e.target.value as NonNullable<Question['type']>
                question(i, {
                  type,
                  options: type === 'mcq' ? (q.options?.length ? q.options : ['', '']) : [],
                  correct: type === 'mcq' ? (q.correct ?? -1) : -1,
                })
              }}
            >
              <option value="mcq">Multiple choice</option>
              <option value="numerical">Numerical answer</option>
              <option value="written">Written answer</option>
            </select>
          </label>
          <label>
            Points
            <input type="number" min="1" max="100" step="1" value={q.points ?? 1}
              onChange={(e) => question(i, { points: Number(e.target.value) || 1 })} />
          </label>
            <label>
              Question stem
              <textarea
                value={q.stem}
                onChange={(e) => question(i, { stem: e.target.value })}
              />
            </label>
            <label>
              Feedback explanation
              <textarea
                value={q.explanation ?? ''}
                maxLength={4000}
                onChange={(e) => question(i, { explanation: e.target.value })}
              />
            </label>
            {(q.type ?? 'mcq') === 'mcq' && (q.options ?? []).map((option, j) => (
              <div className="editor-option" key={j}>
                <label>
                  Option {j + 1}
                  <input
                    value={option}
                    onChange={(e) =>
                      question(i, {
                        options: q.options.map((v, k) =>
                          k === j ? e.target.value : v,
                        ),
                      })
                    }
                  />
                </label>
                <label>
                  <input
                    type="radio"
                    name={'key' + i}
                    checked={q.correct === j}
                    onChange={() => question(i, { correct: j })}
                  />{' '}
                  Correct option {j + 1}
                </label>
                <button
                  className="button-quiet"
                  disabled={q.options.length <= 2}
                  onClick={() =>
                    question(i, {
                      options: q.options.filter((_, k) => k !== j),
                      correct:
                        q.correct === j
                          ? -1
                          : q.correct - Number(q.correct > j),
                    })
                  }
                >
                  Remove option {j + 1}
                </button>
              </div>
            ))}
            {(q.type ?? 'mcq') === 'mcq' ? (
              <button onClick={() => question(i, { options: [...(q.options ?? []), ''] })}>Add option</button>
            ) : (
              <>
                <label>
                  Expected answer (lecturer only)
                  <textarea value={q.expected_answer ?? ''} maxLength={4000}
                    onChange={(e) => question(i, { expected_answer: e.target.value })} />
                </label>
                <label>
                  Marking rubric (lecturer only)
                  <textarea value={q.rubric ?? ''} maxLength={4000}
                    onChange={(e) => question(i, { rubric: e.target.value })} />
                </label>
              </>
            )}
            {(['topics', 'objectives'] as const).map((key) => (
              <label key={key}>
                {key === 'topics'
                  ? 'Topics (required, comma-separated)'
                  : 'Learning objectives (optional, comma-separated)'}
                <input
                  list={key}
                  value={q[key].join(',')}
                  onChange={(e) =>
                    question(i, {
                      [key]: e.target.value ? e.target.value.split(',') : [],
                    })
                  }
                />
              </label>
            ))}
            <button
              disabled={!i}
              onClick={() =>
                change({ questions: moveQuestion(draft.questions, i, -1) })
              }
            >
              Move up
            </button>
            <button
              disabled={i === draft.questions.length - 1}
              onClick={() =>
                change({ questions: moveQuestion(draft.questions, i, 1) })
              }
            >
              Move down
            </button>
            <button
              onClick={() =>
                change({ questions: draft.questions.filter((_, j) => j !== i) })
              }
            >
              Remove question
            </button>
          </fieldset>
        ))}
        {(['topics', 'objectives'] as const).map((key) => (
          <datalist id={key} key={key}>
            {roster.labels
              .filter(
                (l) => l.kind === (key === 'topics' ? 'topic' : 'objective'),
              )
              .map((l) => (
                <option key={l.name} value={l.name} />
              ))}
          </datalist>
        ))}
        <button
          onClick={() =>
            change({
              questions: [
                ...draft.questions,
                {
                  type: 'mcq',
                  stem: '',
                  options: ['', ''],
                  correct: -1,
                  topics: [],
                  objectives: [],
                },
              ],
            })
          }
        >
          Add question
        </button>
        <button
          disabled={!dirty}
          onClick={() => void run(() => persist(false))}
        >
          Save draft
        </button>
        <button disabled={dirty} onClick={() => void run(() => persist(true))}>
          Validate and publish
        </button>
      </fieldset>
      <details>
        <summary>Preview draft</summary>
        <Preview draft={draft} />
      </details>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
