import { useState } from 'react'
import { api, useAction, useResource } from '../../app/api'
import type { Question } from './model'
import './assistance.css'

type Generated = { provider: 'gemini'; question: Question }
type ExamGuidance = {
  instructions: string
  rules: string
  calculator: boolean
  calculator_reason: string
}

export function Assistance({
  eid,
  addQuestion,
}: {
  eid: number
  addQuestion: (question: Question) => void
}) {
  const root = '/lecturer/exams/' + eid + '/assistance'
  const status = useResource<{ provider: string }>(root)
  const [generated, setGenerated] = useState<Generated>()
  const { run, busy, error } = useAction()
  const provider = status.data?.provider

  return (
    <details className="authoring-assistance">
      <summary>AI question assistant</summary>
      {status.error && <p role="alert">{status.error}</p>}
      {!status.data && !status.error && <p role="status">Checking AI setup…</p>}
      {provider === 'disabled' && (
        <p>Add a Gemini API key to the Node backend environment to enable generation. Usage follows Google's current free-tier limits and pricing.</p>
      )}
      {provider === 'gemini' && (
        <>
          <p>Generates an application-level draft from lecturer-provided context. Review every answer and rubric before adding it to the exam.</p>
          <form onSubmit={(event) => {
            event.preventDefault()
            const values = Object.fromEntries(new FormData(event.currentTarget))
            setGenerated(undefined)
            void run(async () => setGenerated(await api<Generated>(root + '/question', 'POST', values)))
          }}>
            <fieldset disabled={busy}>
              <legend>Generate a question draft</legend>
              <label>Topic<input name="topic" required maxLength={160} /></label>
              <label>Learning objective<input name="objective" required maxLength={240} /></label>
              <label>Question type<select name="type"><option value="mcq">Multiple choice</option><option value="numerical">Numerical answer</option><option value="written">Written answer</option></select></label>
              <label>Difficulty<select name="difficulty"><option>Intermediate</option><option>Foundational</option><option>Advanced</option></select></label>
              <label>Real-world context<textarea name="context" required maxLength={600} placeholder="For example, a technician diagnosing a noisy sensor in an industrial control panel" /></label>
              <label>Target skill<input name="skill" maxLength={240} placeholder="Apply the concept to choose or justify a solution" /></label>
              <button>{busy ? 'Generating…' : 'Generate question'}</button>
            </fieldset>
          </form>
          {error && <p role="alert">{error}</p>}
          {generated && (
            <article className="generated-question">
              <h3>Review the generated {generated.question.type} question</h3>
              <p>{generated.question.stem}</p>
              {generated.question.options?.length ? <ol>{generated.question.options.map((option, i) => <li key={i}>{option}{i === generated.question.correct ? ' (AI suggested answer)' : ''}</li>)}</ol> : null}
              {generated.question.expected_answer && <p><strong>Suggested answer:</strong> {generated.question.expected_answer}</p>}
              {generated.question.rubric && <p><strong>Suggested marking rubric:</strong> {generated.question.rubric}</p>}
              <p>{generated.question.points ?? 1} points · Topic: {generated.question.topics?.join(', ')}</p>
              <button onClick={() => { addQuestion(generated.question); setGenerated(undefined) }}>Add draft to exam for review</button>
              <button className="button-secondary" onClick={() => setGenerated(undefined)}>Discard draft</button>
            </article>
          )}
        </>
      )}
      {provider === 'unavailable' && <p>AI assistance is temporarily unavailable. You can keep authoring manually.</p>}
    </details>
  )
}

export function ExamGuidanceDraft({
  eid,
  context,
  apply,
}: {
  eid: number
  context: { title: string; duration: number | null; questionTypes: string[]; selectedReferenceIds: number[] }
  apply: (guidance: ExamGuidance) => void
}) {
  const root = '/lecturer/exams/' + eid + '/assistance'
  const status = useResource<{ provider: string }>(root)
  const [generated, setGenerated] = useState<ExamGuidance>()
  const { run, busy, error } = useAction()
  return (
    <details className="authoring-assistance">
      <summary>Draft instructions and rules with AI</summary>
      {status.error && <p role="alert">{status.error}</p>}
      {!status.data && !status.error && <p role="status">Checking AI setup…</p>}
      {status.data?.provider === 'disabled' && <p>Add a Gemini API key to the Node backend environment to enable this helper.</p>}
      {status.data?.provider === 'gemini' && <>
        <p>Describe the exam in your own words. Gemini will draft student instructions, permitted-resource rules, and a calculator recommendation. Review them before applying. Actual PDF access is still controlled by the checkboxes above.</p>
        <form onSubmit={(event) => {
          event.preventDefault()
          const description = new FormData(event.currentTarget).get('description')
          setGenerated(undefined)
          void run(async () => {
            const result = await api<{ provider: 'gemini'; guidance: ExamGuidance }>(root + '/guidance', 'POST', { description, context })
            setGenerated(result.guidance)
          })
        }}>
          <label>Describe what you want, casually<textarea name="description" required maxLength={1000} placeholder="Example: 30-minute ADLD test on flip-flops. Let them use the selected class notes. Calculator is okay for timing calculations." /></label>
          <button disabled={busy}>{busy ? 'Drafting…' : 'Generate instructions and rules'}</button>
        </form>
        {error && <p role="alert">{error}</p>}
        {generated && <article className="generated-question">
          <h3>Review the exam setup draft</h3>
          <p><strong>Instructions</strong></p><p>{generated.instructions}</p>
          <p><strong>Permitted resources and rules</strong></p><p>{generated.rules}</p>
          <p><strong>Calculator:</strong> {generated.calculator ? 'Recommended' : 'Not recommended'} · {generated.calculator_reason}</p>
          <button type="button" onClick={() => { apply(generated); setGenerated(undefined) }}>Use this draft</button>
          <button type="button" className="button-secondary" onClick={() => setGenerated(undefined)}>Discard</button>
        </article>}
      </>}
      {status.data?.provider === 'unavailable' && <p>AI assistance is temporarily unavailable. You can write the instructions manually.</p>}
    </details>
  )
}
