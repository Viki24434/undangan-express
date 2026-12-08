import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  captureRevision,
  formatTemplate,
  hash,
  ok,
  packageId,
  parse,
} from './catalog.js';
import { object, templateData } from './design.js';
import { readImage } from './imageUpload.js';
import { HttpError, text } from './validation.js';

const format = 'undangan-theme-backup';
const mediaPattern = /^\/api\/media\/([a-f0-9-]{36}\.(?:png|jpg|webp))$/;
const imageLimit = 5 * 1024 * 1024;

function templateId(value) {
  if (
    typeof value !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)
  )
    throw new HttpError(422, 'ID template pada cadangan tidak valid.');
  return value;
}

export function mapStrings(value, visit, depth = 0) {
  if (depth > 60) throw new HttpError(422, 'Struktur data terlalu dalam.');
  if (typeof value === 'string') return visit(value);
  if (Array.isArray(value))
    return value.map((item) => mapStrings(item, visit, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (['__proto__', 'prototype', 'constructor'].includes(key))
        throw new HttpError(422, 'Nama field tidak valid.');
      return [key, mapStrings(child, visit, depth + 1)];
    }),
  );
}

function references(templates) {
  const sources = new Set();
  mapStrings(templates, (value) => {
    if (mediaPattern.test(value)) sources.add(value);
    return value;
  });
  return sources;
}

function readManifest(input) {
  object(input, 'Cadangan tema');
  if (input.format !== format || input.version !== 1)
    throw new HttpError(422, 'Format atau versi cadangan tema tidak didukung.');
  if (
    !Array.isArray(input.templates) ||
    input.templates.length < 1 ||
    input.templates.length > 500
  )
    throw new HttpError(422, 'Cadangan harus berisi 1–500 template.');
  const ids = new Set();
  const templates = input.templates.map((template) => {
    object(template, 'Template cadangan');
    const id = templateId(template.id);
    if (ids.has(id))
      throw new HttpError(
        422,
        'ID template dalam cadangan tidak boleh berulang.',
      );
    ids.add(id);
    const data = templateData(template.data);
    if (!data.presentation)
      throw new HttpError(
        422,
        'Cadangan tidak memiliki konfigurasi tampilan template.',
      );
    if (typeof template.isCustom !== 'boolean')
      throw new HttpError(
        422,
        'Status template custom pada cadangan tidak valid.',
      );
    const img = text(template.img ?? '', 'Gambar katalog', 2000, true);
    if (
      img &&
      !mediaPattern.test(img) &&
      !/^\/assets\/[a-z0-9_./% -]+$/i.test(img)
    ) {
      try {
        if (new URL(img).protocol !== 'https:') throw new Error();
      } catch {
        throw new HttpError(
          422,
          'URL gambar katalog pada cadangan tidak valid.',
        );
      }
    }
    return {
      id,
      name: text(template.name, 'Nama template', 160),
      category: text(template.category, 'Kategori', 80),
      description: text(template.description ?? '', 'Deskripsi', 1000, true),
      img,
      packageId: packageId(template.packageId),
      rendererId: templateId(template.rendererId ?? id),
      isCustom: template.isCustom,
      data,
    };
  });
  const sources = references(templates);
  if (!Array.isArray(input.assets) || input.assets.length > 1000)
    throw new HttpError(
      422,
      'Daftar gambar cadangan tidak valid atau melebihi 1.000 gambar.',
    );
  let total = 0;
  const assets = input.assets.map((asset) => {
    const { source, path, sha256, size } = object(asset, 'Gambar cadangan');
    if (
      typeof source !== 'string' ||
      !sources.delete(source) ||
      path !== 'uploads/' + basename(source) ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > imageLimit
    )
      throw new HttpError(422, 'Informasi gambar cadangan tidak valid.');
    total += size;
    return { source, path, sha256, size };
  });
  if (sources.size)
    throw new HttpError(
      422,
      'Ada gambar unggahan yang belum disertakan dalam cadangan.',
    );
  if (total > 104857600)
    throw new HttpError(
      413,
      'Total gambar melebihi 100 MB. Ekspor lebih sedikit tema.',
    );
  return { templates, assets };
}

export async function safeImage(path) {
  const info = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  return info?.isFile() && info.size <= imageLimit ? readFile(path) : null;
}

