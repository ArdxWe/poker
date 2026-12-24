import { avatarsFor, avatarKey, isAvatarImage, readAvatarMap, AVATAR_LIMIT, type AvatarMap } from '../avatar.ts'
import { digestSecret } from '../clubs.ts'
import { applyGameNotePatch, readGameComment, readPlayerRemarkText, readRemarkId, readVibe, type Game, type GameNotePatch } from '../ledger.ts'
import {
  SHARE_ID_PATTERN,
  newShareId,
  readClubShareSnapshot,
  readGameShareSnapshot,
  type ClubShareSnapshot,
  type GameShareSnapshot,
  type ShareKind,
} from '../share.ts'
import { readStoredGame } from '../storage.ts'

export type ClubStore = {
  get(key: string): Promise<string | null>
  setNew(key: string, value: string): Promise<boolean>
  set(key: string, value: string): Promise<void>
  /** Writes `value` only when the stored text is still `expected`. */
  replace(key: string, expected: string, value: string): Promise<boolean>
  delete(key: string): Promise<void>
  list(prefix: string): Promise<string[]>
}

type ClubRow = {
  id: string
  name: string
  nameKey: string
  readHash: string
  writeHash: string
  readerId: string
  writerId: string
  games: Game[]
  avatars: AvatarMap
}

export type ClubResponse =
  | { ok: true; token: string; club: ClubRow }
  | { ok: false; reason: 'empty' | 'same' | 'name' | 'read' | 'write' | 'denied' | 'missing' | 'failed' }

type ClubFailure = Extract<ClubResponse, { ok: false }>
export type CreateShareResponse = { ok: true; shareId: string } | ClubFailure
export type ReadGameShareResponse = ({ ok: true } & GameShareSnapshot) | ClubFailure
export type ReadClubShareResponse = ({ ok: true } & ClubShareSnapshot) | ClubFailure
export const SHARE_PREFIX = 'share/'

function byNewest(games: readonly Game[]): Game[] {
  return [...games].sort((left, right) => right.playedAt.localeCompare(left.playedAt))
}

function readGames(value: unknown): Game[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((game) => {
    const normalized = readStoredGame(game)
    return normalized ? [normalized] : []
  })
}

