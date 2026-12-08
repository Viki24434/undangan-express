import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const env = process.env;
const production = env.NODE_ENV === 'production';
const data = resolve(env.DATA_PATH || `${root}/data`);

export const config = {
  production,
  initializeDatabase: env.INITIALIZE_DB === 'true',
  trustProxy: env.TRUST_PROXY === 'true',
  port: Number(env.PORT || 3001),
  database: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || (production ? undefined : 'root'),
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || (production ? undefined : 'undangan_db'),
  },
  publicSiteUrl:
    env.PUBLIC_SITE_URL || (production ? '' : 'http://localhost:3001'),
  publicApiUrl: env.PUBLIC_API_URL,
  origins: [
    env.PUBLIC_SITE_URL || (production ? '' : 'http://localhost:3001'),
    ...(env.CORS_ORIGINS || '').split(','),
  ]
    .map((value) => value?.trim())
    .filter(Boolean),
  secureCookie: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : production,
  cookiePath: env.COOKIE_PATH || '/',
  adminToken: env.ADMIN_TOKEN,
  allowAdminSetup: !production || env.ALLOW_ADMIN_SETUP === 'true',
  media: resolve(env.MEDIA_PATH || `${data}/uploads`),
  photos: resolve(env.GUEST_PHOTOS_PATH || `${data}/guest-photos`),
  submissions: resolve(env.SUBMISSIONS_PATH || `${data}/customer-submissions`),
};
