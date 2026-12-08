import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { HttpError } from './validation.js';
import { hash, ok } from './catalog.js';

const uploaded = /^\/api\/media\/([a-f0-9-]{36}\.(?:jpg|png|webp))$/;
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;',
      })[character],
  );
const date = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'full',
  timeZone: 'Asia/Jakarta',
});

function head(metadata) {
  const tags = {
    'og:type': 'website',
    'og:locale': 'id_ID',
    'og:site_name': 'Ciptala',
    'og:title': metadata.title,
    'og:description': metadata.description,
    'og:url': metadata.url,
    'og:image': metadata.image,
    'og:image:alt': metadata.title,
    ...(metadata.generatedImage && {
      'og:image:type': 'image/jpeg',
      'og:image:width': 1200,
      'og:image:height': 630,
    }),
  };
  return [
    `<title>${escape(metadata.title)}</title>`,
    `<meta name="description" content="${escape(metadata.description)}" />`,
    `<link rel="canonical" href="${escape(metadata.url)}" />`,
    ...Object.entries(tags).map(
      ([key, value]) => `<meta property="${key}" content="${escape(value)}" />`,
    ),
  ].join('\n');
}

export function sharingApi(db, config) {
  const site = new URL(config.publicSiteUrl).href.replace(/\/$/, '');
  const api = new URL(config.publicApiUrl || site + '/api').href.replace(
    /\/$/,
    '',
  );

  async function get(value, admin = false) {
    const row = await db.one(
      `SELECT i.id,i.slug,i.title,i.event_date,i.status,i.updated_at,
      JSON_UNQUOTE(JSON_EXTRACT(i.data,'$.image')) AS image,
      JSON_UNQUOTE(JSON_EXTRACT(t.data,'$.image')) AS template_image,
      JSON_UNQUOTE(JSON_EXTRACT(i.data,'$.presentation.kind')) AS kind,
      t.category,t.image AS catalog_image FROM invitations i JOIN templates t ON t.id=i.template_id WHERE ${admin ? 'i.id' : 'i.slug'}=?`,
      [value],
    );
    if (!row || (!admin && row.status !== 'published'))
      throw new HttpError(404, 'Undangan tidak ditemukan.');
    const source =
      [row.image, row.template_image, row.catalog_image].find(
        (value) => value && value !== 'null',
      ) || '';
    const version =
      hash(`ciptala-v1|${source}|${row.updated_at}`).slice(0, 16) + '.jpg';
    return { row, source, version };
  }

  return {
    async metadata(value, admin = false) {
      const { row, source, version } = await get(value, admin);
      const slug = encodeURIComponent(row.slug);
      let original = source.startsWith('/api/')
        ? api + source.slice(4)
        : source.startsWith('/')
          ? site + source
          : source;
      if (!/^https?:\/\//i.test(original)) original = '';
      const generatedImage = uploaded.test(source) || !original;
      const occasion =
        row.kind === 'wedding'
          ? 'Pernikahan'
          : row.category || 'Acara istimewa';
      const metadata = {
        title: row.title,
        description: `${occasion} · ${date.format(new Date(row.event_date))}. Kehadiran dan doa baik Anda melengkapi kebahagiaan kami.`,
        url: `${site}/u/${slug}`,
        image: generatedImage
          ? `${api}/share-images/${slug}/${version}`
          : original,
        generatedImage,
        previewImage: original,
        published: row.status === 'published',
      };
      return ok({ ...metadata, head: head(metadata) });
    },
    async image(slug, requested) {
      const { source, version } = await get(slug);
      if (version !== requested)
        throw new HttpError(404, 'Gambar tidak ditemukan.');
      const match = uploaded.exec(source);
      let binary;
      if (match) {
        try {
          const path = join(config.media, match[1]);
          if ((await stat(path)).size <= 5242880)
            binary = await sharp(path, { limitInputPixels: 12000000 })
              .resize(1200, 630)
              .jpeg({ quality: 85 })
              .toBuffer();
        } catch (error) {
          if (error.code && error.code !== 'ENOENT') throw error;
        }
      }
      binary ??= await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#f6f1e7"/><text x="600" y="330" text-anchor="middle" font-family="serif" font-size="45" fill="#243e35">Ciptala</text></svg>',
        ),
      )
        .jpeg({ quality: 85 })
        .toBuffer();
      return { status: 200, binary, mime: 'image/jpeg' };
    },
  };
}
