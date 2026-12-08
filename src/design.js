import { HttpError } from './validation.js';

const sections =
  'cover hero intro couple story events gallery wishes gift closing photos agenda video prayers guide'.split(
    ' ',
  );
const entries = 'inherit none fade left right rise zoom type'.split(' ');
const motions = 'inherit none sway float pulse spin flutter'.split(' ');
const components = {
  cover: 4,
  hero: 4,
  couple: 4,
  story: 4,
  countdown: 4,
  gallery: 11,
  gift: 3,
  wishes: 3,
  intro: 3,
  closing: 4,
};

function requireValid(condition, message) {
  if (!condition) throw new HttpError(422, message);
}

export function object(value, label) {
  requireValid(
    value && typeof value === 'object' && !Array.isArray(value),
    `${label} harus berupa objek.`,
  );
  return value;
}

const entriesOf = (value, label) => Object.entries(object(value, label));
function number(value, min, max, label) {
  requireValid(
    Number.isFinite(value) && value >= min && value <= max,
    `${label} harus di antara ${min} dan ${max}.`,
  );
  return value;
}

function componentOptions(input) {
  return Object.fromEntries(
    entriesOf(input, 'Variasi komponen').map(([key, value]) => {
      requireValid(
        Object.hasOwn(components, key) &&
          Number.isInteger(value) &&
          value >= (key === 'gallery' ? 0 : 1) &&
          value <= components[key],
        'Pilihan variasi komponen tidak tersedia.',
      );
      return [key, value];
    }),
  );
}

function layer(item, native = false) {
  object(item, 'Lapisan desain');
  const result = {};
  for (const [key, min, max, fallback] of [
    ['x', -200, 300, 0],
    ['y', -200, 300, 0],
    ['width', 1, 400, 30],
    ['rotate', -360, 360, 0],
    ['opacity', 0, 1, 1],
    ['zIndex', -5, 50, 3],
    ['duration', 0.2, 30, 6],
    ['delay', 0, 10, 0],
    ['entryDuration', 0.2, 8, 1],
  ])
    result[key] = number(item[key] ?? fallback, min, max, key);
  if (item.height != null)
    result.height = number(item.height, 1, 400, 'Tinggi');
  for (const key of ['flipX', 'flipY', 'hidden']) {
    requireValid(
      !Object.hasOwn(item, key) || typeof item[key] === 'boolean',
      `${key} harus berupa boolean.`,
    );
    result[key] = item[key] ?? false;
  }
  result.entry = item.entry ?? (native ? 'inherit' : 'fade');
  result.motion = item.motion ?? (native ? 'inherit' : 'none');
  requireValid(
    entries.includes(result.entry) && motions.includes(result.motion),
    'Pilihan animasi tidak tersedia.',
  );
  if (!native) {
    requireValid(
      typeof item.id === 'string' && /^[\w-]{1,60}$/.test(item.id),
      'ID lapisan tidak valid.',
    );
    result.id = item.id;
    result.label =
      typeof item.label === 'string'
        ? [...item.label].slice(0, 100).join('')
        : 'Ornamen';
  }
  if (Object.hasOwn(item, 'asset')) {
    requireValid(
      typeof item.asset === 'string' && /^[a-z0-9-]{1,120}$/.test(item.asset),
      'Aset ornamen tidak valid.',
    );
    result.asset = item.asset;
  } else if (!native || Object.hasOwn(item, 'src')) {
    requireValid(
      typeof item.src === 'string' &&
        item.src.length <= 2000 &&
        !item.src.includes('..') &&
        /^(?:\/api\/media\/[a-f0-9-]{36}\.(?:png|webp|jpg)|\/assets\/[a-z0-9_./% -]+)$/.test(
          item.src.toLowerCase(),
        ),
      'Gunakan aset perpustakaan atau gambar yang diunggah.',
    );
    result.src = item.src;
  }
  return result;
}

function design(input) {
  object(input, 'Desain');
  requireValid(input.version === 1, 'Format desain tidak didukung.');
  const result = { version: 1, sections: {}, native: {} };
  if (input.components != null)
    result.components = componentOptions(input.components);
  let total = 0;
  for (const [key, section] of entriesOf(
    input.sections ?? {},
    'Bagian desain',
  )) {
    requireValid(sections.includes(key), 'Bagian desain tidak valid.');
    object(section, 'Bagian desain');
    const items = section.items ?? [];
    requireValid(
      Array.isArray(items) && items.length <= 40,
      'Maksimal 40 ornamen tambahan per bagian.',
    );
    const validated = items.map((item) => layer(item));
    requireValid(
      new Set(validated.map((item) => item.id)).size === validated.length,
      'ID ornamen harus unik.',
    );
    const reveal = section.reveal ?? 'inherit';
    requireValid(entries.includes(reveal), 'Animasi bagian tidak tersedia.');
    result.sections[key] = {
      items: validated,
      reveal,
      duration: number(section.duration ?? 1, 0.2, 8, 'Durasi bagian'),
    };
    total += items.length;
  }
  const nativeKey = new RegExp(
    `^(${sections.join('|')}):(?:[a-z0-9-]{1,150}:)?\\d{1,3}$`,
  );
  for (const [key, item] of entriesOf(input.native ?? {}, 'Ornamen bawaan')) {
    requireValid(nativeKey.test(key), 'Referensi ornamen bawaan tidak valid.');
    result.native[key] = layer(item, true);
    total++;
  }
  requireValid(total <= 250, 'Maksimal 250 pengaturan ornamen per template.');
  return result;
}

