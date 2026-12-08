import express from 'express';
import { basename } from 'node:path';
import { parseOrigins } from './cors.js';
import { HttpError } from './validation.js';
import { ok, templateApi } from './catalog.js';
import { backupsApi } from './backups.js';
import { sharingApi } from './share.js';
import { submissionsApi } from './submissions.js';
import AuthController from './controllers/AuthController.js';
import GuestPhotoController from './controllers/GuestPhotoController.js';
import InvitationController from './controllers/InvitationController.js';
import PackageController from './controllers/PackageController.js';
import RsvpController from './controllers/RsvpController.js';
import SocialLinksController from './controllers/SocialLinksController.js';
import UploadController from './controllers/UploadController.js';
import WishController from './controllers/WishController.js';
import AdminModel from './models/AdminModel.js';
import GuestPhotoModel from './models/GuestPhotoModel.js';
import InvitationModel from './models/InvitationModel.js';
import PackageModel from './models/PackageModel.js';
import RsvpModel from './models/RsvpModel.js';
import SocialLinksModel from './models/SocialLinksModel.js';
import TemplateModel from './models/TemplateModel.js';
import WishModel from './models/WishModel.js';

function send(res, result) {
  if (result.cookie) res.set('Set-Cookie', result.cookie);
  if (result.binary) {
    res.set('Content-Type', result.mime);
    res.set(
      'Cache-Control',
      result.private || result.download
        ? 'private, no-store'
        : 'public, max-age=31536000, immutable',
    );
    if (result.download) res.attachment(basename(result.download));
    return res.status(result.status).send(result.binary);
  }
  return res
    .status(result.status)
    .json({
      success: true,
      data: result.data,
      ...(result.meta && { meta: result.meta }),
    });
}

function limitRequests(max) {
  const hits = new Map();
  let clearAt = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= clearAt) {
      for (const [ip, entry] of hits) if (entry.expires <= now) hits.delete(ip);
      clearAt = now + 10000;
    }
    const ip = req.ip;
    let entry = hits.get(ip);
    if (!entry || entry.expires <= now) {
      if (!entry && hits.size >= 10000)
        throw new HttpError(429, 'Server sedang sibuk. Coba lagi sebentar.');
      entry = { count: 0, expires: now + 60000 };
      hits.set(ip, entry);
    }
    if (++entry.count > max)
      throw new HttpError(
        429,
        'Terlalu banyak kiriman. Coba lagi dalam satu menit.',
      );
    next();
  };
}

function json(limit = 32768) {
  return [
    (req, res, next) => {
      if (
        req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !==
        'application/json'
      )
        throw new HttpError(415, 'Gunakan Content-Type application/json.');
      next();
    },
    express.json({ limit, inflate: false }),
    (req, res, next) => {
      if (
        req.headers['content-length'] === '0' ||
        req.body === undefined ||
        Array.isArray(req.body)
      )
        throw new HttpError(400, 'Body harus berupa objek JSON yang valid.');
      next();
    },
  ];
}

