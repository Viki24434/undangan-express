import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { HttpError, text } from './validation.js';
import { templateData, object } from './design.js';

export const ok = (data, status = 200, meta) => ({ data, status, meta });
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const now = () => new Date().toISOString();
export const parse = (value) => (value ? (JSON.parse(value) ?? {}) : {});
export const normalizeName = (value) =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
export const formatTemplate = (row) => ({
  id: row.id,
  name: row.name,
  category: row.category,
  description: row.description,
  img: row.image,
  packageId: row.package_id,
  rendererId: row.renderer_id || row.id,
  isCustom: Boolean(row.is_custom),
  createdAt: row.created_at ? row.created_at.replace(' ', 'T') + 'Z' : null,
  catalogOrder: row.catalog_order,
  presentation: row.presentation
    ? parse(row.presentation)
    : (parse(row.data).presentation ?? {}),
});

export function packageId(value) {
  if (!['silver', 'gold', 'platinum', 'exclusive'].includes(value))
    throw new HttpError(422, 'Paket template tidak valid.');
  return value;
}

export async function captureRevision(db, row, reason) {
  await db.run(
    'INSERT INTO template_revisions (template_id, revision, data, reason, created_at) VALUES (?, ?, ?, ?, ?)',
    [
      row.id,
      row.revision,
      row.data || '{}',
      reason,
      now().replace(/\.\d{3}Z$/, 'Z'),
    ],
  );
  const oldest = await db.one(
    'SELECT revision FROM template_revisions WHERE template_id=? ORDER BY revision DESC LIMIT 1 OFFSET 9',
    [row.id],
  );
  if (oldest)
    await db.run(
      'DELETE FROM template_revisions WHERE template_id=? AND revision<?',
      [row.id, oldest.revision],
    );
}

export function validateGuests(body) {
  if (!Number.isSafeInteger(body.revision) || body.revision < 0)
    throw new HttpError(422, 'Versi daftar tamu tidak valid.');
  if (!Array.isArray(body.guests) || body.guests.length > 5000)
    throw new HttpError(422, 'Daftar tamu maksimal 5.000 nama per undangan.');
  const ids = new Set();
  const names = new Set();
  return body.guests.map((value) => {
    const guest = object(value, 'Tamu');
    const id = text(guest.id, 'ID tamu', 36);
    if (!/^[a-zA-Z0-9-]{1,36}$/.test(id) || ids.has(id))
      throw new HttpError(422, 'ID tamu harus unik dan valid.');
    ids.add(id);
    const name = text(guest.name, 'Nama tamu', 80).replace(/\s+/gu, ' ');
    const key = normalizeName(name);
    if (names.has(key)) throw new HttpError(422, 'Nama tamu sudah ada.');
    names.add(key);
    const phone = text(guest.phone ?? '', 'WhatsApp tamu', 30, true);
    if (phone && !/^\+?[\d\s()-]{6,30}$/.test(phone))
      throw new HttpError(422, 'Nomor WhatsApp tamu tidak valid.');
    if (Object.hasOwn(guest, 'sent') && typeof guest.sent !== 'boolean')
      throw new HttpError(422, 'Status kirim tamu tidak valid.');
    return {
      id,
      name,
      phone,
      group: text(guest.group ?? '', 'Kelompok tamu', 60, true),
      note: text(guest.note ?? '', 'Catatan tamu', 200, true),
      sent: guest.sent ?? false,
    };
  });
}