async function token(): Promise<string> {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function readJson(store: ClubStore, key: string): Promise<unknown> {
  const raw = await store.get(key)
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

async function loadGame(store: ClubStore, key: string): Promise<Game | null> {
  return readStoredGame(await readJson(store, key))
}

async function loadClubDetails(store: ClubStore, readHash: string): Promise<Omit<ClubRow, 'games' | 'avatars'> | null> {
  const parsed = await readJson(store, `club/${readHash}`)
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as { id?: unknown; name?: unknown; nameKey?: unknown; readHash?: unknown; writeHash?: unknown }
  if (typeof record.name !== 'string' || record.readHash !== readHash || typeof record.writeHash !== 'string') return null
  return {
    id: typeof record.id === 'string' ? record.id : readHash,
    name: record.name,
    nameKey: typeof record.nameKey === 'string' ? record.nameKey : record.name.toLocaleLowerCase(),
    readHash,
    writeHash: record.writeHash,
    readerId: '',
    writerId: '',
  }
}

function avatarFile(readHash: string, name: string): string {
  return `avatar/${readHash}/${encodeURIComponent(name)}`
}

async function loadAvatars(store: ClubStore, readHash: string): Promise<AvatarMap> {
  const avatars = readAvatarMap(await readJson(store, `avatar/${readHash}`))
  const prefix = `avatar/${readHash}/`
  for (const key of await store.list(prefix)) {
    const name = decodeURIComponent(key.slice(prefix.length))
    const image = await store.get(key)
    if (isAvatarImage(image)) avatars[avatarKey(name)] = image
  }
  return avatars
}

async function migrateLegacyAvatars(store: ClubStore, readHash: string): Promise<void> {
  const legacy = readAvatarMap(await readJson(store, `avatar/${readHash}`))
  const names = Object.keys(legacy)
  if (names.length === 0) return
  for (const name of names) await store.set(avatarFile(readHash, name), legacy[name])
  await store.delete(`avatar/${readHash}`)
}

async function loadClub(store: ClubStore, readHash: string): Promise<ClubRow | null> {
  const details = await loadClubDetails(store, readHash)
  if (!details) return null
  const keys = await store.list(`game/${readHash}/`)
  const games: Game[] = []
  for (const key of keys) {
    const game = await loadGame(store, key)
    if (game) games.push(game)
  }
  return { ...details, games: byNewest(games), avatars: await loadAvatars(store, readHash) }
}

async function openSession(store: ClubStore, readHash: string): Promise<ClubResponse> {
  const club = await loadClub(store, readHash)
  if (!club) return { ok: false, reason: 'missing' }
  const session = await token()
  await store.set(`session/${session}`, readHash)
  return { ok: true, token: session, club }
}

async function sessionReadHash(store: ClubStore, session: unknown): Promise<string | null> {
  if (typeof session !== 'string' || !session) return null
  return store.get(`session/${session}`)
}

async function sessionClub(store: ClubStore, session: unknown): Promise<ClubRow | null> {
  const readHash = await sessionReadHash(store, session)
  return readHash ? loadClub(store, readHash) : null
}

async function saveShare(
  store: ClubStore,
  kind: ShareKind,
  snapshot: (Game & { clubName: string; clubId?: string }) | ClubShareSnapshot,
): Promise<CreateShareResponse> {
  const shareId = newShareId()
  const stored = await store.setNew(`${SHARE_PREFIX}${kind}/${shareId}`, JSON.stringify(snapshot))
  return stored ? { ok: true, shareId } : { ok: false, reason: 'failed' }
}

async function readShare(store: ClubStore, kind: ShareKind, shareId: unknown): Promise<unknown> {
  if (typeof shareId !== 'string' || !SHARE_ID_PATTERN.test(shareId)) return null
  return readJson(store, `${SHARE_PREFIX}${kind}/${shareId}`)
}

async function createGameShare(store: ClubStore, session: unknown, gameId: unknown): Promise<CreateShareResponse> {
  const readHash = await sessionReadHash(store, session)
  if (!readHash) return { ok: false, reason: 'denied' }
  if (typeof gameId !== 'string' || !gameId) return { ok: false, reason: 'missing' }
  const [game, club] = await Promise.all([
    loadGame(store, `game/${readHash}/${gameId}`),
    loadClubDetails(store, readHash),
  ])
  if (!club || !game || game.id !== gameId) return { ok: false, reason: 'missing' }
  const avatars = avatarsFor(await loadAvatars(store, readHash), game.players.map((player) => player.name))
  const snapshot = Object.keys(avatars).length > 0
    ? { ...game, clubName: club.name, clubId: readHash, avatars }
    : { ...game, clubName: club.name, clubId: readHash }
  return saveShare(store, 'game', snapshot)
}

async function createClubShare(store: ClubStore, session: unknown): Promise<CreateShareResponse> {
  const club = await sessionClub(store, session)
  if (!club) return { ok: false, reason: 'denied' }
  if (club.games.length === 0) return { ok: false, reason: 'empty' }
  const names = club.games.flatMap((game) => game.players.map((player) => player.name))
  const avatars = avatarsFor(club.avatars, names)
  const snapshot = Object.keys(avatars).length > 0
    ? { games: club.games, clubName: club.name, clubId: club.readHash, avatars }
    : { games: club.games, clubName: club.name, clubId: club.readHash }
  return saveShare(store, 'club', snapshot)
}

function shareClubId(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const clubId = (value as { clubId?: unknown }).clubId
  return typeof clubId === 'string' && clubId ? clubId : null
}

async function readGameShare(store: ClubStore, shareId: unknown): Promise<ReadGameShareResponse> {
  const raw = await readShare(store, 'game', shareId)
  const snapshot = readGameShareSnapshot(raw)
  if (!snapshot) return { ok: false, reason: 'missing' }
  const clubId = shareClubId(raw)
  if (!clubId) return { ok: true, ...snapshot }
  const live = await loadGame(store, `game/${clubId}/${snapshot.game.id}`)
  if (!live || live.id !== snapshot.game.id) return { ok: false, reason: 'missing' }
  return { ok: true, ...snapshot }
}

async function readClubShare(store: ClubStore, shareId: unknown): Promise<ReadClubShareResponse> {
  const raw = await readShare(store, 'club', shareId)
  const snapshot = readClubShareSnapshot(raw)
  if (!snapshot) return { ok: false, reason: 'missing' }
  const clubId = shareClubId(raw)
  if (!clubId) return { ok: true, ...snapshot }
  const club = await loadClub(store, clubId)
  if (!club) return { ok: false, reason: 'missing' }
  const liveIds = new Set(club.games.map((game) => game.id))
  const games = snapshot.games.filter((game) => liveIds.has(game.id))
  if (games.length === 0) return { ok: false, reason: 'missing' }
  return { ok: true, ...snapshot, games }
}

export async function handleClubApiRequest(
  store: ClubStore,
  body: unknown,
): Promise<ClubResponse | CreateShareResponse | ReadGameShareResponse | ReadClubShareResponse> {
  if (body && typeof body === 'object') {
    const request = body as { op?: unknown; token?: unknown; gameId?: unknown; shareId?: unknown }
    if (request.op === 'shareGame') return createGameShare(store, request.token, request.gameId)
    if (request.op === 'readGameShare') return readGameShare(store, request.shareId)
    if (request.op === 'shareClub') return createClubShare(store, request.token)
    if (request.op === 'readClubShare') return readClubShare(store, request.shareId)
  }
  return handleClubRequest(store, body)
}

function readCommentPatch(value: unknown, readText: typeof readGameComment) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as { id?: unknown; text?: unknown }
  const id = readRemarkId(record.id)
  if (!id) return null
  if (record.text === null) return { id, text: null }
  const text = readText(record.text)
  return text ? { id, text, createdAt: new Date().toISOString() } : null
}

function readNotePatch(value: unknown): GameNotePatch | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as { vibe?: unknown; comment?: unknown; gameComment?: unknown; remark?: unknown }
  const patch: GameNotePatch = {}
  let hasField = false
  if (record.vibe !== undefined) {
    if (!record.vibe || typeof record.vibe !== 'object' || Array.isArray(record.vibe)) return null
    const vibe = record.vibe as { name?: unknown; score?: unknown }
    const name = typeof vibe.name === 'string' ? vibe.name.trim() : ''
    if (!name) return null
    if (vibe.score === null) {
      patch.vibe = { name, score: null }
    } else {
      const score = readVibe(vibe.score)
      if (score === undefined) return null
      patch.vibe = { name, score }
    }
    hasField = true
  }
  if ('comment' in record && record.comment !== undefined) {
    if (record.comment !== null && typeof record.comment !== 'string') return null
    patch.comment = record.comment
    hasField = true
  }
  if (record.gameComment !== undefined) {
    const comment = readCommentPatch(record.gameComment, readGameComment)
    if (!comment) return null
    patch.gameComment = comment
    hasField = true
  }
  if (record.remark !== undefined) {
    const remark = readCommentPatch(record.remark, readPlayerRemarkText)
    const name = (record.remark as { name?: unknown } | null)?.name
    if (!remark || typeof name !== 'string' || !name.trim()) return null
    patch.remark = { ...remark, name: name.trim() }
    hasField = true
  }
  return hasField ? patch : null
}

