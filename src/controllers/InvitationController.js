import { randomUUID } from 'node:crypto';
import { HttpError, invitationInput, pagination } from '../validation.js';
import { invitationRecord } from '../models/InvitationModel.js';
import { validateDesignFields } from '../design.js';

const emptyDesign = () => ({ version: 1, sections: {}, native: {} });

export default class InvitationController {
  constructor(model, templates, guestPhotos) {
    this.model = model;
    this.templates = templates;
    this.guestPhotos = guestPhotos;
  }
  async withTemplateData(invitation) {
    const template = await this.templates.find(invitation.templateId);
    const defaults = template?.data ? JSON.parse(template.data) : {};
    const overrides = invitation.data;
    return {
      ...invitation,
      packageId: template?.package_id ?? null,
      rendererId: template?.renderer_id || invitation.templateId,
      data: {
        ...defaults,
        banks: [],
        wishes: [],
        ...overrides,
        design: overrides.design ?? emptyDesign(),
        agenda: overrides.agenda ?? defaults.agenda ?? [],
        videoUrl: overrides.videoUrl ?? defaults.videoUrl ?? '',
        prayers: overrides.prayers ?? defaults.prayers ?? [],
        events:
          overrides.events ||
          (defaults.events || []).map((event) => ({
            ...event,
            date: undefined,
          })),
        ...(defaults.groom && {
          groom: { ...defaults.groom, ...overrides.groom },
        }),
        ...(defaults.bride && {
          bride: { ...defaults.bride, ...overrides.bride },
        }),
      },
    };
  }
  async published(slug) {
    const row = await this.model.published(slug);
    if (!row) throw new HttpError(404, 'Undangan tidak ditemukan.');
    return this.withTemplateData(invitationRecord(row));
  }
  async find(id) {
    const row = await this.model.find(id);
    if (!row) throw new HttpError(404, 'Undangan tidak ditemukan.');
    return this.withTemplateData(invitationRecord(row));
  }
  async list(searchParams) {
    const { limit, offset } = pagination(searchParams);
    return {
      status: 200,
      data: (await this.model.list(limit, offset)).map(invitationRecord),
      meta: { total: (await this.model.count()).count, limit, offset },
    };
  }
  async validate(input, exceptId) {
    const template = await this.templates.find(input.templateId);
    if (!template) throw new HttpError(422, 'Template tidak tersedia.');
    if (await this.model.findSlug(input.slug, exceptId))
      throw new HttpError(409, 'slug sudah digunakan.');
    return template;
  }
  async create(body) {
    const input = invitationInput(body);
    const template = await this.validate(input);
    const defaults = JSON.parse(template.data ?? '{}');
    input.data = validateDesignFields(input.data);
    input.data.theme ??= defaults.theme ?? {};
    input.data.presentation ??= defaults.presentation;
    input.data.design ??= defaults.design ?? emptyDesign();
    const id = randomUUID();
    await this.model.create(id, input, new Date().toISOString());
    return { status: 201, data: await this.find(id) };
  }
  async update(id, body) {
    const current = await this.find(id);
    const input = invitationInput(body, current);
    input.data = validateDesignFields(input.data);
    input.data.design ??= current.data.design;
    input.data.theme ??= current.data.theme ?? {};
    input.data.presentation ??= current.data.presentation;
    await this.validate(input, id);
    await this.model.update(id, input);
    return { status: 200, data: await this.find(id) };
  }
  async remove(id) {
    await this.find(id);
    const files = await this.guestPhotos.model.files(id);
    await this.model.remove(id);
    await this.guestPhotos.cleanFiles(files);
    return {
      status: 200,
      data: { message: 'Undangan dan data tamu terkait telah dihapus.' },
    };
  }
}
