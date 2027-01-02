// A Sales Order has one Main Project (parent_project_id IS NULL); Sub-Projects carry the same sales_order_id.
// Every "which project is this order's" lookup goes through here.
const { db } = require('../db');
const mainProject = (soId) => db.prepare('SELECT * FROM projects WHERE sales_order_id = ? AND parent_project_id IS NULL ORDER BY id LIMIT 1').get(soId);
// PRJ-<main>-S1, -S2 ... The counter lives on the main project, so a deleted number is never handed out again.
function takeSubCode(parent) {
  db.prepare('UPDATE projects SET sub_seq = sub_seq + 1 WHERE id = ?').run(parent.id);
  return `${parent.project_code}-S${db.prepare('SELECT sub_seq FROM projects WHERE id = ?').get(parent.id).sub_seq}`;
}
module.exports = { mainProject, takeSubCode };
