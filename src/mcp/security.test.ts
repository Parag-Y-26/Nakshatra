import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractHostnameFromHostHeader,
  parseAllowedOrigins,
  validateRequestOriginAndHost,
} from './security.ts';

test('extractHostnameFromHostHeader normalizes IPv4, localhost, IPv6, and rejects malformed hosts', () => {
  assert.equal(extractHostnameFromHostHeader('localhost:3000'), 'localhost');
  assert.equal(extractHostnameFromHostHeader('127.0.0.1:3000'), '127.0.0.1');
  assert.equal(extractHostnameFromHostHeader('[::1]:3000'), '::1');
  assert.equal(extractHostnameFromHostHeader('LOCALHOST'), 'localhost');
  assert.equal(extractHostnameFromHostHeader(''), null);
  assert.equal(extractHostnameFromHostHeader('evil.example/path'), null);
  assert.equal(extractHostnameFromHostHeader('user@localhost:3000'), null);
});

test('validateRequestOriginAndHost allows localhost/127.0.0.1 by default and rejects evil origins', () => {
  const localNoOrigin = validateRequestOriginAndHost({ host: 'localhost:3000' });
  assert.equal(localNoOrigin.ok, true);

  const localOrigin = validateRequestOriginAndHost({
    host: '127.0.0.1:3000',
    origin: 'http://localhost:3000',
  });
  assert.equal(localOrigin.ok, true);
  assert.equal(localOrigin.allowedOriginHeader, 'http://localhost:3000');

  const evilOrigin = validateRequestOriginAndHost({
    host: 'localhost:3000',
    origin: 'http://evil.example',
  });
  assert.equal(evilOrigin.ok, false);
  assert.equal(evilOrigin.status, 403);

  const nullOrigin = validateRequestOriginAndHost({
    host: 'localhost:3000',
    origin: 'null',
  });
  assert.equal(nullOrigin.ok, false);
  assert.equal(nullOrigin.status, 403);
});

test('validateRequestOriginAndHost blocks DNS-rebinding Host headers unless configured via ALLOWED_ORIGINS', () => {
  const reboundHost = validateRequestOriginAndHost({
    host: 'rebind.evil.example:3000',
  });
  assert.equal(reboundHost.ok, false);
  assert.equal(reboundHost.status, 403);

  const configured = validateRequestOriginAndHost({
    host: 'geo.internal.example:3000',
    origin: 'https://geo.internal.example',
    allowedOrigins: 'https://geo.internal.example, http://192.168.1.50:3000',
  });
  assert.equal(configured.ok, true);
  assert.equal(configured.allowedOriginHeader, 'https://geo.internal.example');

  const parsed = parseAllowedOrigins('https://geo.internal.example/, invalid-entry', 'MY_APP_URL');
  assert.equal(parsed.origins.has('https://geo.internal.example'), true);
  assert.equal(parsed.hostnames.has('geo.internal.example'), true);
  assert.equal(parsed.origins.size, 1);
});
