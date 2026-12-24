import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PLAYER_REMARK_CAP, type Game } from '../ledger.ts'
import { buildClubShareUrl } from '../share.ts'
import { createFileClubStore } from './fileStore.ts'
import { SHARE_PREFIX, createMemoryClubStore, handleClubApiRequest, handleClubRequest, type ClubStore } from './ledger.ts'

const sample: Game = {
  id: 'g1',
  title: 'Friday',
  playedAt: '2026-11-08T12:00:00.000Z',
  oneBuyIn: 200,
  players: [{ name: 'Alex', buyIns: 1, left: 400, net: 200 }],
}

test('a saved game keeps each player vibe and the game comment', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, { op: 'create', name: 'Notes', readPassword: 'notes1' })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const saved = await handleClubRequest(store, {
    op: 'save',
    token: created.token,
    game: {
      ...sample,
      comment: '  Slow and loud.  ',
      players: [
        { ...sample.players[0], vibe: 5 },
        { name: 'Sam', buyIns: 1, left: 0, net: -200, vibe: 101 },
      ],
    },
  })
  assert.equal(saved.ok, true)
  if (!saved.ok) return
  const game = saved.club.games[0]
  assert.equal(game?.comment, 'Slow and loud.')
  assert.equal(game?.players.find((player) => player.name === 'Alex')?.vibe, 5)
  assert.equal(game?.players.find((player) => player.name === 'Sam')?.vibe, undefined)
  const cleared = await handleClubRequest(store, {
    op: 'save',
    token: created.token,
    game: { ...game, comment: '   ', players: game?.players.map((player) => ({ ...player, vibe: undefined })) },
  })
  assert.equal(cleared.ok, true)
  if (!cleared.ok) return
  assert.equal(cleared.club.games[0]?.comment, undefined)
  assert.equal(cleared.club.games[0]?.players.every((player) => player.vibe === undefined), true)
})