async function writeNote(
  store: ClubStore,
  key: string,
  gameId: string,
  patch: GameNotePatch,
): Promise<{ ok: true } | { ok: false; reason: 'missing' | 'failed' }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const raw = await store.get(key)
    if (!raw) return { ok: false, reason: 'missing' }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      return { ok: false, reason: 'failed' }
    }
    const existing = readStoredGame(parsed)
    if (!existing || existing.id !== gameId) return { ok: false, reason: 'missing' }
    const updated = applyGameNotePatch(existing, patch)
    if (patch.remark && patch.remark.text !== null) {
      const keyName = patch.remark.name.trim().toLocaleLowerCase()
      const player = updated.players.find((item) => item.name.trim().toLocaleLowerCase() === keyName)
      const landed = player?.remarks?.some((item) => item.id === patch.remark?.id)
      if (!landed) return { ok: false, reason: 'failed' }
    }
    const next = JSON.stringify(updated)
    if (next === raw || await store.replace(key, raw, next)) return { ok: true }
  }
  return { ok: false, reason: 'failed' }
}

export async function handleClubRequest(store: ClubStore, body: unknown): Promise<ClubResponse> {
  if (!body || typeof body !== 'object') return { ok: false, reason: 'failed' }
  const request = body as {
    op?: unknown
    name?: unknown
    readPassword?: unknown
    writePassword?: unknown
    games?: unknown
    token?: unknown
    game?: unknown
    gameId?: unknown
    patch?: unknown
    image?: unknown
  }
  if (request.op === 'create') {
    const name = typeof request.name === 'string' ? request.name.trim() : ''
    const password = typeof request.readPassword === 'string' ? request.readPassword.trim() : ''
    if (!name || !password) return { ok: false, reason: 'empty' }
    const readHash = await digestSecret(password)
    const nameKey = name.toLocaleLowerCase()
    const nameLock = `name/${await digestSecret(nameKey)}`
    if (!(await store.setNew(nameLock, readHash))) return { ok: false, reason: 'name' }
    const claimed = [nameLock]
    try {
      if (!(await store.setNew(`secret/${readHash}`, 'club'))) {
        await store.delete(nameLock)
        return { ok: false, reason: 'read' }
      }
      claimed.push(`secret/${readHash}`)
      const clubKey = `club/${readHash}`
      await store.set(
        clubKey,
        JSON.stringify({ id: readHash, name, nameKey, readHash, writeHash: readHash }),
      )
      claimed.push(clubKey)
      for (const game of readGames(request.games)) {
        const gameKey = `game/${readHash}/${game.id}`
        await store.set(gameKey, JSON.stringify(game))
        claimed.push(gameKey)
      }
      const opened = await openSession(store, readHash)
      if (!opened.ok) throw new Error('Club was not stored')
      return opened
    } catch {
      for (const key of claimed.reverse()) {
        try {
          await store.delete(key)
        } catch {
          // Keep releasing the rest so the name can be used again.
        }
      }
      return { ok: false, reason: 'failed' }
    }
  }
  if (request.op === 'open') {
    if (typeof request.readPassword !== 'string' || !request.readPassword.trim()) return { ok: false, reason: 'missing' }
    return openSession(store, await digestSecret(request.readPassword))
  }
  if (request.op === 'restore' || request.op === 'refresh') {
    const club = await sessionClub(store, request.token)
    if (!club || typeof request.token !== 'string') return { ok: false, reason: 'missing' }
    return { ok: true, token: request.token, club }
  }
  if (
    request.op === 'unlock' ||
    request.op === 'save' ||
    request.op === 'updateNotes' ||
    request.op === 'delete' ||
    request.op === 'import' ||
    request.op === 'setAvatar'
  ) {
    const club = await sessionClub(store, request.token)
    if (!club || typeof request.token !== 'string') return { ok: false, reason: 'missing' }
    if (request.op === 'setAvatar') {
      const name = typeof request.name === 'string' ? request.name.trim() : ''
      const key = avatarKey(name)
      if (!key || key.length > 80) return { ok: false, reason: 'failed' }
      await migrateLegacyAvatars(store, club.readHash)
      const file = avatarFile(club.readHash, key)
      if (request.image === null || request.image === '') {
        await store.delete(file)
      } else if (isAvatarImage(request.image)) {
        const existing = await store.get(file)
        if (!isAvatarImage(existing)) {
          const stored = await store.list(`avatar/${club.readHash}/`)
          if (stored.length >= AVATAR_LIMIT) return { ok: false, reason: 'failed' }
        }
        await store.set(file, request.image)
      } else {
        return { ok: false, reason: 'failed' }
      }
    } else if (request.op === 'save') {
      const game = readStoredGame(request.game)
      if (!game) return { ok: false, reason: 'failed' }
      await store.set(`game/${club.readHash}/${game.id}`, JSON.stringify(game))
    } else if (request.op === 'updateNotes') {
      if (typeof request.gameId !== 'string' || !request.gameId) return { ok: false, reason: 'failed' }
      const patch = readNotePatch(request.patch)
      if (!patch) return { ok: false, reason: 'failed' }
      const key = `game/${club.readHash}/${request.gameId}`
      const wrote = await writeNote(store, key, request.gameId, patch)
      if (!wrote.ok) return wrote
    } else if (request.op === 'delete') {
      if (typeof request.gameId !== 'string' || !request.gameId) return { ok: false, reason: 'failed' }
      await store.delete(`game/${club.readHash}/${request.gameId}`)
    } else if (request.op === 'import') {
      const existing = await store.list(`game/${club.readHash}/`)
      if (existing.length === 0) {
        for (const game of readGames(request.games)) {
          await store.set(`game/${club.readHash}/${game.id}`, JSON.stringify(game))
        }
      }
    }
    const next = await loadClub(store, club.readHash)
    if (!next) return { ok: false, reason: 'failed' }
    return { ok: true, token: request.token, club: next }
  }
  return { ok: false, reason: 'failed' }
}

export function createMemoryClubStore(): ClubStore {
  const data = new Map<string, string>()
  return {
    async get(key) {
      return data.get(key) ?? null
    },
    async setNew(key, value) {
      if (data.has(key)) return false
      data.set(key, value)
      return true
    },
    async set(key, value) {
      data.set(key, value)
    },
    async replace(key, expected, value) {
      if (data.get(key) !== expected) return false
      data.set(key, value)
      return true
    },
    async delete(key) {
      data.delete(key)
    },
    async list(prefix) {
      return [...data.keys()].filter((key) => key.startsWith(prefix))
    },
  }
}
