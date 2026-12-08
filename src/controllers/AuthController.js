import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { HttpError, text } from '../validation.js';

const derive = promisify(scrypt);
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const publicUser = (row) => ({ name: row.name, email: row.email });

export default class AuthController {
  constructor(
    model,
    {
      secureCookie = false,
      cookiePath = '/',
      allowAdminSetup = false,
      adminToken,
    } = {},
  ) {
    this.model = model;
    this.secureCookie = secureCookie;
    this.cookiePath = cookiePath;
    this.allowAdminSetup = allowAdminSetup;
    this.adminToken = adminToken;
  }
  cookie(token, maxAge = 28800) {
    const flags = `HttpOnly; SameSite=Lax${this.secureCookie ? '; Secure' : ''}`;
    const value = `inviteku_session=${token}; Path=${this.cookiePath}; ${flags}; Max-Age=${maxAge}`;
    return this.cookiePath === '/api'
      ? value
      : [`inviteku_session=; Path=/api; ${flags}; Max-Age=0`, value];
  }
  token(req) {
    return (
      (req.headers.cookie || '')
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('inviteku_session='))
        ?.slice('inviteku_session='.length) || ''
    );
  }
  async session(req) {
    const token = this.token(req);
    return /^[a-f0-9]{64}$/.test(token)
      ? this.model.session(hashToken(token))
      : null;
  }
  async authorize(req) {
    if (req.headers.authorization) {
      const token = req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : '';
      if (
        !this.adminToken ||
        this.adminToken.length < 32 ||
        this.adminToken.startsWith('replace-with-') ||
        !timingSafeEqual(
          Buffer.from(hashToken(token)),
          Buffer.from(hashToken(this.adminToken)),
        )
      ) {
        throw new HttpError(401, 'Token admin tidak valid.');
      }
      return;
    }
    const session = await this.session(req);
    if (!session) throw new HttpError(401, 'Silakan masuk ke dashboard admin.');
    if (!['GET', 'HEAD'].includes(req.method)) {
      const supplied = req.headers['x-csrf-token'] || '';
      if (
        typeof supplied !== 'string' ||
        !/^[a-f0-9]{64}$/.test(supplied) ||
        supplied.length !== session.csrf_token.length ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(session.csrf_token))
      )
        throw new HttpError(
          403,
          'Session keamanan tidak valid. Muat ulang halaman.',
        );
    }
    return session;
  }
  async info(req) {
    const session = await this.session(req);
    return {
      status: 200,
      data: {
        user: session ? publicUser(session) : null,
        csrfToken: session?.csrf_token || null,
        setupRequired: !(await this.model.find()),
      },
    };
  }
  async establish(req, admin) {
    await this.model.cleanup();
    const old = this.token(req);
    if (old) await this.model.removeSession(hashToken(old));
    const token = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(32).toString('hex');
    await this.model.createSession(
      hashToken(token),
      csrfToken,
      Date.now() + 28800000,
    );
    return {
      status: 200,
      cookie: this.cookie(token),
      data: { user: publicUser(admin), csrfToken },
    };
  }
  credentials(body) {
    const email = text(body.email, 'email', 160).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new HttpError(422, 'Alamat email tidak valid.');
    if (
      typeof body.password !== 'string' ||
      [...body.password].length < 12 ||
      [...body.password].length > 128 ||
      body.password.includes('\0')
    )
      throw new HttpError(422, 'Password harus 12–128 karakter.');
    return { email, password: body.password };
  }
  async setup(req, body) {
    if (await this.model.find())
      throw new HttpError(409, 'Admin sudah tersedia. Silakan login.');
    if (!this.allowAdminSetup)
      throw new HttpError(403, 'Setup admin belum diaktifkan.');
    const name = text(body.name, 'name', 80);
    const { email, password } = this.credentials(body);
    await this.model.create(
      name,
      email,
      await bcrypt.hash(hashToken(password), 12),
    );
    return this.establish(req, { name, email });
  }
  async login(req, body) {
    const { email, password } = this.credentials(body);
    const admin = await this.model.find();
    const stored = admin?.password_hash;
    const legacy = /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(stored ?? '');
    let valid;
    if (legacy && email === admin.email) {
      const [salt, expected] = stored.split(':');
      valid = timingSafeEqual(
        await derive(password, salt, 64),
        Buffer.from(expected, 'hex'),
      );
    } else {
      const bcryptHash =
        !legacy &&
        /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(stored ?? '') &&
        email === admin.email
          ? stored
          : '$2y$12$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2uheWG/igi.';
      valid =
        (await bcrypt.compare(hashToken(password), bcryptHash)) &&
        bcryptHash === stored;
    }
    if (!admin || email !== admin.email || !valid)
      throw new HttpError(401, 'Email atau password tidak sesuai.');
    if (legacy || bcrypt.getRounds(stored) !== 12)
      await this.model.updatePassword(
        await bcrypt.hash(hashToken(password), 12),
        stored,
      );
    return this.establish(req, admin);
  }
  async logout(req) {
    await this.authorize(req);
    await this.model.removeSession(hashToken(this.token(req)));
    return {
      status: 200,
      cookie: this.cookie('', 0),
      data: { message: 'Berhasil keluar.' },
    };
  }
}
