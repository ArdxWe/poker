import assert from 'node:assert/strict'
import test from 'node:test'
import type { Game } from './ledger.ts'
import {
  buildClubShareUrl,
  buildShareUrl,
  buildShortShareUrl,
  decodeClubShare,
  decodeClubShareSnapshot,
  decodeGameShare,
  decodeGameShareSnapshot,
  encodeClubShare,
  encodeGameShare,
  readClubTokenFromLocation,
  readShareTokenFromLocation,
  readShortShareFromLocation,
} from './share.ts'

const sample: Game = {
  id: 'g1',
  title: 'Friday',
  playedAt: '2026-11-08T12:00:00.000Z',
  oneBuyIn: 200,
  players: [
    { name: 'Alex', buyIns: 2, left: 100, net: -300 },
    { name: 'Sam', buyIns: 1, left: 500, net: 300 },
  ],
}

test('a game round-trips through a share token', () => {
  const token = encodeGameShare(sample)
  assert.equal(decodeGameShare(token)?.title, 'Friday')
  assert.deepEqual(decodeGameShare(token), sample)
})

test('a share keeps each vibe and the game comment', () => {
  const noted = {
    ...sample,
    comment: 'Slow and loud.',
    players: sample.players.map((player, index) => (index === 0 ? { ...player, vibe: 0 } : player)),
  }
  assert.deepEqual(decodeGameShare(encodeGameShare(noted)), noted)
  const messy = decodeGameShare(encodeGameShare({
    ...noted,
    comment: '   ',
    players: noted.players.map((player) => ({ ...player, vibe: 101 as unknown as 4 })),
  }))
  assert.equal(messy?.comment, undefined)
  assert.equal(messy?.players[0]?.vibe, undefined)
})

test('inline game and club shares retain the original note and appended comments', () => {
  const game = {
    ...sample,
    comment: 'Original',
    comments: [
      { id: 'c1', text: 'First\ncomment', createdAt: '2026-11-08T12:01:00.000Z' },
      { id: 'c2', text: 'Second', createdAt: '2026-11-08T12:02:00.000Z' },
    ],
  }
  assert.deepEqual(decodeGameShare(encodeGameShare(game)), game)
  assert.deepEqual(decodeClubShare(encodeClubShare([game])), [game])
})

test('a share keeps every comment on a player', () => {
  const noted = {
    ...sample,
    players: sample.players.map((player, index) => (
      index === 0
        ? { ...player, remarks: [
            { id: 'r1', text: 'Too loose.' },
            { id: 'r2', text: 'Nice bluff.', createdAt: '2026-11-08T12:10:00.000Z' },
          ] }
        : player
    )),
  }
  assert.deepEqual(decodeGameShare(encodeGameShare(noted)), noted)
  const messy = decodeGameShare(encodeGameShare({
    ...noted,
    players: noted.players.map((player, index) => (
      index === 0
        ? { ...player, remarks: [{ id: 'r1', text: '   ' }, { id: 'ok', text: 'Kept', createdAt: 'invalid' }, { text: 'no id' }] }
        : player
    )),
  }))
  assert.deepEqual(messy?.players[0]?.remarks, [{ id: 'ok', text: 'Kept' }])
  assert.equal(messy?.players[1]?.remarks, undefined)
})