test('updating notes merges only the changed field and does not restore a deleted game', async () => {
  const store = createMemoryClubStore()
  const initial: Game = {
    ...sample,
    players: [
      { name: 'Alex', buyIns: 1, left: 400, net: 200 },
      { name: 'Sam', buyIns: 1, left: 0, net: -200 },
    ],
  }
  const created = await handleClubRequest(store, { op: 'create', name: 'Notes', readPassword: 'notes2', games: [initial] })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const alexVibe = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { vibe: { name: 'Alex', score: 5 } },
  })
  assert.equal(alexVibe.ok, true)
  if (!alexVibe.ok) return
  assert.equal(alexVibe.club.games[0]?.players.find((player) => player.name === 'Alex')?.vibe, 5)

  const samVibe = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { vibe: { name: 'Sam', score: 2 } },
  })
  assert.equal(samVibe.ok, true)
  if (!samVibe.ok) return
  assert.equal(samVibe.club.games[0]?.players.find((player) => player.name === 'Alex')?.vibe, 5)
  assert.equal(samVibe.club.games[0]?.players.find((player) => player.name === 'Sam')?.vibe, 2)

  const zeroVibe = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { vibe: { name: 'Alex', score: 0 } },
  })
  assert.equal(zeroVibe.ok, true)
  if (!zeroVibe.ok) return
  assert.equal(zeroVibe.club.games[0]?.players.find((player) => player.name === 'Alex')?.vibe, 0)
  assert.equal(zeroVibe.club.games[0]?.players.find((player) => player.name === 'Sam')?.vibe, 2)

  const withComment = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { comment: '  Wild river.  ' },
  })
  assert.equal(withComment.ok, true)
  if (!withComment.ok) return
  assert.equal(withComment.club.games[0]?.comment, 'Wild river.')
  assert.equal(withComment.club.games[0]?.players.find((player) => player.name === 'Alex')?.vibe, 0)
  assert.equal(withComment.club.games[0]?.players.find((player) => player.name === 'Sam')?.vibe, 2)

  const firstRemark = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { remark: { name: 'Alex', id: 'r1', text: '  Too loose.  ', createdAt: '2000-01-01T00:00:00.000Z' } },
  })
  assert.equal(firstRemark.ok, true)
  if (!firstRemark.ok) return
  const firstTime = firstRemark.club.games[0]?.players.find((player) => player.name === 'Alex')?.remarks?.[0]?.createdAt
  assert.ok(firstTime && Number.isFinite(Date.parse(firstTime)))
  assert.notEqual(firstTime, '2000-01-01T00:00:00.000Z')
  const secondRemark = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { remark: { name: 'alex', id: 'r2', text: 'Called light' } },
  })
  assert.equal(secondRemark.ok, true)
  if (!secondRemark.ok) return
  const alex = secondRemark.club.games[0]?.players.find((player) => player.name === 'Alex')
  const secondTime = alex?.remarks?.[1]?.createdAt
  assert.ok(secondTime && Number.isFinite(Date.parse(secondTime)))
  assert.deepEqual(alex?.remarks, [
    { id: 'r1', text: 'Too loose.', createdAt: firstTime },
    { id: 'r2', text: 'Called light', createdAt: secondTime },
  ])
  assert.equal(alex?.vibe, 0)
  assert.equal(secondRemark.club.games[0]?.comment, 'Wild river.')
  assert.equal(secondRemark.club.games[0]?.players.find((player) => player.name === 'Sam')?.remarks, undefined)

  const replayed = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { remark: { name: 'Alex', id: 'r1', text: 'Should not duplicate' } },
  })
  assert.equal(replayed.ok, true)
  if (!replayed.ok) return
  assert.deepEqual(replayed.club.games[0]?.players.find((player) => player.name === 'Alex')?.remarks, alex?.remarks)

  const removed = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { remark: { name: 'Alex', id: 'r1', text: null } },
  })
  assert.equal(removed.ok, true)
  if (!removed.ok) return
  assert.deepEqual(removed.club.games[0]?.players.find((player) => player.name === 'Alex')?.remarks, [
    { id: 'r2', text: 'Called light', createdAt: secondTime },
  ])

  const rejected = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { remark: { name: 'Alex', id: 'r3', text: '   ' } },
  })
  assert.deepEqual(rejected, { ok: false, reason: 'failed' })

  const deleted = await handleClubRequest(store, { op: 'delete', token: created.token, gameId: initial.id })
  assert.equal(deleted.ok, true)

  const afterDelete = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: initial.id,
    patch: { comment: 'Should not restore' },
  })
  assert.deepEqual(afterDelete, { ok: false, reason: 'missing' })

  const refreshed = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(refreshed.ok, true)
  if (!refreshed.ok) return
  assert.equal(refreshed.club.games.length, 0)
})

