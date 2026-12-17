export type Player = {
  id: string
  name: string
  buyIns: number
  /** Chips left. `null` is not counted yet: no net, and omitted from the result. */
  left: number | null
  /** Small jpeg data URL. Omitted when the player has no photo. */
  avatar?: string
}

export type Session = {
  oneBuyIn: number
  players: Player[]
}

export type Summary = {
  totalBuyIns: number
  totalIn: number
  totalLeft: number
  offBy: number
}

export function playerNet(player: Player, oneBuyIn: number): number | null {
  if (player.left === null) return null
  return player.left - player.buyIns * oneBuyIn
}

export function summarize(session: Session): Summary {
  const totalBuyIns = session.players.reduce((sum, player) => sum + player.buyIns, 0)
  const totalIn = totalBuyIns * session.oneBuyIn
  const totalLeft = session.players.reduce((sum, player) => {
    if (player.left === null) return sum
    return sum + player.left
  }, 0)
  const settledIn = session.players.reduce((sum, player) => {
    if (player.left === null) return sum
    return sum + player.buyIns * session.oneBuyIn
  }, 0)
  return {
    totalBuyIns,
    totalIn,
    totalLeft,
    offBy: totalLeft - settledIn,
  }
}

export function formatAmount(value: number): string {
  return value.toLocaleString('en-US')
}

export function formatSigned(value: number): string {
  const amount = formatAmount(Math.abs(value))
  if (value > 0) return `+${amount}`
  if (value < 0) return `−${amount}`
  return '0'
}

export function wholeNumber(value: number): number | null {
  if (!Number.isSafeInteger(value) || value < 0) return null
  return value
}

export function chipsLeft(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null
  return wholeNumber(Number(raw))
}

export const VIBES = [
  { score: 1, name: 'Flat' },
  { score: 2, name: 'Quiet' },
  { score: 3, name: 'Steady' },
  { score: 4, name: 'Sharp' },
  { score: 5, name: 'Electric' },
] as const

export type VibeScore = (typeof VIBES)[number]['score']

export function readVibe(value: unknown): VibeScore | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  return VIBES.find((item) => item.score === value)?.score
}

export function vibeName(score: VibeScore): string {
  return VIBES.find((item) => item.score === score)?.name ?? ''
}

export const GAME_COMMENT_LIMIT = 400

export function readGameComment(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const comment = value.trim().slice(0, GAME_COMMENT_LIMIT).trim()
  return comment ? comment : undefined
}

export type GamePlayer = {
  name: string
  buyIns: number
  left: number
  net: number
  /** Temperament for this game, from flat to electric. Omitted until someone scores it. */
  vibe?: VibeScore
}

export type Game = {
  id: string
  title: string
  playedAt: string
  oneBuyIn: number
  players: GamePlayer[]
  /** A note about the whole game. Omitted when blank. */
  comment?: string
}

export type GameNotePatch = {
  vibe?: { name: string; score: VibeScore | null }
  comment?: string | null
}

export function applyGameNotePatch(game: Game, patch: GameNotePatch): Game {
  let next = game
  if (patch.vibe) {
    const key = nameKey(patch.vibe.name)
    const score = patch.vibe.score
    const players = next.players.map((player) => {
      if (nameKey(player.name) !== key) return player
      if (score === null) {
        const cleared = { ...player }
        delete cleared.vibe
        return cleared
      }
      return { ...player, vibe: score }
    })
    next = { ...next, players }
  }
  if ('comment' in patch && patch.comment !== undefined) {
    const comment = patch.comment === null ? undefined : readGameComment(patch.comment)
    if (!comment) {
      const cleared = { ...next }
      delete cleared.comment
      next = cleared
    } else {
      next = { ...next, comment }
    }
  }
  return next
}

export type Standing = {
  name: string
  net: number
  games: number
}

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase()
}

export function recordGame(session: Session, playedAt: string, id: string, title = ''): Game | null {
  const grouped = new Map<string, GamePlayer>()
  for (const player of session.players) {
    const name = player.name.trim()
    const net = playerNet(player, session.oneBuyIn)
    if (!name || net === null || player.left === null) continue
    const key = nameKey(name)
    const existing = grouped.get(key)
    if (existing) {
      existing.buyIns += player.buyIns
      existing.left += player.left
      existing.net += net
    } else {
      grouped.set(key, { name, buyIns: player.buyIns, left: player.left, net })
    }
  }
  if (grouped.size === 0) return null
  return { id, title: title.trim(), playedAt, oneBuyIn: session.oneBuyIn, players: [...grouped.values()] }
}

export function standings(games: Game[]): Standing[] {
  const totals = new Map<string, Standing>()
  for (const game of games) {
    const seen = new Set<string>()
    for (const player of game.players) {
      const name = player.name.trim()
      if (!name) continue
      const key = nameKey(name)
      const existing = totals.get(key)
      if (existing) existing.net += player.net
      else totals.set(key, { name, net: player.net, games: 0 })
      if (!seen.has(key)) {
        seen.add(key)
        const row = totals.get(key)
        if (row) row.games += 1
      }
    }
  }
  return [...totals.values()].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name))
}

export function playersByNet<T extends { name: string; net: number }>(players: readonly T[]): T[] {
  return [...players].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name))
}

export function newId(): string {
  const source = globalThis.crypto
  if (source && typeof source.randomUUID === 'function') return source.randomUUID()
  const bytes = new Uint8Array(16)
  if (source && typeof source.getRandomValues === 'function') source.getRandomValues(bytes)
  else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
