import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestProduct, upstreamSessionId } from '../src/session.ts';

const request = (headers: Record<string, string>) => new Request('http://localhost/responses', {
  method: 'POST',
  headers,
});

test('pi: session_id keys its own upstream session', () => {
  const a = request({ 'user-agent': 'pi/1.0.0 (darwin; node 24; arm64)', session_id: 'pi-a', 'x-client-request-id': 'pi-a' });
  const b = request({ 'user-agent': 'pi/1.0.0 (darwin; node 24; arm64)', session_id: 'pi-b', 'x-client-request-id': 'pi-b' });
  assert.equal(requestProduct(a), 'pi');
  assert.equal(upstreamSessionId(a), upstreamSessionId(request({ session_id: 'pi-a' })));
  assert.notEqual(upstreamSessionId(a), upstreamSessionId(b));
});

test('pi: same id under another client maps to a different upstream session', () => {
  assert.notEqual(upstreamSessionId(request({ session_id: 'shared' })), upstreamSessionId(request({ 'session-id': 'shared' })));
});

test('pi: detected from User-Agent without a session header', () => {
  assert.equal(requestProduct(request({ 'user-agent': 'pi/1.0.0 (browser)' })), 'pi');
  assert.equal(requestProduct(request({ 'user-agent': 'pi' })), 'pi');
  assert.equal(requestProduct(request({ 'user-agent': 'pip/24.0' })), 'cx');
  assert.equal(upstreamSessionId(request({ 'user-agent': 'pi' })), upstreamSessionId(undefined));
});
