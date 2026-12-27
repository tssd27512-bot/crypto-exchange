/**
 * LOCAL EMULATION of the Supabase API gateway's JWT check — test fixture, not
 * the gateway.
 *
 * `verify_jwt = true` for market-data-reference (supabase/config.toml) is
 * enforced by the Supabase gateway in front of the function, and that gateway
 * only exists at deploy time. This script reproduces the one behaviour that
 * matters for the function's contract, so it can be exercised here:
 *
 *   - no `Authorization: Bearer <jwt>`      -> 401 (request never reaches the function)
 *   - malformed / wrong-signature / expired -> 401
 *   - validly signed HS256 JWT              -> forwarded to the function
 *
 * It is NOT the gateway: no key table, no anon-key `apikey` handling, no
 * project settings, no rate limits. Real enforcement activates only at deploy.
 *
 *   # mint a token signed with the local secret (demo only, no real credential)
 *   deno run --allow-env scripts/reference-gateway-emulation.ts --mint
 *   # start the emulation in front of a function listening on $FUNCTION_PORT
 *   GATEWAY_PORT=8789 FUNCTION_PORT=8799 deno run --allow-net --allow-env \
 *     scripts/reference-gateway-emulation.ts
 */
const GATEWAY_PORT = Number(Deno.env.get('GATEWAY_PORT') ?? '8789');
const FUNCTION_PORT = Number(Deno.env.get('FUNCTION_PORT') ?? '8799');
const FUNCTION_HOST = Deno.env.get('FUNCTION_HOST') ?? '127.0.0.1';
/** Local-only secret. Not a Supabase JWT secret and never a real credential. */
const JWT_SECRET = Deno.env.get('GATEWAY_JWT_SECRET') ?? 'stage8c-local-emulation-secret';

const encoder = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacKey(): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw',
    encoder.encode(JWT_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/** Mint a token for the local secret (demo path, `--mint`). */
async function mint(ttlSeconds = 3600): Promise<string> {
  const header = b64url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = b64url(
    encoder.encode(
      JSON.stringify({
        sub: 'stage8c-local-emulation-user',
        role: 'authenticated',
        iat: nowSec,
        exp: nowSec + ttlSeconds,
      }),
    ),
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', await hmacKey(), encoder.encode(`${header}.${payload}`)),
  );
  return `${header}.${payload}.${b64url(signature)}`;
}

type Verdict = { ok: true } | { ok: false; reason: string };

async function verify(token: string): Promise<Verdict> {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed token' };
  const [headerPart, payloadPart, signaturePart] = parts;
  let header: { alg?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(headerPart)));
  } catch {
    return { ok: false, reason: 'malformed token header' };
  }
  if (header.alg !== 'HS256') return { ok: false, reason: `unsupported alg ${String(header.alg)}` };
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(),
      b64urlDecode(signaturePart),
      encoder.encode(`${headerPart}.${payloadPart}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'invalid signature' };
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(payloadPart)));
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
      return { ok: false, reason: 'token expired' };
    }
  } catch {
    return { ok: false, reason: 'malformed token payload' };
  }
  return { ok: true };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

if (Deno.args.includes('--mint')) {
  console.log(await mint());
  Deno.exit(0);
}

Deno.serve({ port: GATEWAY_PORT, hostname: '127.0.0.1' }, async (req: Request) => {
  const authorization = req.headers.get('authorization') ?? '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return json(401, { error: { code: 'unauthorized', message: 'No bearer JWT supplied.' } });
  }
  const verdict = await verify(match[1].trim());
  if (!verdict.ok) {
    return json(401, { error: { code: 'unauthorized', message: `JWT rejected: ${verdict.reason}.` } });
  }

  const incoming = new URL(req.url);
  const target = `http://${FUNCTION_HOST}:${FUNCTION_PORT}${incoming.pathname}${incoming.search}`;
  const headers = new Headers();
  const contentType = req.headers.get('content-type');
  if (contentType !== null) headers.set('content-type', contentType);
  const response = await fetch(target, {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer(),
  });
  const body = await response.arrayBuffer();
  return new Response(body, {
    status: response.status,
    headers: response.headers,
  });
});

console.log(`gateway emulation listening on :${GATEWAY_PORT} -> :${FUNCTION_PORT}`);
