import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { avatarInitials, avatarKey, avatarsFor, isAvatarImage, readAvatarFile } from './avatar'
import {
  applyGameNotePatch,
  chipsLeft,
  formatAmount,
  formatSigned,
  GAME_COMMENT_LIMIT,
  newId,
  PLAYER_REMARK_CAP,
  PLAYER_REMARK_LIMIT,
  playerNet,
  playersByNet,
  readGameComment,
  readPlayerRemarkText,
  readRemarkId,
  recordGame,
  standings,
  summarize,
  VIBE_MAX,
  VIBE_MIN,
  wholeNumber,
  type CommentEntry,
  type Game,
  type GameNotePatch,
  type GamePlayer,
  type Session,
} from './ledger'
import {
  buildClubShareUrl,
  buildShareUrl,
  buildShortShareUrl,
  clearShareHash,
  decodeClubShareSnapshot,
  decodeGameShareSnapshot,
  readClubTokenFromLocation,
  readShareTokenFromLocation,
  readShortShareFromLocation,
  type ClubShareSnapshot,
  type GameShareSnapshot,
  type ShareKind,
} from './share'
import { CLUB_PASSWORD_LENGTH, generatePassword, type ClubRecord } from './clubs'
import { CloudOfflineError } from './cloud'
import {
  clearLegacyGames,
  clearPendingPassword,
  clubGeneration,
  createBrowserClubClient,
  createShortShare,
  legacyClubName,
  legacyGames,
  pendingPassword,
  readShortClubShare,
  readShortGameShare,
  saveGameNotes,
  savePlayerAvatar,
  type CreateShareInput,
} from './serverClient'
import { emptySession, loadSession, saveSession } from './storage'

const clubClient = createBrowserClubClient()

function historyGameId(): string | null {
  const id = window.history.state?.pokerGame
  return typeof id === 'string' && id ? id : null
}

function locationSharesClub(): boolean {
  if (readShortShareFromLocation()?.kind === 'club') return true
  return readClubTokenFromLocation() !== null
}

function clearGameHistoryFlag(): void {
  if (!historyGameId()) return
  const { pathname, search, hash } = window.location
  window.history.replaceState(null, '', `${pathname}${search}${hash}`)
}