test('overlapping note updates keep both scores', async () => {
  const store = createMemoryClubStore()
  const initial: Game = {
    ...sample,
    players: [
      { name: 'Alex', buyIns: 1, left: 400, net: 200 },
      { name: 'Sam', buyIns: 1, left: 0, net: -200 },
    ],
  }
  const created = await handleClubRequest(store, { op: 'create', name: 'Overlap', readPassword: 'notes3', games: [initial] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const [alex, sam] = await Promise.all([
    handleClubRequest(store, {
      op: 'updateNotes',
      token: created.token,
      gameId: initial.id,
      patch: { vibe: { name: 'Alex', score: 5 } },
    }),
    handleClubRequest(store, {
      op: 'updateNotes',
      token: created.token,
      gameId: initial.id,
      patch: { vibe: { name: 'Sam', score: 2 } },
    }),
  ])
  assert.equal(alex.ok, true)
  assert.equal(sam.ok, true)
  const refreshed = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(refreshed.ok, true)
  if (!refreshed.ok) return
  assert.equal(refreshed.club.games[0]?.players.find((player) => player.name === 'Alex')?.vibe, 5)
  assert.equal(refreshed.club.games[0]?.players.find((player) => player.name === 'Sam')?.vibe, 2)
})

test('game comments append concurrently, survive retries, and can be removed individually', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, {
    op: 'create', name: 'Table', readPassword: 'table1', games: [{ ...sample, comment: 'Original note' }],
  })
  assert.ok(created.ok)
  const { token } = created
  const write = (id: string, text: string | null) => handleClubRequest(store, {
    op: 'updateNotes', token, gameId: sample.id, patch: { gameComment: { id, text } },
  })
  const results = await Promise.all([write('a', '  First\nline  '), write('b', 'Second')])
  assert.ok(results.every((result) => result.ok))
  assert.equal((await write('empty', '   ')).ok, false)
  const refreshed = await handleClubRequest(store, { op: 'refresh', token })
  assert.ok(refreshed.ok)
  const saved = refreshed.club.games[0]
  assert.equal(saved.comment, 'Original note')
  assert.deepEqual(saved.comments?.map((entry) => entry.text).sort(), ['First\nline', 'Second'])
  assert.ok(saved.comments?.every((entry) => entry.createdAt && Number.isFinite(Date.parse(entry.createdAt))))
  const retry = await write('a', 'Duplicate')
  assert.ok(retry.ok)
  assert.deepEqual(retry.club.games[0], saved)

  const share = await handleClubApiRequest(store, { op: 'shareGame', token, gameId: saved.id })
  assert.ok(share.ok && 'shareId' in share)
  const removed = await write('a', null)
  assert.ok(removed.ok)
  assert.deepEqual(removed.club.games[0].comments, saved.comments.filter((entry) => entry.id === 'b'))
  const last = await write('b', null)
  assert.ok(last.ok)
  assert.deepEqual(last.club.games[0], { ...sample, comment: 'Original note' })
  const snapshot = await handleClubApiRequest(store, { op: 'readGameShare', shareId: share.shareId })
  assert.ok(snapshot.ok && 'game' in snapshot)
  assert.deepEqual(snapshot.game, saved)
  assert.equal((await handleClubRequest(store, { op: 'delete', token, gameId: sample.id })).ok, true)
  assert.deepEqual(
    await handleClubApiRequest(store, { op: 'readGameShare', shareId: share.shareId }),
    { ok: false, reason: 'missing' },
  )
})

test('overlapping comments on one player both stay', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, { op: 'create', name: 'Remarks', readPassword: 'notes5', games: [sample] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const [first, second] = await Promise.all([
    handleClubRequest(store, {
      op: 'updateNotes',
      token: created.token,
      gameId: sample.id,
      patch: { remark: { name: 'Alex', id: 'r1', text: 'First' } },
    }),
    handleClubRequest(store, {
      op: 'updateNotes',
      token: created.token,
      gameId: sample.id,
      patch: { remark: { name: 'Alex', id: 'r2', text: 'Second' } },
    }),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  const refreshed = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(refreshed.ok, true)
  if (!refreshed.ok) return
  const remarks = refreshed.club.games[0]?.players[0]?.remarks ?? []
  assert.deepEqual(remarks.map((remark) => remark.text).sort(), ['First', 'Second'])
})

test('a comment past the cap is rejected and the saved lines stay', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, { op: 'create', name: 'Cap', readPassword: 'notes6', games: [sample] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  for (let index = 0; index < PLAYER_REMARK_CAP; index += 1) {
    const saved = await handleClubRequest(store, {
      op: 'updateNotes',
      token: created.token,
      gameId: sample.id,
      patch: { remark: { name: 'Alex', id: `r${index}`, text: `Line ${index}` } },
    })
    assert.equal(saved.ok, true)
  }
  const overflow = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: sample.id,
    patch: { remark: { name: 'Alex', id: 'overflow', text: 'One more' } },
  })
  assert.deepEqual(overflow, { ok: false, reason: 'failed' })
  const replayed = await handleClubRequest(store, {
    op: 'updateNotes',
    token: created.token,
    gameId: sample.id,
    patch: { remark: { name: 'Alex', id: 'r0', text: 'Line 0' } },
  })
  assert.equal(replayed.ok, true)
  const refreshed = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(refreshed.ok, true)
  if (!refreshed.ok) return
  const remarks = refreshed.club.games[0]?.players[0]?.remarks ?? []
  assert.equal(remarks.length, PLAYER_REMARK_CAP)
  assert.equal(remarks.some((remark) => remark.id === 'overflow'), false)
  assert.equal(remarks[0]?.text, 'Line 0')
})

