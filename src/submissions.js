import { randomUUID, timingSafeEqual } from 'node:crypto';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { mapStrings, safeImage, saveImage } from './backups.js';
import { hash, now, ok, parse, validateGuests } from './catalog.js';
import { object, validateDesignFields } from './design.js';
import { imageFormats, readImage } from './imageUpload.js';
import InvitationModel from './models/InvitationModel.js';
import { HttpError, invitationInput, pagination, text } from './validation.js';

const idPattern = /^[a-f0-9-]{36}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const reference = 'customer-image:';
const day = 86400000;
const receipt = (row) => ({
  id: row.id,
  reference: row.id.toUpperCase(),
  status: row.status,
  createdAt: row.created_at,
});
const equals = (left, right) =>
  left.length === right.length &&
  timingSafeEqual(Buffer.from(left), Buffer.from(right));

function validateForm(form, data, slug) {
  const input = invitationInput({ ...form, data, slug, status: 'draft' });
  input.data = validateDesignFields(input.data);
  return input;
}

function payload(body) {
  const { id, token } = body;
  if (
    typeof id !== 'string' ||
    !idPattern.test(id) ||
    typeof token !== 'string' ||
    !hashPattern.test(token)
  )
    throw new HttpError(422, 'Identitas kiriman tidak valid.');
  const source = object(body.contact, 'Kontak pengirim');
  const contact = {
    name: text(source.name, 'Nama pengirim', 80),
    phone: text(source.phone, 'WhatsApp pengirim', 30),
    note: text(source.note ?? '', 'Catatan untuk admin', 1000, true),
  };
  if (
    !/^\+?[\d\s()-]{8,30}$/.test(contact.phone) ||
    !/^\d{8,15}$/.test(contact.phone.replace(/\D/g, ''))
  )
    throw new HttpError(422, 'Nomor WhatsApp pengirim tidak valid.');
  if (!Array.isArray(body.assets) || body.assets.length > 80)
    throw new HttpError(422, 'Maksimal 80 gambar per kiriman.');
  const hashes = new Set();
  let sizeTotal = 0;
  const assets = body.assets.map((value) => {
    const { hash: sha, size, mime } = object(value, 'Gambar kiriman');
    if (
      typeof sha !== 'string' ||
      !hashPattern.test(sha) ||
      hashes.has(sha) ||
      typeof mime !== 'string' ||
      !Object.hasOwn(imageFormats, mime) ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > 5242880
    )
      throw new HttpError(422, 'Daftar gambar tidak valid.');
    hashes.add(sha);
    sizeTotal += size;
    return { hash: sha, size, mime };
  });
  if (sizeTotal > 41943040)
    throw new HttpError(422, 'Total gambar maksimal 40 MB.');
  const form = object(body.form, 'Form undangan');
  const used = new Set();
  let nodes = 0;
  const inputData = mapStrings(
    object(form.data, 'Isi undangan'),
    (value) => {
      if (++nodes > 15000 || [...value].length > 10000)
        throw new HttpError(422, 'Isi undangan terlalu besar.');
      if (/^(data|blob|javascript|vbscript):/i.test(value))
        throw new HttpError(
          422,
          'Gambar lokal harus dikirim melalui unggahan gambar.',
        );
      if (value.startsWith(reference)) {
        const sha = value.slice(reference.length);
        if (!hashes.has(sha))
          throw new HttpError(422, 'Referensi gambar tidak valid.');
        used.add(sha);
      }
      return value;
    },
    45,
  );
  if (used.size !== hashes.size)
    throw new HttpError(422, 'Ada gambar yang tidak digunakan dalam undangan.');
  const { templateId, title, eventDate } = validateForm(
    form,
    mapStrings(inputData, (value) =>
      value.startsWith(reference)
        ? 'https://submission.invalid/' + value.slice(reference.length) + '.jpg'
        : value,
    ),
    'customer-submission',
  );
  const guestInput = object(body.guestList, 'Daftar tamu');
  const messageTemplate = text(
    guestInput.messageTemplate,
    'Pesan WhatsApp',
    6000,
  );
  if (!messageTemplate.includes('{link_undangan}'))
    throw new HttpError(
      422,
      'Pesan WhatsApp harus menyertakan tag {link_undangan}.',
    );
  const guestList = {
    guests: validateGuests({ guests: guestInput.guests, revision: 0 }),
    messageTemplate,
    invitationUrl: text(
      guestInput.invitationUrl ?? '',
      'Link referensi customer',
      2000,
      true,
    ),
  };
  if (Buffer.byteLength(JSON.stringify(guestList)) > 2097152)
    throw new HttpError(413, 'Daftar tamu maksimal 2 MB.');
  return {
    id,
    token,
    data: {
      contact,
      form: { templateId, title, eventDate, data: inputData },
      guestList,
      assets,
    },
  };
}

