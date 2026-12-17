import { readAvatarMap, type AvatarMap } from './avatar.ts'
import { readGameComment, readPlayerRemarks, readVibe, wholeNumber, type Game, type GamePlayer } from './ledger.ts'

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(token: string): Uint8Array {
  const padded = token.replace(/-/g, '+').replace(/_/g, '/')
  const base64 = padded + '='.repeat((4 - (padded.length % 4)) % 4)
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function signed(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null
  return value
}

function positive(value: unknown): number | null {
  if (typeof value !== 'number') return null
  const whole = wholeNumber(value)
  if (whole === null || whole < 1) return null
  return whole
}

function parseSharedPlayer(value: unknown): GamePlayer | null {
  if (!value || typeof value !== 'object') return null
  const record = value as { name?: unknown; buyIns?: unknown; left?: unknown; net?: unknown; vibe?: unknown; remarks?: unknown }
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  const buyIns = wholeNumber(typeof record.buyIns === 'number' ? record.buyIns : -1)
  const left = wholeNumber(typeof record.left === 'number' ? record.left : -1)
  const net = signed(record.net)
  if (!name || buyIns === null || left === null || net === null) return null
  const player: GamePlayer = { name, buyIns, left, net }
  const vibe = readVibe(record.vibe)
  if (vibe !== undefined) player.vibe = vibe
  const remarks = readPlayerRemarks(record.remarks)
  if (remarks) player.remarks = remarks
  return player
}

function parseSharedGame(value: unknown): Game | null {
  if (!value || typeof value !== 'object') return null
  const record = value as { id?: unknown; title?: unknown; playedAt?: unknown; oneBuyIn?: unknown; players?: unknown; comment?: unknown }
  if (typeof record.id !== 'string' || typeof record.playedAt !== 'string') return null
  if (Number.isNaN(Date.parse(record.playedAt))) return null
  const oneBuyIn = positive(record.oneBuyIn)
  if (oneBuyIn === null || !Array.isArray(record.players)) return null
  const players = record.players.flatMap((player) => {
    const normalized = parseSharedPlayer(player)
    return normalized ? [normalized] : []
  })
  if (players.length === 0) return null
  const title = typeof record.title === 'string' ? record.title.trim() : ''
  const comment = readGameComment(record.comment)
  const game = { id: record.id, title, playedAt: record.playedAt, oneBuyIn, players }
  return comment ? { ...game, comment } : game
}

const GAME_TOKEN_LIMIT = 12000
const CLUB_TOKEN_LIMIT = 60000
export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{16}$/
export type ShareKind = 'game' | 'club'
type ShareContext = { clubName?: string }
export type GameShareSnapshot = ShareContext & { game: Game; avatars?: AvatarMap }
export type ClubShareSnapshot = ShareContext & { games: Game[]; avatars?: AvatarMap }

function readSnapshotAvatars(value: unknown): AvatarMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return readAvatarMap((value as { avatars?: unknown }).avatars)
}

function withAvatars<T extends object>(snapshot: T, avatars: AvatarMap): T & { avatars?: AvatarMap } {
  return Object.keys(avatars).length > 0 ? { ...snapshot, avatars } : snapshot
}

function readShareContext(value: unknown): ShareContext {
  const name = (value as { clubName?: unknown } | null)?.clubName
  const clubName = typeof name === 'string' ? name.trim() : ''
  return clubName ? { clubName } : {}
}

export function readGameShareSnapshot(value: unknown): GameShareSnapshot | null {
  const game = parseSharedGame(value)
  if (!game) return null
  return withAvatars({ game, ...readShareContext(value) }, readSnapshotAvatars(value))
}

export function readClubShareSnapshot(value: unknown): ClubShareSnapshot | null {
  const entries = Array.isArray(value) ? value : (value as { games?: unknown } | null)?.games
  if (!Array.isArray(entries)) return null
  const games = entries.flatMap((entry) => {
    const game = parseSharedGame(entry)
    return game ? [game] : []
  })
  if (games.length === 0) return null
  return withAvatars({ games, ...readShareContext(value) }, readSnapshotAvatars(value))
}

export function newShareId(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(12)))
}

function encodeShareJson(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)))
}