test('a note write that loses the race does not restore a deleted game', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, { op: 'create', name: 'Race', readPassword: 'notes4', games: [sample] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  const racing: ClubStore = {
    get: (key) => store.get(key),
    setNew: (key, value) => store.setNew(key, value),
    set: (key, value) => store.set(key, value),
    replace: async (key, expected, value) => {
      if (!held && key.includes(sample.id)) {
        held = true
        await gate
      }
      return store.replace(key, expected, value)
    },
    delete: (key) => store.delete(key),
    list: (prefix) => store.list(prefix),
  }
  const writing = handleClubRequest(racing, {
    op: 'updateNotes',
    token: created.token,
    gameId: sample.id,
    patch: { comment: 'Too late' },
  })
  for (let turn = 0; turn < 20 && !held; turn += 1) await Promise.resolve()
  assert.equal(held, true)
  const deleted = await handleClubRequest(store, { op: 'delete', token: created.token, gameId: sample.id })
  assert.equal(deleted.ok, true)
  release()
  const written = await writing
  assert.equal(written.ok, false)
  const refreshed = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(refreshed.ok, true)
  if (!refreshed.ok) return
  assert.equal(refreshed.club.games.length, 0)
})

test('a club and its games stay on the server', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, {
    op: 'create',
    name: 'Friday night',
    readPassword: 'look',
    games: [sample],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const opened = await handleClubRequest(store, { op: 'open', readPassword: 'look' })
  assert.equal(opened.ok, true)
  if (!opened.ok) return
  assert.equal(opened.club.name, 'Friday night')
  assert.equal(opened.club.games.length, 1)
  assert.equal((await handleClubRequest(store, { op: 'open', readPassword: 'nope' })).ok, false)
  const saved = await handleClubRequest(store, {
    op: 'save',
    token: opened.token,
    game: { ...sample, id: 'g2', playedAt: '2026-11-09T12:00:00.000Z' },
  })
  assert.equal(saved.ok, true)
  if (!saved.ok) return
  assert.equal(saved.club.games[0]?.id, 'g2')
  const again = await handleClubRequest(store, { op: 'restore', token: opened.token })
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(again.club.games.length, 2)
})

test('short game shares expose only the saved snapshot, without a club session', async () => {
  const store = createMemoryClubStore()
  const owner = await handleClubRequest(store, { op: 'create', name: 'Owner', readPassword: 'alpha', games: [sample] })
  const other = await handleClubRequest(store, { op: 'create', name: 'Other', readPassword: 'beta' })
  assert.ok(owner.ok && other.ok)

  const share = { op: 'shareGame', gameId: sample.id }
  assert.deepEqual(await handleClubApiRequest(store, share), { ok: false, reason: 'denied' })
  assert.deepEqual(await handleClubApiRequest(store, { ...share, token: other.token }), { ok: false, reason: 'missing' })
  const created = await handleClubApiRequest(store, { ...share, token: owner.token })
  assert.ok(created.ok && 'shareId' in created)
  assert.match(created.shareId, /^[A-Za-z0-9_-]{16}$/)

  const openShare = { op: 'readGameShare', shareId: created.shareId }
  assert.deepEqual(await handleClubApiRequest(store, openShare), { ok: true, game: sample, clubName: 'Owner' })
  assert.equal((await handleClubRequest(store, { op: 'delete', token: owner.token, gameId: sample.id })).ok, true)
  assert.deepEqual(await handleClubApiRequest(store, openShare), { ok: false, reason: 'missing' })
  assert.deepEqual(
    await handleClubApiRequest(store, { ...openShare, shareId: 'invalid' }),
    { ok: false, reason: 'missing' },
  )
  const legacyShareId = 'legacyGameShare1'
  await store.set(`${SHARE_PREFIX}game/${legacyShareId}`, JSON.stringify(sample))
  assert.deepEqual(await handleClubApiRequest(store, { ...openShare, shareId: legacyShareId }), { ok: true, game: sample })
})

