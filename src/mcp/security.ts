import type { NextFunction, Request, RequestHandler, Response } from 'express';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export interface ParsedAllowlist {
  origins: Set<string>;
  hostnames: Set<string>;
}

/** Parses comma-separated ALLOWED_ORIGINS (plus optional APP_URL) into normalized origins and hostnames. */
export function parseAllowedOrigins(
  rawAllowedOrigins?: string,
  appUrl?: string
): ParsedAllowlist {
  const origins = new Set<string>();
  const hostnames = new Set<string>();

  const candidates: string[] = [];
  if (rawAllowedOrigins) {
    for (const part of rawAllowedOrigins.split(',')) {
      const trimmed = part.trim();
      if (trimmed) candidates.push(trimmed);
    }
  }
  if (appUrl && appUrl.trim()) {
    candidates.push(appUrl.trim());
  }

  for (const raw of candidates) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      origins.add(parsed.origin);
      hostnames.add(parsed.hostname.toLowerCase());
    } catch {
      // Ignore malformed entries or placeholder strings (e.g. "MY_APP_URL")
    }
  }

  return { origins, hostnames };
}

/** Extracts a normalized lowercase hostname from an HTTP Host header, rejecting malformed values. */
export function extractHostnameFromHostHeader(hostHeader?: string): string | null {
  if (!hostHeader) return null;
  const trimmed = hostHeader.trim();
  if (!trimmed || /[\s/@\\]/.test(trimmed)) return null;

  // Bracketed IPv6 literal, e.g. [::1] or [::1]:3000
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return null;
    const addr = trimmed.slice(1, closeIdx).toLowerCase();
    const rest = trimmed.slice(closeIdx + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return addr || null;
  }

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx !== -1) {
    // Reject multiple colons without brackets
    if (trimmed.indexOf(':', colonIdx + 1) !== -1) return null;
    const portPart = trimmed.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    const host = trimmed.slice(0, colonIdx).toLowerCase();
    return host || null;
  }

  return trimmed.toLowerCase();
}

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

export interface OriginHostCheckInput {
  host?: string;
  origin?: string;
  allowedOrigins?: string;
  appUrl?: string;
}

export interface OriginHostCheckResult {
  ok: boolean;
  status?: 403;
  reason?: string;
  allowedOriginHeader?: string;
}

/**
 * Validates HTTP Host and Origin headers to mitigate DNS-rebinding and cross-origin attacks
 * against local MCP and REST endpoints.
 */
export function validateRequestOriginAndHost(
  input: OriginHostCheckInput
): OriginHostCheckResult {
  const allowlist = parseAllowedOrigins(input.allowedOrigins, input.appUrl);

  const hostname = extractHostnameFromHostHeader(input.host);
  if (!hostname || (!isLoopbackHostname(hostname) && !allowlist.hostnames.has(hostname))) {
    return {
      ok: false,
      status: 403,
      reason: `Forbidden: untrusted Host header (${input.host ?? 'missing'})`,
    };
  }

  if (input.origin !== undefined) {
    const rawOrigin = input.origin.trim();
    if (!rawOrigin || rawOrigin.toLowerCase() === 'null') {
      return {
        ok: false,
        status: 403,
        reason: 'Forbidden: untrusted Origin header',
      };
    }

    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(rawOrigin);
    } catch {
      return {
        ok: false,
        status: 403,
        reason: 'Forbidden: malformed Origin header',
      };
    }

    const normalizedRaw = rawOrigin.replace(/\/+$/, '');
    if (
      (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') ||
      parsedOrigin.origin !== normalizedRaw
    ) {
      return {
        ok: false,
        status: 403,
        reason: 'Forbidden: invalid Origin header',
      };
    }

    const originHost = parsedOrigin.hostname.toLowerCase();
    const isOriginAllowed =
      isLoopbackHostname(originHost) || allowlist.origins.has(parsedOrigin.origin);

    if (!isOriginAllowed) {
      return {
        ok: false,
        status: 403,
        reason: `Forbidden: origin ${parsedOrigin.origin} is not allowed`,
      };
    }

    return {
      ok: true,
      allowedOriginHeader: parsedOrigin.origin,
    };
  }

  return { ok: true };
}

/** Express middleware guarding /mcp and /api/* against untrusted Host / Origin headers. */
export function createOriginHostGuard(options?: {
  allowedOrigins?: string;
  appUrl?: string;
}): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;

    const result = validateRequestOriginAndHost({
      host: hostHeader,
      origin: originHeader,
      allowedOrigins: options?.allowedOrigins ?? process.env.ALLOWED_ORIGINS,
      appUrl: options?.appUrl ?? process.env.APP_URL,
    });

    if (!result.ok) {
      const isMcp = req.baseUrl === '/mcp' || req.originalUrl.startsWith('/mcp');
      if (isMcp) {
        res.status(403).json({
          jsonrpc: '2.0',
          id: req.body?.id ?? null,
          error: {
            code: -32000,
            message: result.reason ?? 'Forbidden',
          },
        });
      } else {
        res.status(403).json({ error: result.reason ?? 'Forbidden' });
      }
      return;
    }

    if (result.allowedOriginHeader) {
      res.setHeader('Access-Control-Allow-Origin', result.allowedOriginHeader);
      res.setHeader('Vary', 'Origin');
    }
    if (result.allowedOriginHeader || req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Strictly parses a finite number from untrusted query/body input.
 * Rejects undefined, null, empty/whitespace strings, booleans, arrays, objects, NaN, and ±Infinity.
 */
export function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Parses a finite latitude strictly within [-90, 90]. */
export function parseLatitude(raw: unknown): number | null {
  const n = parseFiniteNumber(raw);
  if (n === null || n < -90 || n > 90) return null;
  return n;
}

/** Parses a finite longitude strictly within [-180, 180]. */
export function parseLongitude(raw: unknown): number | null {
  const n = parseFiniteNumber(raw);
  if (n === null || n < -180 || n > 180) return null;
  return n;
}

/** Parses a strictly positive finite number (> 0). */
export function parsePositiveNumber(raw: unknown): number | null {
  const n = parseFiniteNumber(raw);
  if (n === null || n <= 0) return null;
  return n;
}
