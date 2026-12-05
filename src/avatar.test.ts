import assert from 'node:assert/strict'
import test from 'node:test'
import { avatarInitials, avatarKey, isAvatarImage, readAvatarMap } from './avatar.ts'

const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='

test('avatar images are small jpeg data urls', () => {
  assert.equal(isAvatarImage(jpeg), true)
  assert.equal(isAvatarImage('data:image/svg+xml;base64,PHN2Zy8+'), false)
  assert.equal(isAvatarImage('javascript:alert(1)'), false)
  assert.equal(isAvatarImage(`${jpeg}${'A'.repeat(50_000)}`), false)
})

test('avatar maps keep only valid photos, keyed by name', () => {
  assert.deepEqual(readAvatarMap({ ' LiuRui ': jpeg, missing: 'nope', '': jpeg }), { [avatarKey('LiuRui')]: jpeg })
  assert.deepEqual(readAvatarMap(null), {})
  assert.deepEqual(readAvatarMap([jpeg]), {})
})

test('initials follow the first letters of a name', () => {
  assert.equal(avatarInitials('Realloc'), 'R')
  assert.equal(avatarInitials('ShaoNianJinShi'), 'SN')
  assert.equal(avatarInitials('LiuRui'), 'LR')
  assert.equal(avatarInitials(''), '?')
})
