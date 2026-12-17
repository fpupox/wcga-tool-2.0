#!/usr/bin/env node
/**
 * Create or repair the WCGA admin auth user, then mark its profile as admin.
 *
 * Required environment:
 *   SUPABASE_URL (or VITE_SUPABASE_URL)
 *   SUPABASE_SERVICE_ROLE_KEY
 *   WCGA_ADMIN_EMAIL
 *   WCGA_ADMIN_PASSWORD
 */
const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const email = String(process.env.WCGA_ADMIN_EMAIL || '').trim();
const password = String(process.env.WCGA_ADMIN_PASSWORD || '');
if (!url || !serviceKey) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
if (!email || !password) throw new Error('Set WCGA_ADMIN_EMAIL and WCGA_ADMIN_PASSWORD.');

const headers = {
  apikey: serviceKey,
  authorization: `Bearer ${serviceKey}`,
  'content-type': 'application/json',
};
const userMetadata = { full_name: 'Admin' };

async function request(path, options = {}) {
  const response = await fetch(`${url}${path}`, { ...options, headers: { ...headers, ...(options.headers || {}) } });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: response.ok, status: response.status, data };
}

async function findUser() {
  for (let page = 1; page <= 20; page += 1) {
    const result = await request(`/auth/v1/admin/users?page=${page}&per_page=1000`);
    if (!result.ok) throw new Error(`Could not list auth users (${result.status}): ${JSON.stringify(result.data)}`);
    const users = result.data?.users || [];
    const match = users.find((user) => String(user.email || '').toLowerCase() === email.toLowerCase());
    if (match) return match;
    if (users.length < 1000) return null;
  }
  return null;
}

let user = await findUser();
if (!user) {
  const created = await request('/auth/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: userMetadata }),
  });
  if (!created.ok) throw new Error(`Could not create user (${created.status}): ${JSON.stringify(created.data)}`);
  user = created.data;
  console.log(`Created auth user ${email}`);
} else {
  const updated = await request(`/auth/v1/admin/users/${user.id}`, {
    method: 'PUT',
    body: JSON.stringify({ password, email_confirm: true, user_metadata: { ...(user.user_metadata || {}), ...userMetadata } }),
  });
  if (!updated.ok) throw new Error(`Could not update user (${updated.status}): ${JSON.stringify(updated.data)}`);
  console.log(`Updated existing auth user ${email}`);
}

const profile = await request('/rest/v1/profiles?on_conflict=id', {
  method: 'POST',
  headers: { prefer: 'resolution=merge-duplicates,return=representation' },
  body: JSON.stringify({ id: user.id, email, owner_name: 'Admin', role: 'admin' }),
});
if (!profile.ok) throw new Error(`Could not mark profile as admin (${profile.status}): ${JSON.stringify(profile.data)}`);
console.log(`Admin ready: ${email} (${user.id})`);
