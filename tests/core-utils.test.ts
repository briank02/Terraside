import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLibraryRoot, resolveLibraryEntry } from '../electron/library-access'
import { getRandomRank, joinPath, libraryImageUrl } from '../src/library-utils'
import { parseSavedPage } from '../src/reader-utils'

test('joinPath uses the parent path separator', () => {
  assert.equal(joinPath('C:\\Library', 'Series'), 'C:\\Library\\Series')
  assert.equal(joinPath('/media/library', 'Series'), '/media/library/Series')
})

test('joinPath does not duplicate a trailing separator', () => {
  assert.equal(joinPath('C:\\Library\\', 'Series'), 'C:\\Library\\Series')
  assert.equal(joinPath('/media/library/', 'Series'), '/media/library/Series')
})

test('getRandomRank is deterministic for the same seed', () => {
  const first = getRandomRank('Series 12', 42)
  assert.equal(first, getRandomRank('Series 12', 42))
  assert.notEqual(first, getRandomRank('Series 12', 43))
  assert.ok(Number.isInteger(first) && first >= 0 && first <= 0xffffffff)
})

test('parseSavedPage accepts only positive integers', () => {
  assert.equal(parseSavedPage('17'), 17)
  assert.equal(parseSavedPage(null), 1)
  assert.equal(parseSavedPage(''), 1)
  assert.equal(parseSavedPage('0'), 1)
  assert.equal(parseSavedPage('-2'), 1)
  assert.equal(parseSavedPage('2.5'), 1)
  assert.equal(parseSavedPage('7pages'), 1)
})

test('library image URLs preserve special characters in paths', () => {
  const filePath = 'C:\\Library\\Chapter #2\\page 1 + 50% (작품).png'
  const url = new URL(libraryImageUrl('thumb', filePath))
  assert.equal(url.host, 'media')
  assert.equal(url.pathname, '/thumb')
  assert.equal(url.searchParams.get('path'), filePath)
})

test('library access accepts files within the selected root and rejects paths that resolve outside it', async t => {
  const base = await mkdtemp(path.join(tmpdir(), 'terraside-library-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const selected = path.join(base, 'library')
  const chapter = path.join(selected, 'chapter')
  const sibling = path.join(base, 'library-other')
  const external = path.join(selected, 'external')
  await mkdir(chapter, { recursive: true })
  await mkdir(sibling)
  const page = path.join(chapter, 'page.png')
  const outside = path.join(sibling, 'page.png')
  await writeFile(page, 'fixture')
  await writeFile(outside, 'fixture')
  const root = await createLibraryRoot(selected)
  assert.ok(root)
  assert.equal((await resolveLibraryEntry(root, page, 'file'))?.path, page)
  assert.equal((await resolveLibraryEntry(root, selected, 'directory'))?.path, selected)
  assert.equal(await resolveLibraryEntry(root, chapter, 'file'), null)
  assert.equal(await resolveLibraryEntry(root, outside, 'file'), null)
  assert.equal(await resolveLibraryEntry(root, `${selected}${path.sep}..${path.sep}library-other${path.sep}page.png`, 'file'), null)
  assert.equal(await resolveLibraryEntry(root, 'chapter/page.png', 'file'), null)
  assert.equal(await resolveLibraryEntry(root, { path: page }, 'file'), null)

  await t.test('denies a junction pointing outside the library', async t => {
    try {
      await symlink(sibling, external, 'junction')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      t.skip('Windows did not allow creating a junction in the test directory')
      return
    }
    assert.equal(await resolveLibraryEntry(root, path.join(external, 'page.png'), 'file'), null)
    assert.equal(await resolveLibraryEntry(root, external, 'directory'), null)
  })
})
