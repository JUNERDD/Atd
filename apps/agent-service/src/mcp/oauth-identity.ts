import type { McpServerConfig } from '@atd/agent-contracts';
import { resolveHttpUrl } from './launch-resolve.js';
import { usesOAuth } from './oauth-client.js';
import type { OAuthProviders } from './oauth-provider.js';
import { oauthServerUrl } from './oauth-store.js';
import type { ResolveHttpUrl } from './types.js';

/**
 * Passive, non-secret OAuth status and account label extraction for `/v1/mcp/status`.
 * Uses `KeychainOAuthStore`'s cached `load()` only for OAuth-capable HTTP servers and never throws
 * or leaks access, refresh, or raw ID tokens.
 */

const MAX_LABEL_LENGTH = 256;
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
const JWT_LABEL_CLAIMS = [
  'email',
  'preferred_username',
  'name',
  'org_name',
  'workspace_name',
] as const;

export interface McpOAuthIdentityStatus {
  oauthSignedIn: boolean;
  oauthAccountLabel?: string;
}

export type OAuthIdentityLookup = (
  record: McpServerConfig,
) => Promise<McpOAuthIdentityStatus | undefined>;

/**
 * Reads cached Keychain OAuth state for an OAuth-capable HTTP server. Returns `undefined` for
 * servers that do not use OAuth (stdio, bearer, explicit Authorization header), and degrades to
 * `{ oauthSignedIn: false }` if URL resolution or Keychain access fails.
 */
export async function readMcpOAuthIdentity(
  record: McpServerConfig,
  providers: OAuthProviders,
  resolveUrl: ResolveHttpUrl = resolveHttpUrl,
): Promise<McpOAuthIdentityStatus | undefined> {
  if (!usesOAuth(record)) return undefined;
  try {
    const serverUrl = oauthServerUrl(resolveUrl(record));
    const state = await providers.storeFor(record).load();
    if (state?.serverUrl !== serverUrl || !state.tokens?.access_token) {
      return { oauthSignedIn: false };
    }
    const oauthAccountLabel = extractOAuthAccountLabel(state.tokens);
    return oauthAccountLabel ? { oauthSignedIn: true, oauthAccountLabel } : { oauthSignedIn: true };
  } catch {
    return { oauthSignedIn: false };
  }
}

/**
 * Extracts a safe, non-secret account or workspace display label from stored OAuth token metadata
 * or an OIDC `id_token` payload. Never returns raw tokens, JWTs, or control characters.
 */
export function extractOAuthAccountLabel(tokens: unknown): string | undefined {
  if (!isRecord(tokens)) return undefined;
  const secrets = tokenSecrets(tokens);
  const directCandidates: unknown[] = [
    tokens['workspace_name'],
    tokens['account_name'],
    tokens['email'],
    nestedString(tokens, ['owner', 'user', 'person', 'email']),
    nestedString(tokens, ['owner', 'user', 'name']),
  ];
  for (const candidate of directCandidates) {
    const clean = sanitizeLabel(candidate, secrets);
    if (clean) return clean;
  }
  const idToken = tokens['id_token'];
  if (typeof idToken !== 'string') return undefined;
  const payload = decodeJwtPayload(idToken);
  if (!payload) return undefined;
  for (const claim of JWT_LABEL_CLAIMS) {
    const clean = sanitizeLabel(payload[claim], secrets);
    if (clean) return clean;
  }
  return undefined;
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | undefined {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function tokenSecrets(tokens: Record<string, unknown>): Set<string> {
  const secrets = new Set<string>();
  for (const key of ['access_token', 'refresh_token', 'id_token']) {
    const value = tokens[key];
    if (typeof value === 'string' && value.trim()) secrets.add(value.trim());
  }
  return secrets;
}

function sanitizeLabel(value: unknown, secrets: ReadonlySet<string>): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || secrets.has(cleaned) || JWT_SHAPE.test(cleaned)) return undefined;
  return cleaned.slice(0, MAX_LABEL_LENGTH).trim() || undefined;
}

function nestedString(root: Record<string, unknown>, path: readonly string[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