function formatPlayedAt(playedAt: string) {
  const date = new Date(playedAt)
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const clock = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${day}, ${clock}`
}

type PendingNoteOp = {
  id: number
  clubId: string
  gameId: string
  patch: GameNotePatch
}

type NoteKind = 'vibe' | 'comment' | 'remark'

type RemarkFailure = {
  message: string
  text?: string
  id?: string
}

type GameNoteError = {
  vibe?: string
  comment?: string
  remarks?: Record<string, RemarkFailure>
}

function VibeField({
  name,
  score,
  onScore,
  committers,
}: {
  name: string
  score: number | undefined
  onScore: (score: number | null) => void
  committers: RefObject<Set<() => void>>
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  draftRef.current = draft
  const shown = draft ?? (score === undefined ? '' : String(score))

  function commit(raw: string) {
    draftRef.current = null
    setDraft(null)
    const trimmed = raw.trim()
    if (!trimmed) {
      if (score !== undefined) onScore(null)
      return
    }
    if (!/^\d{1,3}$/.test(trimmed)) return
    const next = Number(trimmed)
    if (next < VIBE_MIN || next > VIBE_MAX || next === score) return
    onScore(next)
  }

  const commitRef = useRef(() => {})
  commitRef.current = () => {
    if (draftRef.current !== null) commit(draftRef.current)
  }

  useEffect(() => {
    const set = committers.current
    const flush = () => commitRef.current()
    set.add(flush)
    return () => {
      set.delete(flush)
    }
  }, [committers])

  return (
    <input
      className="vibe-score"
      inputMode="numeric"
      aria-label={`Aggro for ${name}`}
      placeholder="—"
      size={3}
      maxLength={3}
      value={shown}
      onChange={(event) => {
        const next = event.target.value.replace(/\D/g, '').slice(0, 3)
        draftRef.current = next
        setDraft(next)
      }}
      onBlur={(event) => commit(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
      }}
    />
  )
}

function RemarkComposer({
  name,
  restore,
  onRestore,
  onAdd,
  committers,
}: {
  name: string
  restore?: { id: string; text: string }
  onRestore: () => void
  onAdd: (text: string, id?: string) => void
  committers: RefObject<Set<() => void>>
}) {
  const [draft, setDraft] = useState('')
  const draftRef = useRef('')
  draftRef.current = draft
  const onRestoreRef = useRef(onRestore)
  onRestoreRef.current = onRestore
  const waiting = useRef<{ id: string; text: string } | undefined>(undefined)
  const armed = useRef<{ id: string; text: string } | undefined>(undefined)

  function showWaiting() {
    const held = waiting.current
    if (!held || readPlayerRemarkText(draftRef.current)) return
    waiting.current = undefined
    armed.current = held
    draftRef.current = held.text
    setDraft(held.text)
    onRestoreRef.current()
  }

  function commit() {
    const text = readPlayerRemarkText(draftRef.current)
    if (!text) return
    const reuse = armed.current?.text === text ? armed.current.id : undefined
    armed.current = undefined
    draftRef.current = ''
    setDraft('')
    onAdd(text, reuse)
    showWaiting()
  }

  const commitRef = useRef(commit)
  commitRef.current = commit
  const showWaitingRef = useRef(showWaiting)
  showWaitingRef.current = showWaiting

  useEffect(() => {
    const set = committers.current
    const flush = () => commitRef.current()
    set.add(flush)
    return () => {
      set.delete(flush)
    }
  }, [committers])

  const restoreId = restore?.id
  const restoreText = restore?.text
  useEffect(() => {
    if (!restoreId || !restoreText) return
    waiting.current = { id: restoreId, text: restoreText }
    showWaitingRef.current()
  }, [restoreId, restoreText])

  return (
    <input
      className="player-remark-input"
      aria-label={`Comment on ${name}`}
      placeholder="Add a comment"
      maxLength={PLAYER_REMARK_LIMIT}
      value={draft}
      onChange={(event) => {
        const next = event.target.value.slice(0, PLAYER_REMARK_LIMIT)
        draftRef.current = next
        if (!readPlayerRemarkText(next)) {
          armed.current = undefined
          setDraft(next)
          showWaiting()
          return
        }
        setDraft(next)
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        }
      }}
    />
  )
}

function CommentRow({ entry, removeLabel, onRemove }: {
  entry: Pick<CommentEntry, 'text' | 'createdAt'>
  removeLabel: string
  onRemove?: () => void
}) {
  return (
    <div className="comment-row">
      <p>{entry.text}</p>
      {entry.createdAt && (
        <time dateTime={entry.createdAt} title={new Date(entry.createdAt).toLocaleString()}>
          {formatPlayedAt(entry.createdAt)}
        </time>
      )}
      {onRemove && (
        <button type="button" aria-label={removeLabel} onClick={onRemove}>×</button>
      )}
    </div>
  )
}

function HandRow({
  player,
  avatar,
  score,
  readOnly,
  error,
  onAdd,
  onRemove,
  onRestore,
  committers,
}: {
  player: GamePlayer
  avatar?: string
  score: ReactNode
  readOnly: boolean
  error?: GameNoteError
  onAdd: (text: string, id?: string) => void
  onRemove: (id: string) => void
  onRestore: () => void
  committers: RefObject<Set<() => void>>
}) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const remarks = player.remarks ?? []
  const canExpand = !readOnly || remarks.length > 0
  const tone = player.net > 0 ? 'up' : player.net < 0 ? 'down' : 'even'
  const key = player.name.trim().toLocaleLowerCase()
  const ownError = error?.remarks?.[key]
  const restore = ownError?.id && ownError.text ? { id: ownError.id, text: ownError.text } : undefined
  const label = (
    <>
      <PlayerAvatar name={player.name} src={avatar} />
      <span className="player-label-text">{player.name}</span>
    </>
  )
  return (
    <li>
      <div className="hand-line">
        {canExpand ? (
          <button
            type="button"
            className="hand-name"
            title={`${player.name} · ${expanded ? 'Hide comments' : remarks.length ? 'View comments' : 'Add a comment'}`}
            data-has-remarks={remarks.length > 0 || undefined}
            aria-label={`${player.name}, ${remarks.length} ${remarks.length === 1 ? 'comment' : 'comments'}`}
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((open) => !open)}
          >
            {label}
          </button>
        ) : (
          <span className="hand-name" title={player.name}>{label}</span>
        )}
        <span className="hand-qty">{player.buyIns}</span>
        <span className="hand-qty">{formatAmount(player.left)}</span>
        <span className={`hand-net ${tone}`}>{formatSigned(player.net)}</span>
        {score}
      </div>
      {canExpand && (
        <div id={panelId} className="player-remarks" hidden={!expanded}>
          {remarks.map((remark) => (
            <CommentRow
              key={remark.id}
              entry={remark}
              removeLabel={`Remove comment on ${player.name}`}
              onRemove={readOnly ? undefined : () => onRemove(remark.id)}
            />
          ))}
          {readOnly || remarks.length >= PLAYER_REMARK_CAP ? null : (
            <RemarkComposer
              name={player.name}
              restore={restore}
              onRestore={onRestore}
              onAdd={onAdd}
              committers={committers}
            />
          )}
        </div>
      )}
      {ownError?.message ? <p className="share-note" role="alert">{ownError.message}</p> : null}
    </li>
  )
}

function PlayerAvatar({ name, src }: { name: string; src?: string }) {
  if (src) return <img className="avatar" src={src} alt="" />
  return <span className="avatar" aria-hidden="true">{avatarInitials(name)}</span>
}

function ClubPasswordCode({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [selection, setSelection] = useState({ start: 0, end: 0 })
  const activeStart = Math.min(selection.start, CLUB_PASSWORD_LENGTH - 1)
  const activeEnd = Math.max(activeStart + 1, selection.end)

  function updateSelection(input: HTMLInputElement) {
    setSelection({ start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 })
  }

  return (
    <span className="club-code">
      <input
        type="password"
        inputMode="numeric"
        autoComplete="current-password"
        required
        pattern={`[0-9]{${CLUB_PASSWORD_LENGTH}}`}
        title="Enter the six-digit club password."
        maxLength={CLUB_PASSWORD_LENGTH}
        value={value}
        onChange={(event) => {
          const input = event.currentTarget
          const digits = input.value.replace(/\D/g, '')
          if (digits !== input.value) {
            const caret = input.value.slice(0, input.selectionStart ?? input.value.length).replace(/\D/g, '').length
            input.setRangeText(digits, 0, input.value.length)
            input.setSelectionRange(caret, caret)
          }
          onChange(digits)
          updateSelection(input)
        }}
        onPaste={(event) => {
          const code = event.clipboardData.getData('text').replace(/\D/g, '')
          if (code.length !== CLUB_PASSWORD_LENGTH) return
          event.preventDefault()
          event.currentTarget.setRangeText(code, 0, event.currentTarget.value.length, 'end')
          onChange(code)
          updateSelection(event.currentTarget)
        }}
        onFocus={(event) => updateSelection(event.currentTarget)}
        onSelect={(event) => updateSelection(event.currentTarget)}
        onClick={(event) => {
          if (event.detail !== 1) return
          const input = event.currentTarget
          const { left, width } = input.getBoundingClientRect()
          const clickedSlot = Math.floor(((event.clientX - left) / width) * CLUB_PASSWORD_LENGTH)
          const start = Math.min(Math.max(0, clickedSlot), value.length)
          input.setSelectionRange(start, Math.min(start + 1, value.length))
          updateSelection(input)
        }}
      />
      {Array.from({ length: CLUB_PASSWORD_LENGTH }, (_, index) => (
        <span
          key={index}
          className={index >= activeStart && index < activeEnd ? 'club-code-slot active' : 'club-code-slot'}
          aria-hidden="true"
        >
          {index < value.length ? '●' : ''}
        </span>
      ))}
    </span>
  )
}

function AvatarPicker({
  name,
  src,
  label,
  caption,
  onFile,
}: {
  name: string
  src?: string
  label: string
  caption?: string
  onFile: (file: File | undefined) => void
}) {
  return (
    <label className="avatar-picker">
      <PlayerAvatar name={name} src={src} />
      {caption ? <span>{caption}</span> : null}
      <input
        type="file"
        accept="image/*"
        aria-label={label}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.currentTarget.value = ''
          onFile(file)
        }}
      />
    </label>
  )
}

function PlayedAt({ playedAt }: { playedAt: string }) {
  const date = new Date(playedAt)
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const clock = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return (
    <time className="when" dateTime={playedAt}>
      <span className="when-day">{day}</span>
      <span className="when-sep">{' '}</span>
      <span className="when-clock">{clock}</span>
    </time>
  )
}

type SharedView =
  | ({ status: 'ready'; kind: 'game' } & GameShareSnapshot)
  | ({ status: 'ready'; kind: 'club' } & ClubShareSnapshot)
  | { status: 'loading' | 'missing' | 'offline'; kind: ShareKind; shareId: string }

function readSharedView(): SharedView | null {
  const shortShare = readShortShareFromLocation()
  if (shortShare) return { ...shortShare, status: 'loading' }
  const clubToken = readClubTokenFromLocation()
  if (clubToken) {
    const snapshot = decodeClubShareSnapshot(clubToken)
    return snapshot ? { status: 'ready', kind: 'club', ...snapshot } : null
  }
  const token = readShareTokenFromLocation()
  const snapshot = token ? decodeGameShareSnapshot(token) : null
  return snapshot ? { status: 'ready', kind: 'game', ...snapshot } : null
}

async function loadShortShare(kind: ShareKind, shareId: string): Promise<SharedView> {
  try {
    if (kind === 'club') {
      const snapshot = await readShortClubShare(shareId)
      if (snapshot) return { status: 'ready', kind, ...snapshot }
    } else {
      const snapshot = await readShortGameShare(shareId)
      if (snapshot) return { status: 'ready', kind, ...snapshot }
    }
    return { status: 'missing', kind, shareId }
  } catch {
    return { status: 'offline', kind, shareId }
  }
}

async function shareLink(input: CreateShareInput, inlineLink: () => string | null): Promise<string> {
  try {
    const shareId = await createShortShare(input)
    if (shareId) return buildShortShareUrl(input.op === 'shareClub' ? 'club' : 'game', shareId)
  } catch {
    // A cached snapshot can still be shared while the server is offline.
  }
  const url = inlineLink()
  if (!url) throw new Error('Could not create share link')
  return url
}

export function App() {
  const [page, setPage] = useState<'club' | 'game'>('club')
  const [openGameId, setOpenGameId] = useState<string | null>(null)
  const [sharedView, setSharedView] = useState<SharedView | null>(readSharedView)
  const [openSharedGameId, setOpenSharedGameId] = useState<string | null>(null)
  const [confirmingGameId, setConfirmingGameId] = useState<string | null>(null)
  const [shareFlash, setShareFlash] = useState('')
  const [shareFlashFor, setShareFlashFor] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [opened, setOpened] = useState<ClubRecord | null>(() => clubClient.cached())
  const [draft, setDraft] = useState(() => ({
    clubId: opened?.id ?? null,
    session: opened ? loadSession(opened.id, true) : emptySession(),
    adoptLegacy: opened !== null,
  }))
  const { session } = draft
  const [oneBuyInDraft, setOneBuyInDraft] = useState<string | null>(null)
  const [booting, setBooting] = useState(() => clubClient.hasSession() && clubClient.cached() === null)
  const [offline, setOffline] = useState(false)
  const [phoneGames, setPhoneGames] = useState<Game[]>(legacyGames)
  const [askingPassword, setAskingPassword] = useState(() => !clubClient.hasSession() && pendingPassword() === null)
  const [readPassword, setReadPassword] = useState('')
  const [usingLegacyPassword, setUsingLegacyPassword] = useState(false)
  const [newClubName, setNewClubName] = useState(() => (legacyGames().length > 0 ? legacyClubName() : ''))
  const [doorMessage, setDoorMessage] = useState('')
  const [doorPending, setDoorPending] = useState(false)
  const [creating, setCreating] = useState(false)
  const [importHistory, setImportHistory] = useState(false)
  const [writeError, setWriteError] = useState('')
  const [issued, setIssued] = useState<{ password: string } | null>(() => {
    const password = pendingPassword()
    return password ? { password } : null
  })
  const [copiedPassword, setCopiedPassword] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [draftAvatar, setDraftAvatar] = useState<string | null>(null)
  const [avatarError, setAvatarError] = useState('')
  const [gameName, setGameName] = useState('')
  const [namingGame, setNamingGame] = useState(false)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const [editingPlayerId, setEditingPlayerId] = useState<string | null>(null)
  const [savedGameId, setSavedGameId] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [commentDraft, setCommentDraft] = useState<{ gameId: string; id: string; text: string } | null>(null)
  const [noteErrors, setNoteErrors] = useState<Record<string, GameNoteError>>({})
  const [noteTick, setNoteTick] = useState(0)
  const pageHeading = useRef<HTMLHeadingElement>(null)
  const previousScreen = useRef<string | null>(null)
  const clubScroll = useRef(0)
  const historyReturnGame = useRef<string | null>(null)
  const activeClubId = useRef(opened?.id ?? null)
  const openedRef = useRef(opened)
  const savingGame = useRef(false)
  const submittingDoor = useRef(false)
  const pendingRecords = useRef(new Map<string, { id: string; playedAt: string }>())
  const draftPick = useRef(0)
  const draftPhoto = useRef<{ pick: number; playerId?: string; name?: string; image?: string } | null>(null)
  const failedAvatarSaves = useRef(new Map<string, string>())
  const openGameIdRef = useRef<string | null>(null)
  const openSharedGameIdRef = useRef<string | null>(null)
  const vibeCommitters = useRef(new Set<() => void>())
  const remarkCommitters = useRef(new Set<() => void>())
  const pendingNoteOps = useRef<PendingNoteOp[]>([])
  const noteOpSeq = useRef(0)
  const cancelledNoteGames = useRef(new Set<string>())
  const noteQueue = useRef(Promise.resolve())
  const noteErrorRef = useRef<Record<string, GameNoteError>>({})
  const leavingShare = useRef(false)
  const appliedOwnedHistory = useRef(false)
  const appliedSharedHistory = useRef(false)
  openedRef.current = opened

  useEffect(() => {
    setCommentDraft((draft) => {
      if (!draft || draft.gameId === openGameId) return draft
      const saving = pendingNoteOps.current.some(
        (op) => op.gameId === draft.gameId && op.patch.gameComment?.id === draft.id,
      )
      return saving ? draft : null
    })
    const current = noteErrorRef.current
    const keys = Object.keys(current)
    const next = !openGameId
      ? (keys.length > 0 ? {} : current)
      : (keys.length === 0 || (keys.length === 1 && keys[0] === openGameId)
        ? current
        : (current[openGameId] ? { [openGameId]: current[openGameId] } : {}))
    if (next !== current) {
      noteErrorRef.current = next
      setNoteErrors(next)
    }
  }, [openGameId])

  useEffect(() => {
    if (draft.clubId) saveSession(draft.clubId, draft.session, draft.adoptLegacy)
  }, [draft])

  useEffect(() => {
    let live = true
    const generation = clubGeneration()
    clubClient.restore().then((club) => {
      if (!live) return
      setBooting(false)
      // Keep a club this tab opened or edited while restore was in flight.
      if (clubGeneration() !== generation) return
      activateClub(club, true)
      setAskingPassword(club === null && pendingPassword() === null)
      setOffline(false)
    }).catch((error: unknown) => {
      if (!live) return
      setBooting(false)
      if (clubGeneration() !== generation) return
      const saved = error instanceof CloudOfflineError ? clubClient.cached() : null
      if (error instanceof CloudOfflineError) setOffline(true)
      if (saved) activateClub(saved, true)
      setAskingPassword(saved === null && pendingPassword() === null)
    })
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== 'visible' || !opened) return
      const generation = clubGeneration()
      void clubClient.refresh(opened).then((club) => {
        if (activeClubId.current !== opened.id) return
        // refresh() stores one new generation. Restore swaps the object without a new
        // session, so that snapshot still belongs on screen. A rejoin or edit goes further.
        setOpened((current) => (
          current === opened || (club !== opened && clubGeneration() === generation + 1) ? club : current
        ))
        setOffline(false)
      }).catch((error: unknown) => {
        if (activeClubId.current === opened.id && error instanceof CloudOfflineError) setOffline(true)
      })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [opened])

  const flushBeforeNavigation = useEffectEvent(flushGameDrafts)

  useEffect(() => {
    const scrollRestoration = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    function onHashChange() {
      clubScroll.current = 0
      historyReturnGame.current = null
      setSharedView(readSharedView())
      setOpenSharedGameId(null)
      setConfirmingGameId(null)
    }
    function onPopState() {
      flushBeforeNavigation()
      if (leavingShare.current) {
        leavingShare.current = false
        showClub()
        return
      }
      const id = historyGameId()
      if (id) {
        setShareFlash('')
        setConfirmingGameId(null)
        if (locationSharesClub()) {
          setOpenSharedGameId(id)
          setOpenGameId(null)
        } else {
          setOpenSharedGameId(null)
          setOpenGameId(id)
          setPage('club')
        }
        return
      }
      const gameWasOpen = Boolean(openGameIdRef.current || openSharedGameIdRef.current)
      if (!gameWasOpen) {
        setPage((current) => current === 'game' ? 'club' : current)
        return
      }
      setOpenGameId(null)
      setOpenSharedGameId(null)
      setShareFlash('')
      setConfirmingGameId(null)
      setHistoryOpen(true)
      setPage('club')
    }
    window.addEventListener('hashchange', onHashChange)
    window.addEventListener('popstate', onPopState)
    return () => {
      window.history.scrollRestoration = scrollRestoration
      window.removeEventListener('hashchange', onHashChange)
      window.removeEventListener('popstate', onPopState)
    }
  }, [])

  useEffect(() => {
    if (sharedView?.status !== 'loading') return
    void loadShortShare(sharedView.kind, sharedView.shareId).then((result) => {
      setSharedView((current) => current === sharedView ? result : current)
    })
  }, [sharedView])

  useEffect(() => {
    if (appliedOwnedHistory.current) return
    if (locationSharesClub()) return
    if (!opened) return
    appliedOwnedHistory.current = true
    const id = historyGameId()
    if (!id) return
    if (opened.games.some((game) => game.id === id)) {
      setOpenGameId(id)
      setPage('club')
      setHistoryOpen(true)
    } else {
      clearGameHistoryFlag()
    }
  }, [opened])

  useEffect(() => {
    if (appliedSharedHistory.current) return
    if (sharedView?.status !== 'ready' || sharedView.kind !== 'club') return
    appliedSharedHistory.current = true
    const id = historyGameId()
    if (!id) return
    if (sharedView.games.some((game) => game.id === id)) {
      setOpenSharedGameId(id)
      setHistoryOpen(true)
    } else {
      clearGameHistoryFlag()
    }
  }, [sharedView])

  const summary = summarize(session)
  const club = opened?.games ?? []
  const sharedClub = sharedView?.status === 'ready' && sharedView.kind === 'club' ? sharedView.games : null
  const sharedGame = sharedView?.status === 'ready' && sharedView.kind === 'game' ? sharedView.game : null
  const sharedClubName = sharedView?.status === 'ready' ? sharedView.clubName : undefined
  const openGame = club.find((game) => game.id === openGameId) ?? null
  const sharedClubGame = sharedClub?.find((game) => game.id === openSharedGameId) ?? null
  openGameIdRef.current = openGameId
  openSharedGameIdRef.current = openSharedGameId
  const shownClub = sharedClub ?? club
  const ranks = standings(shownClub)
  const roster = standings(club).map((row) => row.name)
  const seated = new Set(session.players.map((player) => player.name.trim().toLocaleLowerCase()))
  const availableNames = roster.filter((name) => !seated.has(name.toLocaleLowerCase()))
  const hasBuyIn = oneBuyInDraft === null
  const missingNames = session.players.some((player) => !player.name.trim())
  const missingStacks = session.players.flatMap((player, index) => (
    player.left === null ? [player.name.trim() || `player ${index + 1}`] : []
  ))
  const hasFinalBalance = hasBuyIn && missingStacks.length === 0
  const canRecord = hasFinalBalance && !missingNames && session.players.length > 0
  const balanceMessage = hasFinalBalance && summary.offBy !== 0
    ? `${formatAmount(Math.abs(summary.offBy))} ${summary.offBy > 0 ? 'more' : 'fewer'} chips left than bought in.`
    : ''

  function activateClub(club: ClubRecord | null, adoptLegacy = false) {
    const clubId = club?.id ?? null
    if (activeClubId.current !== clubId) {
      activeClubId.current = clubId
      setDraft({ clubId, session: clubId ? loadSession(clubId, adoptLegacy) : emptySession(), adoptLegacy })
      setOneBuyInDraft(null)
      setDraftName('')
      setDraftAvatar(null)
      setAvatarError('')
      setGameName('')
      setNamingGame(false)
      setConfirmingClear(false)
      setEditingPlayerId(null)
      setSavedGameId(null)
      setWriteError('')
      setCommentDraft(null)
      noteErrorRef.current = {}
      setNoteErrors({})
      pendingNoteOps.current = []
      cancelledNoteGames.current.clear()
      draftPick.current += 1
      draftPhoto.current = null
      failedAvatarSaves.current.clear()
    }
    setOpened(club)
  }

  function setSession(update: (current: Session) => Session) {
    const clubId = opened?.id
    setDraft((current) => current.clubId === clubId ? { ...current, session: update(current.session) } : current)
  }

  function setOneBuyIn(raw: string) {
    const parsed = wholeNumber(Number(raw))
    if (parsed === null || parsed < 1) {
      setOneBuyInDraft(raw)
      return
    }
    setOneBuyInDraft(null)
    setSession((current) => ({ ...current, oneBuyIn: parsed }))
  }

  function photoFor(name: string): string | undefined {
    const key = avatarKey(name)
    if (sharedView?.status !== 'ready') {
      const seated = session.players.find((player) => avatarKey(player.name) === key && player.avatar)
      if (seated?.avatar) return seated.avatar
    }
    const map = sharedView?.status === 'ready' ? sharedView.avatars : opened?.avatars
    return map?.[key]
  }

  async function persistAvatar(name: string, image: string) {
    const key = avatarKey(name)
    if (!opened || !key || !isAvatarImage(image)) return
    try {
      const club = await savePlayerAvatar(name, image)
      if (activeClubId.current !== opened.id) return
      if (!club) {
        failedAvatarSaves.current.set(key, image)
        setAvatarError('Could not save that photo.')
        return
      }
      if (failedAvatarSaves.current.get(key) === image) failedAvatarSaves.current.delete(key)
      setOpened(club)
      setOffline(false)
      setAvatarError('')
    } catch {
      if (activeClubId.current !== opened.id) return
      failedAvatarSaves.current.set(key, image)
      setAvatarError('Could not save that photo.')
    }
  }

  async function chooseAvatar(file: File | undefined, apply: (image: string) => void) {
    if (!file) return
    try {
      const image = await readAvatarFile(file)
      if (activeClubId.current !== opened?.id) return
      setAvatarError('')
      apply(image)
    } catch {
      if (activeClubId.current !== opened?.id) return
      setAvatarError('Could not use that image. Choose a smaller photo.')
    }
  }

  function attachAvatar(playerId: string, seatedName: string, image: string) {
    let attached = false
    setSession((current) => ({
      ...current,
      players: current.players.map((player) => {
        if (player.id !== playerId || player.avatar) return player
        if (avatarKey(player.name) !== avatarKey(seatedName)) return player
        attached = true
        return { ...player, avatar: image }
      }),
    }))
    if (attached && seatedName.trim()) void persistAvatar(seatedName, image)
  }

  async function chooseDraftPhoto(file: File | undefined) {
    if (!file) return
    const pick = ++draftPick.current
    const claim: { pick: number; playerId?: string; name?: string; image?: string } = { pick }
    draftPhoto.current = claim
    try {
      const image = await readAvatarFile(file)
      if (activeClubId.current !== opened?.id) return
      claim.image = image
      if (claim.playerId && claim.name) {
        attachAvatar(claim.playerId, claim.name, image)
        return
      }
      if (pick !== draftPick.current) return
      setAvatarError('')
      setDraftAvatar(image)
    } catch {
      if (activeClubId.current !== opened?.id) return
      if (pick === draftPick.current || claim.playerId) setAvatarError('Could not use that image. Choose a smaller photo.')
    }
  }

  function seatPlayer(name: string, avatar?: string | null) {
    const trimmed = name.trim()
    if (!trimmed) return
    const key = trimmed.toLocaleLowerCase()
    const usesDraft = avatar === undefined
    const claim = draftPhoto.current
    const pending = usesDraft && claim?.pick === draftPick.current ? claim.image : undefined
    const photo = pending ?? (usesDraft ? draftAvatar : avatar)
    const stored = photo && isAvatarImage(photo) ? photo : undefined
    const id = newId()
    if (usesDraft) {
      if (claim && claim.pick === draftPick.current && claim.playerId === undefined) {
        claim.playerId = id
        claim.name = trimmed
      }
    } else {
      draftPick.current += 1
    }
    setSession((current) => {
      if (current.players.some((player) => player.name.trim().toLocaleLowerCase() === key)) {
        if (draftPhoto.current?.playerId === id) {
          draftPhoto.current.playerId = undefined
          draftPick.current += 1
        }
        return current
      }
      return {
        ...current,
        players: [
          ...current.players,
          { id, name: trimmed, buyIns: 1, left: null, ...(stored ? { avatar: stored } : {}) },
        ],
      }
    })
    setDraftName('')
    setDraftAvatar(null)
    setNamingGame(false)
    setConfirmingClear(false)
    if (stored) void persistAvatar(trimmed, stored)
  }

  function addPlayer(event: FormEvent) {
    event.preventDefault()
    seatPlayer(draftName)
  }

  function updatePlayer(id: string, patch: { buyIns?: number; left?: number | null; name?: string; avatar?: string | null }) {
    setSession((current) => ({
      ...current,
      players: current.players.map((player) => {
        if (player.id !== id) return player
        const next: typeof player = { ...player, ...patch, avatar: patch.avatar === null ? undefined : patch.avatar ?? player.avatar }
        if (next.avatar === undefined) delete next.avatar
        return next
      }),
    }))
  }

  function changeBuyIns(id: string, buyIns: number, delta: number) {
    const next = wholeNumber(buyIns + delta)
    if (next === null) return
    updatePlayer(id, { buyIns: next })
  }

  function setBuyIns(id: string, raw: string) {
    const parsed = chipsLeft(raw)
    if (parsed === null) return
    updatePlayer(id, { buyIns: parsed })
  }

  function setLeft(id: string, raw: string) {
    if (raw === '') {
      updatePlayer(id, { left: null })
      return
    }
    const parsed = chipsLeft(raw)
    if (parsed === null) return
    updatePlayer(id, { left: parsed })
  }

  function removePlayer(id: string) {
    setSession((current) => ({
      ...current,
      players: current.players.filter((player) => player.id !== id),
    }))
    setEditingPlayerId(null)
  }

  function clearPlayers() {
    setSession((current) => ({ ...current, players: [] }))
    if (opened) pendingRecords.current.delete(opened.id)
    setConfirmingClear(false)
    setEditingPlayerId(null)
  }

  function beginSave() {
    if (!canRecord) return
    setConfirmingClear(false)
    setWriteError('')
    setNamingGame(true)
  }

  function cancelSave() {
    setNamingGame(false)
    setGameName('')
  }

  async function recordHand() {
    if (!canRecord || !opened || savingGame.current) return
    const identity = pendingRecords.current.get(opened.id) ?? { id: newId(), playedAt: new Date().toISOString() }
    const game = recordGame(session, identity.playedAt, identity.id, gameName)
    if (!game) return
    pendingRecords.current.set(opened.id, identity)
    savingGame.current = true
    setIsSaving(true)
    setWriteError('')
    try {
      const unsavedPhotos = new Set<string>()
      for (const player of session.players) {
        if (activeClubId.current !== opened.id) return
        if (!player.avatar || !player.name.trim()) continue
        const key = avatarKey(player.name)
        const stored = opened.avatars?.[key]
        if (stored === player.avatar) {
          if (failedAvatarSaves.current.get(key) === player.avatar) failedAvatarSaves.current.delete(key)
          continue
        }
        // A different club photo stays put. Retry only a picture this session failed to store.
        if (stored && failedAvatarSaves.current.get(key) !== player.avatar) continue
        try {
          const next = await savePlayerAvatar(player.name, player.avatar)
          if (activeClubId.current !== opened.id) return
          if (next) {
            if (failedAvatarSaves.current.get(key) === player.avatar) failedAvatarSaves.current.delete(key)
            setOpened(next)
          } else unsavedPhotos.add(player.id)
        } catch {
          unsavedPhotos.add(player.id)
        }
      }
      if (activeClubId.current !== opened.id) return
      if (unsavedPhotos.size > 0) setAvatarError('Could not save a photo.')
      const saved = await clubClient.saveGame(opened, game, '')
      if (saved.ok) pendingRecords.current.delete(opened.id)
      if (activeClubId.current !== opened.id) return
      if (!saved.ok) {
        setWriteError('Could not save. This game is still here.')
        return
      }
      setOpened(saved.club)
      setOffline(false)
      setGameName('')
      setNamingGame(false)
      setConfirmingClear(false)
      setEditingPlayerId(null)
      setSession((current) => ({
        ...current,
        players: current.players.map((player) => {
          const next = { id: player.id, name: player.name, buyIns: 1, left: null }
          return unsavedPhotos.has(player.id) && player.avatar ? { ...next, avatar: player.avatar } : next
        }),
      }))
      setSavedGameId(game.id)
      openGameDetail(game.id, 0)
    } catch {
      if (activeClubId.current === opened.id) setWriteError('Could not save. This game is still here.')
    } finally {
      savingGame.current = false
      setIsSaving(false)
    }
  }

  async function removeGame(id: string) {
    if (!opened) return
    const clubId = opened.id
    cancelledNoteGames.current.add(id)
    pendingNoteOps.current = pendingNoteOps.current.filter((op) => !(op.clubId === clubId && op.gameId === id))
    setNoteTick((tick) => tick + 1)
    setCommentDraft((draft) => draft?.gameId === id ? null : draft)
    if (noteErrorRef.current[id]) {
      const next = { ...noteErrorRef.current }
      delete next[id]
      noteErrorRef.current = next
    }
    setNoteErrors((current) => {
      if (!current[id]) return current
      const next = { ...current }
      delete next[id]
      noteErrorRef.current = next
      return next
    })
    await noteQueue.current
    if (activeClubId.current !== clubId) return
    let removed: Awaited<ReturnType<typeof clubClient.deleteGame>>
    try {
      removed = await clubClient.deleteGame(opened, id, '')
    } catch {
      if (activeClubId.current === clubId) {
        cancelledNoteGames.current.delete(id)
        setWriteError('Could not remove that game.')
      }
      return
    }
    if (activeClubId.current !== clubId) return
    if (!removed.ok) {
      cancelledNoteGames.current.delete(id)
      setWriteError('Could not remove that game.')
      return
    }
    setOpened(removed.club)
    setOffline(false)
    setWriteError('')
    setConfirmingGameId(null)
    if (openGameId === id) setOpenGameId(null)
  }

  function withPendingNotes(game: Game): Game {
    let next = game
    for (const op of pendingNoteOps.current) {
      if (op.clubId === activeClubId.current && op.gameId === game.id) {
        next = applyGameNotePatch(next, op.patch)
      }
    }
    return next
  }

  function editableGame(): Game | null {
    return openGame ? withPendingNotes(openGame) : null
  }

  function noteStillOpen(error: GameNoteError): boolean {
    return Boolean(error.vibe || error.comment || (error.remarks && Object.keys(error.remarks).length > 0))
  }

  function remarkKey(name: string): string {
    return name.trim().toLocaleLowerCase()
  }

  function setGameNoteError(gameId: string, kind: 'vibe' | 'comment', message: string) {
    const current = noteErrorRef.current
    const existing = current[gameId]
    let next = current
    if (!message) {
      if (existing?.[kind]) {
        const nextGame = { ...existing }
        delete nextGame[kind]
        next = { ...current }
        if (noteStillOpen(nextGame)) next[gameId] = nextGame
        else delete next[gameId]
      }
    } else if (existing?.[kind] !== message) {
      next = { ...current, [gameId]: { ...existing, [kind]: message } }
    }
    noteErrorRef.current = next
    if (next !== current) setNoteErrors(next)
  }

  function setRemarkError(
    gameId: string,
    name: string,
    message: string,
    detail?: { text?: string; id?: string },
  ) {
    const current = noteErrorRef.current
    const existing = current[gameId]
    const key = remarkKey(name)
    const remarks = { ...(existing?.remarks ?? {}) }
    if (!message) {
      if (!remarks[key]) return
      delete remarks[key]
    } else {
      const prior = remarks[key]
      const text = detail?.text
      const id = detail?.id
      if (prior?.message === message && prior.text === text && prior.id === id) return
      remarks[key] = text ? { message, text, ...(id ? { id } : {}) } : { message }
    }
    const nextGame: GameNoteError = { ...(existing ?? {}) }
    if (Object.keys(remarks).length > 0) nextGame.remarks = remarks
    else delete nextGame.remarks
    const next = { ...current }
    if (noteStillOpen(nextGame)) next[gameId] = nextGame
    else delete next[gameId]
    noteErrorRef.current = next
    setNoteErrors(next)
  }

  function clearRemarkErrors(gameId: string) {
    const current = noteErrorRef.current
    const existing = current[gameId]
    if (!existing?.remarks) return
    const nextGame = { ...existing }
    delete nextGame.remarks
    const next = { ...current }
    if (noteStillOpen(nextGame)) next[gameId] = nextGame
    else delete next[gameId]
    noteErrorRef.current = next
    setNoteErrors(next)
  }

  function clearRemarkRestore(gameId: string, name: string) {
    const current = noteErrorRef.current
    const existing = current[gameId]
    const key = remarkKey(name)
    const row = existing?.remarks?.[key]
    if (!row?.text && !row?.id) return
    const remarks = { ...existing.remarks, [key]: { message: row.message } }
    noteErrorRef.current = { ...current, [gameId]: { ...existing, remarks } }
    setNoteErrors(noteErrorRef.current)
  }

  function restoreFailedComment(gameId: string, id: string, text: string) {
    setGameNoteError(gameId, 'comment', 'Could not save.')
    setCommentDraft((draft) => {
      if (draft?.gameId === gameId && draft.text.trim()) return draft
      if (draft?.text.trim() && openGameIdRef.current === draft.gameId) return draft
      return { gameId, id, text }
    })
  }

  function queueGameNote(gameId: string, patch: GameNotePatch) {
    const club = opened
    if (!club) return
    const clubId = club.id
    const kind: NoteKind = patch.remark ? 'remark' : patch.gameComment || 'comment' in patch ? 'comment' : 'vibe'
    const op: PendingNoteOp = { id: ++noteOpSeq.current, clubId, gameId, patch }
    pendingNoteOps.current = [...pendingNoteOps.current, op]
    setNoteTick((tick) => tick + 1)
    noteQueue.current = noteQueue.current.then(async () => {
      try {
        if (activeClubId.current !== clubId || cancelledNoteGames.current.has(gameId)) return
        const saved = await saveGameNotes(gameId, patch)
        if (activeClubId.current !== clubId || cancelledNoteGames.current.has(gameId)) return
        if (!saved.ok) {
          if (saved.reason === 'missing') {
            setGameNoteError(gameId, 'vibe', '')
            setGameNoteError(gameId, 'comment', '')
            clearRemarkErrors(gameId)
          } else if (patch.gameComment?.text) {
            restoreFailedComment(gameId, patch.gameComment.id, patch.gameComment.text)
          } else if (patch.remark) {
            setRemarkError(
              gameId,
              patch.remark.name,
              'Could not save.',
              patch.remark.text ? { text: patch.remark.text, id: patch.remark.id } : undefined,
            )
          } else if (openGameIdRef.current === gameId && (kind === 'vibe' || kind === 'comment')) {
            setGameNoteError(gameId, kind, 'Could not save.')
          }
          return
        }
        if (patch.remark) setRemarkError(gameId, patch.remark.name, '')
        else if (kind === 'vibe' || kind === 'comment') setGameNoteError(gameId, kind, '')
        if (patch.gameComment?.text) {
          setCommentDraft((draft) => draft?.id === patch.gameComment?.id ? null : draft)
        }
        if (saved.stale) {
          setOpened((current) => {
            if (!current || current.id !== clubId) return current
            return {
              ...current,
              games: current.games.map((game) => (game.id === gameId ? applyGameNotePatch(game, patch) : game)),
            }
          })
        } else {
          setOpened((current) => (current && current.id === clubId ? saved.club : current))
        }
        setOffline(false)
      } catch {
        if (activeClubId.current === clubId && !cancelledNoteGames.current.has(gameId)) {
          if (patch.gameComment?.text) {
            restoreFailedComment(gameId, patch.gameComment.id, patch.gameComment.text)
          } else if (patch.remark) {
            setRemarkError(
              gameId,
              patch.remark.name,
              'Could not save.',
              patch.remark.text ? { text: patch.remark.text, id: patch.remark.id } : undefined,
            )
          } else if (openGameIdRef.current === gameId && (kind === 'vibe' || kind === 'comment')) {
            setGameNoteError(gameId, kind, 'Could not save.')
          }
        }
      } finally {
        pendingNoteOps.current = pendingNoteOps.current.filter((item) => item.id !== op.id)
        setNoteTick((tick) => tick + 1)
      }
    })
  }

  function setPlayerVibe(name: string, score: number | null) {
    const current = editableGame()
    if (!current) return
    const key = name.trim().toLocaleLowerCase()
    const target = current.players.find((player) => player.name.trim().toLocaleLowerCase() === key)
    if (!target || target.vibe === score || (score === null && target.vibe === undefined)) return
    queueGameNote(current.id, { vibe: { name: target.name, score } })
  }

  function addPlayerRemark(name: string, text: string, id?: string) {
    const current = editableGame()
    if (!current) return
    const key = name.trim().toLocaleLowerCase()
    const target = current.players.find((player) => player.name.trim().toLocaleLowerCase() === key)
    const cleaned = readPlayerRemarkText(text)
    if (!target || !cleaned || (target.remarks?.length ?? 0) >= PLAYER_REMARK_CAP) return
    const remarkId = readRemarkId(id) ?? newId()
    queueGameNote(current.id, {
      remark: { name: target.name, id: remarkId, text: cleaned, createdAt: new Date().toISOString() },
    })
  }

  function removePlayerRemark(name: string, id: string) {
    const current = editableGame()
    if (!current) return
    const key = name.trim().toLocaleLowerCase()
    const target = current.players.find((player) => player.name.trim().toLocaleLowerCase() === key)
    if (!target?.remarks?.some((remark) => remark.id === id)) return
    queueGameNote(current.id, { remark: { name: target.name, id, text: null } })
  }

  function commitComment() {
    if (!commentDraft || openGame?.id !== commentDraft.gameId) return
    const { gameId, id } = commentDraft
    const text = readGameComment(commentDraft.text)
    if (!text || pendingNoteOps.current.some((op) => op.patch.gameComment?.id === id)) return
    queueGameNote(gameId, { gameComment: { id, text, createdAt: new Date().toISOString() } })
  }

  async function submitClubDoor(event: FormEvent) {
    event.preventDefault()
    if (submittingDoor.current) return
    submittingDoor.current = true
    setDoorPending(true)
    setDoorMessage('')
    try {
      if (creating) await createClubDoor()
      else await openClubDoor()
    } finally {
      submittingDoor.current = false
      setDoorPending(false)
    }
  }

  async function openClubDoor() {
    try {
      const clubRecord = await clubClient.open(readPassword)
      if (!clubRecord) {
        setDoorMessage('No club for that password.')
        return
      }
      showClubHome()
      activateClub(clubRecord)
      setAskingPassword(false)
      setDoorMessage('')
      setReadPassword('')
      setOffline(false)
    } catch {
      setDoorMessage('Could not open the club. Try again.')
    }
  }

  function changeClubPassword(password: string) {
    setReadPassword(password)
    setDoorMessage('')
  }

  async function createClubDoor() {
    if (!newClubName.trim()) {
      setDoorMessage('Add a club name.')
      return
    }
    const gamesToImport = importHistory ? phoneGames : []
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const password = generatePassword()
      let created: Awaited<ReturnType<typeof clubClient.create>>
      try {
        created = await clubClient.create({
          name: newClubName,
          readPassword: password,
          writePassword: password,
          games: gamesToImport,
        })
      } catch {
        setDoorMessage('Could not create the club. Try again.')
        return
      }
      if (!created.ok) {
        if (created.reason === 'name') {
          setDoorMessage('That club name is already used.')
          return
        }
        if (created.reason === 'empty') {
          setDoorMessage('Add a club name.')
          return
        }
        if (created.reason === 'failed') {
          setDoorMessage('Could not create the club. Try again.')
          return
        }
        continue
      }
      const uploaded = gamesToImport.length > 0
        && gamesToImport.every((game) => created.club.games.some((saved) => saved.id === game.id))
      if (uploaded) {
        clearLegacyGames()
        setPhoneGames([])
      }
      showClubHome()
      activateClub(created.club)
      setIssued({ password })
      setAskingPassword(false)
      setCreating(false)
      setImportHistory(false)
      setDoorMessage('')
      setReadPassword('')
      setNewClubName('')
      setOffline(false)
      return
    }
    setDoorMessage('Could not create the club. Try again.')
  }

  function switchClub() {
    appliedOwnedHistory.current = true
    clearGameHistoryFlag()
    setOpenGameId(null)
    setAskingPassword(true)
    setCreating(false)
    setDoorMessage('')
    setWriteError('')
    setReadPassword('')
    setUsingLegacyPassword(false)
  }

  function showClubHome() {
    clubScroll.current = 0
    historyReturnGame.current = null
    setPage('club')
    setOpenGameId(null)
    setHistoryOpen(false)
    setConfirmingGameId(null)
    setShareFlash('')
  }

  function leaveDoor() {
    setAskingPassword(false)
    setCreating(false)
    setDoorMessage('')
  }

  function showCreateClub() {
    setCreating(true)
    setDoorMessage('')
  }

  function showOpenClub() {
    setCreating(false)
    setDoorMessage('')
  }

  function showClub() {
    setSharedView(null)
    setOpenSharedGameId(null)
    clearShareHash()
    setShareFlash('')
    setOpenGameId(null)
    setPage('club')
  }

  function showNewGame() {
    if (booting || !opened) return
    clubScroll.current = 0
    appliedOwnedHistory.current = true
    appliedSharedHistory.current = true
    clearGameHistoryFlag()
    clearShareHash()
    setSharedView(null)
    setOpenSharedGameId(null)
    setShareFlash('')
    setOpenGameId(null)
    setSavedGameId(null)
    setPage('game')
  }

  function openGameDetail(id: string, returnScroll?: number) {
    clubScroll.current = returnScroll ?? window.scrollY
    historyReturnGame.current = returnScroll === undefined ? id : null
    setConfirmingGameId(null)
    if (sharedClub) {
      setOpenSharedGameId(id)
    } else {
      setSharedView(null)
      clearShareHash()
      setShareFlash('')
      setOpenGameId(id)
      setPage('club')
    }
    if (window.history.state?.pokerGame !== id) window.history.pushState({ pokerGame: id }, '')
  }

  function showSharedClub() {
    if (window.history.state?.pokerGame && openSharedGameIdRef.current) {
      window.history.back()
      return
    }
    setOpenSharedGameId(null)
    setShareFlash('')
  }

  function backFromGame() {
    if (window.history.state?.pokerGame) {
      window.history.back()
      return
    }
    flushGameDrafts()
    setOpenGameId(null)
    setOpenSharedGameId(null)
    setShareFlash('')
    setConfirmingGameId(null)
    setHistoryOpen(true)
  }

  function closeSharedView() {
    clubScroll.current = 0
    appliedSharedHistory.current = true
    if (historyGameId()) {
      leavingShare.current = true
      window.history.back()
      return
    }
    showClub()
  }

  async function copyPassword(value: string) {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      window.prompt('Copy this password', value)
    }
    setCopiedPassword(true)
  }

  async function copyShareLink(url: string | Promise<string>, flashFor: string) {
    setShareFlashFor(flashFor)
    setShareFlash(typeof url === 'string' ? '' : 'Sharing…')
    try {
      if (typeof url === 'string') {
        await navigator.clipboard.writeText(url)
      } else if (typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function') {
        const text = url.then((link) => new Blob([link], { type: 'text/plain' }))
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])
      } else {
        await navigator.clipboard.writeText(await url)
      }
      setShareFlash('Copied')
    } catch {
      const link = await Promise.resolve(url).catch(() => null)
      if (!link) {
        setShareFlash('Try again')
        return
      }
      window.prompt('Copy this link', link)
      setShareFlash('Copy link')
    }
  }

  function shareLabel(id: string, idle: string) {
    return shareFlashFor === id && shareFlash ? shareFlash : idle
  }

  function copyGameShare(game: Game, flashFor: string) {
    const clubName = sharedClub ? sharedClubName : opened?.name
    const source = sharedView?.status === 'ready' ? sharedView.avatars : opened?.avatars
    if (sharedClub) {
      const avatars = source ? avatarsFor(source, game.players.map((player) => player.name)) : undefined
      const url = buildShareUrl({
        ...game,
        clubName,
        ...(avatars && Object.keys(avatars).length > 0 ? { avatars } : {}),
      })
      if (!url) {
        setShareFlashFor(flashFor)
        setShareFlash('Try again')
        return
      }
      void copyShareLink(url, flashFor)
      return
    }
    const fallbackGame = withPendingNotes(game)
    const clubId = activeClubId.current
    const url = (async () => {
      await noteQueue.current.catch(() => undefined)
      if (!clubId || activeClubId.current !== clubId) throw new Error('Club changed')
      const problem = noteErrorRef.current[game.id]
      const failedRemarks = problem?.remarks
      if (problem?.comment || problem?.vibe || (failedRemarks && Object.keys(failedRemarks).length > 0)) throw new Error('note')
      const cachedClub = clubClient.cached()
      const latestClub = cachedClub?.id === clubId ? cachedClub : (openedRef.current?.id === clubId ? openedRef.current : null)
      const latestGame = latestClub?.games.find((item) => item.id === game.id)
      const snapshotGame = latestGame ? withPendingNotes(latestGame) : fallbackGame
      const avatarSource = latestClub?.avatars ?? source
      const avatars = avatarSource ? avatarsFor(avatarSource, snapshotGame.players.map((player) => player.name)) : undefined
      const inlineLink = () => buildShareUrl({
        ...snapshotGame,
        clubName: latestClub?.name ?? clubName,
        ...(avatars && Object.keys(avatars).length > 0 ? { avatars } : {}),
      })
      return shareLink({ op: 'shareGame', gameId: game.id }, inlineLink)
    })()
    void copyShareLink(url, flashFor)
  }

  function flushGameDrafts() {
    if (!openGame || sharedView) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    for (const flush of vibeCommitters.current) flush()
    for (const flush of remarkCommitters.current) flush()
    commitComment()
  }

  function shareOpenGame() {
    if (!openGame) return
    flushGameDrafts()
    copyGameShare(openGame, 'open')
  }

  function shareListedGame(game: Game) {
    setConfirmingGameId(null)
    copyGameShare(game, game.id)
  }

  function shareClub() {
    setConfirmingGameId(null)
    const clubId = activeClubId.current
    const url = (async () => {
      await noteQueue.current.catch(() => undefined)
      if (!clubId || activeClubId.current !== clubId) throw new Error('Club changed')
      const cachedClub = clubClient.cached()
      const latestClub = cachedClub?.id === clubId ? cachedClub : (openedRef.current?.id === clubId ? openedRef.current : null)
      const games = (latestClub?.games ?? club).map(withPendingNotes)
      const names = games.flatMap((game) => game.players.map((player) => player.name))
      const avatarSource = latestClub?.avatars ?? opened?.avatars
      const avatars = avatarSource ? avatarsFor(avatarSource, names) : undefined
      return shareLink({ op: 'shareClub' }, () => buildClubShareUrl({ games, avatars }))
    })()
    void copyShareLink(url, 'club')
  }

  const isSharedView = sharedView !== null
  const showingPassword = !isSharedView && issued !== null
  const showingDoor = !isSharedView && !showingPassword && askingPassword
  const viewingGame = !isSharedView && !showingPassword && !showingDoor && page === 'club'
  const displayedGame = sharedGame ?? sharedClubGame ?? (viewingGame ? openGame : null)
  const liveGame = displayedGame && !isSharedView && noteTick >= 0
    ? withPendingNotes(displayedGame)
    : displayedGame
  const activeComment = commentDraft?.gameId === displayedGame?.id ? commentDraft : null
  const posting = Boolean(activeComment && pendingNoteOps.current.some((op) => op.patch.gameComment?.id === activeComment.id))
  const displayedNoteError = displayedGame && !isSharedView
    ? noteErrors[displayedGame.id]?.comment ?? noteErrors[displayedGame.id]?.vibe ?? ''
    : ''
  const gameBuyIns = displayedGame?.players.reduce((total, player) => total + player.buyIns, 0) ?? 0
  const gameTotal = displayedGame?.players.reduce((total, player) => total + player.net, 0) ?? 0
  const gameTotalTone = gameTotal > 0 ? 'up' : gameTotal < 0 ? 'down' : 'even'
  const showClubNav = opened !== null && !booting && !isSharedView && !showingDoor && !showingPassword
  const canShareClub = showClubNav && page === 'club' && !displayedGame && club.length > 0
  const canGoBack = Boolean(displayedGame && (openGame || sharedClubGame))
  const enteringGame = showClubNav && page === 'game'
  const screen = displayedGame ? `detail:${isSharedView ? 'shared' : 'club'}:${displayedGame.id}`
    : sharedView && sharedView.status !== 'ready' ? `share-${sharedView.kind}`
    : showingPassword ? 'password'
    : showingDoor ? (creating ? 'create' : 'join')
    : sharedClub ? 'overview:shared'
    : page === 'game' ? 'editor'
    : `overview:${opened?.id ?? 'loading'}`

  useLayoutEffect(() => {
    const previous = previousScreen.current
    previousScreen.current = screen
    if (previous === screen) return
    const isOverview = screen.startsWith('overview:')
    window.scrollTo(0, isOverview ? clubScroll.current : 0)
    if (!previous || (previous === 'join' && screen === 'create') || (previous === 'create' && screen === 'join')) return

    if (isOverview && previous.startsWith('detail:') && historyReturnGame.current) {
      const historyButton = document.getElementById(`history-game-${historyReturnGame.current}`)
      const bounds = historyButton?.getBoundingClientRect()
      if (bounds && bounds.bottom > 0 && bounds.top < window.innerHeight) {
        historyButton?.focus({ preventScroll: true })
        return
      }
    }
    pageHeading.current?.focus({ preventScroll: true })
  }, [screen])

  return (
    <main className="sheet">
      <div className="frame">
      <header className="page-header">
        <div className="page-heading">
          <div className="page-title" key={screen}>
            <h1 ref={pageHeading} tabIndex={-1}>
              {displayedGame ? (
                displayedGame.title || <PlayedAt playedAt={displayedGame.playedAt} />
              ) : sharedView ? (
                sharedView.kind === 'club' ? sharedClubName ?? 'Shared club' : 'Shared game'
              ) : showingPassword ? (
                'Club password'
              ) : showingDoor ? (
                creating ? 'Create a club' : 'Join a club'
              ) : page === 'game' ? (
                'New game'
              ) : (
                opened?.name ?? 'Poker Club'
              )}
            </h1>
          </div>
          <span className="header-suits" aria-hidden="true">♠︎ ♥︎ ♣︎ ♦︎</span>
          <div className="header-cards" aria-hidden="true">
            <span className="header-card header-card-heart">♥︎</span>
            <span className="header-card header-card-spade">♠︎</span>
          </div>
        </div>
        {showClubNav ? (
          <div className="page-nav">
            {enteringGame || canGoBack ? (
              <button
                type="button"
                className="header-button club-back-action"
                disabled={isSaving}
                onClick={canGoBack ? backFromGame : showClub}
              >
                <span aria-hidden="true">‹ </span>Back
              </button>
            ) : !displayedGame ? (
              <button type="button" className="header-button new-game-action" onClick={showNewGame}>
                <span aria-hidden="true">+ </span>New game
              </button>
            ) : null}
            <div className="page-tools">
              {displayedGame || canShareClub ? (
                <button
                  type="button"
                  className="header-button share-action"
                  aria-label={displayedGame ? 'Share game' : 'Share club'}
                  onClick={displayedGame ? shareOpenGame : shareClub}
                >
                  {shareLabel(displayedGame ? 'open' : 'club', 'Share')}
                </button>
              ) : null}
              {!displayedGame ? (
                <button type="button" className="header-button" aria-label="Switch club" disabled={isSaving} onClick={switchClub}>
                  Switch<span className="switch-suffix"> club</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : showingDoor ? (
          <div className="page-nav">
            <nav className="page-tabs" aria-label="Club access">
              <button type="button" aria-current={!creating ? 'page' : undefined} disabled={doorPending} onClick={showOpenClub}>
                Join
              </button>
              <button type="button" aria-current={creating ? 'page' : undefined} disabled={doorPending} onClick={showCreateClub}>
                Create
              </button>
            </nav>
            {opened ? (
              <button type="button" className="header-button" disabled={doorPending} onClick={leaveDoor}>Cancel</button>
            ) : null}
          </div>
        ) : isSharedView ? (
          <div className="page-nav">
            {canGoBack ? (
              <button type="button" className="header-button club-back-action" onClick={backFromGame}>
                <span aria-hidden="true">‹ </span>Back
              </button>
            ) : sharedClub ? (
              <nav className="page-tabs" aria-label="Shared club navigation">
                <button type="button" aria-current="page" onClick={showSharedClub}>
                  Overview
                </button>
              </nav>
            ) : sharedGame && sharedClubName ? (
              <p className="game-club-name">{sharedClubName}</p>
            ) : null}
            <button type="button" className="header-button" onClick={closeSharedView}>Open club</button>
          </div>
        ) : null}
      </header>

      <div className="page-content" key={screen}>
      {displayedGame ? (
        <section className="history">
          {!isSharedView && displayedGame.id === savedGameId ? (
            <p className="game-saved" role="status">Game saved</p>
          ) : null}
          <div className="hand-head">
            <span>Name</span>
            <span>
              Buy-in <small className="hand-cell-note">{formatAmount(displayedGame.oneBuyIn)} each</small>
            </span>
            <span>Left</span>
            <span>Net</span>
            <span>Aggro</span>
          </div>
          <ul className="hand">
            {playersByNet((liveGame ?? displayedGame).players).map((player) => (
              <HandRow
                key={player.name.toLocaleLowerCase()}
                player={player}
                avatar={photoFor(player.name)}
                readOnly={isSharedView}
                score={isSharedView ? (
                  <span className={player.vibe === undefined ? 'vibe-score is-empty' : 'vibe-score'}>{player.vibe ?? '—'}</span>
                ) : (
                  <VibeField
                    name={player.name}
                    score={player.vibe}
                    onScore={(score) => setPlayerVibe(player.name, score)}
                    committers={vibeCommitters}
                  />
                )}
                error={noteErrors[(liveGame ?? displayedGame).id]}
                onAdd={(text, id) => addPlayerRemark(player.name, text, id)}
                onRemove={(id) => removePlayerRemark(player.name, id)}
                onRestore={() => clearRemarkRestore((liveGame ?? displayedGame).id, player.name)}
                committers={remarkCommitters}
              />
            ))}
          </ul>
          <p className="hand-total">
            <span>Total</span>
            <span className="hand-qty">
              {formatAmount(gameBuyIns)} <small className="hand-cell-note">{formatAmount(gameBuyIns * displayedGame.oneBuyIn)} chips</small>
            </span>
            <strong className={`hand-net ${gameTotalTone}`}>{formatSigned(gameTotal)}</strong>
          </p>
          {displayedGame.title ? (
            <p className="hand-when">
              <time dateTime={displayedGame.playedAt}>{formatPlayedAt(displayedGame.playedAt)}</time>
            </p>
          ) : null}
          {liveGame && (!isSharedView || liveGame.comment || liveGame.comments?.length) ? (
            <section className="game-comments" aria-label="Game comments">
              <h2>Comments</h2>
              {liveGame.comment && (
                <CommentRow
                  entry={{ text: liveGame.comment }}
                  removeLabel="Remove original game comment"
                  onRemove={isSharedView ? undefined : () => queueGameNote(liveGame.id, { comment: null })}
                />
              )}
              {liveGame.comments?.map((entry) => (
                <CommentRow
                  key={entry.id}
                  entry={entry}
                  removeLabel="Remove game comment"
                  onRemove={isSharedView ? undefined : () => queueGameNote(liveGame.id, {
                    gameComment: { id: entry.id, text: null },
                  })}
                />
              ))}
              {!isSharedView && (
                <form onSubmit={(event) => {
                  event.preventDefault()
                  commitComment()
                }}>
                  <textarea
                    aria-label="Add a game comment"
                    rows={2}
                    maxLength={GAME_COMMENT_LIMIT}
                    placeholder="Add a comment about this game"
                    readOnly={posting}
                    value={posting ? '' : activeComment?.text ?? ''}
                    onChange={(event) => {
                      const text = event.target.value
                      const id = activeComment && !noteErrors[liveGame.id]?.comment ? activeComment.id : newId()
                      setCommentDraft({ gameId: liveGame.id, id, text })
                      setGameNoteError(liveGame.id, 'comment', '')
                    }}
                    onBlur={commitComment}
                  />
                  {displayedNoteError ? <p className="share-note" role="alert">{displayedNoteError}</p> : null}
                  <button type="submit" className="nav-link" disabled={posting || !activeComment?.text.trim()}>
                    {posting ? 'Posting…' : 'Add comment'}
                  </button>
                </form>
              )}
            </section>
          ) : null}
        </section>
      ) : sharedView && sharedView.status !== 'ready' ? (
        <section className="panel status-panel" aria-live="polite">
          <p className="share-note">
            {sharedView.status === 'loading' ? `Opening shared ${sharedView.kind}…` : sharedView.status === 'offline' ? (
              `Could not load this ${sharedView.kind}.`
            ) : `This shared ${sharedView.kind} could not be found.`}
          </p>
          {sharedView.status === 'offline' ? (
            <div className="form-actions">
              <button type="button" className="record" onClick={() => setSharedView({ ...sharedView, status: 'loading' })}>
                Try again
              </button>
            </div>
          ) : null}
        </section>
      ) : showingPassword ? (
        <section className="panel pass-page">
          <p className="pass-code">
            <strong>{issued.password}</strong>
            <button
              type="button"
              className="pass-copy"
              aria-label={copiedPassword ? 'Password copied' : 'Copy password'}
              onClick={() => void copyPassword(issued.password)}
            >
              {copiedPassword ? 'Copied' : 'Copy'}
            </button>
          </p>
          <p className="share-note">Save this password. Anyone with it can join and edit games.</p>
          <div className="form-actions">
            <button
              type="button"
              className="record"
              onClick={() => {
                clearPendingPassword()
                setIssued(null)
                setCopiedPassword(false)
                if (!opened) setAskingPassword(true)
              }}
            >
              Enter club
            </button>
          </div>
        </section>
      ) : showingDoor ? (
        <section className="panel door">
          <form onSubmit={submitClubDoor} aria-busy={doorPending}>
            {creating ? (
              <>
                <label>
                  Club name
                  <input required value={newClubName} onChange={(event) => setNewClubName(event.target.value)} />
                </label>
                <p className="share-note">We'll generate a six-digit password for your club.</p>
                {phoneGames.length > 0 ? (
                  <label className="import-history">
                    <input type="checkbox" checked={importHistory} onChange={(event) => setImportHistory(event.target.checked)} />
                    Move {phoneGames.length} saved {phoneGames.length === 1 ? 'game' : 'games'} from this browser into the club
                  </label>
                ) : null}
              </>
            ) : (
              <label>
                Club password
                {usingLegacyPassword ? (
                  <input
                    type="password"
                    required
                    autoComplete="current-password"
                    value={readPassword}
                    onChange={(event) => changeClubPassword(event.target.value)}
                  />
                ) : (
                  <ClubPasswordCode value={readPassword} onChange={changeClubPassword} />
                )}
              </label>
            )}
            {doorMessage ? <p className="share-note" role="alert">{doorMessage}</p> : null}
            <div className="form-actions">
              <button type="submit" className="record" disabled={doorPending}>
                {doorPending ? (creating ? 'Creating club…' : 'Joining club…') : (creating ? 'Create club' : 'Join club')}
              </button>
            </div>
            {!creating ? (
              <button
                type="button"
                className="nav-link password-mode"
                onClick={() => {
                  setUsingLegacyPassword(!usingLegacyPassword)
                  changeClubPassword('')
                }}
              >
                {usingLegacyPassword ? 'Use a six-digit password' : 'Use an older password'}
              </button>
            ) : null}
          </form>
        </section>
      ) : page === 'club' || sharedClub ? (
        <section className="club">
          {!sharedClub && opened && offline ? (
            <p className="share-note">Could not reach the server. Showing the last saved games.</p>
          ) : null}
          {!sharedClub && booting && !opened ? (
            <div className="panel status-panel" role="status"><p className="share-note">Opening club…</p></div>
          ) : shownClub.length === 0 ? (
            <div className="panel club-empty">
              <span className="club-empty-suit" aria-hidden="true">♣︎</span>
              <h2>No games yet</h2>
            </div>
          ) : (
            <>
              <div className="board">
                <div className="standings-head">
                  <h2>Ranking</h2>
                  <span>Games</span>
                  <span>Net</span>
                </div>
                <ol className="standings">
                  {ranks.map((row) => {
                    const tone = row.net > 0 ? 'up' : row.net < 0 ? 'down' : 'even'
                    return (
                      <li key={row.name.toLocaleLowerCase()}>
                        <span className="standing-name">
                          <PlayerAvatar name={row.name} src={photoFor(row.name)} />
                          <span className="player-label-text">{row.name}</span>
                        </span>
                        <span className="games-played">{row.games}</span>
                        <span className={tone}>{formatSigned(row.net)}</span>
                      </li>
                    )
                  })}
                </ol>
              </div>
              <div className="board">
                <h2 className="board-title">
                  <button
                    type="button"
                    className="history-toggle"
                    aria-expanded={historyOpen}
                    onClick={() => {
                      setHistoryOpen((open) => !open)
                      setConfirmingGameId(null)
                    }}
                  >
                    Game history
                    <span className="history-caret" aria-hidden="true" />
                  </button>
                </h2>
                {historyOpen ? (
                <ul className={sharedClub ? 'games readonly' : 'games'}>
                {shownClub.map((game) => (
                  <li key={game.id}>
                    {!sharedClub && confirmingGameId === game.id ? (
                      <form
                        className="confirm row-confirm"
                        onSubmit={(event) => {
                          event.preventDefault()
                          void removeGame(game.id)
                        }}
                      >
                        <p>Remove <strong>{game.title || formatPlayedAt(game.playedAt)}</strong>?</p>
                        {writeError ? <p className="share-note">{writeError}</p> : null}
                        <button
                          type="button"
                          className="cancel"
                          onClick={() => {
                            setConfirmingGameId(null)
                            setWriteError('')
                          }}
                        >
                          Cancel
                        </button>
                        <button type="submit" className="danger">
                          Remove
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="open-game"
                          id={`history-game-${game.id}`}
                          onClick={() => openGameDetail(game.id)}
                        >
                          {game.title ? <span className="game-title">{game.title}</span> : null}
                          <PlayedAt playedAt={game.playedAt} />
                        </button>
                        <button type="button" className="nav-link game-share" onClick={() => shareListedGame(game)}>
                          {shareLabel(game.id, 'Share')}
                        </button>
                        {sharedClub || !opened ? null : (
                          <button type="button" className="remove" onClick={() => setConfirmingGameId(game.id)}>
                            Remove
                          </button>
                        )}
                      </>
                    )}
                  </li>
                ))}
                </ul>
                ) : null}
              </div>
            </>
          )}
        </section>
      ) : (
        <fieldset className="game-page" disabled={isSaving} aria-label="Game editor">
          <div className="panel game-setup">
            <label className="unit">
              <span>One buy-in</span>
              <input
                inputMode="numeric"
                min={1}
                step={1}
                type="number"
                value={oneBuyInDraft ?? session.oneBuyIn}
                aria-invalid={!hasBuyIn}
                onChange={(event) => setOneBuyIn(event.target.value)}
              />
            </label>

            <form className="add" onSubmit={addPlayer}>
              {availableNames.length > 0 ? (
                <div className="saved-players">
                  <p className="saved-players-label">Saved players</p>
                  <div className="saved-players-row" role="group" aria-label="Saved players">
                    {availableNames.map((name) => (
                      <button
                        key={name.toLocaleLowerCase()}
                        type="button"
                        className="saved-player"
                        onClick={() => {
                          setDraftAvatar(null)
                          seatPlayer(name, null)
                        }}
                      >
                        <PlayerAvatar name={name} src={photoFor(name)} />
                        <span>{name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="add-row">
                <AvatarPicker
                  name={draftName || 'Player'}
                  src={draftAvatar ?? undefined}
                  label="Player photo"
                  caption="Photo"
                  onFile={(file) => {
                    void chooseDraftPhoto(file)
                  }}
                />
                <input
                  aria-label="Player name"
                  placeholder="Player name"
                  value={draftName}
                  onChange={(event) => setDraftName(event.target.value)}
                />
                <button type="submit">Add</button>
              </div>
            </form>
            {avatarError ? <p className="share-note" role="alert">{avatarError}</p> : null}
          </div>

          <div className="panel ledger" hidden={session.players.length === 0}>
            {session.players.length > 0 && (
              <div className="columns" aria-hidden="true">
                <span>Name</span>
                <span>Buy-ins</span>
                <span>Left</span>
                <span>Net</span>
              </div>
            )}
            <ul className="players">
              {session.players.map((player) => {
                const net = hasBuyIn ? playerNet(player, session.oneBuyIn) : null
                const tone = net === null ? 'even' : net > 0 ? 'up' : net < 0 ? 'down' : 'even'
                const playerName = player.name || 'Player'
                const playerDetailsOpen = editingPlayerId === player.id
                const detailsId = `player-details-${player.id}`
                return (
                  <li key={player.id} className="player">
                    <button
                      type="button"
                      className="player-name"
                      title={playerName}
                      aria-label={`Player options for ${playerName}`}
                      aria-expanded={playerDetailsOpen}
                      aria-controls={playerDetailsOpen ? detailsId : undefined}
                      onClick={() => setEditingPlayerId(playerDetailsOpen ? null : player.id)}
                    >
                      <PlayerAvatar name={playerName} src={player.avatar ?? photoFor(player.name)} />
                      <span className="player-label-text">{playerName}</span>
                    </button>
                    <div className="player-buy-ins">
                      <span className="player-label" aria-hidden="true">Buy-ins</span>
                      <div className="stepper">
                        <button
                          type="button"
                          aria-label={`Remove a buy-in from ${player.name}`}
                          onClick={() => changeBuyIns(player.id, player.buyIns, -1)}
                        >
                          −
                        </button>
                        <input
                          aria-label={`Buy-ins for ${player.name}`}
                          inputMode="numeric"
                          min={0}
                          step={1}
                          type="number"
                          value={player.buyIns}
                          onChange={(event) => setBuyIns(player.id, event.target.value)}
                        />
                        <button
                          type="button"
                          aria-label={`Add a buy-in for ${player.name}`}
                          onClick={() => changeBuyIns(player.id, player.buyIns, 1)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <label className="left">
                      <span className="player-label" aria-hidden="true">Left</span>
                      <input
                        aria-label={`Chips left for ${player.name}`}
                        inputMode="numeric"
                        min={0}
                        step={1}
                        type="number"
                        value={player.left ?? ''}
                        onChange={(event) => setLeft(player.id, event.target.value)}
                      />
                    </label>
                    <div className="player-net">
                      <span className="player-label" aria-hidden="true">Net</span>
                      <p className={`net ${tone}`}>{net === null ? '—' : formatSigned(net)}</p>
                    </div>
                    {playerDetailsOpen ? (
                      <div id={detailsId} className="player-details">
                        <label>
                          <span>Name</span>
                          <input
                            aria-label={`Name for ${playerName}`}
                            className="name"
                            value={player.name}
                            onChange={(event) => {
                              const name = event.target.value
                              const avatar = avatarKey(name) !== avatarKey(player.name) ? null : player.avatar
                              updatePlayer(player.id, { name, avatar })
                            }}
                          />
                        </label>
                        <div className="player-detail-actions">
                          <AvatarPicker
                            name={playerName}
                            src={player.avatar ?? photoFor(player.name)}
                            label={`Photo for ${playerName}`}
                            caption="Photo"
                            onFile={(file) => {
                              void chooseAvatar(file, (image) => {
                                updatePlayer(player.id, { avatar: image })
                                if (player.name.trim()) void persistAvatar(player.name, image)
                              })
                            }}
                          />
                          <button
                            type="button"
                            className="remove"
                            aria-label={`Remove ${playerName}`}
                            onClick={() => removePlayer(player.id)}
                          >
                            Remove player
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </div>

          <dl className="summary">
            <div>
              <dt>Buy-ins</dt>
              <dd>{formatAmount(summary.totalBuyIns)}</dd>
            </div>
            <div>
              <dt>Total in</dt>
              <dd>{hasBuyIn ? formatAmount(summary.totalIn) : '—'}</dd>
            </div>
            <div>
              <dt>Total left</dt>
              <dd>{formatAmount(summary.totalLeft)}</dd>
            </div>
            <div>
              <dt>Off by</dt>
              <dd className={!hasFinalBalance || summary.offBy === 0 ? 'even' : summary.offBy > 0 ? 'up' : 'down'}>
                {hasFinalBalance ? formatSigned(summary.offBy) : '—'}
              </dd>
            </div>
          </dl>

          <div className="panel actions">
            {!hasBuyIn || missingNames || missingStacks.length > 0 || balanceMessage ? (
              <div className="game-checks" id="game-checks" aria-live="polite">
                {!hasBuyIn ? <p>Enter a buy-in amount greater than 0.</p> : null}
                {missingNames ? <p>Enter a name for each player.</p> : null}
                {missingStacks.length > 0 ? (
                  <p>Enter chips left for {missingStacks.join(', ')}. Enter 0 for anyone who ran out of chips.</p>
                ) : null}
                {balanceMessage ? <p>{balanceMessage}</p> : null}
              </div>
            ) : null}
            {namingGame ? (
              <form
                className="save-name"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!balanceMessage) void recordHand()
                }}
              >
                <label>
                  <span>Game name <small>optional</small></span>
                  <input autoFocus={!balanceMessage} value={gameName} onChange={(event) => setGameName(event.target.value)} />
                </label>
                {writeError ? <p className="share-note" role="alert">{writeError}</p> : null}
                <div className="form-actions">
                  <button type="button" className="cancel" onClick={cancelSave}>
                    Cancel
                  </button>
                  <button
                    type={balanceMessage ? 'button' : 'submit'}
                    className="record"
                    disabled={!canRecord || isSaving}
                    aria-describedby={balanceMessage ? 'game-checks' : undefined}
                    onClick={balanceMessage ? () => void recordHand() : undefined}
                  >
                    {isSaving ? 'Saving…' : balanceMessage ? 'Save anyway' : 'Save'}
                  </button>
                </div>
              </form>
            ) : confirmingClear ? (
              <div className="confirm form-actions">
                <p>Clear all players?</p>
                <button type="button" className="cancel" onClick={() => setConfirmingClear(false)}>
                  Cancel
                </button>
                <button type="button" className="danger" onClick={clearPlayers}>
                  Clear
                </button>
              </div>
            ) : (
              <div className="form-actions">
                <button
                  type="button"
                  className="clear"
                  disabled={session.players.length === 0}
                  onClick={() => setConfirmingClear(true)}
                >
                  Clear
                </button>
                <button type="button" className="record" disabled={!canRecord} onClick={beginSave}>
                  Save game
                </button>
              </div>
            )}
          </div>
        </fieldset>
      )}
      </div>
      </div>
    </main>
  )
}