export function createApp(db, config) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  const api = express.Router({ caseSensitive: true });
  const admin = express.Router({ caseSensitive: true });
  const origins = new Set(parseOrigins(config.origins));
  const auth = new AuthController(new AdminModel(db), config);
  const photos = new GuestPhotoController(
    new GuestPhotoModel(db),
    config.photos,
  );
  const invitations = new InvitationController(
    new InvitationModel(db),
    new TemplateModel(db),
    photos,
  );
  const packages = new PackageController(new PackageModel(db));
  const social = new SocialLinksController(new SocialLinksModel(db));
  const wishes = new WishController(new WishModel(db));
  const rsvps = new RsvpController(new RsvpModel(db));
  const uploads = new UploadController(config.media);
  const templates = templateApi(db, invitations);
  const sharing = sharingApi(db, config);
  const backups = backupsApi(db, config.media);
  const submissions = submissionsApi(db, config);
  const publicLimit = limitRequests(20);
  const submissionLimit = limitRequests(5);
  const imageLimit = limitRequests(120);
  const raw = express.raw({ type: () => true, limit: 5242880, inflate: false });

  function endpoint(router, method, path, handler, ...middleware) {
    router[method](path, ...middleware, async (req, res) => {
      const params = new URL(req.originalUrl, 'http://localhost').searchParams;
      const result = await handler(req, req.params, req.body, params);
      send(res, result);
    });
  }

  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store').vary('Origin');
    const origin = req.headers.origin;
    if (origin && !origins.has(origin))
      throw new HttpError(
        403,
        'Origin tidak diizinkan. Periksa CORS_ORIGINS pada konfigurasi backend.',
      );
    if (origin)
      res
        .set('Access-Control-Allow-Origin', origin)
        .set('Access-Control-Allow-Credentials', 'true');
    if (req.method === 'OPTIONS')
      return res
        .set(
          'Access-Control-Allow-Methods',
          'GET, POST, PATCH, DELETE, OPTIONS',
        )
        .set(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-CSRF-Token',
        )
        .status(204)
        .end();
    for (const key of Object.keys(req.query)) {
      if (typeof req.query[key] !== 'string')
        throw new HttpError(422, 'Parameter URL harus berupa teks.');
    }
    next();
  });

  endpoint(api, 'get', '/health', async () => {
    await db.one('SELECT 1');
    return ok({ status: 'ok' });
  });
  endpoint(api, 'get', '/auth/session', (req) => auth.info(req));
  endpoint(
    api,
    'post',
    '/auth/setup',
    (req, _, body) => {
      if (!origins.has(req.headers.origin))
        throw new HttpError(403, 'Origin tidak diizinkan.');
      return auth.setup(req, body);
    },
    publicLimit,
    ...json(),
  );
  endpoint(
    api,
    'post',
    '/auth/login',
    (req, _, body) => auth.login(req, body),
    publicLimit,
    ...json(),
  );
  endpoint(api, 'post', '/auth/logout', (req) => auth.logout(req));
  endpoint(api, 'get', '/packages', () => packages.list());
  endpoint(api, 'get', '/social-links', () => social.get());
  endpoint(api, 'get', '/templates', (_req, _path, _body, query) =>
    templates.list(query.get('category')),
  );
  endpoint(api, 'get', '/templates/:id', (_req, { id }) => templates.find(id));
  endpoint(api, 'get', '/media/:filename', (_req, { filename }) =>
    uploads.image(filename),
  );
  endpoint(api, 'get', '/previews/:token', (_req, { token }) =>
    templates.preview(token),
  );
  endpoint(api, 'get', '/share-meta/:slug', (_req, { slug }) =>
    sharing.metadata(slug),
  );
  endpoint(
    api,
    'get',
    '/share-images/:slug/:version',
    (_req, { slug, version }) => sharing.image(slug, version),
  );
  endpoint(api, 'get', '/invitations/:slug', async (_req, { slug }) =>
    ok(await invitations.published(slug)),
  );
  endpoint(
    api,
    'get',
    '/invitations/:slug/wishes',
    async (_req, { slug }, _body, query) =>
      wishes.list((await invitations.published(slug)).id, query),
  );
  endpoint(
    api,
    'post',
    '/invitations/:slug/wishes',
    async (_req, { slug }, body) =>
      wishes.create((await invitations.published(slug)).id, body),
    publicLimit,
    ...json(),
  );
  endpoint(
    api,
    'post',
    '/invitations/:slug/rsvps',
    async (_req, { slug }, body) =>
      rsvps.create((await invitations.published(slug)).id, body),
    publicLimit,
    ...json(),
  );
  endpoint(
    api,
    'post',
    '/invitations/:slug/photos',
    async (req, { slug }, _body, query) =>
      photos.create(req, await invitations.published(slug), query.get('to')),
    publicLimit,
    raw,
  );

  endpoint(
    api,
    'post',
    '/customer-submissions',
    (_req, _path, body) => submissions.create(body),
    submissionLimit,
    ...json(4194304),
  );
  endpoint(api, 'get', '/customer-submissions/:id', (req, { id }) =>
    submissions.status(req, id),
  );
  endpoint(
    api,
    'post',
    '/customer-submissions/:id/images/:hash',
    (req, { id, hash }) => submissions.image(req, id, hash),
    imageLimit,
    raw,
  );
  endpoint(api, 'post', '/customer-submissions/:id/complete', (req, { id }) =>
    submissions.complete(req, id),
  );

  admin.use(async (req, res, next) => {
    await auth.authorize(req);
    next();
  });
  endpoint(
    admin,
    'patch',
    '/packages/:id',
    (_req, { id }, body) => packages.updatePrice(id, body),
    ...json(),
  );
  endpoint(
    admin,
    'patch',
    '/social-links',
    (_req, _path, body) => social.update(body),
    ...json(),
  );
  endpoint(
    admin,
    'post',
    '/templates',
    (_req, _path, body) => templates.create(body),
    ...json(524288),
  );
  endpoint(
    admin,
    'patch',
    '/templates/:id',
    (_req, { id }, body) => templates.update(id, body),
    ...json(524288),
  );
  endpoint(admin, 'get', '/templates/:id/revisions', (_req, { id }) =>
    templates.revisions(id),
  );
  endpoint(
    admin,
    'get',
    '/templates/:id/revisions/:revisionId',
    (_req, { id, revisionId }) => templates.revision(id, revisionId),
  );
  endpoint(
    admin,
    'post',
    '/template-backups/export',
    (_req, _path, body) => backups.export(body),
    ...json(),
  );
  endpoint(
    admin,
    'post',
    '/template-backups/inspect',
    (_req, _path, body) => backups.inspect(body),
    ...json(20971520),
  );
  endpoint(
    admin,
    'post',
    '/template-backups/restore',
    (_req, _path, body) => backups.restore(body),
    ...json(20971520),
  );
  endpoint(
    admin,
    'post',
    '/template-backups/images/:hash',
    (req, { hash }) => backups.image(req, hash),
    raw,
  );
  endpoint(
    admin,
    'post',
    '/uploads',
    (req) => uploads.create(req),
    publicLimit,
    raw,
  );
  endpoint(admin, 'get', '/invitations', (_req, _path, _body, query) =>
    invitations.list(query),
  );
  endpoint(
    admin,
    'post',
    '/invitations',
    (_req, _path, body) => invitations.create(body),
    ...json(1048576),
  );
  endpoint(admin, 'get', '/invitations/:id', async (_req, { id }) =>
    ok(await invitations.find(id)),
  );
  endpoint(
    admin,
    'patch',
    '/invitations/:id',
    (_req, { id }, body) => invitations.update(id, body),
    ...json(1048576),
  );
  endpoint(admin, 'delete', '/invitations/:id', (_req, { id }) =>
    invitations.remove(id),
  );
  endpoint(admin, 'get', '/invitations/:id/share-meta', (_req, { id }) =>
    sharing.metadata(id, true),
  );
  endpoint(admin, 'post', '/invitations/:id/customer-preview', (_req, { id }) =>
    templates.createPreview(id),
  );
  endpoint(
    admin,
    'delete',
    '/invitations/:id/customer-preview',
    (_req, { id }) => templates.revokePreview(id),
  );
  endpoint(admin, 'get', '/invitations/:id/guest-list', (_req, { id }) =>
    templates.guests(id),
  );
  endpoint(
    admin,
    'patch',
    '/invitations/:id/guest-list',
    (_req, { id }, body) => templates.updateGuests(id, body),
    ...json(2097152),
  );
  endpoint(
    admin,
    'get',
    '/invitations/:id/wishes',
    async (_req, { id }, _body, query) =>
      wishes.list((await invitations.find(id)).id, query),
  );
  endpoint(
    admin,
    'get',
    '/invitations/:id/rsvps',
    async (_req, { id }, _body, query) =>
      rsvps.list((await invitations.find(id)).id, query),
  );
  endpoint(
    admin,
    'get',
    '/invitations/:id/photos',
    async (_req, { id }, _body, query) =>
      photos.list((await invitations.find(id)).id, query),
  );
  endpoint(
    admin,
    'get',
    '/invitations/:id/photos/:photoId',
    async (_req, { id, photoId }) =>
      photos.download((await invitations.find(id)).id, photoId),
  );
  endpoint(admin, 'delete', '/wishes/:id', (_req, { id }) => wishes.remove(id));
  endpoint(admin, 'get', '/submissions', (_req, _path, _body, query) =>
    submissions.list(query),
  );
  endpoint(admin, 'get', '/submissions/:id', (_req, { id }) =>
    submissions.detail(id),
  );
  endpoint(
    admin,
    'get',
    '/submissions/:id/images/:hash',
    (_req, { id, hash }) => submissions.download(id, hash),
  );
  endpoint(
    admin,
    'post',
    '/submissions/:id/accept',
    (_req, { id }, body) => submissions.accept(id, body),
    ...json(),
  );
  endpoint(
    admin,
    'post',
    '/submissions/:id/reject',
    (_req, { id }, body) => submissions.reject(id, body),
    ...json(),
  );
  endpoint(admin, 'delete', '/submissions/:id', (_req, { id }) =>
    submissions.remove(id),
  );
  api.use('/admin', admin);
  api.use(() => {
    throw new HttpError(404, 'Endpoint tidak ditemukan.');
  });
  app.use('/api', api);

  app.use(() => {
    throw new HttpError(404, 'Endpoint tidak ditemukan.');
  });
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    let status = 500;
    let message = 'Terjadi kesalahan pada server.';
    if (error instanceof HttpError) ({ status, message } = error);
    else if (error.code === 'ER_DUP_ENTRY')
      [status, message] = [409, 'Data unik sudah digunakan.'];
    else if (error.type === 'entity.too.large')
      [status, message] = [413, 'Ukuran kiriman melebihi batas.'];
    else if (error.type === 'entity.parse.failed')
      [status, message] = [400, 'Body harus berupa objek JSON yang valid.'];
    else if (error.type === 'encoding.unsupported')
      [status, message] = [415, 'Encoding kiriman tidak didukung.'];
    else if (error instanceof URIError)
      [status, message] = [400, 'URL tidak valid.'];
    if (status === 500) console.error(error);
    if (status === 429) res.set('Retry-After', '60');
    res.status(status).json({ success: false, message });
  });
  return app;
}