export function encodeGameShare(game: Game & ShareContext & { avatars?: AvatarMap }): string {
  const avatars = readAvatarMap(game.avatars)
  const body: Game & ShareContext & { avatars?: AvatarMap } = { ...game }
  delete body.avatars
  if (Object.keys(avatars).length === 0) return encodeShareJson(body)
  const withPhotos = encodeShareJson({ ...body, avatars })
  return withPhotos.length <= GAME_TOKEN_LIMIT ? withPhotos : encodeShareJson(body)
}

export function decodeGameShareSnapshot(token: string): GameShareSnapshot | null {
  try {
    if (!token || token.length > GAME_TOKEN_LIMIT) return null
    const json = new TextDecoder().decode(base64UrlToBytes(token))
    return readGameShareSnapshot(JSON.parse(json))
  } catch {
    return null
  }
}

export function decodeGameShare(token: string): Game | null {
  return decodeGameShareSnapshot(token)?.game ?? null
}

export function encodeClubShare(games: readonly Game[], avatars?: AvatarMap): string {
  const picked = readAvatarMap(avatars)
  if (Object.keys(picked).length === 0) return encodeShareJson(games)
  const withPhotos = encodeShareJson({ games, avatars: picked })
  return withPhotos.length <= CLUB_TOKEN_LIMIT ? withPhotos : encodeShareJson(games)
}

export function decodeClubShareSnapshot(token: string): ClubShareSnapshot | null {
  try {
    if (!token || token.length > CLUB_TOKEN_LIMIT) return null
    const json = new TextDecoder().decode(base64UrlToBytes(token))
    return readClubShareSnapshot(JSON.parse(json))
  } catch {
    return null
  }
}

export function decodeClubShare(token: string): Game[] | null {
  return decodeClubShareSnapshot(token)?.games ?? null
}

function hashParams(locationLike: Pick<Location, 'hash'>): URLSearchParams | null {
  const hash = locationLike.hash.startsWith('#') ? locationLike.hash.slice(1) : locationLike.hash
  if (!hash) return null
  return new URLSearchParams(hash.includes('=') ? hash : `g=${hash}`)
}

export function readShareTokenFromLocation(locationLike: Pick<Location, 'hash'> = window.location): string | null {
  const params = hashParams(locationLike)
  if (!params || params.has('c')) return null
  const token = params.get('g')
  return token && token.length > 0 ? token : null
}

export function readClubTokenFromLocation(locationLike: Pick<Location, 'hash'> = window.location): string | null {
  const params = hashParams(locationLike)
  if (!params) return null
  const token = params.get('c')
  return token && token.length > 0 ? token : null
}

export function readShortShareFromLocation(
  locationLike: Pick<Location, 'hash'> = window.location,
): { kind: ShareKind; shareId: string } | null {
  const params = hashParams(locationLike)
  if (!params) return null
  const clubId = params.get('cs')
  if (clubId) return { kind: 'club', shareId: clubId }
  if (params.has('c')) return null
  const gameId = params.get('s')
  return gameId ? { kind: 'game', shareId: gameId } : null
}

export function buildShareUrl(
  game: Game & ShareContext & { avatars?: AvatarMap },
  origin = window.location.origin,
  pathname = window.location.pathname,
): string | null {
  const token = encodeGameShare(game)
  if (token.length > GAME_TOKEN_LIMIT) return null
  return `${origin}${pathname}#g=${token}`
}

export function buildShortShareUrl(
  kind: ShareKind,
  shareId: string,
  origin = window.location.origin,
  pathname = window.location.pathname,
): string {
  return `${origin}${pathname}#${kind === 'club' ? 'cs' : 's'}=${shareId}`
}

function isGameList(value: readonly Game[] | ClubShareSnapshot): value is readonly Game[] {
  return Array.isArray(value)
}

export function buildClubShareUrl(
  games: readonly Game[] | ClubShareSnapshot,
  origin = window.location.origin,
  pathname = window.location.pathname,
): string | null {
  const list = isGameList(games) ? games : games.games
  const avatars = isGameList(games) ? undefined : games.avatars
  if (list.length === 0) return null
  const token = encodeClubShare(list, avatars)
  if (token.length > CLUB_TOKEN_LIMIT) return null
  return `${origin}${pathname}#c=${token}`
}

export function clearShareHash(): void {
  const { pathname, search } = window.location
  window.history.replaceState(null, '', `${pathname}${search}`)
}