function color(value) {
  requireValid(
    typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value),
    'Warna harus berupa kode hex enam digit.',
  );
  return value.toLowerCase();
}

function presentation(input) {
  object(input, 'Konfigurasi tampilan');
  const { version, kind, style, palette } = input;
  requireValid(
    version === 1 && ['wedding', 'celebration'].includes(kind),
    'Jenis tampilan template tidak didukung.',
  );
  requireValid(
    typeof style === 'string' && /^invitation-[a-z0-9-]{1,80}$/.test(style),
    'Gaya dasar template tidak valid.',
  );
  requireValid(
    Array.isArray(palette) && palette.length >= 2 && palette.length <= 8,
    'Palet template harus memiliki 2–8 warna.',
  );
  const { experience, adat, ...variants } = object(
    input.components ?? {},
    'Komponen tampilan',
  );
  requireValid(
    experience == null || ['standard', 'platinum'].includes(experience),
    'Pengalaman template tidak valid.',
  );
  requireValid(
    adat == null || typeof adat === 'boolean',
    'Pengaturan adat harus berupa boolean.',
  );
  return {
    version,
    kind,
    style,
    palette: palette.map(color),
    components: {
      ...componentOptions(variants),
      ...(experience != null && { experience }),
      ...(adat != null && { adat }),
    },
  };
}

const colors =
  'background surface paper text heading muted accent border buttonBackground buttonText inputBackground inputText navigation navigationText overlay'.split(
    ' ',
  );
const gradientKeys =
  'background surface paper heading accent buttonBackground inputBackground navigation overlay'.split(
    ' ',
  );
const families =
  'georgia times palatino garamond arial verdana trebuchet script mono'.split(
    ' ',
  );

function typography(input) {
  const ranges = { size: [8, 120], lineHeight: [0.8, 3], spacing: [-3, 12] };
  return Object.fromEntries(
    entriesOf(input, 'Tipografi').map(([role, settings]) => {
      requireValid(
        ['name', 'heading', 'body', 'label', 'button'].includes(role),
        'Jenis teks tidak tersedia.',
      );
      return [
        role,
        Object.fromEntries(
          entriesOf(settings, 'Pengaturan teks').map(([key, value]) => {
            if (Object.hasOwn(ranges, key))
              return [key, number(value, ...ranges[key], `Tipografi ${key}`)];
            requireValid(
              (key === 'family' && families.includes(value)) ||
                (key === 'weight' &&
                  [300, 400, 500, 600, 700, 800].includes(value)),
              'Pengaturan tipografi tidak valid.',
            );
            return [key, value];
          }),
        ),
      ];
    }),
  );
}

function theme(input, section = false) {
  return Object.fromEntries(
    entriesOf(input, 'Tema').map(([key, value]) => {
      if (colors.includes(key)) return [key, color(value)];
      if (key === 'overlayOpacity')
        return [key, number(value, 0, 1, 'Kepekatan lapisan foto')];
      if (key === 'typography') return [key, typography(value)];
      if (key === 'gradients')
        return [
          key,
          Object.fromEntries(
            entriesOf(value, 'Gradasi').map(([name, gradient]) => {
              object(gradient, 'Gradasi');
              requireValid(
                gradientKeys.includes(name) &&
                  Array.isArray(gradient.stops) &&
                  gradient.stops.length >= 2 &&
                  gradient.stops.length <= 5,
                'Gradasi harus memiliki 2–5 warna.',
              );
              return [
                name,
                {
                  angle: number(gradient.angle, 0, 360, 'Sudut gradasi'),
                  stops: gradient.stops.map((stop) => {
                    object(stop, 'Warna gradasi');
                    return {
                      color: color(stop.color),
                      position: number(stop.position, 0, 100, 'Posisi gradasi'),
                      opacity: number(
                        stop.opacity ?? 1,
                        0,
                        1,
                        'Opasitas gradasi',
                      ),
                    };
                  }),
                },
              ];
            }),
          ),
        ];
      if (
        !section &&
        key === 'font' &&
        ['default', 'classic', 'modern'].includes(value)
      )
        return [key, value];
      if (!section && key === 'sections')
        return [
          key,
          Object.fromEntries(
            entriesOf(value, 'Warna bagian').map(([name, settings]) => {
              requireValid(
                sections.includes(name),
                'Bagian warna tidak tersedia.',
              );
              return [name, theme(settings, true)];
            }),
          ),
        ];
      throw new HttpError(422, `Pengaturan tema ${key} tidak tersedia.`);
    }),
  );
}

export function validateDesignFields(input) {
  const output = { ...input };
  for (const [key, validate] of Object.entries({
    design,
    presentation,
    theme,
  })) {
    if (Object.hasOwn(input, key)) output[key] = validate(input[key]);
  }
  return output;
}

export function templateData(input) {
  const data = object(input, 'Data template');
  requireValid(
    Buffer.byteLength(JSON.stringify(data)) <= 500000,
    'Data template terlalu besar.',
  );
  return validateDesignFields({ ...data, theme: data.theme ?? {} });
}
