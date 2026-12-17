import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkConsent, inspect, statement } from './check-cla.mjs';

const alice = { type: 'User', id: 1, login: 'alice' };
const bob = { type: 'User', id: 2, login: 'bob' };
const owner = { type: 'User', id: 98208832, login: 'ustc21xyx' };
const pr = { user: alice, head: { sha: 'tip' }, base: { sha: 'base' }, commits: 1, body: statement };
const commit = (author, sha = 'tip') => ({ author, sha, commit: { message: 'Update documentation' } });
const assent = user => ({ user, body: statement, created_at: '2026-12-17T00:00:00Z', updated_at: '2026-12-17T00:00:00Z' });

test('PR instructions match the current agreement verbatim', () => {
  for (const file of ['pull_request_template.md', '../CONTRIBUTING.md']) {
    assert.ok(readFileSync(new URL(file, import.meta.url), 'utf8').split('\n').includes(statement));
  }
});

test('the template, another account, quotes, edits and older agreements do not count', () => {
  const comments = [
    assent({ ...bob, login: alice.login }),
    { ...assent(alice), body: '> ' + statement },
    { ...assent(alice), updated_at: '2026-12-18T00:00:00Z' },
    { ...assent(alice), body: statement.replace('v1.0', 'v0.9') },
  ];
  assert.match(checkConsent(pr, [commit(alice)], comments).review.join(), /@alice/);
});

test('each contributor confirms individually, including external authors on owner PRs', () => {
  const commits = [commit(bob)];
  assert.match(checkConsent({ ...pr, user: owner }, commits, []).review.join(), /@bob/);
  assert.match(checkConsent(pr, commits, [assent(alice)]).review.join(), /@bob/);
  assert.deepEqual(checkConsent(pr, commits, [assent(alice), assent(bob)]).review, []);
  assert.deepEqual(checkConsent({ ...pr, user: owner }, [commit(owner)], []).review, []);
});

test('incomplete results, unmapped authors, bots and co-authors need human review', () => {
  for (const commits of [[], [commit(null)], [commit({ ...bob, type: 'Bot' })],
    [commit(alice, 'other')], [{ ...commit(alice), commit: { message: 'Edit\n\nCo-authored-by: Bob' } }]]) {
    assert.ok(checkConsent(pr, commits, [assent(alice)]).review.length);
  }
});

test('checks later pages, records the base revision and rejects stale evidence', () => {
  const content = readFileSync(new URL('../CLA.md', import.meta.url)).toString('base64');
  function api(path) {
    switch (path) {
      case 'pulls/9': return pr;
      case 'contents/CLA.md?ref=base': return { content };
      case 'pulls/9/commits?per_page=100&page=1': return [commit(alice)];
      case 'issues/9/comments?per_page=100&page=1': return Array(100).fill({ body: 'thanks' });
      case 'issues/9/comments?per_page=100&page=2': return [assent(alice)];
      default: assert.fail(path);
    }
  }
  const report = inspect('9', api);
  assert.deepEqual(report.review, []);
  assert.match(report.agreement, /\/blob\/base\/CLA\.md$/);
  assert.throws(() => inspect('9', path => path.startsWith('contents/') ? { content: '' } : api(path)), /不一致/);
  let reads = 0;
  assert.throws(() => inspect('9', path => path === 'pulls/9' && ++reads > 1
    ? { ...pr, head: { sha: 'changed' } } : api(path)), /有更新/);
});