test('short club shares can publish a large read-only snapshot of a club', async () => {
  const store = createMemoryClubStore()
  const games = Array.from({ length: 100 }, (_, index) => ({
    ...sample,
    id: `game-${index}`,
    title: `Game ${index} ${'Thursday at the River '.repeat(14).trimEnd()}`,
  }))
  assert.equal(buildClubShareUrl(games, 'https://example.com', '/'), null)
  const owner = await handleClubRequest(store, { op: 'create', name: 'Owner', readPassword: 'alpha', games })
  const empty = await handleClubRequest(store, { op: 'create', name: 'Empty', readPassword: 'beta' })
  assert.ok(owner.ok && empty.ok)
  assert.deepEqual(await handleClubApiRequest(store, { op: 'shareClub' }), { ok: false, reason: 'denied' })
  assert.deepEqual(await handleClubApiRequest(store, { op: 'shareClub', token: empty.token }), { ok: false, reason: 'empty' })
  const created = await handleClubApiRequest(store, { op: 'shareClub', token: owner.token })
  assert.ok(created.ok && 'shareId' in created)
  assert.match(created.shareId, /^[A-Za-z0-9_-]{16}$/)

  const read = { op: 'readClubShare', shareId: created.shareId }
  assert.deepEqual(await handleClubApiRequest(store, read), { ok: true, games, clubName: 'Owner' })
  assert.equal((await handleClubRequest(store, { op: 'delete', token: owner.token, gameId: games[0].id })).ok, true)
  assert.deepEqual(await handleClubApiRequest(store, read), { ok: true, games: games.slice(1), clubName: 'Owner' })
  assert.deepEqual(await handleClubApiRequest(store, { ...read, op: 'readGameShare' }), { ok: false, reason: 'missing' })
  const legacyShareId = 'legacyClubShare1'
  await store.set(`${SHARE_PREFIX}club/${legacyShareId}`, JSON.stringify(games))
  assert.deepEqual(await handleClubApiRequest(store, { ...read, shareId: legacyShareId }), { ok: true, games })
})

test('a player photo is stored beside the club and shown on a share', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, { op: 'create', name: 'Owner', readPassword: 'alpha', games: [sample] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.deepEqual(created.club.avatars, {})
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='
  const saved = await handleClubRequest(store, { op: 'setAvatar', token: created.token, name: ' Alex ', image: jpeg })
  assert.equal(saved.ok, true)
  if (!saved.ok) return
  assert.equal(saved.club.avatars.alex, jpeg)
  assert.equal(saved.club.games[0]?.players[0]?.name, 'Alex')
  assert.equal(saved.club.games[0]?.players[0]?.net, 200)
  const again = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(again.club.avatars.alex, jpeg)
  assert.deepEqual(await handleClubRequest(store, { op: 'setAvatar', token: created.token, name: 'Alex', image: 'data:image/svg+xml;base64,PHN2Zw==' }), { ok: false, reason: 'failed' })
  const clubShare = await handleClubApiRequest(store, { op: 'shareClub', token: created.token })
  assert.ok(clubShare.ok && 'shareId' in clubShare)
  const readClub = await handleClubApiRequest(store, { op: 'readClubShare', shareId: clubShare.shareId })
  assert.equal(readClub.ok, true)
  if (!readClub.ok || !('games' in readClub)) return
  assert.deepEqual(readClub.avatars, { alex: jpeg })
  const gameShare = await handleClubApiRequest(store, { op: 'shareGame', token: created.token, gameId: sample.id })
  assert.ok(gameShare.ok && 'shareId' in gameShare)
  const readGame = await handleClubApiRequest(store, { op: 'readGameShare', shareId: gameShare.shareId })
  assert.equal(readGame.ok, true)
  if (!readGame.ok || !('game' in readGame)) return
  assert.deepEqual(readGame.avatars, { alex: jpeg })
  assert.equal(readGame.game.players[0]?.buyIns, 1)
})

