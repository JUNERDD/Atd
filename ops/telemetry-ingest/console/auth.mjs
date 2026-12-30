import { createRemoteJWKSet, jwtVerify } from 'jose';

let cached;

// Access is the first gate. Also validate the signed assertion at the origin, even on assets.
export async function authorized(request, env) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  const issuer = env.ACCESS_ORIGIN;
  if (
    !token ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    !env.ACCESS_AUD ||
    !env.OWNER_EMAIL ||
    new URL(request.url).origin !== 'https://' + env.CONSOLE_HOST
  )
    return false;
  try {
    if (cached?.issuer !== issuer) {
      cached = { issuer, keys: createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)) };
    }
    const { payload } = await jwtVerify(token, cached.keys, {
      algorithms: ['RS256'],
      issuer,
      audience: env.ACCESS_AUD,
      requiredClaims: ['exp', 'iat', 'email', 'sub'],
    });
    return (
      typeof payload.email === 'string' &&
      payload.email.toLowerCase() === env.OWNER_EMAIL.toLowerCase()
    );
  } catch {
    return false;
  }
}
