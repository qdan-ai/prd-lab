import { describe, expect, it } from 'vitest'
import { assertContentFormat, contentFormatForFiles, contentFormatForRecord } from './team-format'
import { verifyPlainFiles } from './team-write'

describe('team content format', () => {
  it('derives format from the actual paths and complete identity changes', () => {
    expect(contentFormatForFiles({ 'canvas.json': {} })).toBe(1)
    expect(contentFormatForFiles({ 'references/entries/id.json': {} })).toBe(2)
    expect(contentFormatForFiles({ 'card-attachments/index.json': {} })).toBe(2)
    expect(contentFormatForRecord({ changes: { docIdentity: { moves: [], deleted: ['docs/a.md'], added: ['docs/a.md'] } } })).toBe(2)
    expect(contentFormatForRecord({ changes: { docIdentity: { moves: [], deleted: [], added: [] } } })).toBe(1)
    expect(() => assertContentFormat(2, 1)).toThrow()
  })
  it('does not allow the project library in a guest file table', async () => {
    await expect(verifyPlainFiles('project', { 'references/originals/private.pdf': { sha256: 'a'.repeat(64), size: 1 } }, { discussions: 'validation' })).rejects.toMatchObject({ code: 'validation_error' })
  })
})
