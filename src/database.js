import mysql from 'mysql2/promise';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

function database(connection) {
  return {
    async all(sql, values = []) {
      if (
        values.some(
          (value) =>
            value != null &&
            !['number', 'string', 'boolean'].includes(typeof value),
        )
      )
        throw new TypeError('Parameter database harus berupa nilai skalar.');
      const [rows] = await connection.query(sql, values);
      return rows;
    },
    async one(sql, values) {
      return (await this.all(sql, values))[0];
    },
    run(sql, values) {
      return this.all(sql, values);
    },
    prepare(sql) {
      return {
        all: (...values) => this.all(sql, values),
        get: (...values) => this.one(sql, values),
        run: (...values) => this.run(sql, values),
      };
    },
  };
}

export function openDatabase(settings) {
  if (!settings.database || !settings.user)
    throw new Error('Isi DB_NAME dan DB_USER.');
  const pool = mysql.createPool({
    ...settings,
    connectionLimit: 8,
    queueLimit: 100,
    timezone: 'Z',
    dateStrings: true,
    jsonStrings: true,
    charset: 'utf8mb4',
  });
  const db = database(pool);
  db.connection = async (callback) => {
    const connection = await pool.getConnection();
    try {
      return await callback(database(connection), connection);
    } finally {
      connection.release();
    }
  };
  db.transaction = (callback) =>
    db.connection(async (sql, connection) => {
      await connection.beginTransaction();
      try {
        const result = await callback(sql);
        await connection.commit();
        return result;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    });
  db.close = () => pool.end();
  return db;
}

const file = (name) =>
  readFile(new URL(`../database/${name}`, import.meta.url), 'utf8');
const seed = async (name) => JSON.parse(await file(`seeds/${name}.json`));

export async function setupDatabase(db, name) {
  const lock = `undangan-schema-${createHash('sha256').update(name).digest('hex').slice(0, 40)}`;
  await db.connection(async (sql) => {
    if (!(await sql.one('SELECT GET_LOCK(?, 30) AS acquired', [lock])).acquired)
      throw new Error('Setup database masih berjalan.');
    try {
      for (const statement of (await file('schema.sql'))
        .split(';')
        .map((value) => value.trim())
        .filter(Boolean)) {
        await sql.run(statement);
      }
      const columns = [
        ['templates', 'data', 'LONGTEXT NULL'],
        [
          'templates',
          'package_id',
          "ENUM('silver','gold','platinum','exclusive') NULL",
        ],
        ['templates', 'renderer_id', 'VARCHAR(80) NULL'],
        ['templates', 'is_custom', 'TINYINT(1) NOT NULL DEFAULT 0'],
        ['templates', 'revision', 'INT UNSIGNED NOT NULL DEFAULT 0'],
        ['templates', 'created_at', 'DATETIME(6) NULL'],
        ['templates', 'catalog_order', 'INT UNSIGNED NULL'],
        [
          'wishes',
          'guest_key',
          'CHAR(64) NULL, ADD UNIQUE KEY uq_wishes_guest (invitation_id, guest_key)',
        ],
      ];
      for (const [table, column, definition] of columns) {
        if (
          !(await sql.one(
            'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
            [table, column],
          ))
        ) {
          await sql.run(
            `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`,
          );
        }
      }
      await sql.run(
        'INSERT IGNORE INTO social_links (id, data) VALUES (1, ?)',
        [JSON.stringify({ instagram: '', tiktok: '', whatsapp: '' })],
      );
      for (const [index, label] of [
        'Silver',
        'Gold',
        'Platinum',
        'Exclusive',
      ].entries()) {
        await sql.run(
          'INSERT IGNORE INTO packages (id, name, price, sort_order) VALUES (?, ?, NULL, ?)',
          [label.toLowerCase(), label, index],
        );
      }
      const [templates, defaults, presentations, migrations] =
        await Promise.all(
          [
            'templates',
            'template-data',
            'presentations',
            'template-preview-migrations',
          ].map(seed),
        );
      for (const [
        index,
        { id, name: label, category, description, img, packageId },
      ] of templates.entries()) {
        const data = {
          agenda: [],
          videoUrl: '',
          prayers: [],
          presentation: presentations[id],
          ...defaults[id],
        };
        await sql.run(
          'INSERT IGNORE INTO templates (id, name, category, description, image, data, package_id, created_at, catalog_order) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), ?)',
          [
            id,
            label,
            category,
            description,
            img,
            JSON.stringify(data),
            packageId,
            index,
          ],
        );
        await sql.run(
          'UPDATE templates SET catalog_order=? WHERE id=? AND catalog_order IS NULL',
          [index, id],
        );
        await sql.run(
          'UPDATE templates SET data=COALESCE(data, ?), package_id=COALESCE(package_id, ?), revision=revision+1 WHERE id=? AND (data IS NULL OR package_id IS NULL)',
          [JSON.stringify(data), packageId, id],
        );
        if (migrations.images[id])
          await sql.run(
            'UPDATE templates SET image=? WHERE id=? AND is_custom=0 AND image=?',
            [img, id, migrations.images[id]],
          );
      }
      for (const [previous, replacement] of Object.entries(migrations.photos)) {
        await sql.run(
          'UPDATE templates SET data=REPLACE(data, ?, ?), revision=revision+1 WHERE is_custom=0 AND LOCATE(?, data)>0',
          [previous, replacement, previous],
        );
      }
      for (const row of await sql.all(
        "SELECT id, renderer_id FROM templates WHERE JSON_EXTRACT(data, '$.presentation') IS NULL",
      )) {
        const presentation = presentations[row.renderer_id || row.id];
        if (presentation)
          await sql.run(
            "UPDATE templates SET data=JSON_SET(COALESCE(data, '{}'), '$.presentation', JSON_EXTRACT(?, '$')), revision=revision+1 WHERE id=? AND JSON_EXTRACT(data, '$.presentation') IS NULL",
            [JSON.stringify(presentation), row.id],
          );
      }
      await sql.run(
        "UPDATE invitations i JOIN templates t ON t.id=i.template_id SET i.data=JSON_SET(i.data, '$.presentation', JSON_EXTRACT(t.data, '$.presentation')) WHERE JSON_EXTRACT(i.data, '$.presentation') IS NULL AND JSON_EXTRACT(t.data, '$.presentation') IS NOT NULL",
      );
    } finally {
      await sql.one('SELECT RELEASE_LOCK(?)', [lock]);
    }
  });
}