export function submissionsApi(db, config) {
  async function find(id, sql = db, lock = false) {
    const row =
      idPattern.test(id) &&
      (await sql.one(
        'SELECT * FROM customer_submissions WHERE id=?' +
          (lock ? ' FOR UPDATE' : ''),
        [id],
      ));
    if (!row) throw new HttpError(404, 'Kiriman tidak ditemukan.');
    return row;
  }
  const locked = (id, callback) =>
    db.transaction(async (sql) => callback(await find(id, sql, true), sql));

  function authorize(row, req) {
    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ')
      ? authorization.slice(7)
      : '';
    if (!hashPattern.test(token) || !equals(row.token_hash, hash(token)))
      throw new HttpError(403, 'Token kiriman tidak valid.');
    if (
      row.status === 'uploading' &&
      Date.now() - Date.parse(row.created_at) > day
    )
      throw new HttpError(
        410,
        'Sesi pengiriman kedaluwarsa. Silakan kirim kembali.',
      );
  }

  function file(id, asset) {
    if (
      !idPattern.test(id) ||
      !hashPattern.test(asset.hash) ||
      !Object.hasOwn(imageFormats, asset.mime)
    )
      throw new HttpError(404, 'Gambar tidak terdaftar.');
    return join(
      config.submissions,
      id,
      `${asset.hash}.${imageFormats[asset.mime]}`,
    );
  }
  function findAsset(row, sha) {
    const asset = parse(row.data).assets.find((item) => item.hash === sha);
    if (!asset) throw new HttpError(404, 'Gambar tidak terdaftar.');
    return asset;
  }
  async function cleanup(id) {
    if (idPattern.test(id))
      await rm(join(config.submissions, id), { recursive: true, force: true });
  }
  async function checkedImage(id, asset, message) {
    const content = await safeImage(file(id, asset));
    if (
      !content ||
      content.length !== asset.size ||
      hash(content) !== asset.hash
    )
      throw new HttpError(422, message);
    return content;
  }

  return {
    async create(body) {
      const { id, token, data } = payload(body);
      if (
        !(await db.one('SELECT id FROM templates WHERE id=?', [
          data.form.templateId,
        ]))
      )
        throw new HttpError(422, 'Template tidak tersedia.');
      const cutoff = new Date(Date.now() - day).toISOString();
      const expired = await db.all(
        "SELECT id FROM customer_submissions WHERE status='uploading' AND created_at<? ORDER BY (id=?) DESC LIMIT 20",
        [cutoff, id],
      );
      for (const expiredRow of expired) {
        await db.transaction(async (sql) => {
          const result = await sql.run(
            "DELETE FROM customer_submissions WHERE id=? AND status='uploading' AND created_at<?",
            [expiredRow.id, cutoff],
          );
          if (result.affectedRows) await cleanup(expiredRow.id);
        });
      }
      const json = JSON.stringify(data);
      const payloadHash = hash(json);
      const tokenHash = hash(token);
      const timestamp = now();
      await db.run(
        "INSERT IGNORE INTO customer_submissions (id,token_hash,payload_hash,data,status,created_at,updated_at) VALUES (?,?,?,?,'uploading',?,?)",
        [id, tokenHash, payloadHash, json, timestamp, timestamp],
      );
      const row = await find(id);
      if (
        !equals(row.token_hash, tokenHash) ||
        (!equals(row.payload_hash, payloadHash) &&
          JSON.stringify(parse(row.data)) !== json)
      )
        throw new HttpError(
          409,
          'Identitas kiriman sudah digunakan untuk data berbeda.',
        );
      return ok(receipt(row), 201);
    },
    async status(req, id) {
      const row = await find(id);
      authorize(row, req);
      const uploaded = [];
      if (row.status === 'uploading') {
        for (const asset of parse(row.data).assets) {
          const content = await safeImage(file(id, asset));
          if (content?.length === asset.size) uploaded.push(asset.hash);
        }
      }
      return ok({ ...receipt(row), uploaded });
    },
    async image(req, id, sha) {
      const row = await find(id);
      authorize(row, req);
      if (row.status !== 'uploading')
        throw new HttpError(409, 'Kiriman sudah selesai diproses.');
      const asset = findAsset(row, sha);
      const { buffer, mime } = await readImage(req);
      if (
        mime !== asset.mime ||
        buffer.length !== asset.size ||
        hash(buffer) !== sha
      )
        throw new HttpError(422, 'Isi gambar tidak sesuai dengan kiriman.');
      await locked(id, async (current) => {
        authorize(current, req);
        if (current.status !== 'uploading')
          throw new HttpError(409, 'Kiriman sudah selesai diproses.');
        findAsset(current, sha);
        await saveImage(file(id, asset), buffer);
      });
      return ok({ hash: sha });
    },
    async complete(req, id) {
      return locked(id, async (row, sql) => {
        authorize(row, req);
        if (row.status === 'uploading') {
          for (const asset of parse(row.data).assets)
            await checkedImage(
              id,
              asset,
              'Masih ada gambar yang belum terkirim. Coba kirim kembali.',
            );
          await sql.run(
            "UPDATE customer_submissions SET status='pending',updated_at=? WHERE id=?",
            [now(), id],
          );
          row.status = 'pending';
        }
        return ok(receipt(row));
      });
    },
    async list(params) {
      const { limit, offset } = pagination(params);
      const status = params.get('status') || '';
      if (status && !['pending', 'accepted', 'rejected'].includes(status))
        throw new HttpError(422, 'Filter status tidak valid.');
      const condition = status ? 'status=?' : "status<>'uploading'";
      const values = status ? [status] : [];
      const rows = await db.all(
        `SELECT id,status,invitation_id,review_note,created_at,updated_at,
        JSON_UNQUOTE(JSON_EXTRACT(data,'$.contact.name')) AS customer_name,
        JSON_UNQUOTE(JSON_EXTRACT(data,'$.form.title')) AS title,
        JSON_UNQUOTE(JSON_EXTRACT(data,'$.form.templateId')) AS template_id,
        JSON_LENGTH(JSON_EXTRACT(data,'$.guestList.guests')) AS guest_count
        FROM customer_submissions WHERE ${condition} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
        [...values, limit, offset],
      );
      const { total } = await db.one(
        `SELECT COUNT(*) AS total FROM customer_submissions WHERE ${condition}`,
        values,
      );
      return ok(rows, 200, { total: Number(total), limit, offset });
    },
    async detail(id) {
      const row = await find(id);
      const data = parse(row.data);
      const template = await db.one('SELECT * FROM templates WHERE id=?', [
        data.form.templateId,
      ]);
      data.form.data.presentation ??=
        parse(template?.data).presentation ?? null;
      data.form.rendererId = template?.renderer_id || data.form.templateId;
      return ok({
        ...receipt(row),
        ...data,
        templateName: template?.name ?? data.form.templateId,
        invitationId: row.invitation_id,
        reviewNote: row.review_note,
      });
    },
    async download(id, sha) {
      const asset = findAsset(await find(id), sha);
      const binary = await safeImage(file(id, asset));
      if (!binary) throw new HttpError(404, 'Gambar tidak ditemukan.');
      return { status: 200, binary, mime: asset.mime, private: true };
    },
    async accept(id, body) {
      const copied = [];
      let result;
      try {
        result = await locked(id, async (row, sql) => {
          if (row.status === 'accepted') {
            if (!row.invitation_id)
              throw new HttpError(409, 'Draft dari kiriman ini sudah dihapus.');
            return ok({ invitationId: row.invitation_id });
          }
          if (row.status !== 'pending')
            throw new HttpError(
              409,
              'Kiriman ini tidak sedang menunggu tinjauan.',
            );
          const data = parse(row.data);
          const invitation = new InvitationModel(sql);
          const slug = text(body.slug, 'slug', 80);
          if (await invitation.findSlug(slug))
            throw new HttpError(
              409,
              'Tautan undangan sudah digunakan. Pilih tautan lain.',
            );
          const template = await sql.one(
            'SELECT data FROM templates WHERE id=?',
            [data.form.templateId],
          );
          if (!template) throw new HttpError(422, 'Template tidak tersedia.');
          const urls = new Map();
          await mkdir(config.media, { recursive: true });
          for (const asset of data.assets) {
            await checkedImage(id, asset, 'Gambar kiriman belum lengkap.');
            const filename = randomUUID() + '.' + imageFormats[asset.mime];
            const target = join(config.media, filename);
            copied.push(target);
            await copyFile(file(id, asset), target);
            urls.set(reference + asset.hash, '/api/media/' + filename);
          }
          data.form.data = mapStrings(
            data.form.data,
            (value) => urls.get(value) ?? value,
          );
          const input = validateForm(data.form, data.form.data, slug);
          const defaults = parse(template.data);
          input.data.theme ??= defaults.theme ?? {};
          input.data.presentation ??= defaults.presentation;
          input.data.design ??= defaults.design ?? {
            version: 1,
            sections: {},
            native: {},
          };
          const invitationId = randomUUID();
          const stamp = now();
          await invitation.create(invitationId, input, stamp);
          await sql.run(
            'INSERT INTO invitation_guest_lists (invitation_id,data,revision,updated_at) VALUES (?,?,1,?)',
            [
              invitationId,
              JSON.stringify({
                guests: data.guestList.guests,
                messageTemplate: data.guestList.messageTemplate,
              }),
              stamp,
            ],
          );
          await sql.run(
            "UPDATE customer_submissions SET status='accepted',invitation_id=?,data=?,updated_at=? WHERE id=?",
            [invitationId, JSON.stringify(data), stamp, id],
          );
          return ok({ invitationId });
        });
      } catch (error) {
        await Promise.allSettled(
          copied.map((path) => rm(path, { force: true })),
        );
        throw error;
      }
      await cleanup(id).catch(console.error);
      return result;
    },
    async reject(id, body) {
      const note = text(body.note ?? '', 'Catatan admin', 1000, true);
      return locked(id, async (row, sql) => {
        if (!['pending', 'rejected'].includes(row.status))
          throw new HttpError(409, 'Status kiriman tidak dapat diubah.');
        await sql.run(
          "UPDATE customer_submissions SET status='rejected',review_note=?,updated_at=? WHERE id=?",
          [note, now(), id],
        );
        return ok({ status: 'rejected' });
      });
    },
    async remove(id) {
      await locked(id, (_, sql) =>
        sql.run('DELETE FROM customer_submissions WHERE id=?', [id]),
      );
      await cleanup(id);
      return ok({
        message: 'Kiriman dihapus. Undangan yang telah dibuat tetap tersimpan.',
      });
    },
  };
}
