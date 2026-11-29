import assert from 'node:assert/strict'
import test from 'node:test'
import { cleanTitle, isPdf } from './pdf.js'

test('recognizes a PDF by its file signature', () => {
  assert.equal(isPdf(Buffer.from('%PDF-1.7\n')), true)
  assert.equal(isPdf(Buffer.from('not a pdf')), false)
})

test('uses a usable document title', () => {
  assert.equal(cleanTitle(undefined, 'database-guide.pdf'), 'database-guide')
  assert.equal(cleanTitle('  Course guide  ', 'ignored.pdf'), 'Course guide')
})
