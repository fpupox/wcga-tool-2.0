const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const REQUIRE_AUTH = ['1', 'true', 'yes', 'on'].includes(String(process.env.WCGA_REQUIRE_AUTH || '').toLowerCase());
const userCache = new Map();
const CACHE_MS = 30_000;

export function authConfigured() {
  return Boolean(SUPABASE_URL && SERVICE_KEY);
}

export function authRequired() {
  return REQUIRE_AUTH;
}

async function supabaseFetch(path, token, extraHeaders = {}) {
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    headers: {
      apikey: SERVICE_KEY,
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...extraHeaders,
    },
  });
  return response;
}

/**
 * Resolve the Supabase user from an `Authorization: Bearer <access_token>` header.
 * Role comes from public.profiles.role so admins can see every workspace.
 */
export async function authenticateRequest(req) {
  if (!authConfigured()) return null;
  const header = String(req.headers.authorization || '');
  if (!/^Bearer\s+/i.test(header)) return null;
  const token = header.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  const cached = userCache.get(token);
  if (cached && cached.expiresAt > Date.now()) return cached.user;

  let user;
  try {
    const userResponse = await supabaseFetch('/auth/v1/user', token);
    if (!userResponse.ok) {
      userCache.delete(token);
      return null;
    }
    const authUser = await userResponse.json();
    if (!authUser?.id) return null;

    let role = 'user';
    let ownerName = '';
    const profileResponse = await supabaseFetch(
      `/rest/v1/profiles?id=eq.${encodeURIComponent(authUser.id)}&select=role,owner_name,email`,
      SERVICE_KEY,
    );
    if (profileResponse.ok) {
      const rows = await profileResponse.json();
      const profile = Array.isArray(rows) ? rows[0] : null;
      if (profile) {
        role = profile.role === 'admin' ? 'admin' : 'user';
        ownerName = profile.owner_name || '';
      }
    }
    user = {
      id: authUser.id,
      email: authUser.email || '',
      name: ownerName || authUser.user_metadata?.full_name || '',
      role,
    };
  } catch (error) {
    console.error('Auth verification failed:', error.message);
    return null;
  }

  if (userCache.size > 200) {
    const cutoff = Date.now();
    for (const [key, value] of userCache) {
      if (value.expiresAt <= cutoff) userCache.delete(key);
    }
    if (userCache.size > 200) userCache.clear();
  }
  userCache.set(token, { user, expiresAt: Date.now() + CACHE_MS });
  return user;
}

export function canAccessAudit(audit, user) {
  if (!audit) return true;
  if (!user) return !REQUIRE_AUTH;
  if (user.role === 'admin') return true;
  return Boolean(audit.user_id && audit.user_id === user.id);
}