test('a share url puts the token in the hash', () => {
  const url = buildShareUrl(sample, 'https://example.com', '/')
  assert.ok(url)
  assert.match(url, /^https:\/\/example\.com\/#g=/)
  const token = url.split('#g=')[1]
  assert.deepEqual(decodeGameShare(token), sample)
})

test('a game with too many comments does not copy a link that cannot open', () => {
  const remarks = Array.from({ length: 20 }, (_, index) => ({ id: `r${index}`, text: 'x'.repeat(140) }))
  const players = Array.from({ length: 6 }, (_, index) => ({
    name: `Player ${index}`,
    buyIns: 1,
    left: 100,
    net: 0,
    remarks,
  }))
  assert.equal(buildShareUrl({ ...sample, players }, 'https://example.com', '/'), null)
})

test('an inline game share can carry its club name and still decode as a game', () => {
  const shareUrl = buildShareUrl({ ...sample, clubName: 'River House' }, 'https://example.com', '/')
  assert.ok(shareUrl)
  const url = new URL(shareUrl)
  const token = readShareTokenFromLocation(url)
  assert.ok(token)
  assert.deepEqual(decodeGameShareSnapshot(token), { game: sample, clubName: 'River House' })
  assert.deepEqual(decodeGameShare(token), sample)
  assert.deepEqual(decodeGameShareSnapshot(encodeGameShare(sample)), { game: sample })
})

test('share tokens are read from the location hash', () => {
  const token = encodeGameShare(sample)
  assert.equal(readShareTokenFromLocation({ hash: `#g=${token}` }), token)
  assert.equal(readShareTokenFromLocation({ hash: '' }), null)
  assert.equal(decodeGameShare('!!!'), null)
  assert.equal(readShareTokenFromLocation({ hash: '#c=club' }), null)
})

test('a short game URL carries only a share ID', () => {
  const shareId = 'Abcd1234abcd_-90'
  const url = new URL(buildShortShareUrl('game', shareId, 'https://example.com', '/'))
  assert.equal(url.href, `https://example.com/#s=${shareId}`)
  assert.deepEqual(readShortShareFromLocation(url), { kind: 'game', shareId })
  assert.equal(readShareTokenFromLocation(url), null)
  assert.equal(readShortShareFromLocation({ hash: '#g=old-game' }), null)
})

test('a short club URL is distinct from a legacy club URL and a short game URL', () => {
  const shareId = 'Abcd1234abcd_-90'
  const url = new URL(buildShortShareUrl('club', shareId, 'https://example.com', '/'))
  assert.equal(url.href, `https://example.com/#cs=${shareId}`)
  assert.deepEqual(readShortShareFromLocation(url), { kind: 'club', shareId })
  assert.equal(readClubTokenFromLocation(url), null)
  assert.equal(readShortShareFromLocation({ hash: '#c=old-club' }), null)
})

test('a club round-trips through a share token', () => {
  const games = [sample, { ...sample, id: 'g2', title: 'Saturday' }]
  const token = encodeClubShare(games)
  assert.deepEqual(decodeClubShare(token), games)
  const url = buildClubShareUrl(games, 'https://example.com', '/')
  assert.ok(url)
  assert.match(url, /^https:\/\/example\.com\/#c=/)
  const clubToken = url.slice(url.indexOf('#c=') + 3)
  assert.deepEqual(decodeClubShare(clubToken), games)
  assert.equal(readClubTokenFromLocation({ hash: `#c=${clubToken}` }), clubToken)
  assert.equal(readShareTokenFromLocation({ hash: `#c=${clubToken}` }), null)
})

test('an inline share keeps player photos when they fit', () => {
  const jpeg = `data:image/jpeg;base64,${'A'.repeat(80)}`
  const gameUrl = buildShareUrl({ ...sample, clubName: 'River House', avatars: { alex: jpeg } }, 'https://example.com', '/')
  assert.ok(gameUrl)
  const gameToken = readShareTokenFromLocation(new URL(gameUrl))
  assert.ok(gameToken)
  assert.deepEqual(decodeGameShareSnapshot(gameToken), { game: sample, clubName: 'River House', avatars: { alex: jpeg } })
  const bulky = `data:image/jpeg;base64,${'A'.repeat(20_000)}`
  const bulkyUrl = buildShareUrl({ ...sample, avatars: { alex: bulky } }, 'https://example.com', '/')
  assert.ok(bulkyUrl)
  const bulkyToken = bulkyUrl.split('#g=')[1]
  assert.ok(bulkyToken.length <= 12_000)
  assert.deepEqual(decodeGameShare(bulkyToken), sample)
  assert.equal(decodeGameShareSnapshot(bulkyToken)?.avatars, undefined)
  const clubUrl = buildClubShareUrl({ games: [sample], avatars: { alex: jpeg } }, 'https://example.com', '/')
  assert.ok(clubUrl)
  const clubToken = clubUrl.slice(clubUrl.indexOf('#c=') + 3)
  assert.deepEqual(decodeClubShareSnapshot(clubToken), { games: [sample], avatars: { alex: jpeg } })
})

test('a club share rejects an empty list and a broken token', () => {
  assert.equal(buildClubShareUrl([], 'https://example.com', '/'), null)
  assert.equal(decodeClubShare(''), null)
  assert.equal(decodeClubShare('!!!'), null)
  assert.equal(decodeClubShare('a'.repeat(60001)), null)
  assert.equal(readClubTokenFromLocation({ hash: '#g=game' }), null)
})
