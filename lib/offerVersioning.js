const { db } = require('../db');

function getFullOfferForClone(offerId) {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId);
  if (!offer) return null;
  const items = db.prepare('SELECT * FROM offer_items WHERE offer_id = ? ORDER BY sort_order, id').all(offerId);
  const techSpecs = db.prepare('SELECT * FROM offer_tech_specs WHERE offer_id = ? ORDER BY sort_order, id').all(offerId);
  const boughtOut = db.prepare('SELECT * FROM offer_bought_out_items WHERE offer_id = ? ORDER BY sort_order, id').all(offerId);
  const terms = db.prepare('SELECT * FROM offer_terms WHERE offer_id = ? ORDER BY sort_order, id').all(offerId);
  const equipmentRefs = db.prepare('SELECT * FROM offer_equipment_references WHERE offer_id = ? ORDER BY sort_order, id').all(offerId);
  const annexures = db.prepare('SELECT * FROM offer_annexures WHERE offer_id = ? ORDER BY sort_order, id').all(offerId);
  return { offer, items, techSpecs, boughtOut, terms, equipmentRefs, annexures };
}

// Any content edit on an offer that has left Draft (Sent/Won/Lost) must not
// silently mutate a version that may already be in the customer's hands, so
// it forks a full copy - header, items, tech specs, bought-out list, terms -
// as a new Draft version and hands back that copy's id (plus an old-item-id
// -> new-item-id map, since a line item's own id is addressed directly by
// edit/delete calls) for the caller to apply its edit against. A Draft offer
// is still edited in place, same as always.
//
// Every mutating offer route (header PUT, item add/edit/delete, tech-specs/
// bought-out/terms bulk-replace) funnels through this, closing a real gap:
// those item/tech-spec/bought-out/terms routes used to write straight into
// whatever offer id was in the URL regardless of its status, so editing the
// scope of supply or terms on an already-Sent offer silently rewrote the
// version the customer already has - only a header edit used to fork.
function ensureEditableVersion(offerId, userId, reason, isAdmin) {
  const full = getFullOfferForClone(offerId);
  if (!full) { const err = new Error('Offer not found'); err.status = 404; throw err; }
  const { offer } = full;

  // Offer Templates (2026-10-06): a Standard Template (routes/offers.js's
  // is_template flag) is a shared, Admin-maintained library entry - every
  // content-mutating offer route funnels through here, so this is the one
  // place that needs to block a non-Admin from editing one directly. Using
  // a template (POST /:id/copy) never calls this function - copying is the
  // intended "reuse" action, open to anyone with offer access, and it
  // always creates a brand-new, non-template offer regardless of who's
  // editing it afterward.
  if (offer.is_template && !isAdmin) {
    const err = new Error('Only Admin can edit a Standard Template - use "Create Offer from Template" to start a real customer offer from it.');
    err.status = 403;
    throw err;
  }

  // Round 40: an offer locked by SO conversion (or an Admin-only manual
  // lock) can't even be forked into a new revision - unlike an ordinary
  // Sent/Won-but-unlocked offer, which forks freely. This is the app-level
  // half of the guard; schema.sql's triggers are the database-level
  // backstop if this check is ever bypassed.
  if (offer.locked) {
    const err = new Error('This offer has been converted to a Sales Order and is locked against further edits. Start a new offer for any further revision, or ask an Admin to unlock it first.');
    err.status = 423;
    throw err;
  }

  if (offer.status === 'Draft') {
    return {
      id: offer.id, forked: false,
      itemIdMap: new Map(full.items.map(it => [it.id, it.id])),
      equipmentRefIdMap: new Map(full.equipmentRefs.map(r => [r.id, r.id])),
    };
  }

  const rootId = offer.parent_offer_id || offer.id;
  const maxVersion = db.prepare(`
    SELECT MAX(version) as v FROM offers WHERE id = ? OR parent_offer_id = ?
  `).get(rootId, rootId).v || offer.version || 1;

  let newId;
  const itemIdMap = new Map();
  const equipmentRefIdMap = new Map();
  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO offers (offer_no, client_id, lead_id, contact_person, contact_phone, contact_email, subject,
        drawing_no, application, type_of_system, material_of_construction,
        inclusions, exclusions, utilities_requirement, instrument_air_supply,
        show_tech_specs, show_bought_out, show_inclusions_exclusions, offer_format, customer_reference, scope_notes,
        status, version, created_by, parent_offer_id, revision_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(offer.offer_no, offer.client_id, offer.lead_id, offer.contact_person, offer.contact_phone, offer.contact_email, offer.subject,
      offer.drawing_no, offer.application, offer.type_of_system, offer.material_of_construction,
      offer.inclusions, offer.exclusions, offer.utilities_requirement, offer.instrument_air_supply,
      // NULL on the parent (a pre-toggle offer) means "show", same as 1 -
      // preserve that literally rather than coercing to 1, so a parent that
      // predates this feature keeps behaving exactly as it did before.
      offer.show_tech_specs, offer.show_bought_out, offer.show_inclusions_exclusions,
      offer.offer_format || 'Standard', offer.customer_reference, offer.scope_notes,
      'Draft', maxVersion + 1, userId, rootId, reason || null);
    newId = Number(info.lastInsertRowid);

    const itemStmt = db.prepare(`INSERT INTO offer_items (offer_id, item_code, section_title, description, summary, image_path, qty, unit_price, unit, discount_amount, remarks, total_price, sort_order, spares_library_id, machine_type) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    full.items.forEach(it => {
      const r = itemStmt.run(newId, it.item_code, it.section_title, it.description, it.summary, it.image_path, it.qty, it.unit_price, it.unit || 'Nos', it.discount_amount || 0, it.remarks, it.total_price, it.sort_order, it.spares_library_id || null, it.machine_type || null);
      itemIdMap.set(it.id, Number(r.lastInsertRowid));
    });
    const specStmt = db.prepare(`INSERT INTO offer_tech_specs (offer_id, spec_key, spec_value, sort_order) VALUES (?,?,?,?)`);
    full.techSpecs.forEach(s => specStmt.run(newId, s.spec_key, s.spec_value, s.sort_order));
    const boStmt = db.prepare(`INSERT INTO offer_bought_out_items (offer_id, component, make, sort_order) VALUES (?,?,?,?)`);
    full.boughtOut.forEach(b => boStmt.run(newId, b.component, b.make, b.sort_order));
    const termStmt = db.prepare(`INSERT INTO offer_terms (offer_id, term_key, term_value, sort_order) VALUES (?,?,?,?)`);
    full.terms.forEach(t => termStmt.run(newId, t.term_key, t.term_value, t.sort_order));
    const annStmt = db.prepare(`INSERT INTO offer_annexures (offer_id, item_code, hsn_code, description, qty, unit, rate, amount, remarks, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    full.annexures.forEach(a => annStmt.run(newId, a.item_code, a.hsn_code, a.description, a.qty, a.unit, a.rate || 0, a.amount || 0, a.remarks, a.sort_order));
    const refStmt = db.prepare(`INSERT INTO offer_equipment_references (offer_id, section_title_library_id, title, summary, image_path, sort_order) VALUES (?,?,?,?,?,?)`);
    full.equipmentRefs.forEach(r => {
      const info = refStmt.run(newId, r.section_title_library_id, r.title, r.summary, r.image_path, r.sort_order);
      equipmentRefIdMap.set(r.id, Number(info.lastInsertRowid));
    });
  });
  tx();

  return { id: newId, forked: true, itemIdMap, equipmentRefIdMap };
}

module.exports = { ensureEditableVersion };
