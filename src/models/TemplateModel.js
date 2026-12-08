export default class TemplateModel {
  constructor(db) {
    this.db = db;
  }
  find(id) {
    return this.db.prepare('SELECT * FROM templates WHERE id=?').get(id);
  }
}