export async function saveImage(path, buffer) {
  await mkdir(join(path, '..'), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, buffer, { flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function backupsApi(db, media) {
  const sqlList = (ids) => ids.map(() => '?').join(',');
  return {
    async export(body) {
      if (
        !Array.isArray(body.ids) ||
        body.ids.length < 1 ||
        body.ids.length > 500
      )
        throw new HttpError(422, 'Pilih 1–500 template untuk diekspor.');
      const ids = [...new Set(body.ids.map(templateId))];
      const where = `FROM templates WHERE id IN (${sqlList(ids)})`;
      const { bytes } = await db.one(
        `SELECT COALESCE(SUM(OCTET_LENGTH(data)),0) AS bytes ${where}`,
        ids,
      );
      if (Number(bytes) + 4096 * ids.length > 15728640)
        throw new HttpError(
          413,
          'Data tema melebihi 15 MB. Ekspor lebih sedikit tema.',
        );
      const rows = await db.all(`SELECT * ${where} ORDER BY id`, ids);
      if (rows.length !== ids.length)
        throw new HttpError(
          404,
          'Sebagian template tidak ditemukan. Muat ulang koleksi.',
        );
      const templates = rows.map((row) => {
        const {
          id,
          name,
          category,
          description,
          img,
          packageId,
          rendererId,
          isCustom,
        } = formatTemplate(row);
        return {
          id,
          name,
          category,
          description,
          img,
          packageId,
          rendererId,
          isCustom,
          data: parse(row.data),
        };
      });
      const assets = [];
      for (const source of references(templates)) {
        const filename = basename(source);
        const data = await safeImage(join(media, filename));
        if (!data)
          throw new HttpError(
            422,
            `Gambar ${filename} tidak ditemukan. Perbaiki gambar tema sebelum ekspor.`,
          );
        assets.push({
          source,
          path: 'uploads/' + filename,
          size: data.length,
          sha256: hash(data),
        });
      }
      const manifest = {
        format,
        version: 1,
        exportedAt: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        templates,
        assets,
      };
      readManifest(manifest);
      return ok(manifest);
    },
    async inspect(body) {
      const { templates, assets } = readManifest(body.manifest);
      const ids = templates.map((item) => item.id);
      const existing = new Set(
        (
          await db.all(
            `SELECT id FROM templates WHERE id IN (${sqlList(ids)})`,
            ids,
          )
        ).map((row) => row.id),
      );
      return ok({
        templates: templates.map(({ id, name, packageId }) => ({
          id,
          name,
          packageId,
          exists: existing.has(id),
        })),
        assets: assets.length,
        existing: existing.size,
      });
    },
    async image(req, sha256) {
      if (!/^[a-f0-9]{64}$/.test(sha256))
        throw new HttpError(422, 'Sidik gambar cadangan tidak valid.');
      const { buffer, extension } = await readImage(req);
      if (hash(buffer) !== sha256)
        throw new HttpError(422, 'Gambar cadangan rusak atau telah berubah.');
      const key = sha256.slice(0, 32);
      const filename =
        [
          key.slice(0, 8),
          key.slice(8, 12),
          key.slice(12, 16),
          key.slice(16, 20),
          key.slice(20),
        ].join('-') +
        '.' +
        extension;
      const path = join(media, filename);
      await mkdir(media, { recursive: true });
      try {
        await writeFile(path, buffer, { flag: 'wx' });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      const stored = await safeImage(path);
      if (!stored || hash(stored) !== sha256)
        throw new HttpError(
          409,
          'Nama gambar cadangan sudah digunakan oleh file lain.',
        );
      return ok({ url: '/api/media/' + filename }, 201);
    },
    async restore(body) {
      const { templates, assets } = readManifest(body.manifest);
      if (!['copy', 'merge'].includes(body.mode))
        throw new HttpError(422, 'Pilih cara pemulihan tema.');
      const replacements = object(body.replacements, 'Pemetaan gambar');
      if (Object.keys(replacements).length !== assets.length)
        throw new HttpError(
          422,
          'Gambar belum selesai diunggah. Coba impor kembali.',
        );
      for (const asset of assets) {
        const url = replacements[asset.source];
        if (typeof url !== 'string' || !mediaPattern.test(url))
          throw new HttpError(422, 'Pemetaan gambar cadangan tidak valid.');
        const data = await safeImage(join(media, basename(url)));
        if (
          !data ||
          data.length !== asset.size ||
          extname(url) !== extname(asset.source) ||
          hash(data) !== asset.sha256
        )
          throw new HttpError(
            422,
            'Gambar cadangan belum lengkap atau tidak cocok.',
          );
      }
      const mapped = mapStrings(templates, (value) =>
        Object.hasOwn(replacements, value) ? replacements[value] : value,
      ).sort((a, b) => a.id.localeCompare(b.id));
      return db.transaction(async (sql) => {
        const result = { created: 0, updated: 0, copied: 0, ids: [] };
        for (const template of mapped) {
          const existing = await sql.one(
            'SELECT * FROM templates WHERE id=? FOR UPDATE',
            [template.id],
          );
          const copy = Boolean(existing && body.mode === 'copy');
          const id = copy ? 'custom-' + randomUUID() : template.id;
          const params = [
            template.name,
            template.category,
            template.description,
            template.img,
            JSON.stringify(template.data),
            template.packageId,
            template.rendererId,
            Number(copy || template.isCustom),
            id,
          ];
          if (existing && !copy) {
            await captureRevision(sql, existing, 'import');
            await sql.run(
              'UPDATE templates SET name=?,category=?,description=?,image=?,data=?,package_id=?,renderer_id=?,is_custom=?,revision=revision+1 WHERE id=?',
              params,
            );
            result.updated++;
          } else {
            await sql.run(
              'INSERT INTO templates (name,category,description,image,data,package_id,renderer_id,is_custom,id,created_at) VALUES (?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(6))',
              params,
            );
            result.created++;
            result.copied += Number(copy);
          }
          result.ids.push(id);
        }
        return ok(result, 201);
      });
    },
  };
}