export function templateApi(db, invitations) {
  async function template(id, sql = db, lock = false) {
    const row = await sql.one(
      'SELECT * FROM templates WHERE id=?' + (lock ? ' FOR UPDATE' : ''),
      [id],
    );
    if (!row) throw new HttpError(404, 'Template tidak ditemukan.');
    return row;
  }

  function detail(row) {
    return {
      ...record(row),
      data: parse(row.data),
      revision: Number(row.revision),
    };
  }

  function record(row) {
    const value = formatTemplate(row);
    return { ...value, palette: value.presentation.palette ?? [] };
  }

  async function guests(id) {
    const invitation = await db.one(
      'SELECT id,title,slug,status FROM invitations WHERE id=?',
      [id],
    );
    if (!invitation) throw new HttpError(404, 'Undangan tidak ditemukan.');
    const row = await db.one(
      'SELECT * FROM invitation_guest_lists WHERE invitation_id=?',
      [id],
    );
    const data = parse(row?.data);
    return {
      invitation,
      guests: Array.isArray(data) ? data : (data.guests ?? []),
      messageTemplate: data.messageTemplate ?? '',
      revision: Number(row?.revision ?? 0),
      updatedAt: row?.updated_at ?? null,
    };
  }

  return {
    async list(category) {
      const fields =
        "id,name,category,description,image,package_id,renderer_id,is_custom,created_at,catalog_order,JSON_OBJECT('background', JSON_UNQUOTE(JSON_EXTRACT(data, '$.theme.background')), 'accent', JSON_UNQUOTE(JSON_EXTRACT(data, '$.theme.accent'))) AS theme,JSON_EXTRACT(data, '$.presentation') AS presentation";
      const rows = await db.all(
        `SELECT ${fields} FROM templates ${category ? 'WHERE category=?' : ''} ORDER BY name`,
        category ? [category] : [],
      );
      return ok(
        rows.map((row) => ({ ...record(row), theme: parse(row.theme) })),
      );
    },
    async find(id) {
      return ok(detail(await template(id)));
    },
    async create(body) {
      const base = await db.one('SELECT * FROM templates WHERE id=?', [
        text(body.baseTemplateId, 'Template dasar', 80),
      ]);
      if (!base) throw new HttpError(422, 'Template dasar tidak ditemukan.');
      const original = parse(base.data);
      const changes = Object.hasOwn(body, 'data')
        ? templateData(body.data)
        : {};
      const merged = {
        ...original,
        ...changes,
        theme: { ...original.theme, ...changes.theme },
      };
      for (const key of ['groom', 'bride'])
        if (original[key]) merged[key] = { ...original[key], ...changes[key] };
      const id = 'custom-' + randomUUID();
      await db.run(
        'INSERT INTO templates (id,name,category,description,image,data,package_id,renderer_id,is_custom,created_at) VALUES (?,?,?,?,?,?,?,?,1,UTC_TIMESTAMP(6))',
        [
          id,
          text(body.name, 'Nama template', 160),
          text(body.category ?? base.category, 'Kategori', 80),
          text(body.description ?? base.description, 'Deskripsi', 1000, true),
          base.image,
          JSON.stringify(templateData(merged)),
          packageId(body.packageId ?? base.package_id),
          base.renderer_id || base.id,
        ],
      );
      return ok(detail(await template(id)), 201);
    },
    async update(id, body) {
      const hasData = Object.hasOwn(body, 'data');
      const hasPackage = Object.hasOwn(body, 'packageId');
      if (!hasData && !hasPackage)
        throw new HttpError(422, 'Tidak ada perubahan template yang dikirim.');
      const data = hasData ? templateData(body.data) : null;
      const nextPackage = hasPackage ? packageId(body.packageId) : null;
      if (hasData && !Object.hasOwn(body, 'revision'))
        throw new HttpError(
          428,
          'Muat ulang template sebelum menyimpan agar versi dapat diperiksa.',
        );
      if (
        (hasData || body.revision != null) &&
        (!Number.isInteger(body.revision) ||
          body.revision < 0 ||
          body.revision > 4294967295)
      )
        throw new HttpError(422, 'Versi template tidak valid.');
      return db.transaction(async (sql) => {
        const row = await template(id, sql, true);
        if (body.revision != null && body.revision !== row.revision)
          throw new HttpError(
            409,
            'Template sudah diubah dari tab atau komputer lain. Muat versi server atau simpan perubahan Anda sebagai template baru.',
          );
        if (data) {
          data.presentation ??= parse(row.data).presentation ?? {};
          await captureRevision(sql, row, 'save');
        }
        await sql.run(
          'UPDATE templates SET data=COALESCE(?,data),package_id=COALESCE(?,package_id),revision=revision+1 WHERE id=?',
          [data ? JSON.stringify(data) : null, nextPackage, id],
        );
        return ok(detail(await template(id, sql)));
      });
    },
    async revisions(id) {
      await template(id);
      const rows = await db.all(
        'SELECT id,revision,reason,created_at,OCTET_LENGTH(data) AS bytes FROM template_revisions WHERE template_id=? ORDER BY revision DESC LIMIT 10',
        [id],
      );
      return ok(
        rows.map((row) => ({
          id: String(row.id),
          revision: row.revision,
          reason: row.reason,
          createdAt: row.created_at,
          bytes: Number(row.bytes),
        })),
      );
    },
    async revision(id, revisionId) {
      const row = await db.one(
        'SELECT data,revision FROM template_revisions WHERE template_id=? AND id=?',
        [id, revisionId],
      );
      if (!row)
        throw new HttpError(
          404,
          'Revisi tidak ditemukan atau sudah melewati batas riwayat.',
        );
      return ok({ data: parse(row.data), revision: row.revision });
    },
    async createPreview(id) {
      await invitations.find(id);
      const token = randomBytes(32).toString('hex');
      const expires = Math.floor(Date.now() / 1000) + 7 * 86400;
      await db.run(
        'INSERT INTO invitation_previews (invitation_id,token_hash,expires_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE token_hash=VALUES(token_hash),expires_at=VALUES(expires_at)',
        [id, hash(token), expires],
      );
      return ok(
        {
          path: '/preview/' + token,
          expiresAt: new Date(expires * 1000)
            .toISOString()
            .replace('.000Z', '+00:00'),
        },
        201,
      );
    },
    async revokePreview(id) {
      await invitations.find(id);
      await db.run('DELETE FROM invitation_previews WHERE invitation_id=?', [
        id,
      ]);
      return ok({ message: 'Link preview customer dinonaktifkan.' });
    },
    async preview(token) {
      const row =
        /^[a-f0-9]{64}$/.test(token) &&
        (await db.one(
          'SELECT invitation_id FROM invitation_previews WHERE token_hash=? AND expires_at>?',
          [hash(token), Math.floor(Date.now() / 1000)],
        ));
      if (!row)
        throw new HttpError(
          404,
          'Link preview tidak tersedia atau sudah kedaluwarsa. Hubungi admin untuk link baru.',
        );
      const invitation = await invitations.find(row.invitation_id);
      return ok({
        ...invitation,
        preview: true,
        data: { ...invitation.data, wishes: [] },
      });
    },
    async guests(id) {
      return ok(await guests(id));
    },
    async updateGuests(id, body) {
      const current = await guests(id);
      const list = validateGuests(body);
      const messageTemplate = Object.hasOwn(body, 'messageTemplate')
        ? text(body.messageTemplate, 'Pesan WhatsApp', 6000)
        : current.messageTemplate;
      if (
        Object.hasOwn(body, 'messageTemplate') &&
        !messageTemplate.includes('{link_undangan}')
      )
        throw new HttpError(
          422,
          'Pesan WhatsApp harus menyertakan tag {link_undangan}.',
        );
      const updatedAt = now();
      const data = JSON.stringify({ guests: list, messageTemplate });
      const result =
        body.revision === 0
          ? await db.run(
              'INSERT IGNORE INTO invitation_guest_lists (invitation_id,data,revision,updated_at) VALUES (?,?,1,?)',
              [id, data, updatedAt],
            )
          : await db.run(
              'UPDATE invitation_guest_lists SET data=?,revision=revision+1,updated_at=? WHERE invitation_id=? AND revision=?',
              [data, updatedAt, id, body.revision],
            );
      if (!result.affectedRows)
        throw new HttpError(
          409,
          'Daftar tamu atau pesan berubah di tab lain. Cadangkan melalui ekspor Excel, lalu muat ulang sebelum menerapkan perubahan kembali.',
        );
      return ok({ revision: body.revision + 1, updatedAt, messageTemplate });
    },
  };
}
