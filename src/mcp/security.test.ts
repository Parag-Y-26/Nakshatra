import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOriginHostGuard,
  extractHostnameFromHostHeader,
  parseAllowedOrigins,
  parseFiniteNumber,
  parseLatitude,
  parseLongitude,
  parsePositiveNumber,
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

test('strict numeric parsers reject empty strings, non-finite values, and out-of-range coordinates', () => {
  for (const bad of ['', '   ', undefined, null, NaN, Infinity, -Infinity, 'abc', true, false, [], {}]) {
    assert.equal(parseFiniteNumber(bad), null, `expected null for ${String(bad)}`);
  }
  assert.equal(parseFiniteNumber(0), 0);
  assert.equal(parseFiniteNumber('0'), 0);
  assert.equal(parseFiniteNumber('-12.5'), -12.5);

  assert.equal(parseLatitude(18.76), 18.76);
  assert.equal(parseLatitude(-90), -90);
  assert.equal(parseLatitude(90), 90);
  assert.equal(parseLatitude(90.01), null);
  assert.equal(parseLatitude(-91), null);
  assert.equal(parseLatitude(''), null);

  assert.equal(parseLongitude(73.45), 73.45);
  assert.equal(parseLongitude(-180), -180);
  assert.equal(parseLongitude(180), 180);
  assert.equal(parseLongitude(180.5), null);
  assert.equal(parseLongitude(-181), null);
  assert.equal(parseLongitude(''), null);

  assert.equal(parsePositiveNumber(2.5), 2.5);
  assert.equal(parsePositiveNumber('4'), 4);
  assert.equal(parsePositiveNumber(0), null);
  assert.equal(parsePositiveNumber(-1), null);
  assert.equal(parsePositiveNumber(''), null);
});

test('createOriginHostGuard handles OPTIONS preflight with CORS headers for allowed origins and 403 for untrusted origins', () => {
  const guard = createOriginHostGuard();

  // Allowed localhost origin on OPTIONS
  const headers: Record<string, string> = {};
  let statusCode = 0;
  let ended = false;
  guard(
    {
      method: 'OPTIONS',
      baseUrl: '/mcp',
      originalUrl: '/mcp',
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
    } as never,
    {
      setHeader: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      status: (code: number) => {
        statusCode = code;
        return {
          end: () => {
            ended = true;
          },
        };
      },
    } as never,
    () => {
      assert.fail('OPTIONS should not call next()');
    }
  );
  assert.equal(statusCode, 204);
  assert.equal(ended, true);
  assert.equal(headers['access-control-allow-origin'], 'http://localhost:3000');
  assert.ok(headers['access-control-allow-methods']?.includes('OPTIONS'));
  assert.ok(headers['access-control-allow-headers']?.includes('Content-Type'));

  // Untrusted origin on OPTIONS -> 403
  let rejectedStatus = 0;
  guard(
    {
      method: 'OPTIONS',
      baseUrl: '/mcp',
      originalUrl: '/mcp',
      headers: { host: 'localhost:3000', origin: 'https://evil.example' },
    } as never,
    {
      status: (code: number) => {
        rejectedStatus = code;
        return { json: () => {} };
      },
    } as never,
    () => {
      assert.fail('Untrusted OPTIONS should not call next()');
    }
  );
  assert.equal(rejectedStatus, 403);
});
