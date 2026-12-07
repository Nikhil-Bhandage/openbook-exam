import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, useAction, useResource } from '../../app/api'
import { Icon } from '../../app/Icon'
import { Sketchpad } from './Sketchpad'
import { Calculator } from './Calculator'
import { Resources } from '../references/Resources'

type Response = { answer: number | string | null; flagged: boolean; work?: string }
type ExamActivityType = 'tab_switch' | 'fullscreen_exit'
type Attempt = {
  id: number
  deadline: string
  server_time: string
  revision: number
  responses: Record<string, Response>
  scratchpad: string
  final_reason: 'submitted' | 'expired' | null
  finalized_at: string | null
  questions: { type: 'mcq' | 'numerical' | 'written'; stem: string; options: string[]; points: number }[]
}
type Edit = { path: string; data: Response | { scratchpad: string } }

function reportExamActivity(path: string, eventType: ExamActivityType) {
  void fetch('/api' + path + '/tab-switches', {
    method: 'POST',
    headers: { 'X-OpenBook-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_type: eventType }),
    keepalive: true,
  }).catch(() => {})
}

export function AttemptWorkspace({
  path,
  title,
  references,
  calculator,
  rules,
  result,
  back,
}: {
  path: string
  title: string
  references: boolean
  calculator: boolean
  rules: ReactNode
  result: ReactNode
  back: () => void
}) {
  const [generation, reload] = useState(0)
  const attempt = useResource<Attempt>(path + '/attempt', generation)
  if (attempt.error) return <p role="alert">{attempt.error}</p>
  if (!attempt.data) return <p role="status">Loading saved attempt…</p>
  return (
    <Workspace
      key={generation}
      initial={attempt.data}
      path={path}
      title={title}
      references={references}
      calculator={calculator}
      rules={rules}
      result={result}
      back={back}
      reload={() => reload((n) => n + 1)}
    />
  )
}

function Workspace({
  initial,
  path,
  title,
  references,
  calculator,
  rules,
  result,
  back,
  reload,
}: {
  initial: Attempt
  path: string
  title: string
  references: boolean
  calculator: boolean
  rules: ReactNode
  result: ReactNode
  back: () => void
  reload: () => void
}) {
  const endpoint = path + '/attempt'
  const [responses, setResponses] = useState(initial.responses)
  const [scratchpad, setScratchpad] = useState(initial.scratchpad)
  const [index, setIndex] = useState(0)
  const [panel, setPanel] = useState<'questions' | 'tools'>('questions')
  const [tool, setTool] = useState<'references' | 'calculator' | 'notes' | null>(references ? 'references' : null)
  const [wideReference, setWideReference] = useState(false)
  const [filter, setFilter] = useState('all')
  const [scratchTool, setScratchTool] = useState<'text' | 'draw'>('text')
  const reviewDialog = useRef<HTMLDialogElement>(null)
  const [status, setStatus] = useState('Saved')
  const [receipt, setReceipt] = useState(initial.final_reason ? initial : null)
  const [tabSwitchWarning, setTabSwitchWarning] = useState(false)
  const [fullscreenRequired, setFullscreenRequired] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const leftExamTab = useRef(false)
  const submissionStarted = useRef(false)
  const wasFullscreen = useRef(Boolean(document.fullscreenElement))
  const { run, error } = useAction()
  const revision = useRef(initial.revision)
  const edits = useRef(new Map<string, Edit>())
  const saving = useRef<Promise<boolean> | null>(null)
  const debounce = useRef<number | undefined>(undefined)
  const localStart = useRef(performance.now())
  const budget = Date.parse(initial.deadline) - Date.parse(initial.server_time)
  const [remaining, setRemaining] = useState(
    Math.max(0, Math.ceil(budget / 1000)),
  )
  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        if (leftExamTab.current || receipt || submissionStarted.current) return
        leftExamTab.current = true
        reportExamActivity(path, 'tab_switch')
      } else if (leftExamTab.current) {
        leftExamTab.current = false
        if (!receipt && !submissionStarted.current) setTabSwitchWarning(true)
      }
    }
    function onFullscreenChange() {
      if (document.fullscreenElement) {
        wasFullscreen.current = true
        setFullscreenRequired(false)
        return
      }
      if (!wasFullscreen.current) return
      wasFullscreen.current = false
      if (receipt || submissionStarted.current) return
      setFullscreenRequired(true)
      reportExamActivity(path, 'fullscreen_exit')
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      document.removeEventListener('fullscreenchange', onFullscreenChange)
    }
  }, [path, receipt])
  useEffect(() => {
    if (receipt) return
    const interval = window.setInterval(() => {
      setRemaining(
        Math.max(
          0,
          Math.ceil((budget - (performance.now() - localStart.current)) / 1000),
        ),
      )
    }, 250)
    return () => window.clearInterval(interval)
  }, [budget, receipt])
  useEffect(() => {
    if (remaining || receipt) return
    let cancelled = false
    const refresh = () =>
      void api<Attempt>(endpoint)
        .then((state) => {
          if (!cancelled && state.final_reason) setReceipt(state)
        })
        .catch(() => {
          if (!cancelled) setStatus('Awaiting server confirmation')
        })
    refresh()
    const timer = window.setInterval(refresh, 3000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [remaining, receipt, endpoint])
  useEffect(() => () => window.clearTimeout(debounce.current), [])

  function flush(): Promise<boolean> {
    if (saving.current) return saving.current
    const save = async () => {
      while (edits.current.size) {
        const [key, edit] = edits.current.entries().next().value!
        setStatus('Saving')
        try {
          const result = await api<Attempt>(endpoint + edit.path, 'PUT', {
            ...edit.data,
            revision: revision.current,
          })
          revision.current = result.revision
          if (edits.current.get(key) === edit) edits.current.delete(key)
        } catch (failure) {
          setStatus(
            failure instanceof Error
              ? 'Save failed. ' + failure.message
              : 'Save failed',
          )
          return false
        }
      }
      setStatus('Saved')
      return true
    }
    saving.current = save().finally(() => {
      saving.current = null
    })
    return saving.current
  }

  function enqueue(key: string, edit: Edit) {
    edits.current.set(key, edit)
    setStatus('Saving')
    window.clearTimeout(debounce.current)
    debounce.current = window.setTimeout(() => void flush(), 250)
  }

  const question = initial.questions[index]
  const total = initial.questions.length
  function selectQuestion(next: number) {
    setIndex(next)
  }
  const response = responses[index] ?? { answer: null, flagged: false }
  const disabled = !remaining || submitting
  const inputsDisabled = disabled || fullscreenRequired || tabSwitchWarning
  const answered = Object.values(responses).filter(
    (r) => r.answer !== null,
  ).length
  const flagged = Object.values(responses).filter((r) => r.flagged).length
  function change(patch: Partial<Response>) {
    const data = { ...response, ...patch }
    setResponses({ ...responses, [index]: data })
    enqueue(String(index), { path: '/questions/' + index, data })
  }

  if (receipt)
    return (
      <section className="workspace-receipt">
        <button className="button-quiet" onClick={back}><Icon name="left" />Assigned exams</button>
        <div className="receipt-icon"><Icon name={receipt.final_reason === 'expired' ? 'clock' : 'check'} /></div>
        <h2>{title}</h2>
        <h3>
          {receipt.final_reason === 'expired'
            ? 'Time expired'
            : 'Exam submitted'}
        </h3>
        <p>
          Attempt {receipt.id} ·{' '}
          {new Date(receipt.finalized_at!).toLocaleString()}
        </p>
        <p>
          {
            Object.values(receipt.responses).filter((r) => r.answer !== null)
              .length
          }{' '}
          answers recorded.
        </p>
        {result}
      </section>
    )

  return (
    <div className="exam-workspace" data-panel={panel}>
      <header className="workspace-header">
        <div className="workspace-title">
          <span className="workspace-label">Examination</span>
          <h1>{title}</h1>
        </div>
        <div className="workspace-meta">
          {rules}
          <span className="save-status" role="status" data-status={status === 'Saved' ? 'saved' : status.startsWith('Save failed') ? 'failed' : 'pending'}>
            <Icon name={status === 'Saved' ? 'check' : 'refresh'} />{status}
          </span>
          <span className="exam-timer" data-warning={remaining <= 300} role="timer">
            <Icon name="clock" />
            <span>{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')} <small>remaining</small></span>
          </span>
        </div>
      </header>
      {(tabSwitchWarning || fullscreenRequired) && (
        <div className="exam-tab-warning" role="alert">
          <p>
            {tabSwitchWarning && 'You switched away from the exam. Your saved answers are still here. '}
            {fullscreenRequired && 'Fullscreen ended. Return to fullscreen to continue answering.'}
          </p>
          {fullscreenRequired && <button className="button-secondary" onClick={() => {
            void document.documentElement.requestFullscreen().catch(() => setFullscreenRequired(true))
          }}>Return to fullscreen</button>}
          {tabSwitchWarning && <button className="button-secondary" onClick={() => setTabSwitchWarning(false)}>Continue exam</button>}
        </div>
      )}
      {status.startsWith('Save failed') && (
        <div className="save-recovery">
          <button onClick={() => void flush()} disabled={disabled}>Retry saves</button>
          <button className="button-secondary" onClick={() => {
            if (window.confirm('Discard current unsaved edits and reload server-saved work?')) reload()
          }}>Reload saved work</button>
        </div>
      )}
      <nav className="workspace-mobile-tabs" aria-label="Workspace panels">
        <button aria-pressed={panel === 'questions'} onClick={() => setPanel('questions')}>
          <Icon name="grid" /> Questions
        </button>
        <button aria-pressed={panel === 'tools'} onClick={() => setPanel('tools')}>
          <Icon name={references ? 'book' : 'edit'} /> Exam tools
        </button>
      </nav>
      <div className="workspace-grid" data-wide-reference={wideReference && references}>
        <aside className="question-sidebar" aria-label="Question navigator">
          <details open>
            <summary><Icon name="grid" /> Question navigator</summary>
            <div className="navigator-content">
              <label className="question-filter">
                <span className="sr-only">Filter questions</span>
                <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="all">All questions</option>
                  <option value="unanswered">Unanswered</option>
                  <option value="flagged">Flagged</option>
                </select>
              </label>
              <div className="question-map">
                {initial.questions.map((_, i) => {
                  const saved = responses[i]
                  const isAnswered = saved?.answer != null
                  if ((filter === 'unanswered' && isAnswered) || (filter === 'flagged' && !saved?.flagged)) return null
                  return (
                    <button key={i} aria-current={i === index ? 'step' : undefined}
                      data-answered={isAnswered}
                      aria-label={`Question ${i + 1}, ${isAnswered ? 'answered' : 'unanswered'}${saved?.flagged ? ', flagged' : ''}`}
                      onClick={() => selectQuestion(i)}>
                      {i + 1}
                      {saved?.flagged && <Icon name="flag" className="map-flag" />}
                    </button>
                  )
                })}
              </div>
              {((filter === 'unanswered' && answered === total) || (filter === 'flagged' && !flagged))
                && <p className="muted">No {filter} questions.</p>}
              <div className="map-legend">
                <span><i className="answered-key" /> Answered</span>
                <span><i /> Unanswered</span>
                <span><Icon name="flag" /> Flagged</span>
              </div>
            </div>
          </details>
        </aside>

        <div className="question-panel">
          <article className="question-body">
            {question && (
              <fieldset className="question-fieldset" disabled={inputsDisabled}>
                  <legend>Question {index + 1} <span>of {total} · {question.points} point{question.points === 1 ? '' : 's'}</span></legend>
                <p className="question-stem">{question.stem}</p>
                {question.type === 'mcq' ? <>
                <p className="answer-instruction">Select one answer</p>
                {question.options.map((option, i) => (
                  <label className="answer-option" key={i}>
                    <input type="radio" name="answer" checked={response.answer === i}
                      onChange={() => change({ answer: i })} />
                    <span className="option-letter" aria-hidden="true">{String.fromCharCode(65 + i)}</span>
                    <span>{option}</span>
                    <Icon name="check" className="option-check" />
                  </label>
                ))}
                </> : question.type === 'numerical' ? (
                  <>
                  <label className="student-answer">Your numerical answer
                    <input type="number" step="any" value={typeof response.answer === 'string' ? response.answer : ''}
                      onChange={(e) => change({ answer: e.target.value === '' ? null : e.target.value })} />
                  </label>
                    <label className="student-answer">Show your working (optional)
                      <textarea maxLength={12000} value={response.work ?? ''} placeholder="Write the calculation steps used to get your answer"
                        onChange={(e) => change({ work: e.target.value })} />
                    </label>
                  </>
                ) : (
                  <label className="student-answer">Your written answer
                    <textarea maxLength={12000} value={typeof response.answer === 'string' ? response.answer : ''}
                      onChange={(e) => change({ answer: e.target.value === '' ? null : e.target.value })} />
                  </label>
                )}
                <div className="question-actions">
                  <button className="button-quiet" disabled={response.answer === null}
                    onClick={() => change({ answer: null })}>Clear answer</button>
                  <button className="button-quiet" aria-pressed={response.flagged}
                    onClick={() => change({ flagged: !response.flagged })}>
                    <Icon name="flag" />{response.flagged ? 'Remove flag' : 'Flag question'}
                  </button>
                </div>
              </fieldset>
            )}
          </article>
          <footer className="question-footer">
            <div className="question-pagination">
              <button className="button-secondary" disabled={!index} onClick={() => selectQuestion(index - 1)}>
                <Icon name="left" /> Previous
              </button>
              <button disabled={index + 1 >= total} onClick={() => selectQuestion(index + 1)}>
                Next <Icon name="right" />
              </button>
            </div>
            <button className="button-quiet submit-trigger" disabled={inputsDisabled} onClick={() => reviewDialog.current?.showModal()}>
              <Icon name="check" /> Review and submit
            </button>
          </footer>
        </div>

        <aside className="workspace-tools" aria-label="Exam tools">
          <details className="workspace-tool-menu">
            <summary><Icon name="grid" /> Exam tools</summary>
            <nav className="workspace-tool-menu-popover" aria-label="Exam tools">
              {references && <button aria-pressed={tool === 'references'} onClick={(event) => {
                setPanel('tools'); setTool('references'); event.currentTarget.closest('details')?.removeAttribute('open')
              }}><Icon name="book" /> References</button>}
              {calculator && <button aria-pressed={tool === 'calculator'} onClick={(event) => {
                setPanel('tools'); setTool((current) => current === 'calculator' ? (references ? 'references' : null) : 'calculator'); event.currentTarget.closest('details')?.removeAttribute('open')
              }}><Icon name="calculator" /> Calculator</button>}
              <button aria-pressed={tool === 'notes' && scratchTool === 'text'} onClick={(event) => {
                setPanel('tools'); if (tool === 'notes' && scratchTool === 'text') setTool(references ? 'references' : null); else { setScratchTool('text'); setTool('notes') }; event.currentTarget.closest('details')?.removeAttribute('open')
              }}><Icon name="edit" /> Notes</button>
              <button aria-pressed={tool === 'notes' && scratchTool === 'draw'} onClick={(event) => {
                setPanel('tools'); if (tool === 'notes' && scratchTool === 'draw') setTool(references ? 'references' : null); else { setScratchTool('draw'); setTool('notes') }; event.currentTarget.closest('details')?.removeAttribute('open')
              }}><Icon name="edit" /> Sketch</button>
              {references && <button className="button-secondary" onClick={() => setWideReference((current) => !current)}>
                <Icon name={wideReference ? 'shrink' : 'expand'} /> {wideReference ? 'Restore width' : 'Widen references'}
              </button>}
            </nav>
          </details>
          {references && (
            <div className="tool-content reference-tool">
              <Resources path={path + '/references'} />
            </div>
          )}
          {!references && <p className="tool-empty">No reference material is assigned to this exam.</p>}
          {calculator && <section className="tool-popover" aria-label="Calculator" hidden={tool !== 'calculator'}>
            <header><span>Calculator</span><button className="button-quiet icon-button" aria-label="Close calculator" onClick={() => setTool(references ? 'references' : null)}>×</button></header>
            <Calculator />
          </section>}
          <section className="tool-popover" aria-label={scratchTool === 'draw' ? 'Sketchpad' : 'Notes'} hidden={tool !== 'notes'}>
            <header><h2>{scratchTool === 'draw' ? 'Sketchpad' : 'Scratchpad'}</h2><button className="button-quiet icon-button" aria-label="Close tool" onClick={() => setTool(references ? 'references' : null)}>×</button></header>
            <div hidden={scratchTool !== 'text'}>
              <label>
                Exam notes
                <textarea maxLength={12000} value={scratchpad} disabled={inputsDisabled}
                  placeholder="Write calculations or notes here…"
                  onChange={(e) => {
                    setScratchpad(e.target.value)
                    enqueue('scratchpad', {
                      path: '/scratchpad',
                      data: { scratchpad: e.target.value },
                    })
                  }} />
              </label>
              <p className="muted scratch-hint">Notes save automatically and are available across questions.</p>
            </div>
            <div hidden={scratchTool !== 'draw'}><Sketchpad disabled={inputsDisabled} /></div>
          </section>
        </aside>
      </div>
      <footer className="workspace-progress">
        <progress value={answered} max={total || 1} aria-label="Questions answered" />
        <strong>{answered} / {total}</strong> answered
        <span><Icon name="flag" /> {flagged} flagged</span>
      </footer>
      <dialog ref={reviewDialog} className="workspace-review" aria-labelledby="review-title"
        onCancel={(e) => { if (submitting) e.preventDefault() }}>
          <div role="region" aria-label="Review before submission">
            <h2 id="review-title">Review before submission</h2>
            <p>{answered} answered · {total - answered} unanswered · {flagged} flagged</p>
            <div className="review-actions">
              <button className="button-secondary" disabled={submitting}
                onClick={() => reviewDialog.current?.close()}>Back to questions</button>
              <button disabled={inputsDisabled} onClick={() => void run(async () => {
                submissionStarted.current = true
                leftExamTab.current = false
                setSubmitting(true)
                try {
                  if (!(await flush()))
                    throw Error('Pending changes could not be confirmed. Retry saves or reload saved work before submitting.')
                  setReceipt(await api<Attempt>(endpoint + '/submit', 'POST', {
                    revision: revision.current,
                  }))
                } catch (failure) {
                  submissionStarted.current = false
                  throw failure
                } finally {
                  setSubmitting(false)
                }
              })}>Confirm submission</button>
            </div>
            {error && <p role="alert">{error}</p>}
          </div>
      </dialog>
    </div>
  )
}