test('overlapping avatar saves keep every photo', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, { op: 'create', name: 'Owner', readPassword: 'alpha', games: [sample] })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='
  const other = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxB='
  await Promise.all([
    handleClubRequest(store, { op: 'setAvatar', token: created.token, name: 'Ada', image: jpeg }),
    handleClubRequest(store, { op: 'setAvatar', token: created.token, name: 'Bea', image: other }),
  ])
  const again = await handleClubRequest(store, { op: 'refresh', token: created.token })
  assert.equal(again.ok, true)
  if (!again.ok) return
  assert.equal(again.club.avatars.ada, jpeg)
  assert.equal(again.club.avatars.bea, other)
  assert.equal(again.club.games[0]?.players[0]?.net, 200)
})

test('server names and passwords stay unique', async () => {
  const store = createMemoryClubStore()
  await handleClubRequest(store, {
    op: 'create',
    name: 'Friday night',
    readPassword: 'look',
    games: [],
  })
  const sameName = await handleClubRequest(store, {
    op: 'create',
    name: 'friday night',
    readPassword: 'alpha',
    games: [],
  })
  assert.equal(sameName.ok, false)
  if (sameName.ok) return
  assert.equal(sameName.reason, 'name')
  const samePassword = await handleClubRequest(store, {
    op: 'create',
    name: 'Saturday',
    readPassword: 'look',
    games: [],
  })
  assert.equal(samePassword.ok, false)
  if (samePassword.ok) return
  assert.equal(samePassword.reason, 'read')
})

test('a club that already has games ignores a second phone', async () => {
  const store = createMemoryClubStore()
  const created = await handleClubRequest(store, {
    op: 'create',
    name: 'Friday night',
    readPassword: 'look',
    games: [sample],
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  const imported = await handleClubRequest(store, {
    op: 'import',
    token: created.token,
    games: [{ ...sample, id: 'local' }],
  })
  assert.equal(imported.ok, true)
  if (!imported.ok) return
  assert.equal(imported.club.games.length, 1)
  assert.equal(imported.club.games[0]?.id, 'g1')
})

test('a failed create releases the club name', async () => {
  const store = createMemoryClubStore()
  let failWrites = true
  const flaky: ClubStore = {
    get: (key) => store.get(key),
    setNew: (key, value) => store.setNew(key, value),
    set: async (key, value) => {
      if (failWrites && key.startsWith('game/')) throw new Error('disk')
      await store.set(key, value)
    },
    replace: (key, expected, value) => store.replace(key, expected, value),
    delete: (key) => store.delete(key),
    list: (prefix) => store.list(prefix),
  }
  const created = await handleClubRequest(flaky, {
    op: 'create',
    name: 'Friday night',
    readPassword: 'look',
    games: [sample],
  })
  assert.equal(created.ok, false)
  if (created.ok) return
  assert.equal(created.reason, 'failed')
  assert.equal((await handleClubRequest(store, { op: 'open', readPassword: 'look' })).ok, false)
  failWrites = false
  const again = await handleClubRequest(flaky, {
    op: 'create',
    name: 'Friday night',
    readPassword: 'look',
    games: [],
  })
  assert.equal(again.ok, true)
})

test('a corrupt club file is not replaced with an empty store', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'felt-clubs-'))
  try {
    const file = join(dir, 'clubs.json')
    const broken = '{"name/kept":"hash"'
    await writeFile(file, broken)
    const store = createFileClubStore(file)
    await assert.rejects(() => store.get('name/kept'))
    assert.equal(await readFile(file, 'utf8'), broken)
    await assert.rejects(() => store.set('name/other', 'value'))
    assert.equal(await readFile(file, 'utf8'), broken)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a missing club file starts empty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'felt-clubs-'))
  try {
    const file = join(dir, 'clubs.json')
    const store = createFileClubStore(file)
    assert.equal(await store.get('missing'), null)
    assert.equal(await store.setNew('name/kept', 'hash'), true)
    assert.equal(await store.get('name/kept'), 'hash')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
