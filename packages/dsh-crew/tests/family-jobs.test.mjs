import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReadHubJobs } from '../src/hub/index.mjs';

test('only an active owner can read the proxied job list', () => {
  const owner = { principal: { kind: 'owner' } };
  const url = '/_dsh/dsh-crew/jobs';
  const req = { method: 'GET', url };
  assert.equal(canReadHubJobs(req, owner), true);
  assert.equal(canReadHubJobs({ ...req, url: url + '?lang=en' }, owner), true);
  for (const peer of [undefined, {}, { principal: { kind: 'guest' } }, { ...owner, signal: { aborted: true } }]) {
    assert.equal(canReadHubJobs(req, peer), false);
  }
  for (const [method, path] of [['POST', url], ['GET', url + '/123'], ['POST', url + '/123/cancel'], ['GET', url + '-other']]) {
    assert.equal(canReadHubJobs({ method, url: path }, owner), false);
  }
});
