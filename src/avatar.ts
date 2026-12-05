export const AVATAR_MAX_LENGTH = 48_000
export const AVATAR_LIMIT = 200

const AVATAR_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/

export type AvatarMap = Record<string, string>

export function avatarKey(name: string): string {
  return name.trim().toLocaleLowerCase()
}

export function isAvatarImage(value: unknown): value is string {
  return typeof value === 'string' && value.length > 'data:image/jpeg;base64,'.length && value.length <= AVATAR_MAX_LENGTH && AVATAR_DATA_URL.test(value)
}

export function readAvatarMap(value: unknown): AvatarMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const avatars: AvatarMap = {}
  for (const [key, image] of Object.entries(value)) {
    const name = avatarKey(key)
    if (!name || name.length > 80 || !isAvatarImage(image)) continue
    avatars[name] = image
    if (Object.keys(avatars).length >= AVATAR_LIMIT) break
  }
  return avatars
}

export function avatarsFor(map: AvatarMap, names: readonly string[]): AvatarMap {
  const picked: AvatarMap = {}
  for (const name of names) {
    const image = map[avatarKey(name)]
    if (image) picked[avatarKey(name)] = image
  }
  return picked
}

export function avatarInitials(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  const parts = trimmed.split(/[\s_-]+|(?<=[a-z])(?=[A-Z])/).filter((part) => part.length > 0)
  const letters = parts.length >= 2 ? `${parts[0][0]}${parts[1][0]}` : trimmed[0]
  return letters.toLocaleUpperCase()
}

export async function readAvatarFile(file: Blob): Promise<string> {
  if (typeof file.type === 'string' && file.type && !file.type.startsWith('image/')) {
    throw new Error('Choose an image')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const size = 96
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not read that image')
    const scale = Math.max(size / bitmap.width, size / bitmap.height)
    const width = bitmap.width * scale
    const height = bitmap.height * scale
    context.fillStyle = '#eaf2e9'
    context.fillRect(0, 0, size, size)
    context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height)
    const image = canvas.toDataURL('image/jpeg', 0.72)
    if (!isAvatarImage(image)) throw new Error('That image is too large')
    return image
  } finally {
    bitmap.close()
  }
}
