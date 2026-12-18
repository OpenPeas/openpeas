// Name rules, default name, initial, email
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkName, cleanName, defaultName, displayName, emailPrefix, initialOf, isEmail, isHiddenAppleEmail, nameLength, NAME_MAX } from './format.ts';

test('a name is required, at most 20 characters, counted by visible characters', () => {
  assert.equal(checkName(''), 'empty');
  assert.equal(checkName('   '), 'empty');
  assert.equal(checkName('Zhou Ning'), 'ok');
  assert.equal(checkName('a'.repeat(NAME_MAX)), 'ok');
  assert.equal(checkName('a'.repeat(NAME_MAX + 1)), 'too_long');
  // an emoji counts as one character
  assert.equal(nameLength('😀'.repeat(20)), 20);
  assert.equal(checkName('😀'.repeat(20)), 'ok');
});

test('tidy before storing a name: surrounding whitespace, runs of whitespace, newlines', () => {
  assert.equal(cleanName('  Zhou\n Ning  '), 'Zhou Ning');
  assert.equal(cleanName('a\t\tb'), 'a b');
});

test('default name: the name from Apple or Google first, then the part before @ in the email, a hidden email gives "new friend"', () => {
  assert.deepEqual(defaultName({ method: 'google', email: 'zn@gmail.com', providerName: 'Zhou Ning' }), { name: 'Zhou Ning', source: 'google' });
  assert.deepEqual(defaultName({ method: 'apple', email: 'x@privaterelay.appleid.com', providerName: 'Zhou Ning' }), { name: 'Zhou Ning', source: 'apple' });
  assert.deepEqual(defaultName({ method: 'apple', email: 'abc123@privaterelay.appleid.com', providerName: null }), { name: '', source: 'hidden' });
  assert.deepEqual(defaultName({ method: 'email', email: 'li.qin@example.com' }), { name: 'li.qin', source: 'email' });
  // email sign-in does not take another name
  assert.deepEqual(defaultName({ method: 'email', email: 'a@b.co', providerName: 'X' }), { name: 'a', source: 'email' });
  // a name that is too long is cut to 20
  assert.equal(defaultName({ method: 'google', providerName: 'n'.repeat(30) }).name.length, NAME_MAX);
  assert.ok(isHiddenAppleEmail('Q@PrivateRelay.AppleID.com'));
});

test('initial circle: the first character of the name, uppercase for English, the email if the name is empty', () => {
  assert.equal(initialOf('周宁'), '周'); // zh-ok first character of a CJK name
  assert.equal(initialOf('lin'), 'L');
  assert.equal(initialOf('', 'wang@example.com'), 'W');
  assert.equal(initialOf(null, null), '·');
  assert.equal(initialOf('😀ab'), '😀');
});

test('contact display name: nickname -> name -> public name -> the part before @ in the email', () => {
  assert.equal(displayName({ remark: 'Old Li', name: 'Li Qin', email: 'li@x.com' }), 'Old Li');
  assert.equal(displayName({ name: 'Li Qin', email: 'li@x.com' }), 'Li Qin');
  assert.equal(displayName({ publicName: 'Wang Yi', email: 'w@x.com' }), 'Wang Yi');
  assert.equal(displayName({ email: 'li@x.com' }), 'li');
  assert.equal(emailPrefix('nobody'), 'nobody');
});

test('whether it looks like an email', () => {
  for (const ok of ['a@b.co', 'li.qin+x@example.com', ' X@Y.ORG ']) assert.ok(isEmail(ok), ok);
  for (const bad of ['', 'a', 'a@', '@b.co', 'a@b', 'a b@c.com', 'a@b.c']) assert.ok(!isEmail(bad), bad);
});
