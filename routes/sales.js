const express = require('express');
const fs = require('fs');
const path = require('path');
const { db } = require('../db');
const { EFFECTIVE_HOD_SQL } = require('../lib/hodDelegation');
const { authRequired, requirePermission, requireRole, canViewSoAmounts, manufacturingDispatchGuard, isManufacturingDispatchOnly } = require('../middleware/auth');
const { soAmountMask, requireSoAmounts } = require('../lib/soAmountMask');
const { generateAnnexureDocx } = require('../lib/annexureDocx');
const { generateAnnexurePdf, pickGaDrawing } = require('../lib/annexurePdf');
const { createJobCardsForProject } = require('../lib/pipeline');
const { localDateTimeStr, localDateFromValue, localDateStr } = require('../lib/dateUtil');
const { resolveUploadPath } = require('../lib/paths');
const { makeUpload } = require('../lib/upload');
const { compressImageToLimit } = require('../lib/imageCompress');
const { recomputePoTermsStatus } = require('../lib/poTerms');
const { getCompanySettings, getEmailChannel, getWorkflowChannel } = require('../lib/settings');
const ANNEXURE_FIXED_CC = 'anand1917@venkateshwaraengineers.com';
const { soLineDispatchableQty, dispatchItemRejectableQty, syncSalesOrderDispatchStatus, markFgDispatchApproved, reopenDispatchJobCards, soPendingExecution, soDispatchProgress, soLineDispatchedQty, SO_OPEN_STATUSES } = require('../lib/soItems');
const { logSo: logSalesOrderEvent, termsChanges, bgPrefix, bgName, rs, soIdForBg } = require('../lib/soHistory');
const { generateFgDispatchPdf, generateTransporterRequestPdf, generateCustomerCoveringLetterPdf, generateEnvelopePdf, assembleCustomerBundle } = require('../lib/fgDispatchPdf');
const approvals = require('../lib/approvals');
const { buildDownloadFilename } = require('../lib/downloadFilename');
const { sendMail } = require('../lib/mailer');
const { getWorkflowTemplate, renderTemplate } = require('../lib/emailTemplates');
const { formatDate } = require('../lib/dateFormat');
const { HEADER_FIELDS, orderContent, saveOrderContent } = require('../lib/soContent');
const dispatchTrucks = require('../lib/dispatchTrucks');
const { mainProject } = require('../lib/mainProject');
const { soLineNames } = require('../lib/lineItemName');
const router = express.Router();
router.use(authRequired);
router.use(manufacturingDispatchGuard);
// so.view_amounts: every SO money field in any /sales response is nulled for users without it (leads / analytics / targets handle their own).
router.use(soAmountMask(['/leads', '/analytics', '/targets']));

// Creates the execution-queue project + job cards for a sales order if one
// doesn't already exist (offers.js does this itself on confirm; this covers
// orders created directly from the Sales Orders page, and lets old orders
// be backfilled on demand).
function ensureProjectForOrder(salesOrder, userId) {
  let project = mainProject(salesOrder.id);
  if (project) return project;
  const projCode = 'PRJ-' + Date.now();
  const projInfo = db.prepare(`
    INSERT INTO projects (project_code, sales_order_id, title, pm_id, start_date)
    VALUES (?,?,?,?, date('now'))
  `).run(projCode, salesOrder.id, salesOrder.description || salesOrder.order_no, userId);
  const projectId = projInfo.lastInsertRowid;
  createJobCardsForProject(db, projectId);
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
}

// Generates (or regenerates) the annexure for a sales order and stores its
// path. Looks up a linked offer for technical content if one exists - Project
// Data Sheet and Make Of Bought Out Items only ever come from an offer, so an
// order with none never gets those sections (there's no data for them). For
// the Scope Of Supply line items specifically, this always reads the order's
// own live sales_order_items (the line-items grid on the New Sales Order
// form, and the one editable surface the Items panel actually writes to) -
// so an edit, add, or delete made there is always reflected, for an
// offer-based order exactly as it already was for an offer-less one. A line
// copied from an Offer at confirm time (routes/offers.js's offer-confirm
// transaction) carries its own source_offer_item_id, so it's enriched here
// with that offer_items row's section_title/image_path - the two fields only
// an offer item carries, needed for a Standard offer's section headings and
// a Spares offer's per-item picture on the Annexure. 2026-11-19 fix: before
// this, an offer-based order's Scope Of Supply was sourced entirely from the
// frozen offer_items copy, so editing a line's quantity via the Items panel
// correctly regenerated the stored .docx but from unchanged data, silently
// never reflecting the edit - a very old order predating the 2026-10-04
// sales_order_items retrofit (so it has none at all) still falls back to the
// frozen offer_items directly, same as before this fix.
// Shared by the stored .docx (ensureAnnexureForOrder, below) and the PDF
// route, which always renders on demand from live data rather than a
// stored file - pulled into one function so the two formats can never
// silently disagree about what an annexure actually contains.
function loadAnnexureData(salesOrder) {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(salesOrder.client_id);
  const offer = db.prepare('SELECT * FROM offers WHERE sales_order_id = ?').get(salesOrder.id);
  let items = [], techSpecs = [], boughtOut = [], annexures = [];
  const soItems = db.prepare(`
    SELECT soi.*, i.item_code as master_item_code
    FROM sales_order_items soi LEFT JOIN items i ON i.id = soi.item_id
    WHERE soi.sales_order_id = ? ORDER BY soi.sort_order, soi.id
  `).all(salesOrder.id);
  // 2026-11-30: an order with its own editable copy (content_copied) reads tech specs / bought-out / annexure grid and the header fields
  // from it first; the offer link is the fallback for an order without one. `offerView` is what the generators receive as `offer`.
  const own = salesOrder.content_copied ? orderContent(db, salesOrder) : null;
  let offerView = offer;
  if (own) {
    const flagFields = ['show_tech_specs', 'show_bought_out', 'show_inclusions_exclusions'];
    const headerHasData = HEADER_FIELDS.some(f => !flagFields.includes(f) && own.header[f]);
    offerView = (offer || headerHasData) ? { ...(offer || {}), ...own.header, subject: own.header.subject || salesOrder.description, offer_format: salesOrder.order_type } : null;
    techSpecs = own.techSpecs; boughtOut = own.boughtOut; annexures = own.annexures;
  }
  if (offer) {
    if (!own) {
    techSpecs = db.prepare('SELECT * FROM offer_tech_specs WHERE offer_id = ? ORDER BY id').all(offer.id);
    boughtOut = db.prepare('SELECT * FROM offer_bought_out_items WHERE offer_id = ? ORDER BY id').all(offer.id);
    // The offer's pasted/uploaded Annexure grid (offer_annexures) is read through the live offer link rather than
    // copied onto the order: the confirmed offer's child rows are locked, so it can't drift, and orders confirmed
    // before this was added pick it up with no backfill. Printed without Rate/Amount (see the annexure generators).
    annexures = db.prepare('SELECT * FROM offer_annexures WHERE offer_id = ? ORDER BY sort_order, id').all(offer.id);
    }
    const offerItems = db.prepare('SELECT * FROM offer_items WHERE offer_id = ? ORDER BY id').all(offer.id);
    if (soItems.length) {
      const offerItemsById = new Map(offerItems.map(it => [it.id, it]));
      items = soItems.map(soi => {
        const linked = soi.source_offer_item_id ? offerItemsById.get(soi.source_offer_item_id) : null;
        return {
          item_code: own ? (soi.item_code || soi.master_item_code || null) : (linked ? linked.item_code : (soi.master_item_code || null)),
          section_title: own ? soi.section_title : (linked ? linked.section_title : null),
          image_path: own ? soi.image_path : (linked ? linked.image_path : null),
          description: soi.description,
          qty: soi.quantity,
          unit: soi.unit,
        };
      });
    } else {
      // Predates the 2026-10-04 retrofit that copies offer_items into
      // sales_order_items at confirm time - nothing live to read, same
      // frozen-offer-items fallback this order type has always used.
      items = offerItems;
    }
  } else if (soItems.length) {
    items = soItems.map(soi => ({ description: soi.description, qty: soi.quantity, unit: soi.unit, item_code: (own && soi.item_code) || soi.master_item_code || null,
      ...(own ? { section_title: soi.section_title, image_path: soi.image_path } : {}) }));
  }
  // GA Drawing (2026-11-21) - reuses the Offer's own existing "GADrawing"
  // attachment slot (Offer Builder's Attachments tab) rather than a new
  // upload point; an offer-less order has no offer to carry one, so there's
  // simply nothing to show. Most recent one wins if more than one was ever
  // uploaded (re-uploads aren't deduped on that tab).
  let gaDrawing = null;
  // 2026-12-21: the customer-approved drawing attached on the order supersedes the offer's preliminary one.
  const approvedGa = db.prepare(`
    SELECT file_path, original_name, uploaded_at FROM attachments
    WHERE entity_type = 'sales_order' AND entity_id = ? AND document_type = 'approved_ga_drawing' ORDER BY id DESC LIMIT 1
  `).get(salesOrder.id);
  if (approvedGa) gaDrawing = { ...approvedGa, approved: true };
  else if (offer) {
    const att = db.prepare(`
      SELECT file_path, original_name FROM attachments
      WHERE entity_type = 'offer' AND entity_id = ? AND document_type = 'GADrawing'
      ORDER BY id DESC LIMIT 1
    `).get(offer.id);
    if (att) gaDrawing = att;
  }
  // Free-text notes printed on the document itself - see annexure_reviews.notes.
  const reviewRow = db.prepare('SELECT notes FROM annexure_reviews WHERE sales_order_id = ?').get(salesOrder.id);
  const notes = reviewRow ? reviewRow.notes : null;
  return { salesOrder, client, offer: offerView, items, techSpecs, boughtOut, annexures, gaDrawing, notes, internalNotes: salesOrder.internal_notes || null, company: getCompanySettings() };
}

async function ensureAnnexureForOrder(salesOrder) {
  const data = loadAnnexureData(salesOrder);
  const annex = await generateAnnexureDocx(data);
  // A genuine auto-generation always wins over whatever's on file, including
  // a prior manual upload - callers of this function (the explicit
  // "Regenerate Annexure" button, order-creation, GET /orders/:id/annexure's
  // self-heal when the file is missing from disk) are all deliberate "I want
  // the live-data version" actions, so the manual flag is cleared here too.
  // regenerateAnnexureIfUnlocked() below is the one place that checks the
  // flag BEFORE calling this, to skip an *incidental* auto-refresh instead.
  db.prepare('UPDATE sales_orders SET annexure_path = ?, annexure_is_manual = 0 WHERE id = ?').run(annex.relativePath, salesOrder.id);
  return annex;
}

const LEAD_SOURCES = ['Website', 'Referral', 'Cold Call', 'Exhibition', 'Existing Client', 'Advertisement', 'Other'];
const LEAD_STAGES = ['New', 'Quoted', 'Negotiation', 'Won', 'Lost'];
const LOST_REASONS = ['Price', 'Timeline', 'Competitor', 'No Budget', 'No Response', 'Requirement Changed', 'Other'];

router.get('/leads', (req, res) => {
  res.json(db.prepare(`
    SELECT l.*, c.name as client_name, u.full_name as owner_name,
      CAST(julianday('now', 'localtime') - julianday(COALESCE(l.stage_changed_at, l.created_at)) AS INTEGER) as days_in_stage
    FROM leads l
    LEFT JOIN clients c ON c.id = l.client_id LEFT JOIN users u ON u.id = l.owner_id
    ORDER BY l.id DESC
  `).all());
});
router.get('/leads/meta', (req, res) => {
  res.json({ sources: LEAD_SOURCES, stages: LEAD_STAGES, lostReasons: LOST_REASONS });
});
// "Today's Follow-ups" widget/page: activities due today or overdue, not yet
// completed, scoped to the logged-in user's leads (Admin / report.view_all sees all).
router.get('/leads/followups', (req, res) => {
  const seeAll = req.user.role_name === 'Admin' || hasPerm(req.user, 'report.view_all');
  const rows = db.prepare(`
    SELECT a.*, l.client_id, l.owner_id, c.name as client_name, u.full_name as owner_name
    FROM lead_activities a
    JOIN leads l ON l.id = a.lead_id
    LEFT JOIN clients c ON c.id = l.client_id
    LEFT JOIN users u ON u.id = l.owner_id
    WHERE a.completed_at IS NULL AND a.due_date IS NOT NULL AND a.due_date <= ?
      ${seeAll ? '' : 'AND l.owner_id = ?'}
    ORDER BY a.due_date
  `).all(localDateStr(), ...(seeAll ? [] : [req.user.id]));
  res.json(rows);
});
function hasPerm(user, code) {
  if (user.role_name === 'Admin') return true;
  const row = db.prepare(`
    SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
    WHERE rp.role_id = ? AND p.code = ?
  `).get(user.role_id, code);
  return !!row;
}

router.get('/leads/:id', (req, res) => {
  const lead = db.prepare(`
    SELECT l.*, c.name as client_name, u.full_name as owner_name FROM leads l
    LEFT JOIN clients c ON c.id = l.client_id LEFT JOIN users u ON u.id = l.owner_id
    WHERE l.id = ?
  `).get(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Not found' });
  const activities = db.prepare(`
    SELECT a.*, u.full_name as created_by_name FROM lead_activities a
    LEFT JOIN users u ON u.id = a.created_by WHERE a.lead_id = ? ORDER BY a.due_date IS NULL, a.due_date DESC, a.id DESC
  `).all(req.params.id);
  res.json({ lead, activities });
});

router.post('/leads', requirePermission('lead.manage'), (req, res) => {
  const { client_id, enquiry_details, product_interest, expected_value, lead_source } = req.body;
  const info = db.prepare(`
    INSERT INTO leads (client_id, enquiry_details, product_interest, owner_id, expected_value, lead_source, stage_changed_at)
    VALUES (?,?,?,?,?,?,(datetime('now','localtime')))
  `).run(client_id, enquiry_details, product_interest, req.user.id, expected_value || 0, lead_source || null);
  res.json({ id: info.lastInsertRowid });
});

// Stage change (used by both the list view's dropdown and the kanban board's
// drag-and-drop). Moving to Lost requires a reason - the frontend collects
// it via a small prompt before calling this, but we also enforce it here so
// the API itself can never silently set Lost without one.
router.patch('/leads/:id/stage', requirePermission('lead.manage'), (req, res) => {
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Not found' });
  const { stage, lost_reason, lost_reason_detail } = req.body;
  if (!LEAD_STAGES.includes(stage)) return res.status(400).json({ error: 'Invalid stage.' });
  if (stage === 'Lost') {
    if (!lost_reason || !LOST_REASONS.includes(lost_reason)) {
      return res.status(400).json({ error: 'A lost reason is required when moving a lead to Lost.' });
    }
    if (lost_reason === 'Other' && !String(lost_reason_detail || '').trim()) {
      return res.status(400).json({ error: 'Please provide a detail for "Other".' });
    }
    db.prepare(`UPDATE leads SET stage=?, lost_reason=?, lost_reason_detail=?, stage_changed_at=(datetime('now','localtime')) WHERE id=?`)
      .run(stage, lost_reason, lost_reason_detail || null, lead.id);
  } else {
    db.prepare(`UPDATE leads SET stage=?, stage_changed_at=(datetime('now','localtime')) WHERE id=?`).run(stage, lead.id);
  }
  res.json({ ok: true });
});

// ===================== Lead activities / follow-ups =====================

router.get('/leads/:id/activities', (req, res) => {
  res.json(db.prepare(`
    SELECT a.*, u.full_name as created_by_name FROM lead_activities a
    LEFT JOIN users u ON u.id = a.created_by WHERE a.lead_id = ? ORDER BY a.due_date IS NULL, a.due_date DESC, a.id DESC
  `).all(req.params.id));
});
router.post('/leads/:id/activities', requirePermission('lead.manage'), (req, res) => {
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Not found' });
  const { activity_type, notes, due_date, completed } = req.body;
  if (!activity_type) return res.status(400).json({ error: 'activity_type is required' });
  const info = db.prepare(`
    INSERT INTO lead_activities (lead_id, activity_type, notes, due_date, completed_at, created_by)
    VALUES (?,?,?,?,?,?)
  `).run(lead.id, activity_type, notes || null, due_date || null, completed ? localDateTimeStr() : null, req.user.id);
  res.json({ id: info.lastInsertRowid });
});
router.patch('/leads/activities/:activityId/complete', requirePermission('lead.manage'), (req, res) => {
  const a = db.prepare('SELECT * FROM lead_activities WHERE id = ?').get(req.params.activityId);
  if (!a) return res.status(404).json({ error: 'Not found' });
  db.prepare(`UPDATE lead_activities SET completed_at = (datetime('now','localtime')) WHERE id = ?`).run(a.id);
  res.json({ ok: true });
});

// ===================== Sales analytics & targets =====================

router.get('/analytics', requirePermission('lead.manage', 'sales_order.manage', 'report.view_all'), (req, res) => {
  const leads = db.prepare('SELECT * FROM leads').all();
  const stageOrder = ['New', 'Quoted', 'Negotiation', 'Won'];
  // Funnel: a lead counts at a funnel stage if it currently sits there, or
  // has progressed past it (Won counts at every earlier stage; Lost counts
  // only up to the stage it reached before being lost - approximated here
  // as "New" since we don't track intermediate stage history).
  const funnel = stageOrder.map((stage, i) => {
    const atOrPast = leads.filter(l => {
      if (l.stage === 'Won') return true;
      if (l.stage === 'Lost') return i === 0;
      return stageOrder.indexOf(l.stage) >= i;
    });
    return { stage, count: atOrPast.length, value: atOrPast.reduce((a, b) => a + Number(b.expected_value || 0), 0) };
  });
  const conversion = funnel.map((f, i) => {
    if (i === 0) return { ...f, conversion_pct: null };
    const prev = funnel[i - 1];
    return { ...f, conversion_pct: prev.count ? Math.round(1000 * f.count / prev.count) / 10 : null };
  });

  const won = leads.filter(l => l.stage === 'Won');
  const lost = leads.filter(l => l.stage === 'Lost');
  const closed = won.length + lost.length;
  const winRate = closed ? Math.round(1000 * won.length / closed) / 10 : null;

  const cycleDays = won
    .map(l => (new Date(l.stage_changed_at || l.created_at) - new Date(l.created_at)) / 86400000)
    .filter(d => d >= 0);
  const avgCycleDays = cycleDays.length ? Math.round(10 * cycleDays.reduce((a, b) => a + b, 0) / cycleDays.length) / 10 : null;

  const lostReasons = {};
  lost.forEach(l => { const r = l.lost_reason || 'Unspecified'; lostReasons[r] = (lostReasons[r] || 0) + 1; });

  const repPerf = db.prepare(`
    SELECT u.id as owner_id, u.full_name as owner_name,
      COUNT(l.id) as leads_owned,
      SUM(CASE WHEN l.stage='Won' THEN 1 ELSE 0 END) as won_count,
      SUM(CASE WHEN l.stage='Won' THEN l.expected_value ELSE 0 END) as won_value
    FROM users u JOIN leads l ON l.owner_id = u.id
    GROUP BY u.id ORDER BY won_value DESC
  `).all();

  const targets = db.prepare(`
    SELECT t.*, u.full_name as owner_name FROM sales_targets t LEFT JOIN users u ON u.id = t.owner_id
    ORDER BY t.period DESC
  `).all();
  const targetVsAchievement = targets.map(t => {
    const achieved = db.prepare(`
      SELECT COALESCE(SUM(order_value),0) as v FROM sales_orders
      WHERE strftime('%Y-%m', order_date) = ? AND status != 'Cancelled' ${t.owner_id ? 'AND created_by = ?' : ''}
    `).get(...(t.owner_id ? [t.period, t.owner_id] : [t.period])).v;
    return { ...t, achieved_value: achieved, achievement_pct: t.target_value ? Math.round(1000 * achieved / t.target_value) / 10 : null };
  });

  // Achievement is summed from Sales Order values, so it is withheld without so.view_amounts.
  res.json({ funnel: conversion, winRate, avgCycleDays, lostReasons, repPerf, targetVsAchievement: canViewSoAmounts(req.user) ? targetVsAchievement : [] });
});

router.get('/targets', requirePermission('lead.manage', 'sales_order.manage', 'report.view_all'), (req, res) => {
  res.json(db.prepare(`
    SELECT t.*, u.full_name as owner_name FROM sales_targets t LEFT JOIN users u ON u.id = t.owner_id ORDER BY t.period DESC, t.id DESC
  `).all());
});
router.post('/targets', requirePermission('sales_order.manage', 'report.view_all'), (req, res) => {
  const { period, owner_id, target_value } = req.body;
  if (!period || !/^\d{4}-\d{2}$/.test(period)) return res.status(400).json({ error: 'period must be YYYY-MM' });
  const info = db.prepare(`INSERT INTO sales_targets (period, owner_id, target_value, created_by) VALUES (?,?,?,?)`)
    .run(period, owner_id || null, Number(target_value) || 0, req.user.id);
  res.json({ id: info.lastInsertRowid });
});
router.delete('/targets/:id', requirePermission('sales_order.manage', 'report.view_all'), (req, res) => {
  db.prepare('DELETE FROM sales_targets WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

router.get('/orders', (req, res) => {
  const rows = db.prepare(`
    SELECT so.*, c.name as client_name, c.workdrive_folder_url,
      so.order_type as order_type, c.group_id as group_id, cg.name as group_name,
      c.gstin as client_gstin, c.phone as client_phone, c.contact_person as client_contact_person, c.address as client_address,
      (SELECT state FROM client_addresses WHERE client_id = c.id AND address_type = 'Billing' ORDER BY is_default DESC, id LIMIT 1) as client_billing_state,
      (SELECT state_code FROM client_addresses WHERE client_id = c.id AND address_type = 'Billing' ORDER BY is_default DESC, id LIMIT 1) as client_billing_state_code
    FROM sales_orders so JOIN clients c ON c.id = so.client_id LEFT JOIN client_groups cg ON cg.id = c.group_id
    ORDER BY so.id DESC
  `).all();
  // Pending balance for the list filter and the CSV exports: measured from APPROVED dispatches (soPendingExecution -> soDispatchProgress).
  // shipped_summary = per-unit { unit, ordered, shipped (approved dispatches only), balance, awaiting (pending approval) }; [] for an order with no lines.
  res.json(rows.map(o => { const prog = soDispatchProgress(o.id); const p = soPendingExecution(o, prog); return { ...o, pending_execution: p.open, pending_qty: p.qty, pending_value: p.value, shipped_summary: prog.units, shipped_value_total: prog.shipped_value_total, balance_value_total: prog.balance_value_total }; }));
});
// `lines` is optional (Round 2026-10 addition) - an order built without any
// keeps behaving exactly as before (manual order_value, no items row at
// all). When lines are given, order_value is computed as their sum instead
// of trusting whatever the caller passed for it, same "derive, don't trust
// a duplicate" reasoning as every other computed total in this codebase.
router.post('/orders', requirePermission('sales_order.manage'), async (req, res) => {
  const { lead_id, client_id, description, order_value, po_number, po_date } = req.body;
  const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  const seeAmt = canViewSoAmounts(req.user);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.description || !String(l.description).trim()) return res.status(400).json({ error: `Line ${i + 1}: enter a description.` });
    if (!l.quantity || Number(l.quantity) <= 0) return res.status(400).json({ error: `Line ${i + 1}: enter a quantity greater than 0.` });
    if (seeAmt && (l.rate === undefined || l.rate === null || Number(l.rate) < 0)) return res.status(400).json({ error: `Line ${i + 1}: enter a rate.` });
  }
  // Without so.view_amounts any submitted price is ignored: the order is created unpriced (0) for Accounts / Management to fill in.
  const computedValue = !seeAmt ? 0 : lines.length ? lines.reduce((s, l) => s + Number(l.quantity) * Number(l.rate), 0) : order_value;
  const orderNo = 'SO-' + Date.now();
  // Customer PO (2026-10-27) - New Sales Order can now capture this at
  // creation time too, writing the same po_number/po_date/po_status columns
  // the post-creation "Customer PO" panel (PUT /orders/:id/po) already uses -
  // a PO typed here can still be edited/cleared later via that same panel.
  const poNumber = po_number && String(po_number).trim();
  const advancePercent = Math.min(100, Math.max(0, Number(req.body.advance_percent) || 0));
  const predispatchPercent = Math.min(100, Math.max(0, Number(req.body.predispatch_percent) || 0));
  // Payment Terms (2026-10-29) - captured once here, free text, since Sales
  // Orders had no Terms & Conditions/Payment Terms concept at all before
  // this - reused live by every Proforma Invoice generated against this
  // order (see routes/finance.js's proforma-invoices/from-sales-order
  // route), rather than retyped per document.
  const paymentTerms = req.body.payment_terms && String(req.body.payment_terms).trim();
  const orderType = req.body.order_type === undefined || req.body.order_type === '' ? 'Standard' : req.body.order_type;
  if (!SALES_ORDER_TYPES.includes(orderType)) return res.status(400).json({ error: 'Order type must be Standard or Spares.' });
  const info = db.prepare(`
    INSERT INTO sales_orders (order_no, lead_id, client_id, description, order_value, created_by,
      po_status, po_number, po_date, advance_percent, predispatch_percent, payment_terms, order_type)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(orderNo, lead_id || null, client_id, description, computedValue, req.user.id,
    poNumber ? 'Received' : 'Pending', poNumber || null, poNumber ? (po_date || null) : null, advancePercent, predispatchPercent, paymentTerms || null, orderType);
  if (lines.length) {
    const insertItem = db.prepare(`
      INSERT INTO sales_order_items (sales_order_id, item_id, description, hsn_code, quantity, unit, rate, value, gst_rate, sort_order)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    lines.forEach((l, i) => insertItem.run(
      info.lastInsertRowid, l.item_id || null, String(l.description).trim(), l.hsn_code || null,
      Number(l.quantity), l.unit || 'Nos', seeAmt ? Number(l.rate) : 0, seeAmt ? Number(l.quantity) * Number(l.rate) : 0,
      seeAmt && l.gst_rate !== undefined && l.gst_rate !== '' ? Number(l.gst_rate) : 18, i
    ));
  }
  if (lead_id) db.prepare(`UPDATE leads SET stage = 'Won' WHERE id = ?`).run(lead_id);

  const result = { id: info.lastInsertRowid, order_no: orderNo };
  const salesOrder = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(result.id);

  // Same as the offer-confirm flow: stand up the execution queue (project +
  // per-department job cards) and the internal annexure automatically, so
  // every order - whether it came from an offer or was entered directly -
  // ends up with both.
  try {
    const project = ensureProjectForOrder(salesOrder, req.user.id);
    result.projectId = project.id;
  } catch (e) {
    console.error('Project/job-card creation failed:', e);
  }
  try {
    const annex = await ensureAnnexureForOrder(salesOrder);
    result.annexureFile = annex.fileName;
  } catch (e) {
    console.error('Annexure generation failed:', e);
    result.annexureError = e.message;
  }

  res.json(result);
});

const SALES_ORDER_TYPES = ['Standard', 'Spares'];
const SALES_ORDER_STATUSES = ['Confirmed', 'InProduction', 'PartiallyDispatched', 'Dispatched', 'Invoiced', 'Completed', 'Cancelled'];

// Admin one-time cleanup (2026-11-28): close legacy open orders as Completed or Dispatched, one reason for the batch. Status only -
// no cascade to job cards - but a closed order drops out of Pending Execution, Overdue Items / job cards, Upcoming job cards and
// Active Projects (SO_CLOSED_SQL). Orders that are not open are skipped and reported, never an error. One transaction, one
// audit_log row per order (shown in the order's History).
router.post('/orders/bulk-close', requireRole('Admin'), (req, res) => {
  const { status, reason } = req.body || {};
  if (!['Completed', 'Dispatched'].includes(status)) return res.status(400).json({ error: 'Choose Completed or Dispatched.' });
  const why = String(reason || '').trim();
  if (!why) return res.status(400).json({ error: 'A cleanup reason is required.' });
  const ids = [...new Set((Array.isArray(req.body.order_ids) ? req.body.order_ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length) return res.status(400).json({ error: 'Select at least one order.' });
  if (ids.length > 500) return res.status(400).json({ error: 'Close at most 500 orders at a time.' });
  const closed = [], skipped = [];
  db.transaction(() => {
    for (const id of ids) {
      const o = db.prepare('SELECT id, order_no, status FROM sales_orders WHERE id = ?').get(id);
      if (!o) { skipped.push({ id, reason: 'Order not found' }); continue; }
      if (!SO_OPEN_STATUSES.includes(o.status)) { skipped.push({ id, order_no: o.order_no, reason: `Already ${o.status}` }); continue; }
      db.prepare('UPDATE sales_orders SET status = ? WHERE id = ?').run(status, id);
      db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
        .run(req.user.id, 'order_closed', 'sales_order', id, `Status ${o.status} -> ${status} (Admin cleanup). Reason: ${why}`);
      closed.push({ id, order_no: o.order_no, previous_status: o.status });
    }
  })();
  res.json({ ok: true, status, closed, skipped });
});

// Admin-only header edit (2026-11-12) - every other Sales Order action
// (Items, Customer PO, Commercial Terms) was already open to anyone holding
// sales_order.manage, but there was no way at all to correct the order's own
// header fields (Client, Lead, Description, Order Date, Status, and - when
// the order has no line items of its own - the manually-entered Order
// Value) after creation. Folded in alongside the pre-existing Commercial
// Terms fields per the owner's explicit choice, so Admin has one single Edit
// surface rather than three separate ones - the standalone
// PATCH /orders/:id/commercial-terms route stays exactly as it was for
// every other caller, this route just also accepts the same fields.
// Deliberately no status-based lockout (confirmed with the owner) - unlike
// the Admin-only Delete route above, editing a header field is treated as
// an administrative correction, not something downstream activity should
// block.
router.put('/orders/:id', requireRole('Admin'), async (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const {
    client_id, lead_id, description, order_date, order_value, status,
    promised_delivery_date, ld_percentage, ld_cap_percentage, ld_trigger_notes,
    abg_required, abg_percentage, abg_amount, abg_validity_days,
    pbg_required, pbg_percentage, pbg_amount, pbg_validity_days, bg_terms_notes, payment_terms, items, order_type, content, internal_notes,
  } = req.body;
  // Optional line edits (Edit Sales Order popup): validated in full BEFORE anything is written, so a
  // qty below what's already dispatched rejects the whole save instead of half-applying.
  const lineUpdates = [], lineChanges = [];
  if (Array.isArray(items)) {
    for (const l of items) {
      const item = db.prepare('SELECT * FROM sales_order_items WHERE id = ? AND sales_order_id = ?').get(l.id, order.id);
      if (!item) return res.status(400).json({ error: 'A line item in this edit no longer belongs to the order - refresh and try again.' });
      const desc = String(l.description ?? item.description).trim();
      if (!desc) return res.status(400).json({ error: 'Every line needs a description.' });
      // unit_price + flat discount (Offer-style) is what the popup sends; a bare `rate` is taken as the unit price.
      const hasUp = l.unit_price !== undefined && l.unit_price !== null && l.unit_price !== '';
      const check = checkSoLineEdit(order.id, item, lineLabel(desc), { qty: l.quantity, up: hasUp ? l.unit_price : l.rate, disc: hasUp ? l.discount_amount || 0 : undefined, gst: l.gst_rate });
      if (check.error) return res.status(400).json({ error: check.error });
      const { qty, up, disc, gst, taxable, rate: netRate } = check.next;
      if (check.changes.length) lineChanges.push(`${lineLabel(desc)}: ${check.changes.join(', ')}`);
      const txt = (v, old) => (v !== undefined ? (String(v === null ? '' : v).trim() || null) : old);
      lineUpdates.push({ item, desc, qty, rate: netRate, up, disc, taxable, gst, unit: String(l.unit || item.unit || 'Nos').trim() || 'Nos', hsn: l.hsn_code !== undefined ? (String(l.hsn_code).trim() || null) : item.hsn_code,
        item_code: txt(l.item_code, item.item_code), section_title: txt(l.section_title, item.section_title), summary: txt(l.summary, item.summary), remarks: txt(l.remarks, item.remarks) });
    }
  }
  const reason = String(req.body.edit_reason || '').trim();
  if (lineChanges.length && !reason) return res.status(400).json({ error: NEED_REASON });
  if (client_id !== undefined) {
    const client = db.prepare('SELECT id FROM clients WHERE id = ?').get(client_id);
    if (!client) return res.status(400).json({ error: 'Selected customer not found.' });
  }
  if (status !== undefined && !SALES_ORDER_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  if (order_type !== undefined && !SALES_ORDER_TYPES.includes(order_type)) {
    return res.status(400).json({ error: 'Order type must be Standard or Spares.' });
  }
  if (content !== undefined && (content === null || typeof content !== 'object')) return res.status(400).json({ error: 'Invalid content block.' });
  // Admin can override Order Value directly here even when line items exist -
  // it stays as typed until the next item add/edit/delete, at which point
  // recomputeOrderValue() recalculates it from the items again as usual.
  const newOrderValue = order_value !== undefined ? (Number(order_value) || 0) : order.order_value;
  // One transaction for the header, the line edits and the offer-content copy: a failure part-way leaves the order exactly as it was.
  db.transaction(() => {
  db.prepare(`
    UPDATE sales_orders SET
      client_id = ?, lead_id = ?, description = ?, order_date = ?, order_value = ?, status = ?,
      promised_delivery_date = ?, ld_percentage = ?, ld_cap_percentage = ?, ld_trigger_notes = ?,
      abg_required = ?, abg_percentage = ?, abg_amount = ?, abg_validity_days = ?,
      pbg_required = ?, pbg_percentage = ?, pbg_amount = ?, pbg_validity_days = ?, bg_terms_notes = ?, payment_terms = ?, order_type = ?, internal_notes = ?
    WHERE id = ?
  `).run(
    client_id !== undefined ? client_id : order.client_id,
    lead_id !== undefined ? (lead_id || null) : order.lead_id,
    description !== undefined ? description : order.description,
    order_date !== undefined ? (order_date || null) : order.order_date,
    newOrderValue,
    status !== undefined ? status : order.status,
    promised_delivery_date !== undefined ? (promised_delivery_date || null) : order.promised_delivery_date,
    ld_percentage !== undefined ? (ld_percentage || null) : order.ld_percentage,
    ld_cap_percentage !== undefined ? (ld_cap_percentage || null) : order.ld_cap_percentage,
    ld_trigger_notes !== undefined ? (ld_trigger_notes || null) : order.ld_trigger_notes,
    abg_required !== undefined ? (abg_required ? 1 : 0) : order.abg_required,
    abg_percentage !== undefined ? (abg_percentage || null) : order.abg_percentage,
    abg_amount !== undefined ? (abg_amount || null) : order.abg_amount,
    abg_validity_days !== undefined ? (abg_validity_days || null) : order.abg_validity_days,
    pbg_required !== undefined ? (pbg_required ? 1 : 0) : order.pbg_required,
    pbg_percentage !== undefined ? (pbg_percentage || null) : order.pbg_percentage,
    pbg_amount !== undefined ? (pbg_amount || null) : order.pbg_amount,
    pbg_validity_days !== undefined ? (pbg_validity_days || null) : order.pbg_validity_days,
    bg_terms_notes !== undefined ? (bg_terms_notes || null) : order.bg_terms_notes,
    payment_terms !== undefined ? (payment_terms ? String(payment_terms).trim() : null) : order.payment_terms,
    order_type !== undefined ? order_type : order.order_type,
    // Omitted = keep; an explicit blank clears it.
    internal_notes !== undefined ? (String(internal_notes || '').trim() || null) : order.internal_notes,
    order.id
  );
  if (lineUpdates.length) {
    const upd = db.prepare('UPDATE sales_order_items SET description=?, hsn_code=?, quantity=?, unit=?, rate=?, value=?, gst_rate=?, unit_price=?, discount_amount=?, item_code=?, section_title=?, summary=?, remarks=? WHERE id=?');
    lineUpdates.forEach(u => upd.run(u.desc, u.hsn, u.qty, u.unit, u.rate, u.taxable, u.gst, u.up, u.disc, u.item_code, u.section_title, u.summary, u.remarks, u.item.id));
    recomputeOrderValue(order.id, req.user.id, status === undefined || status === order.status);
  }
  if (content) saveOrderContent(db, order, content);
  })();
  recomputePoTermsStatus(db, order.id);
  // Client/Description changes affect what the annexure's own header prints
  // (customer name, subject) - same "don't leave it silently stale" guard
  // every other order-header-changing route already applies.
  await regenerateAnnexureIfUnlocked(order.id);
  logSalesOrderEvent(req.user.id, 'order_edited', req.params.id, lineChanges.length
    ? `${lineChanges.join('; ')}.${orderTotalChange(order.id, order.order_value)} Reason: ${reason}`
    : `Order header edited by Admin.${orderTotalChange(order.id, order.order_value)}`);
  const changedTerms = termsChanges(order, db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(order.id));
  if (changedTerms) logSalesOrderEvent(req.user.id, 'terms_changed', order.id, changedTerms);
  require('../lib/soBgReminders').closeSoBgTodos(); // a cancelled order owes no ABG / PBG
  res.json({ ok: true });
});

// ---- Sales Order line items ----
// Lines can be added/edited after the order is created too (a big project's
// scope is rarely fully known on day one) - the only real restriction is
// that a line already claimed by a dispatch (see lib/soItems.js) can't be
// deleted or shrunk below what's already been dispatched against it.
// A line whose price/quantity is already on a live (not Cancelled) Proforma Invoice, or any line of an order with a live Sales Invoice
// (sales_invoice_items carry no line link, so that one is order-wide), must not be repriced from the order. Returns a reason or null.
function soLinePriceLockReason(orderId, itemId) {
  if (db.prepare(`SELECT 1 FROM proforma_invoice_items pii JOIN proforma_invoices pi ON pi.id = pii.proforma_id WHERE pii.sales_order_item_id = ? AND pi.status != 'Cancelled' LIMIT 1`).get(itemId)) return 'is on a live Proforma Invoice';
  if (db.prepare(`SELECT 1 FROM sales_invoices WHERE sales_order_id = ? AND status != 'Cancelled' LIMIT 1`).get(orderId)) return 'belongs to an order with a live Sales Invoice';
  return null;
}
// One line's edit, checked and described the same way for the Admin popup and the Items panel. `raw` carries only the submitted
// qty / up (unit price) / disc / gst; a blank or missing one keeps the stored value. An untouched price keeps the stored rate and
// value. Returns { error } or { next, changes } - money in `changes` is always written as ₹ / GST x% so history can mask it.
function checkSoLineEdit(orderId, item, label, raw) {
  const has = (v) => v !== undefined && v !== null && v !== '';
  const oldUp = Number(item.unit_price == null ? item.rate : item.unit_price) || 0, oldDisc = Number(item.discount_amount || 0);
  const oldGst = Number(item.gst_rate || 0), oldQty = Number(item.quantity);
  const qty = raw.qty === undefined ? oldQty : Number(raw.qty);
  const up = has(raw.up) ? Number(raw.up) : oldUp, disc = has(raw.disc) ? Number(raw.disc) : oldDisc, gst = has(raw.gst) ? Number(raw.gst) : oldGst;
  const fail = (m) => ({ error: `"${label}": ${m}` });
  if (!(qty > 0 && Number.isFinite(qty))) return fail('enter a quantity greater than 0.');
  if (!(up >= 0 && Number.isFinite(up))) return fail('enter a valid rate.');
  if (!(disc >= 0 && Number.isFinite(disc))) return fail('enter a valid discount.');
  if (!(gst >= 0 && gst <= 100)) return fail('enter a GST rate between 0 and 100.');
  const floor = soLineDispatchedQty(item.id);
  if (qty < floor - 1e-9) return fail(`cannot reduce quantity below ${floor} - that much has already been dispatched against this line.`);
  const differs = (a, b) => Math.abs(a - b) > 1e-6;
  const qtyMoved = differs(qty, oldQty), priceMoved = differs(up, oldUp) || differs(disc, oldDisc), gstMoved = differs(gst, oldGst);
  if (qtyMoved || priceMoved || gstMoved) {
    const lock = soLinePriceLockReason(orderId, item.id);
    if (lock) return fail(`quantity, price, discount and GST can't be changed because this line ${lock}. Cancel that document first.`);
  }
  const taxable = qtyMoved || priceMoved ? Math.max(0, qty * up - disc) : Number(item.value || 0);
  const rate = qtyMoved || priceMoved ? taxable / qty : Number(item.rate || 0);
  const changes = [];
  if (qtyMoved) changes.push(`qty ${oldQty} → ${qty}`);
  if (differs(up, oldUp)) changes.push(`unit price ₹${money(oldUp)} → ₹${money(up)}`);
  if (differs(disc, oldDisc)) changes.push(`discount ₹${money(oldDisc)} → ₹${money(disc)}`);
  if (gstMoved) changes.push(`GST ${oldGst}% → ${gst}%`);
  if (differs(taxable, Number(item.value || 0))) changes.push(`line total ₹${money(item.value)} → ₹${money(taxable)}`);
  return { next: { qty, up, disc, gst, rate, taxable }, changes };
}
const money = (v) => String(Math.round(Number(v || 0) * 100) / 100);
const lineLabel = (d) => String(d || '').split('\n')[0].slice(0, 60);
const orderTotalChange = (orderId, before) => {
  const after = db.prepare('SELECT order_value FROM sales_orders WHERE id = ?').get(orderId).order_value;
  return money(before) === money(after) ? '' : ` Order total (before GST) ₹${money(before)} → ₹${money(after)}.`;
};
const NEED_REASON = 'Enter an Edit reason - it is required when quantity, price, discount or GST % changes.';
// History text for users without so.view_amounts: every amount and GST rate is blanked (quantities stay).
const maskSoHistory = (t) => String(t || '').replace(/₹\s?[\d,]+(\.\d+)?/g, '₹—').replace(/GST [\d.]+% → [\d.]+%/g, 'GST —');

router.get('/orders/:id/items', (req, res) => {
  const items = db.prepare('SELECT * FROM sales_order_items WHERE sales_order_id = ? ORDER BY sort_order, id').all(req.params.id);
  const prog = soDispatchProgress(Number(req.params.id)), byId = new Map(prog.lines.map(l => [l.id, l]));
  const names = soLineNames(db, Number(req.params.id));
  res.json(items.map(it => { const l = byId.get(it.id) || {}; return { ...it, item_name: names.get(it.id) || null, dispatchable_qty: soLineDispatchableQty(it), shipped_qty: l.shipped || 0, balance_qty: l.balance === undefined ? Number(it.quantity) : l.balance, awaiting_qty: l.awaiting || 0, shipped_value: l.shipped_value || 0, balance_value: l.balance_value === undefined ? Number(it.quantity || 0) * Number(it.rate || 0) : l.balance_value, price_lock_reason: soLinePriceLockReason(Number(req.params.id), it.id) }; }));
});
// The editable Offer-content block for the Edit modal (the order's own copy, else the linked offer's rows).
router.get('/orders/:id/content', (req, res) => {
  const so = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!so) return res.status(404).json({ error: 'Not found' });
  const c = orderContent(db, so);
  res.json({ source: c.source, header: c.header, tech_specs: c.techSpecs, bought_out: c.boughtOut, annexure_rows: c.annexures });
});
// Service Requests raised against this order (read-only list for the order panel; no money columns).
router.get('/orders/:id/service-requests', (req, res) => {
  res.json(db.prepare(`SELECT sr.id, sr.sr_no, sr.status, sr.issue_description, sr.scheduled_date, sr.created_at
    FROM service_requests sr WHERE sr.sales_order_id = ? ORDER BY sr.id DESC`).all(req.params.id));
});
// Terms & Conditions + Inclusions / Exclusions / Utilities for the order panel. Scope text always shows; payment rows
// (anything whose key mentions payment / advance / credit, plus the order's own payment_terms) are withheld without so.view_amounts.
const PAYMENT_TERM_KEY = /pay|advance|credit/i;
router.get('/orders/:id/terms-scope', (req, res) => {
  const so = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!so) return res.status(404).json({ error: 'Not found' });
  const c = orderContent(db, so);
  const offer = db.prepare('SELECT id, offer_no FROM offers WHERE sales_order_id = ?').get(so.id);
  const seeAmt = canViewSoAmounts(req.user);
  const terms = offer ? db.prepare('SELECT term_key, term_value FROM offer_terms WHERE offer_id = ? ORDER BY sort_order, id').all(offer.id) : [];
  const h = c.header;
  res.json({
    offer_no: offer ? offer.offer_no : null,
    terms: terms.filter(t => String(t.term_value || '').trim()).map(t => PAYMENT_TERM_KEY.test(t.term_key) && !seeAmt ? { term_key: t.term_key, term_value: null, masked: true } : t),
    // standalone orders (no offer terms) fall back to the order's own payment terms
    payment_terms: !terms.length && so.payment_terms && seeAmt ? so.payment_terms : null,
    payment_terms_masked: !terms.length && !!so.payment_terms && !seeAmt,
    inclusions: h.inclusions, exclusions: h.exclusions, utilities_requirement: h.utilities_requirement, instrument_air_supply: h.instrument_air_supply,
  });
});
// Every line add/edit/delete funnels through here, so it also re-derives the
// dispatch status - raising a qty on a fully dispatched order must flip it back
// to PartiallyDispatched. The Admin header edit passes syncStatus=false when
// Admin explicitly picked a status, so that choice isn't undone.
function recomputeOrderValue(salesOrderId, actorId, syncStatus = true) {
  const total = db.prepare('SELECT COALESCE(SUM(value), 0) as t FROM sales_order_items WHERE sales_order_id = ?').get(salesOrderId).t;
  db.prepare('UPDATE sales_orders SET order_value = ? WHERE id = ?').run(total, salesOrderId);
  if (syncStatus) syncSalesOrderDispatchStatus(salesOrderId, actorId);
}
router.post('/orders/:id/items', requirePermission('sales_order.manage'), async (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const { description, item_id, hsn_code, quantity, unit, rate, gst_rate } = req.body;
  if (!description || !String(description).trim()) return res.status(400).json({ error: 'Enter a description.' });
  if (!(Number(quantity) > 0)) return res.status(400).json({ error: 'Enter a quantity greater than 0.' });
  const seeAmt = canViewSoAmounts(req.user);
  if (seeAmt && (rate === undefined || rate === null || rate === '' || !(Number(rate) >= 0))) return res.status(400).json({ error: 'Enter a rate.' });
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM sales_order_items WHERE sales_order_id = ?').get(order.id).m;
  const lineRate = seeAmt ? Number(rate) : 0;
  const value = Number(quantity) * lineRate;
  const info = db.prepare(`
    INSERT INTO sales_order_items (sales_order_id, item_id, description, hsn_code, quantity, unit, rate, value, gst_rate, sort_order, unit_price, discount_amount)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,0)
  `).run(order.id, item_id || null, String(description).trim(), hsn_code || null, Number(quantity), unit || 'Nos', lineRate, value,
    seeAmt && gst_rate !== undefined && gst_rate !== '' ? Number(gst_rate) : 18, maxSort + 1, lineRate);
  recomputeOrderValue(order.id, req.user.id);
  // Scope Of Supply (for an offer-less order) is sourced live from these
  // rows - previously only the stored annexure .docx generated at order-
  // creation time ever reflected them, so adding/editing/removing a line
  // afterward silently left it stale with no prompt to regenerate (the
  // exact same class of gap the 2026-10-10 PO No/Date fix closed).
  await regenerateAnnexureIfUnlocked(order.id);
  logSalesOrderEvent(req.user.id, 'item_added', req.params.id, `${lineLabel(description)}: qty ${Number(quantity)}, unit price ₹${money(lineRate)}.${orderTotalChange(order.id, order.order_value)}`);
  res.json({ id: info.lastInsertRowid });
});
router.put('/orders/:id/items/:itemId', requirePermission('sales_order.manage'), async (req, res) => {
  const item = db.prepare('SELECT * FROM sales_order_items WHERE id = ? AND sales_order_id = ?').get(req.params.itemId, req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  const { description, hsn_code, quantity, unit } = req.body;
  if (description !== undefined && !String(description).trim()) return res.status(400).json({ error: 'Enter a description.' });
  // Without so.view_amounts a submitted rate / GST rate is ignored, so a masked form can never overwrite the stored price.
  const seeAmt = canViewSoAmounts(req.user);
  const rate = seeAmt ? req.body.rate : undefined;
  if (rate === '') return res.status(400).json({ error: 'Enter a rate.' });
  const label = lineLabel(description !== undefined ? description : item.description);
  // The panel edits the net rate, so a changed rate or qty resets the offer-style unit price / flat discount pair to match.
  const moved = (v, old) => v !== undefined && !(Math.abs(Number(v) - Number(old || 0)) <= 1e-6);
  const repriced = moved(quantity, item.quantity) || moved(rate, item.rate);
  const check = checkSoLineEdit(req.params.id, item, label, {
    qty: quantity, up: repriced ? (rate !== undefined ? rate : item.rate) : undefined, disc: repriced ? 0 : undefined, gst: seeAmt ? req.body.gst_rate : undefined,
  });
  if (check.error) return res.status(400).json({ error: check.error });
  const reason = String(req.body.edit_reason || '').trim();
  if (check.changes.length && !reason) return res.status(400).json({ error: NEED_REASON });
  const n = check.next, before = db.prepare('SELECT order_value FROM sales_orders WHERE id = ?').get(item.sales_order_id).order_value;
  db.prepare(`
    UPDATE sales_order_items SET description=?, hsn_code=?, quantity=?, unit=?, rate=?, value=?, gst_rate=?${repriced ? ', unit_price=?, discount_amount=0' : ''} WHERE id=?
  `).run(
    description !== undefined ? String(description).trim() : item.description, hsn_code !== undefined ? (hsn_code || null) : item.hsn_code,
    n.qty, unit !== undefined ? unit : item.unit, n.rate, n.taxable, n.gst, ...(repriced ? [n.up] : []), item.id
  );
  recomputeOrderValue(item.sales_order_id, req.user.id);
  await regenerateAnnexureIfUnlocked(item.sales_order_id);
  logSalesOrderEvent(req.user.id, 'item_edited', req.params.id, check.changes.length
    ? `${label}: ${check.changes.join(', ')}.${orderTotalChange(item.sales_order_id, before)} Reason: ${reason}`
    : `${label}: description, unit or HSN edited.`);
  res.json({ ok: true });
});
router.delete('/orders/:id/items/:itemId', requirePermission('sales_order.manage'), async (req, res) => {
  const item = db.prepare('SELECT * FROM sales_order_items WHERE id = ? AND sales_order_id = ?').get(req.params.itemId, req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (soLineDispatchableQty(item) < item.quantity) {
    return res.status(400).json({ error: 'This line already has a dispatch against it and cannot be removed.' });
  }
  const lock = soLinePriceLockReason(req.params.id, item.id);
  if (lock) return res.status(400).json({ error: `This line can't be removed because it ${lock}. Cancel that document first.` });
  if (db.prepare('SELECT 1 FROM fg_dispatch_items WHERE sales_order_item_id = ?').get(item.id)) {
    return res.status(400).json({ error: 'This line is on a rejected or cancelled FG Dispatch and cannot be removed. Reduce its quantity instead.' });
  }
  const before = db.prepare('SELECT order_value FROM sales_orders WHERE id = ?').get(item.sales_order_id).order_value;
  db.transaction(() => {
    db.prepare('UPDATE proforma_invoice_items SET sales_order_item_id = NULL WHERE sales_order_item_id = ?').run(item.id); // cancelled proformas only, by the lock above
    db.prepare('DELETE FROM sales_order_items WHERE id = ?').run(item.id);
  })();
  recomputeOrderValue(item.sales_order_id, req.user.id);
  await regenerateAnnexureIfUnlocked(item.sales_order_id);
  logSalesOrderEvent(req.user.id, 'item_deleted', req.params.id, `${lineLabel(item.description)}: qty ${item.quantity}, line total ₹${money(item.value)}.${orderTotalChange(item.sales_order_id, before)}`);
  res.json({ ok: true });
});

// Tables this route itself deletes alongside the order/project/job cards -
// their own rows carry no meaning once the parent they belong to is gone.
// Everything else with a live foreign key into sales_orders/projects/
// job_cards is real business activity and blocks the delete instead - see
// findForeignKeyBlockers() below, which discovers that set generically via
// sqlite's own PRAGMA foreign_key_list rather than a hand-maintained list.
// 2026-11-11 root cause: the hand-maintained version of this route had
// fallen behind several newer features (Site Visits, Customer
// Communications, Material Requisitions, Stock Movements, Service Requests,
// Challans, Purchase Requests, job_card_comments, job_card_dependencies) -
// none of their FKs into these 3 tables were ever added to either the
// cascade-delete set or the blockers list, so a real order with any of that
// activity against it threw a raw, uncaught "FOREIGN KEY constraint failed"
// (surfaced to the user as a bare "Something went wrong"/"Request failed")
// the instant any of those FKs had a matching row - exactly the same bug
// class already hit once this same day for sales_order_items specifically.
const ORDER_DELETE_CASCADE_TABLES = ['job_card_attachments', 'job_card_comments', 'job_card_dependencies', 'job_cards', 'order_confirmations', 'annexure_reviews', 'sales_order_items', 'proforma_invoices', 'sales_invoices', 'foc_requests', 'service_requests', 'sales_order_tech_specs', 'sales_order_bought_out_items', 'sales_order_annexure_rows'];

// Every child document type below has its own "this never actually
// happened" terminal status (set via its own cancel/reject route) that must
// NOT count as real activity blocking a Sales Order delete - same reasoning
// order_confirmations/annexure_reviews already apply via their own
// locked/status check just below. Each is excluded from the generic FK scan
// (added to ORDER_DELETE_CASCADE_TABLES above) and given this explicit,
// status-aware check instead; `cascadeFirst` names any child table that has
// its own hard FK into it with no ON DELETE CASCADE, which must be deleted
// before the row itself once a delete is allowed to proceed (see the
// delete transaction below). Audited 2026-11-20 after Proforma Invoice hit
// this exact bug (SO-1794373108479) - fg_dispatches/sale_rejection_mrns/
// sales_returns carry the identical gap (each has a real Cancelled/Rejected
// terminal status too) but were deliberately left out of this round: unlike
// these two, they have their own further child rows (fg_dispatch_items,
// stock_movements already posted for a Sales Return's 'Good' lines, a
// Sales Credit Note/FOC Replacement spawned off an MRN's own resolution)
// that would need a materially more careful cascade to get right - tracked
// as a known follow-up, not silently left broken.
const SALES_ORDER_STATUS_AWARE_CHILDREN = [
  { table: 'sales_invoices', label: 'Sales Invoice', nonBlockingStatuses: ['Cancelled'], cascadeFirst: 'sales_invoice_items', cascadeFk: 'invoice_id' },
  { table: 'foc_requests', label: 'FOC Request', nonBlockingStatuses: ['Rejected'] },
  // A Rejected SR never happened; it is only UNLINKED on order delete (its history stays), never deleted. Any other SR is real activity.
  { table: 'service_requests', label: 'Service Request', nonBlockingStatuses: ['Rejected'], unlink: true },
];

// A few tables' names contain acronyms that Title-Case alone mangles
// (fg_dispatches -> "Fg Dispatches", foc_requests -> "Foc Requests") -
// corrected here rather than generalizing the whole function, since this
// is the only spot in the app that turns a table name into user-facing text.
const TABLE_NAME_OVERRIDES = { fg: 'FG', foc: 'FOC', mrns: 'MRNs' };
function prettifyTableName(t) {
  return t.replace(/_/g, ' ').replace(/\b\w+\b/g, w => TABLE_NAME_OVERRIDES[w.toLowerCase()] || (w.charAt(0).toUpperCase() + w.slice(1)));
}

// Every table (other than `exclude`) carrying a live foreign key into
// `targetTable(id)`, with at least one row whose FK column value is in
// `ids` - table/column names come from sqlite's own schema introspection
// (PRAGMA foreign_key_list), never from request input, so interpolating
// them directly into SQL here is safe.
function findForeignKeyBlockers(targetTable, ids, exclude) {
  if (!ids.length) return [];
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map(r => r.name);
  const placeholders = ids.map(() => '?').join(',');
  const blockers = [];
  for (const t of tables) {
    if (exclude.includes(t)) continue;
    const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
    for (const fk of fks) {
      if (fk.table !== targetTable) continue;
      const n = db.prepare(`SELECT COUNT(*) as n FROM ${t} WHERE ${fk.from} IN (${placeholders})`).get(...ids).n;
      if (n > 0) blockers.push([prettifyTableName(t), n]);
    }
  }
  return blockers;
}

// Every real record raised against an order (the polymorphic Bank Guarantee / Payment Milestone, the FK scan, live review documents, live
// proforma / invoice ...). Returns the de-duplicated labels, [] when nothing blocks. Shared by DELETE /orders/:id and the Admin test cleanup.
// Sub-Projects come first, so deleting in this order never trips the parent foreign key.
const orderProjects = (orderId) => db.prepare('SELECT * FROM projects WHERE sales_order_id = ? ORDER BY parent_project_id IS NULL, id').all(orderId);
function orderDeleteBlockers(order, projects, jobCardIds) {
  // Bank Guarantee / Payment Milestone are polymorphic (order_type/order_id
  // covering both SO and PO) with no real FK on order_id, so they're invisible
  // to findForeignKeyBlockers() and need their own explicit check, same as
  // always; everything else is discovered generically.
  const blockers = [
    ['Bank Guarantee', db.prepare(`SELECT COUNT(*) as n FROM bank_guarantees WHERE order_type = 'SO' AND order_id = ?`).get(order.id).n],
    ['Payment Milestone', db.prepare(`SELECT COUNT(*) as n FROM payment_milestones WHERE order_type = 'SO' AND order_id = ?`).get(order.id).n],
    ...findForeignKeyBlockers('sales_orders', [order.id], [...ORDER_DELETE_CASCADE_TABLES, 'projects', 'offers']),
  ].filter(([, n]) => n > 0);
  if (projects.length) {
    // 'projects' itself is the Sub-Project link, removed along with its parent.
    blockers.push(...findForeignKeyBlockers('projects', projects.map(p => p.id), [...ORDER_DELETE_CASCADE_TABLES, 'projects']).filter(([, n]) => n > 0));
    if (jobCardIds.length) {
      blockers.push(...findForeignKeyBlockers('job_cards', jobCardIds, ORDER_DELETE_CASCADE_TABLES).filter(([, n]) => n > 0));
    }
  }
  // Draft and Rejected are both genuinely no-activity states here (freely
  // editable/resubmittable, locked=0, per lib/reviewWorkflow.js's own state
  // machine - a Rejected review was bounced back and never approved, same
  // as never having been submitted at all) - only a review someone is
  // actually waiting on (PendingApproval) or one that's been formally
  // signed off (Approved/locked) represents real activity worth blocking
  // delete over. Previously any non-Draft status blocked, which wrongly
  // caught Rejected too.
  const oc = db.prepare('SELECT status, locked FROM order_confirmations WHERE sales_order_id = ?').get(order.id);
  if (oc && (oc.status === 'PendingApproval' || oc.locked)) blockers.push(['Order Confirmation letter', 1]);
  const ar = db.prepare('SELECT status, locked FROM annexure_reviews WHERE sales_order_id = ?').get(order.id);
  if (ar && (ar.status === 'PendingApproval' || ar.locked)) blockers.push(['Annexure review', 1]);
  // Proforma Invoice is excluded from the generic FK scan above (added to
  // ORDER_DELETE_CASCADE_TABLES) so it can get the same status-aware
  // treatment order_confirmations/annexure_reviews already have - a
  // Cancelled proforma was never actually paid/received and represents no
  // real activity (same "never happened" reasoning that status already
  // carries everywhere else in this app), so it must not block a delete the
  // way a live Draft/Received one correctly still does.
  const livePiCount = db.prepare(`SELECT COUNT(*) as n FROM proforma_invoices WHERE sales_order_id = ? AND status != 'Cancelled'`).get(order.id).n;
  if (livePiCount > 0) blockers.push(['Proforma Invoice', livePiCount]);
  for (const { table, label, nonBlockingStatuses } of SALES_ORDER_STATUS_AWARE_CHILDREN) {
    const placeholders = nonBlockingStatuses.map(() => '?').join(',');
    const n = db.prepare(`SELECT COUNT(*) as n FROM ${table} WHERE sales_order_id = ? AND status NOT IN (${placeholders})`).get(order.id, ...nonBlockingStatuses).n;
    if (n > 0) blockers.push([label, n]);
  }
  // A Cancelled sales_invoice is otherwise non-blocking (see above), but
  // payment_receipts.sales_invoice_id/sales_credit_notes.sales_invoice_id
  // are both nullable FKs into it with no ON DELETE CASCADE - neither is
  // reachable via the generic sales_orders-level FK scan (they reference
  // sales_invoices, not sales_orders, directly), so a payment or credit
  // note recorded against an invoice before it was cancelled would
  // otherwise throw a raw FK error the moment the cascade below tried to
  // delete that invoice row. Both represent genuine, real-money financial
  // records that must never be silently deleted - so this blocks instead
  // of cascading, regardless of the invoice's own Cancelled status.
  const invoiceIds = db.prepare('SELECT id FROM sales_invoices WHERE sales_order_id = ?').all(order.id).map(r => r.id);
  if (invoiceIds.length) {
    const ph = invoiceIds.map(() => '?').join(',');
    const prCount = db.prepare(`SELECT COUNT(*) as n FROM payment_receipts WHERE sales_invoice_id IN (${ph})`).get(...invoiceIds).n;
    if (prCount > 0) blockers.push(['Payment Receipt', prCount]);
    const scnCount = db.prepare(`SELECT COUNT(*) as n FROM sales_credit_notes WHERE sales_invoice_id IN (${ph})`).get(...invoiceIds).n;
    if (scnCount > 0) blockers.push(['Sales Credit Note', scnCount]);
  }
  return [...new Set(blockers.map(([label]) => label))];
}

// The delete itself - the caller wraps it in a transaction (the test cleanup adds its audit row inside the same one).
function runOrderDelete(order, projects) {
  // Every row left in these tables at this point is already in one of its
  // own nonBlockingStatuses (the check above already refused the delete
  // otherwise) - a child table with its own hard FK (cascadeFirst) has to
  // go first, same reasoning as proforma_invoice_items below. Must run
  // BEFORE the project is deleted further down: foc_requests carries its
  // own project_id FK (caught live - deleting the project first while a
  // Rejected foc_requests row still pointed at it threw a raw "FOREIGN
  // KEY constraint failed" instead of succeeding), and a future addition
  // to this list could carry the same risk, so this whole cascade is
  // ordered ahead of it on principle, not just for the one table that
  // happens to need it today.
  for (const { table, cascadeFirst, cascadeFk, unlink } of SALES_ORDER_STATUS_AWARE_CHILDREN) {
    if (unlink) { db.prepare(`UPDATE ${table} SET sales_order_id = NULL WHERE sales_order_id = ?`).run(order.id); continue; }
    if (cascadeFirst) {
      db.prepare(`DELETE FROM ${cascadeFirst} WHERE ${cascadeFk} IN (SELECT id FROM ${table} WHERE sales_order_id = ?)`).run(order.id);
    }
    db.prepare(`DELETE FROM ${table} WHERE sales_order_id = ?`).run(order.id);
  }
  for (const project of projects) {
    db.prepare(`DELETE FROM job_card_attachments WHERE job_card_id IN (SELECT id FROM job_cards WHERE project_id = ?)`).run(project.id);
    db.prepare(`DELETE FROM job_card_comments WHERE job_card_id IN (SELECT id FROM job_cards WHERE project_id = ?)`).run(project.id);
    db.prepare(`DELETE FROM job_card_dependencies WHERE job_card_id IN (SELECT id FROM job_cards WHERE project_id = ?) OR depends_on_id IN (SELECT id FROM job_cards WHERE project_id = ?)`).run(project.id, project.id);
    db.prepare('DELETE FROM job_cards WHERE project_id = ?').run(project.id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
  }
  db.prepare('DELETE FROM order_confirmations WHERE sales_order_id = ?').run(order.id);
  db.prepare('DELETE FROM annexure_reviews WHERE sales_order_id = ?').run(order.id);
  // Every proforma_invoices row left at this point is Cancelled (the
  // blockers check above already refused the delete if any live one
  // exists) - proforma_invoice_items has its own hard FK into
  // proforma_invoices with no ON DELETE CASCADE, so it has to go first.
  // This whole pair must also run BEFORE sales_order_items below:
  // proforma_invoice_items.sales_order_item_id (added 2026-10-27, for a
  // proforma line generated by ticking a specific order line) is its own
  // nullable FK straight into sales_order_items - caught live (deleting
  // sales_order_items first while a Cancelled proforma's own items still
  // pointed at those rows threw a raw "FOREIGN KEY constraint failed"
  // against SO-1794373108479, the exact order this whole area was
  // already being audited over) - same "a child two hops from the order
  // itself is invisible to the generic scan" lesson the
  // payment_receipts/sales_credit_notes guard above already represents,
  // just missed here because this pair predates SALES_ORDER_STATUS_AWARE_
  // CHILDREN and was never folded into it.
  db.prepare(`DELETE FROM proforma_invoice_items WHERE proforma_id IN (SELECT id FROM proforma_invoices WHERE sales_order_id = ?)`).run(order.id);
  db.prepare('DELETE FROM proforma_invoices WHERE sales_order_id = ?').run(order.id);
  // sales_order_items.sales_order_id is a NOT NULL FK with no ON DELETE
  // CASCADE - the blockers check above already confirmed no FG Dispatch
  // (the only other table with a hard FK into these rows, via
  // fg_dispatch_items) exists, so these lines are genuinely orphaned once
  // the order itself goes and can be removed outright.
  for (const t of ['sales_order_tech_specs', 'sales_order_bought_out_items', 'sales_order_annexure_rows']) db.prepare(`DELETE FROM ${t} WHERE sales_order_id = ?`).run(order.id);
  db.prepare('DELETE FROM sales_order_items WHERE sales_order_id = ?').run(order.id);
  // If this order came from a confirmed offer, undo that conversion so the
  // offer becomes a normal, editable Sent offer again rather than being
  // left locked and pointing at a sales order that no longer exists.
  const offer = db.prepare('SELECT id FROM offers WHERE sales_order_id = ?').get(order.id);
  if (offer) {
    db.prepare(`
      UPDATE offers SET status = 'Sent', sales_order_id = NULL, locked = 0, locked_at = NULL, locked_reason = NULL, updated_at = (datetime('now','localtime'))
      WHERE id = ?
    `).run(offer.id);
  }
  db.prepare('DELETE FROM sales_orders WHERE id = ?').run(order.id);
}

// Admin-only permanent delete, for cleaning up an order that was created by
// mistake before any real work happened on it. Every order gets a project +
// job cards (and usually an order-confirmation/annexure review pair)
// automatically the moment it's created - see ensureProjectForOrder above -
// so their mere existence isn't a sign of real progress; what actually
// blocks deletion is any of that scaffolding having moved past its
// untouched starting state, or any genuinely separate document (invoice,
// BG, milestone, FOC request, dispatch, service request, material
// requisition, ...) having been raised against this order/project.
router.delete('/orders/:id', requireRole('Admin'), (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  if (order.status !== 'Confirmed') {
    return res.status(400).json({ error: `This order has moved to ${order.status} - only a Confirmed order with nothing built on it yet can be deleted.` });
  }
  const projects = orderProjects(order.id);
  let jobCardIds = [];
  for (const project of projects) {
    // Excluding a stage (status = 'NotApplicable') is a planning decision,
    // not production activity - it must not itself count as "started" here,
    // or excluding even one stage would wrongly block deleting an order
    // nothing has actually been built against yet.
    const startedJobCard = db.prepare(`
      SELECT id FROM job_cards WHERE project_id = ? AND ((status != 'Pending' AND status != 'NotApplicable') OR started_at IS NOT NULL) LIMIT 1
    `).get(project.id);
    if (startedJobCard) {
      return res.status(400).json({ error: 'Production has already started on this order (at least one job card is in progress or further along) and it cannot be deleted.' });
    }
    jobCardIds.push(...db.prepare('SELECT id FROM job_cards WHERE project_id = ?').all(project.id).map(r => r.id));
  }
  const labels = orderDeleteBlockers(order, projects, jobCardIds);
  if (labels.length) {
    return res.status(400).json({ error: `This order already has real activity against it (${labels.join(', ')}) and cannot be deleted.` });
  }
  db.transaction(() => runOrderDelete(order, projects))();
  res.json({ ok: true });
});

// Admin "Delete Test Order" (2026-11-28): the escape hatch for an order that was only ever a test, even if its job cards were
// started (the strict delete above refuses that). Refuses on any FG dispatch row, live Proforma / Tax Invoice or other real record
// (named in the 400, with a pointer to Mark as Closed) and on Dispatched / Invoiced / Completed orders. One transaction, audit row inside.
router.delete('/orders/:id/test-cleanup', requireRole('Admin'), (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) return res.status(400).json({ error: 'A reason is required to delete a test order.' });
  if (['Dispatched', 'Invoiced', 'Completed'].includes(order.status)) {
    return res.status(400).json({ error: `This order is ${order.status} - use Mark as Closed instead of deleting it.` });
  }
  const projects = orderProjects(order.id);
  const jobCardIds = projects.flatMap(p => db.prepare('SELECT id FROM job_cards WHERE project_id = ?').all(p.id).map(r => r.id));
  const labels = orderDeleteBlockers(order, projects, jobCardIds);
  if (labels.length) {
    return res.status(400).json({ error: `This order has real activity against it (${labels.join(', ')}) and cannot be deleted as a test order - use Mark as Closed instead.` });
  }
  db.transaction(() => {
    runOrderDelete(order, projects);
    db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
      .run(req.user.id, 'test_order_deleted', 'sales_order', order.id,
        `Deleted test order ${order.order_no} (status ${order.status}${projects.length ? `, project ${projects.map(p => p.project_code).join(', ')} with ${jobCardIds.length} job card(s)` : ''}). Reason: ${reason}`);
  })();
  res.json({ ok: true, order_no: order.order_no });
});

// Order type (2026-11-29): a small PATCH so Sales users with sales_order.manage can correct Standard/Spares without Admin's full edit.
// Registered before any /orders/:id literal siblings that could shadow it (none share this suffix).
router.patch('/orders/:id/order-type', requirePermission('sales_order.manage'), (req, res) => {
  const order = db.prepare('SELECT id, order_type FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const t = req.body && req.body.order_type;
  if (!SALES_ORDER_TYPES.includes(t)) return res.status(400).json({ error: 'Order type must be Standard or Spares.' });
  if (t !== order.order_type) {
    db.prepare('UPDATE sales_orders SET order_type = ? WHERE id = ?').run(t, order.id);
    logSalesOrderEvent(req.user.id, 'order_edited', req.params.id, `Order type changed from ${order.order_type} to ${t}.`);
  }
  res.json({ ok: true, order_type: t });
});

// Commercial terms (Round 16): promised delivery date + LD clause, plus
// (Round 28) Bank Guarantee terms - whether an Advance/Performance BG is
// required, its percentage/flat amount, and how many days of validity it
// needs from issue. Kept as a lightweight PATCH so it can be filled in any
// time after order creation, not just at entry.
router.patch('/orders/:id/commercial-terms', requirePermission('sales_order.manage'), (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const {
    promised_delivery_date, ld_percentage, ld_cap_percentage, ld_trigger_notes,
    abg_required, abg_percentage, abg_validity_days,
    pbg_required, pbg_percentage, pbg_validity_days, bg_terms_notes, payment_terms,
  } = req.body;
  // BG amounts are SO money: without so.view_amounts the stored value is kept whatever the (masked) form sent.
  const seeAmt = canViewSoAmounts(req.user);
  const abg_amount = seeAmt ? req.body.abg_amount : order.abg_amount;
  const pbg_amount = seeAmt ? req.body.pbg_amount : order.pbg_amount;
  db.prepare(`
    UPDATE sales_orders SET promised_delivery_date = ?, ld_percentage = ?, ld_cap_percentage = ?, ld_trigger_notes = ?,
      abg_required = ?, abg_percentage = ?, abg_amount = ?, abg_validity_days = ?,
      pbg_required = ?, pbg_percentage = ?, pbg_amount = ?, pbg_validity_days = ?, bg_terms_notes = ?, payment_terms = ?
    WHERE id = ?
  `).run(promised_delivery_date || null, ld_percentage || null, ld_cap_percentage || null, ld_trigger_notes || null,
    abg_required ? 1 : 0, abg_percentage || null, abg_amount || null, abg_validity_days || null,
    pbg_required ? 1 : 0, pbg_percentage || null, pbg_amount || null, pbg_validity_days || null, bg_terms_notes || null,
    payment_terms ? String(payment_terms).trim() : null,
    req.params.id);
  // Our own side of the terms just changed - re-check against whatever PO
  // is already on file rather than leaving a stale comparison in place.
  recomputePoTermsStatus(db, req.params.id);
  const changed = termsChanges(order, db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(order.id));
  if (changed) logSalesOrderEvent(req.user.id, 'terms_changed', order.id, changed);
  res.json({ ok: true });
});

// ===================== Customer PO capture + cross-check =====================
// Not every order comes with a formal customer PO - po_status lets that be
// stated explicitly (NotProvided) so the order runs on its own terms (which
// trace back to the confirmed offer) with no gate in effect, rather than
// leaving po_terms_status permanently unresolved. Received logs the PO's own
// stated terms and diffs them against the fields above - see lib/poTerms.js.
// The annexure's header prints the customer's PO No/Date (see
// lib/annexureDocx.js) straight off the sales_orders row, but the file
// itself is only ever (re)built by an explicit call to
// ensureAnnexureForOrder() - recording or clearing the PO here otherwise
// left whatever annexure was already on disk (typically generated at order-
// creation time, before any PO existed) silently stale forever, with no
// prompt to regenerate it. Same guard the manual "Regenerate Annexure"
// button already enforces: skip quietly (never fail the PO save over it)
// once the annexure review is Approved/locked or still PendingApproval -
// an unlock-for-revision or a reject is how to get a fresh one in that case.
// Also skips when the current file is a manual upload (annexure_is_manual) -
// 2026-11-13: this call fires from several incidental order-edit routes
// (Customer PO save, line-item add/edit/delete, the Admin Sales Order Edit),
// and before this flag existed any one of those silently overwrote a
// deliberately-uploaded replacement file the moment a review was unlocked
// for revision (which clears locked/PendingApproval precisely so it CAN be
// edited) - discarding the upload with no warning. The explicit "Regenerate
// Annexure" button (ensureAnnexureForOrder called directly, not through this
// function) still always wins, since that's a deliberate "give me the live-
// data version" action.
async function regenerateAnnexureIfUnlocked(salesOrderId) {
  const order = db.prepare('SELECT annexure_is_manual FROM sales_orders WHERE id = ?').get(salesOrderId);
  if (order && order.annexure_is_manual) return;
  const review = db.prepare('SELECT locked, status FROM annexure_reviews WHERE sales_order_id = ?').get(salesOrderId);
  if (review && (review.locked || review.status === 'PendingApproval')) return;
  try {
    const salesOrder = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(salesOrderId);
    await ensureAnnexureForOrder(salesOrder);
  } catch (e) {
    console.error('Annexure auto-regeneration after PO update failed:', e);
  }
}

router.put('/orders/:id/po', requirePermission('sales_order.manage'), async (req, res) => {
  const order = db.prepare('SELECT id, po_abg_amount, po_pbg_amount FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const { po_status } = req.body;
  if (!['NotProvided', 'Received'].includes(po_status)) {
    return res.status(400).json({ error: 'po_status must be NotProvided or Received.' });
  }
  if (po_status === 'NotProvided') {
    db.prepare(`
      UPDATE sales_orders SET po_status = 'NotProvided', po_number = NULL, po_date = NULL, po_delivery_date = NULL,
        po_ld_percentage = NULL, po_ld_cap_percentage = NULL,
        po_abg_required = 0, po_abg_percentage = NULL, po_abg_amount = NULL, po_abg_validity_days = NULL,
        po_pbg_required = 0, po_pbg_percentage = NULL, po_pbg_amount = NULL, po_pbg_validity_days = NULL
      WHERE id = ?
    `).run(order.id);
    const result = recomputePoTermsStatus(db, order.id);
    await regenerateAnnexureIfUnlocked(order.id);
    return res.json({ ok: true, ...result });
  }
  const {
    po_number, po_date, po_delivery_date, po_ld_percentage, po_ld_cap_percentage,
    po_abg_required, po_abg_percentage, po_abg_validity_days,
    po_pbg_required, po_pbg_percentage, po_pbg_validity_days,
  } = req.body;
  // PO BG amounts are SO money: kept as stored when the user lacks so.view_amounts (the masked form sends null).
  const seeAmt = canViewSoAmounts(req.user);
  const po_abg_amount = seeAmt ? req.body.po_abg_amount : order.po_abg_amount;
  const po_pbg_amount = seeAmt ? req.body.po_pbg_amount : order.po_pbg_amount;
  if (!po_number) return res.status(400).json({ error: "Enter the customer's PO number." });
  db.prepare(`
    UPDATE sales_orders SET po_status = 'Received', po_number = ?, po_date = ?, po_delivery_date = ?,
      po_ld_percentage = ?, po_ld_cap_percentage = ?,
      po_abg_required = ?, po_abg_percentage = ?, po_abg_amount = ?, po_abg_validity_days = ?,
      po_pbg_required = ?, po_pbg_percentage = ?, po_pbg_amount = ?, po_pbg_validity_days = ?
    WHERE id = ?
  `).run(po_number, po_date || null, po_delivery_date || null, po_ld_percentage || null, po_ld_cap_percentage || null,
    po_abg_required ? 1 : 0, po_abg_percentage || null, po_abg_amount || null, po_abg_validity_days || null,
    po_pbg_required ? 1 : 0, po_pbg_percentage || null, po_pbg_amount || null, po_pbg_validity_days || null,
    order.id);
  const result = recomputePoTermsStatus(db, order.id);
  await regenerateAnnexureIfUnlocked(order.id);
  logSalesOrderEvent(req.user.id, 'po_updated', req.params.id, 'Customer PO details updated.');
  res.json({ ok: true, ...result });
});

// Accepts the customer's PO terms as our own - overwrites the SO's own
// commercial terms with whatever was logged from the PO, which by
// definition clears the mismatch (nothing left to differ). Distinct from
// acknowledge-mismatch below: this changes our records to match the
// customer's; that one keeps our records as-is and just accepts the gap.
router.post('/orders/:id/po/accept-po-terms', requirePermission('sales_order.manage'), (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  if (order.po_status !== 'Received') return res.status(400).json({ error: 'No customer PO is on file for this order.' });
  db.prepare(`
    UPDATE sales_orders SET promised_delivery_date = po_delivery_date, ld_percentage = po_ld_percentage, ld_cap_percentage = po_ld_cap_percentage,
      abg_required = po_abg_required, abg_percentage = po_abg_percentage, abg_amount = po_abg_amount, abg_validity_days = po_abg_validity_days,
      pbg_required = po_pbg_required, pbg_percentage = po_pbg_percentage, pbg_amount = po_pbg_amount, pbg_validity_days = po_pbg_validity_days
    WHERE id = ?
  `).run(order.id);
  const result = recomputePoTermsStatus(db, order.id);
  db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)`)
    .run(req.user.id, 'po_terms_accepted', 'sales_order', order.id, `Accepted customer PO ${order.po_number}'s terms as the order's own terms. ${termsChanges(order, db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(order.id))}`.trim());
  res.json({ ok: true, ...result });
});

// Accepts a mismatch as-is (e.g. the discrepancy was negotiated over a call
// and isn't going to be reflected in either record) - clears the block
// without changing either side's terms. A mandatory reason, audit-logged,
// same escape-hatch pattern as offer unlock.
router.post('/orders/:id/po/acknowledge-mismatch', requirePermission('sales_order.manage'), (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  if (order.po_terms_status !== 'MismatchPending') return res.status(400).json({ error: 'No pending mismatch to acknowledge.' });
  const reason = String((req.body && req.body.reason) || '').trim();
  if (!reason) return res.status(400).json({ error: 'Enter a reason for acknowledging this mismatch.' });
  db.prepare(`
    UPDATE sales_orders SET po_terms_status = 'MismatchAcknowledged', po_terms_resolution_notes = ?, po_terms_resolved_by = ?, po_terms_resolved_at = (datetime('now','localtime'))
    WHERE id = ?
  `).run(reason, req.user.id, order.id);
  db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)`)
    .run(req.user.id, 'po_terms_mismatch_acknowledged', 'sales_order', order.id, reason);
  res.json({ ok: true });
});

router.get('/orders/:id/annexure', async (req, res) => {
  let order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });

  // The annexure is written to disk at generation time, not stored in the
  // DB itself - on a host without a persistent volume (e.g. Railway without
  // a mounted disk), that file does not survive a container restart or
  // redeploy even though sales_orders.annexure_path still points at it.
  // Rather than surface that as a dead end, regenerate on demand: the same
  // ensureAnnexureForOrder() used at order-creation time rebuilds it from
  // the order/offer data (which does live in the DB) and re-serves it.
  let abs = order.annexure_path ? resolveUploadPath(order.annexure_path) : null;
  if (!abs || !fs.existsSync(abs)) {
    try {
      const annex = await ensureAnnexureForOrder(order);
      order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
      abs = resolveUploadPath(order.annexure_path);
      if (!fs.existsSync(abs)) throw new Error('Annexure regeneration did not produce a file.');
    } catch (e) {
      console.error('Annexure auto-regeneration failed:', e);
      return res.status(500).json({ error: 'The annexure file was missing and could not be regenerated: ' + e.message });
    }
  }
  res.download(abs, path.basename(abs));
});

// PDF copy of the same annexure - always rendered fresh from the order's
// current data (never a stored file), so it can never go stale the way the
// .docx briefly could before edits to the line items started regenerating
// it too (see the three /orders/:id/items routes above/below).
router.get('/orders/:id/annexure/pdf', async (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const data = loadAnnexureData(order);
  let tmpDir;
  try {
    const result = await generateAnnexurePdf(data);
    tmpDir = result.tmpDir;
    const filename = buildDownloadFilename({ docType: 'Annexure', reference: order.order_no, partyName: data.client && data.client.name, date: order.order_date });
    res.download(result.outPath, filename, () => { fs.rm(tmpDir, { recursive: true, force: true }, () => {}); });
  } catch (e) {
    console.error('Annexure PDF generation failed:', e);
    if (tmpDir) fs.rm(tmpDir, { recursive: true, force: true }, () => {});
    res.status(500).json({ error: e.message });
  }
});

// Emails the Annexure (PDF, built live from the order's current data - the stored .docx and any manual
// upload are left alone) to every active HOD. HOD = users.is_hod (Head of Department
// convention) or anyone whose role name says "HOD" (users have no designation column); inactive users and duplicate addresses dropped.
router.post('/orders/:id/email-annexure', requirePermission('sales_order.manage'), async (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const hods = db.prepare(`
    SELECT u.full_name, u.email FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.is_active = 1 AND u.email IS NOT NULL AND TRIM(u.email) != ''
      AND (${EFFECTIVE_HOD_SQL('u')} OR LOWER(r.name) LIKE '%hod%')
    ORDER BY u.id
  `).all();
  const seen = new Set();
  const recipients = hods.filter(h => { const k = h.email.trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  if (!recipients.length) return res.status(400).json({ error: 'No active HOD with an email address was found.' });
  // Cc: Management (same rule as the Daily Purchase Digest) + the fixed Annexure Cc + the channel's extras, minus anyone already in To.
  const ccAll = [...db.prepare(`SELECT u.email FROM users u JOIN roles r ON r.id = u.role_id WHERE u.is_active = 1 AND TRIM(COALESCE(u.email, '')) <> '' AND r.name = 'Management'`).all().map(u => u.email.trim()),
    ANNEXURE_FIXED_CC, ...((getEmailChannel(getWorkflowChannel('so_annexure_hods')) || {}).extra_recipients || [])];
  const ccSeen = new Set(recipients.map(r => r.email.trim().toLowerCase()));
  const ccList = ccAll.filter(e => { const k = e.toLowerCase(); if (ccSeen.has(k)) return false; ccSeen.add(k); return true; });
  const data = loadAnnexureData(order);
  let tmpDir;
  try {
    const result = await generateAnnexurePdf(data);
    tmpDir = result.tmpDir;
    const filename = buildDownloadFilename({ docType: 'Annexure', reference: order.order_no, partyName: data.client && data.client.name, date: order.order_date });
    const tpl = renderTemplate(getWorkflowTemplate('so_annexure_hods', 'so_annexure_hods'), {
      order_no: order.order_no, client_name: (data.client && data.client.name) || '-',
      order_date: order.order_date ? formatDate(order.order_date) : '-',
      delivery_date: order.promised_delivery_date ? formatDate(order.promised_delivery_date) : 'not set',
      sender_name: req.user.full_name,
    });
    const mail = await sendMail({
      to: recipients.map(r => r.email.trim()).join(', '), cc: ccList,
      subject: tpl.subject, text: tpl.body, skipDefaultCc: true,
      attachments: [{ filename, path: result.outPath }],
      // channel (not workflow): the Cc above already carries the channel extras, and a channel with default recipients
      // switched off must not replace the HODs in To.
      channel: getWorkflowChannel('so_annexure_hods'),
    });
    if (!mail.sent) return res.status(502).json({ error: mail.reason || 'Email could not be sent.' });
    db.prepare(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)`)
      .run(req.user.id, 'email_annexure_to_hods', 'sales_order', order.id, 'To: ' + recipients.map(r => r.email).join(', ') + (ccList.length ? ' | Cc: ' + ccList.join(', ') : ''));
    res.json({ ok: true, count: recipients.length, recipients: recipients.map(r => `${r.full_name} <${r.email}>`) });
  } catch (e) {
    console.error('Email annexure failed:', e);
    res.status(500).json({ error: e.message });
  } finally {
    if (tmpDir) fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
});

// Chronological timeline for one Sales Order: its own creation, the linked offer, audit_log events (edits, annexure
// emails/regeneration, PO terms), the review workflows, and linked proformas / dispatches / rejections / returns.
const HISTORY_ACTION_LABELS = {
  email_annexure_to_hods: 'Annexure emailed to HODs', annexure_regenerated: 'Annexure regenerated', order_edited: 'Order edited',
  item_added: 'Line added', item_edited: 'Line edited', item_deleted: 'Line deleted', po_updated: 'Customer PO updated',
  po_terms_accepted: 'PO terms accepted', po_terms_mismatch_acknowledged: 'PO terms mismatch acknowledged',
  order_status_synced: 'Order status updated (FG dispatch approved)', dispatch_deleted: 'FG dispatch deleted',
  order_closed: 'Order closed by Admin (cleanup)', project_deleted: 'Project deleted', sub_project_deleted: 'Sub-Project deleted', duplicate_project_removed: 'Duplicate project removed',
  terms_changed: 'Terms changed', dispatch_auto_approved: 'FG dispatch approved', dispatch_cancelled: 'FG dispatch cancelled', dispatch_emailed: 'FG dispatch emailed',
  dispatch_recorded_historical: 'Historical dispatch recorded',
  proforma_edited: 'Proforma invoice edited', proforma_received: 'Proforma payment received', proforma_cancelled: 'Proforma invoice cancelled', proforma_emailed: 'Proforma invoice emailed',
  invoice_cancelled: 'Tax invoice cancelled', invoice_paid: 'Tax invoice paid', invoice_emailed: 'Tax invoice emailed',
  approval_doc_added: 'Customer approval attached', approval_doc_removed: 'Customer approval removed',
  order_confirmation_submitted: 'Order confirmation submitted', order_confirmation_approved: 'Order confirmation approved', order_confirmation_rejected: 'Order confirmation rejected', order_confirmation_unlocked: 'Order confirmation unlocked',
  annexure_review_submitted: 'Annexure review submitted', annexure_review_approved: 'Annexure review approved', annexure_review_rejected: 'Annexure review rejected', annexure_review_unlocked: 'Annexure review unlocked', annexure_uploaded: 'Annexure uploaded',
};
for (const [p, n] of [['abg', 'ABG'], ['pbg', 'PBG']]) {
  Object.entries({ reminder_raised: 'reminder raised', reminder_emailed: 'reminder emailed', reminder_email_failed: 'reminder email failed', issued: 'issued', extended: 'extended',
    edited: 'edited', edit_requested: 'change requested', edit_approved: 'change approved', edit_rejected: 'change rejected', claim_dismissed: 'claim action dismissed', status_changed: 'status changed', closed: 'released / closed', deleted: 'deleted' })
    .forEach(([k, v]) => { HISTORY_ACTION_LABELS[`${p}_${k}`] = `${n} ${v}`; });
}
router.get('/orders/:id/history', (req, res) => {
  const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const ev = [];
  const add = (when, event, by, details) => { if (when) ev.push({ when, event, by: by || null, details: details || '' }); };
  const creator = order.created_by ? db.prepare('SELECT full_name FROM users WHERE id = ?').get(order.created_by) : null;
  const offer = db.prepare('SELECT offer_no, version FROM offers WHERE sales_order_id = ?').get(order.id);
  add(order.order_date, 'Order created', creator && creator.full_name, offer ? 'Confirmed from offer ' + offer.offer_no + (offer.version > 1 ? ' (v' + offer.version + ')' : '') : 'Created directly (no linked offer).');
  // Review steps already in audit_log are not repeated from the review row's own (latest-round) columns.
  const logged = new Set(db.prepare(`SELECT action || '|' || substr(created_at, 1, 16) AS k FROM audit_log WHERE entity_type = 'sales_order' AND entity_id = ?`).all(order.id).map(r => r.k));
  const by = (id) => (id ? (db.prepare('SELECT full_name FROM users WHERE id = ?').get(id) || {}).full_name : null);
  for (const [tbl, label] of [['annexure_reviews', 'Annexure review'], ['order_confirmations', 'Order confirmation']]) {
    const r = db.prepare('SELECT * FROM ' + tbl + ' WHERE sales_order_id = ?').get(order.id);
    if (!r) continue;
    const key = tbl === 'annexure_reviews' ? 'annexure_review' : 'order_confirmation';
    const once = (when, step, who, text) => { if (when && !logged.has(`${key}_${step}|${String(when).slice(0, 16)}`)) add(when, `${label} ${step}`, who, text); };
    once(r.submitted_at, 'submitted', by(r.submitted_by));
    if (r.status !== 'Rejected') once(r.approved_at, 'approved', by(r.approved_by));
    once(r.unlocked_at, 'unlocked', by(r.unlocked_by));
    if (r.status === 'Rejected' && r.rejection_reason && !r.unlocked_at) once(r.approved_at || r.updated_at, 'rejected', by(r.approved_by), r.rejection_reason);
  }
  const linked = [
    ['proforma_invoices', 'proforma_no', 'proforma_date', 'Proforma invoice'], ['fg_dispatches', 'dispatch_no', 'created_at', 'FG dispatch'], ['sales_invoices', 'invoice_no', 'invoice_date', 'Tax invoice'],
    ['sale_rejection_mrns', 'mrn_no', 'created_at', 'Sale rejection MRN'], ['sales_returns', 'return_no', 'created_at', 'Sales return'],
  ];
  for (const [tbl, noCol, dateCol, label] of linked) {
    db.prepare('SELECT ' + noCol + ' as no, ' + dateCol + ' as at, status, created_by FROM ' + tbl + ' WHERE sales_order_id = ?').all(order.id)
      .forEach(r => add(r.at, label + ' created', by(r.created_by), r.no + ' - ' + (r.status || '')));
  }
  // Dispatch approvals come from the approval engine's own trail, so older orders show them too.
  db.prepare(`SELECT fd.dispatch_no, aa.action, aa.comment, aa.acted_at, u.full_name, ap.status = 'Approved' AND aa.id = (SELECT MAX(x.id) FROM approval_actions x WHERE x.approval_id = ap.id AND x.action = 'Approved') AS final
    FROM fg_dispatches fd JOIN approvals ap ON ap.id = fd.approval_id
    JOIN approval_actions aa ON aa.approval_id = fd.approval_id LEFT JOIN users u ON u.id = aa.actor_user_id
    WHERE fd.sales_order_id = ? AND aa.action IN ('Approved', 'Rejected', 'InfoRequested')`).all(order.id)
    .forEach(a => add(a.acted_at, 'FG dispatch ' + (a.action === 'InfoRequested' ? 'information requested' : a.action === 'Rejected' ? 'rejected' : a.final ? 'approved' : 'approval step passed'), a.full_name, a.dispatch_no + (a.comment ? ' - ' + a.comment : '')));
  db.prepare(`SELECT al.action, al.details, al.created_at, u.full_name FROM audit_log al LEFT JOIN users u ON u.id = al.user_id
    WHERE al.entity_type = 'sales_order' AND al.entity_id = ?`).all(order.id)
    .forEach(a => add(a.created_at, HISTORY_ACTION_LABELS[a.action] || a.action, a.full_name || (a.action.includes('_reminder_') ? 'System' : null),
      a.action === 'email_annexure_to_hods' ? 'Sent to: ' + a.details : a.details));
  // BGs on file from before History logged them.
  db.prepare(`SELECT * FROM bank_guarantees WHERE order_type IN ('SO', 'LEGACY')`).all().filter(bg => soIdForBg(bg) === order.id).forEach(bg => {
    const p = bgPrefix(bg), label = p.toUpperCase();
    const has = (suffix) => db.prepare(`SELECT 1 FROM audit_log WHERE entity_type = 'sales_order' AND entity_id = ? AND action = ? AND details LIKE ?`).get(order.id, `${p}_${suffix}`, `%(BG record ${bg.id})%`);
    if (!has('issued')) add(bg.created_at, label + ' issued', by(bg.created_by), `${bgName(bg)}: ${rs(bg.value)}, valid to ${bg.validity_expiry ? formatDate(bg.validity_expiry) : '-'}`);
    if (bg.released_at && !has('closed')) add(bg.released_at, label + ' released / closed', by(bg.released_by), bgName(bg));
  });
  ev.sort((a, b) => String(a.when).localeCompare(String(b.when)));
  res.json(canViewSoAmounts(req.user) ? ev : ev.map(e => ({ ...e, details: maskSoHistory(e.details) })));
});

// Backfill / regenerate: for orders created before this feature existed, or
// any time the annexure needs to be rebuilt (e.g. offer content changed).
router.post('/orders/:id/regenerate-annexure', requirePermission('sales_order.manage'), async (req, res) => {
  const salesOrder = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(req.params.id);
  if (!salesOrder) return res.status(404).json({ error: 'Not found' });
  const review = db.prepare('SELECT locked, status FROM annexure_reviews WHERE sales_order_id = ?').get(salesOrder.id);
  if (review && review.locked) {
    return res.status(400).json({ error: 'This annexure has already been approved and is locked. Reject it under Order Confirmation & Annexure review first if a genuine revision is needed.' });
  }
  if (review && review.status === 'PendingApproval') {
    return res.status(400).json({ error: 'This annexure is awaiting approval and cannot be regenerated - it must be approved or rejected first.' });
  }
  try {
    // Backfills the project of an old order, but never brings back one an Admin deleted.
    if (!db.prepare(`SELECT 1 FROM audit_log WHERE entity_type = 'sales_order' AND entity_id = ? AND action = 'project_deleted'`).get(salesOrder.id)) ensureProjectForOrder(salesOrder, req.user.id);
    const annex = await ensureAnnexureForOrder(salesOrder);
    logSalesOrderEvent(req.user.id, 'annexure_regenerated', salesOrder.id, 'Annexure regenerated from live order/offer data.');
    res.json({ ok: true, annexureFile: annex.fileName });
  } catch (e) {
    console.error('Annexure regeneration failed:', e);
    res.status(500).json({ error: e.message });
  }
});

// ===================== FG Packing & Dispatch =====================
function nextSeqNo(prefix, keyBase) {
  const now = new Date();
  const fyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fy = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;
  const key = `${keyBase}_seq_${fy}`;
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  const next = row ? Number(row.value) + 1 : 1;
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(next));
  return `${prefix}/${fy}/${String(next).padStart(4, '0')}`;
}

router.get('/dispatches', requirePermission('report.view_all', 'sales_order.manage'), (req, res) => {
  res.json(db.prepare(`
    SELECT fd.*, ${DISPATCH_ORDER_LABEL_SQL} AS order_no, fd.sales_order_id IS NULL AS is_pre_erp, c.name as client_name, (SELECT COUNT(*) FROM fg_dispatch_vehicles v WHERE v.dispatch_id = fd.id) AS truck_count
    FROM fg_dispatches fd LEFT JOIN sales_orders so ON so.id = fd.sales_order_id LEFT JOIN clients c ON c.id = fd.client_id
    ORDER BY fd.id DESC
  `).all());
});
// Every line on this SO, with how much is still left to dispatch - drives
// the New Dispatch form's line picker. See lib/soItems.js's
// soLineDispatchableQty() - a PendingApproval dispatch already reserves its
// quantity, so this never lets two dispatches over-claim the same units.
// Returns EVERY line (even one with dispatchable_qty=0, already fully
// dispatched or fully claimed by another live dispatch) rather than
// filtering those out - a line silently dropped from the response looked
// identical to "no line items on this order" on the frontend, which is
// exactly the "line items are not visible" bug this was reported as.
router.get('/orders/:id/dispatchable-lines', requirePermission('sales_order.manage'), (req, res) => {
  const items = db.prepare('SELECT * FROM sales_order_items WHERE sales_order_id = ? ORDER BY sort_order, id').all(req.params.id);
  res.json(items.map(it => ({ ...it, dispatchable_qty: soLineDispatchableQty(it) })));
});
// Dispatches that already claim quantity on this order (Dispatched / PendingApproval / InfoRequested - not Cancelled / Rejected),
// with their lines: drives the New Dispatch form's "this order already has dispatches" banner. Read-only; the quantity guard
// itself is still soLineDispatchableQty().
router.get('/orders/:id/active-dispatches', requirePermission('sales_order.manage'), (req, res) => {
  const rows = db.prepare(`
    SELECT id, dispatch_no, dispatch_date, status, dispatch_notes FROM fg_dispatches
    WHERE sales_order_id = ? AND status IN ('Dispatched', 'PendingApproval', 'InfoRequested') ORDER BY id
  `).all(req.params.id);
  const itemStmt = db.prepare(`
    SELECT soi.description, soi.unit, fdi.quantity FROM fg_dispatch_items fdi JOIN sales_order_items soi ON soi.id = fdi.sales_order_item_id
    WHERE fdi.dispatch_id = ? ORDER BY fdi.sort_order, fdi.id
  `);
  res.json(rows.map(d => {
    const lines = itemStmt.all(d.id);
    return { ...d, lines, total_qty: lines.reduce((a, l) => a + Number(l.quantity || 0), 0) };
  }));
});
// A SO can have more than one live Pre-Dispatch proforma invoice in theory,
// but in practice this just needs to know: is there one that's been raised
// and NOT yet marked Received (paid)? If so, the commercial term "balance
// against Pre-Dispatch proforma before dispatch" hasn't been satisfied yet.
function unpaidPreDispatchProforma(salesOrderId) {
  return db.prepare(`
    SELECT * FROM proforma_invoices WHERE sales_order_id = ? AND invoice_type = 'PreDispatch' AND status NOT IN ('Received', 'Cancelled')
    ORDER BY id DESC LIMIT 1
  `).get(salesOrderId);
}
const DISPATCH_NOTES_MAX = 1000;
const dispatchNotes = (v) => String(v || '').replace(/\r\n/g, '\n').trim() || null;
const DISPATCH_NOTES_TOO_LONG = `Comments / Notes can be at most ${DISPATCH_NOTES_MAX} characters.`;
const LOGISTICS_KEYS = dispatchTrucks.LOGISTICS_FIELDS;
// A dispatch for an old order that is not in the ERP has no sales_orders row: its order label is 'Pre-ERP SO: <ref>' (fd.sales_order_id IS NULL).
const DISPATCH_ORDER_LABEL_SQL = `COALESCE(so.order_no, 'Pre-ERP SO: ' || COALESCE(fd.external_so_no, '-'))`;
router.post('/dispatches', requirePermission('sales_order.manage'), (req, res) => {
  const { sales_order_id, vehicle_no, transporter_name, eway_bill_no } = req.body;
  let lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  // Pre-ERP (2026-12-22): a dispatch for an old order that never entered the ERP - no sales_orders row, the lines carry their own text.
  const preErp = !!req.body.pre_erp;
  const externalSoNo = preErp ? String(req.body.external_so_no || '').trim() : null;
  const externalSoDate = preErp && req.body.external_so_date ? String(req.body.external_so_date).slice(0, 10) : null;
  let so;
  if (preErp) {
    if (!['Admin', 'Sales', 'Management'].includes(req.user.role_name)) return res.status(403).json({ error: 'Only Admin, Sales or Management can raise a dispatch for an order that is not in the ERP.' });
    if (!externalSoNo) return res.status(400).json({ error: 'Enter the old Sales Order / Customer PO reference.' });
    if (externalSoDate && !/^\d{4}-\d{2}-\d{2}$/.test(externalSoDate)) return res.status(400).json({ error: 'Enter a valid old order date.' });
    const client = db.prepare('SELECT id FROM clients WHERE id = ?').get(req.body.client_id);
    if (!client) return res.status(400).json({ error: 'Select the customer from the Clients list.' });
    so = { id: null, client_id: client.id, status: 'Confirmed', order_date: externalSoDate };
  } else {
    so = db.prepare('SELECT * FROM sales_orders WHERE id = ?').get(sales_order_id);
    if (!so) return res.status(400).json({ error: 'That sales order no longer exists - refresh the page and pick again.' });
  }
  // Historical / legacy record (2026-12-22): a shipment that already left, entered directly as Dispatched - no approval chain, no payment
  // gate, no job card completion, no reminders. Admin / Sales / Management only; a reason and a real past date are mandatory.
  const historical = !!req.body.historical;
  const historicalReason = historical ? String(req.body.historical_reason || '').trim() : null;
  const historicalDate = historical ? String(req.body.dispatch_date || '').slice(0, 10) : null;
  if (historical) {
    if (so.status === 'Cancelled') return res.status(400).json({ error: 'This order is Cancelled - a shipment cannot be recorded against it.' });
    if (!['Admin', 'Sales', 'Management'].includes(req.user.role_name)) return res.status(403).json({ error: 'Only Admin, Sales or Management can record a historical dispatch.' });
    if (!historicalReason) return res.status(400).json({ error: 'Enter a reason for recording this shipment as already dispatched.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(historicalDate) || isNaN(new Date(historicalDate))) return res.status(400).json({ error: 'Enter the dispatch date.' });
    if (historicalDate > localDateStr()) return res.status(400).json({ error: 'The dispatch date cannot be in the future.' });
    if (so.order_date && historicalDate < String(so.order_date).slice(0, 10)) return res.status(400).json({ error: 'The dispatch date cannot be before the order date.' });
  }
  // An order with no line items (legacy / simple) can have them entered right here; the dispatch then ships each new line in full.
  const newLines = Array.isArray(req.body.new_lines) ? req.body.new_lines : [];
  const creatingLines = !preErp && newLines.length > 0 && !db.prepare('SELECT 1 FROM sales_order_items WHERE sales_order_id = ?').get(so.id);
  if (preErp && !newLines.length) return res.status(400).json({ error: 'Add at least one line to dispatch.' });
  if (creatingLines || preErp) {
    for (let i = 0; i < newLines.length; i++) {
      if (!newLines[i].description || !String(newLines[i].description).trim()) return res.status(400).json({ error: `New line ${i + 1}: enter a description.` });
      if (!(Number(newLines[i].quantity) > 0)) return res.status(400).json({ error: `New line ${i + 1}: enter a quantity greater than 0.` });
    }
    lines = newLines.map(() => ({}));
  }
  if (!lines.length) return res.status(400).json({ error: 'Add at least one line item to dispatch.' });
  const notes = dispatchNotes(req.body.dispatch_notes);
  if (notes && notes.length > DISPATCH_NOTES_MAX) return res.status(400).json({ error: DISPATCH_NOTES_TOO_LONG });
  const soItems = new Map(db.prepare('SELECT * FROM sales_order_items WHERE sales_order_id = ?').all(so.id).map(i => [i.id, i]));
  for (let i = 0; i < (creatingLines || preErp ? 0 : lines.length); i++) {
    const l = lines[i];
    const item = soItems.get(Number(l.sales_order_item_id));
    if (!item) return res.status(400).json({ error: `Line ${i + 1}: that order line no longer exists.` });
    const qty = Number(l.quantity);
    if (!qty || qty <= 0) return res.status(400).json({ error: `Line ${i + 1}: enter a quantity greater than 0.` });
    const dispatchable = soLineDispatchableQty(item);
    if (qty > dispatchable + 0.0001) {
      return res.status(400).json({ error: `Line ${i + 1} (${item.description}): only ${dispatchable} still dispatchable, not ${qty}.` });
    }
  }
  // Hard payment gate: the SO's Pre-Dispatch proforma invoice (if one was
  // ever raised) must be marked Received before goods go out - unless the
  // person creating this dispatch is Management (or Admin, which bypasses
  // every gate in this app), in which case it's let through with the
  // override recorded and shown visibly on the dispatch.
  const unpaid = historical || preErp ? null : unpaidPreDispatchProforma(so.id);
  const isOverrideEligible = req.user.role_name === 'Management' || req.user.role_name === 'Admin';
  if (unpaid && !isOverrideEligible) {
    return res.status(400).json({
      error: `This order's Pre-Dispatch Proforma Invoice ${unpaid.proforma_no} has not been marked Received (paid) yet - dispatch is blocked until payment is confirmed. Only Management can override this.`,
    });
  }
  const paymentOverrideNote = unpaid && isOverrideEligible
    ? `Dispatched despite Pre-Dispatch Proforma Invoice ${unpaid.proforma_no} not yet marked Received - overridden by ${req.user.full_name} (${req.user.role_name}).`
    : null;

  const project = so.id ? mainProject(so.id) : null;
  const dispatchNo = nextSeqNo('DISP', 'dispatch');
  const seeAmt = canViewSoAmounts(req.user);
  const newRate = (n) => (seeAmt && Number(n.rate) > 0 ? Number(n.rate) : 0);
  const totalAmount = creatingLines || preErp ? newLines.reduce((s, n) => s + Number(n.quantity) * newRate(n), 0) : lines.reduce((s, l) => {
    const item = soItems.get(Number(l.sales_order_item_id));
    return s + Number(l.quantity) * (item ? item.rate : 0);
  }, 0);

  const tx = db.transaction(() => {
    if (creatingLines) {
      const ins = db.prepare(`INSERT INTO sales_order_items (sales_order_id, description, quantity, unit, rate, value, gst_rate, sort_order, unit_price, discount_amount) VALUES (?,?,?,?,?,?,18,?,?,0)`);
      lines = newLines.map((n, i) => {
        const r = newRate(n), q = Number(n.quantity);
        return { sales_order_item_id: ins.run(so.id, String(n.description).trim(), q, n.unit || 'Nos', r, q * r, i, r).lastInsertRowid, quantity: q };
      });
      // An unpriced legacy line must not zero an order value that was typed in by hand.
      if (totalAmount > 0) recomputeOrderValue(so.id, req.user.id, false);
      logSalesOrderEvent(req.user.id, 'item_added', so.id, `${newLines.length} order line(s) added while creating dispatch ${dispatchNo}.`);
    }
    const info = db.prepare(`
      INSERT INTO fg_dispatches (dispatch_no, sales_order_id, project_id, client_id, vehicle_no, transporter_name, eway_bill_no,
        status, payment_override_by, payment_override_note, created_by, dispatch_notes, is_historical, historical_reason, dispatch_date, invoice_number,
        external_so_no, external_so_date)
      VALUES (?,?,?,?,?,?,?, ?, ?,?,?,?, ?,?, COALESCE(?, datetime('now','localtime')), ?, ?,?)
    `).run(dispatchNo, so.id, project ? project.id : null, so.client_id, vehicle_no || null, transporter_name || null, eway_bill_no || null,
      historical ? 'Dispatched' : 'PendingApproval', paymentOverrideNote ? req.user.id : null, paymentOverrideNote, req.user.id, notes,
      historical ? 1 : 0, historicalReason, historical ? historicalDate + ' 00:00:00' : null, historical ? (String(req.body.challan_ref || '').trim() || null) : null,
      externalSoNo, externalSoDate);
    const dispatchId = info.lastInsertRowid;
    const insertItem = db.prepare(`INSERT INTO fg_dispatch_items (dispatch_id, sales_order_item_id, quantity, sort_order) VALUES (?,?,?,?)`);
    if (preErp) {
      const insertFree = db.prepare(`INSERT INTO fg_dispatch_items (dispatch_id, sales_order_item_id, quantity, sort_order, description, unit, rate) VALUES (?,NULL,?,?,?,?,?)`);
      newLines.forEach((n, i) => insertFree.run(dispatchId, Number(n.quantity), i, String(n.description).trim(), n.unit || 'Nos', newRate(n)));
    } else lines.forEach((l, i) => insertItem.run(dispatchId, l.sales_order_item_id, Number(l.quantity), i));
    // Trucks: an explicit list, else the single vehicle / transporter / e-Way Bill fields become Truck #1. Truck #1 is mirrored back below.
    const given = Array.isArray(req.body.trucks) ? req.body.trucks.filter(t => t && LOGISTICS_KEYS.some(k => String(t[k] || '').trim())) : [];
    if (given.length > dispatchTrucks.MAX_TRUCKS) throw Object.assign(new Error(`A dispatch can have at most ${dispatchTrucks.MAX_TRUCKS} trucks.`), { http: 400 });
    if (given.length) given.forEach((t, i) => { const tid = i === 0 ? dispatchTrucks.ensureTruck1(dispatchId).id : dispatchTrucks.addTruck(dispatchId); dispatchTrucks.updateLogistics(tid, t); });
    else dispatchTrucks.ensureTruck1(dispatchId);
    dispatchTrucks.syncTruck1(dispatchId);
    return dispatchId;
  });
  let dispatchId;
  try { dispatchId = tx(); } catch (e) { if (e.http) return res.status(e.http).json({ error: e.message }); throw e; }
  if (historical) {
    if (so.id) syncSalesOrderDispatchStatus(so.id, req.user.id);
    const summary = `${dispatchNo} recorded as already dispatched on ${historicalDate} by ${req.user.full_name}. Reason: ${historicalReason}.`;
    const audit = db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)');
    if (so.id) audit.run(req.user.id, 'dispatch_recorded_historical', 'sales_order', so.id, summary);
    audit.run(req.user.id, 'dispatch_recorded_historical', 'fg_dispatch', dispatchId, summary);
    return res.json({ id: dispatchId, dispatch_no: dispatchNo, status: 'Dispatched' });
  }
  const approvalId = approvals.startApproval('FgDispatch', 'fg_dispatch', dispatchId, totalAmount, req.user.id);
  db.prepare('UPDATE fg_dispatches SET approval_id = ? WHERE id = ?').run(approvalId, dispatchId);
  // startApproval() auto-approves when no chain step qualifies (an Admin-raised
  // threshold) and never calls the status hook - without this the dispatch
  // would sit PendingApproval forever with an already-Approved approval.
  const autoApproved = db.prepare('SELECT status FROM approvals WHERE id = ?').get(approvalId).status === 'Approved';
  if (autoApproved) {
    markFgDispatchApproved(dispatchId, req.user.id);
    logSalesOrderEvent(req.user.id, 'dispatch_auto_approved', so.id, `${dispatchNo}: no approval step applied.`);
  }
  res.json({ id: dispatchId, dispatch_no: dispatchNo, status: autoApproved ? 'Dispatched' : 'PendingApproval' });
});
function dispatchBundle(id) {
  const dispatch = db.prepare(`
    SELECT fd.*, ${DISPATCH_ORDER_LABEL_SQL} AS order_no, fd.sales_order_id IS NULL AS is_pre_erp,
      COALESCE(so.po_number, fd.external_so_no) AS po_number, COALESCE(so.po_date, fd.external_so_date) AS po_date
    FROM fg_dispatches fd LEFT JOIN sales_orders so ON so.id = fd.sales_order_id WHERE fd.id = ?
  `).get(id);
  if (!dispatch) return null;
  const items = db.prepare(`
    SELECT fdi.*, COALESCE(soi.description, fdi.description) AS description, COALESCE(soi.hsn_code, fdi.hsn_code) AS hsn_code,
      COALESCE(soi.unit, fdi.unit) AS unit, COALESCE(soi.rate, fdi.rate) AS rate
    FROM fg_dispatch_items fdi LEFT JOIN sales_order_items soi ON soi.id = fdi.sales_order_item_id
    WHERE fdi.dispatch_id = ? ORDER BY fdi.sort_order, fdi.id
  `).all(id);
  // Every truck (Truck #1 first) with its photos / LR / e-Way Bill files; the PDFs read dispatch.trucks.
  dispatchTrucks.ensureTruck1(dispatch.id);
  dispatch.trucks = dispatchTrucks.trucksWithFiles(dispatch.id);
  return { dispatch, items };
}
router.get('/dispatches/:id', requirePermission('report.view_all', 'sales_order.manage'), (req, res) => {
  const bundle = dispatchBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  res.json(bundle);
});
router.post('/dispatches/:id/cancel', requirePermission('sales_order.manage'), (req, res) => {
  const dispatch = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(req.params.id);
  if (!dispatch) return res.status(404).json({ error: 'Not found' });
  if (!['PendingApproval', 'InfoRequested'].includes(dispatch.status)) {
    return res.status(400).json({ error: `This dispatch is ${dispatch.status} and can no longer be cancelled.` });
  }
  db.prepare(`UPDATE fg_dispatches SET status = 'Cancelled' WHERE id = ?`).run(dispatch.id);
  if (dispatch.approval_id) {
    db.prepare(`UPDATE approvals SET status = 'Cancelled' WHERE id = ? AND status IN ('Pending', 'InfoRequested')`).run(dispatch.approval_id);
  }
  logSalesOrderEvent(req.user.id, 'dispatch_cancelled', dispatch.sales_order_id, dispatch.dispatch_no);
  res.json({ ok: true });
});
// Admin-only hard delete of an FG dispatch in ANY status (2026-11-27). Refused while anything downstream still points at it
// (a Sale Rejection MRN or Sales Return of any status - their foreign keys would refuse anyway - or a live invoice linked on the
// dispatch). One transaction removes the dispatch, its lines, its approval + actions and its document rows (files stay on disk,
// same as the attachment delete); then the order's status is re-derived (a revert to Confirmed is allowed here and only here),
// Packing / Shipping job cards the approval completed are reopened when nothing else covers them, and the history records it all.
// The DISP number is never reused: the sequence counter is left alone, so the number stays a gap.
router.delete('/dispatches/:id', requireRole('Admin'), (req, res) => {
  const d = db.prepare(`
    SELECT fd.*, ${DISPATCH_ORDER_LABEL_SQL} AS order_no, so.status AS order_status FROM fg_dispatches fd LEFT JOIN sales_orders so ON so.id = fd.sales_order_id WHERE fd.id = ?
  `).get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Not found' });
  const named = (rows, kind, no, extra) => rows.length
    ? `Cannot delete ${d.dispatch_no}: ${kind} ${rows[0][no]} (${rows[0].status}) was raised against it${rows.length > 1 ? ` (+${rows.length - 1} more)` : ''}. ${extra}` : null;
  const blocker =
    named(db.prepare('SELECT mrn_no, status FROM sale_rejection_mrns WHERE fg_dispatch_id = ? ORDER BY id').all(d.id), 'Sale Rejection MRN', 'mrn_no', 'Remove or resolve that MRN first.')
    || named(db.prepare('SELECT return_no, status FROM sales_returns WHERE fg_dispatch_id = ? ORDER BY id').all(d.id), 'Sales Return', 'return_no', 'Remove or resolve that return first.')
    || (() => {
      const inv = d.sales_invoice_id ? db.prepare('SELECT invoice_no, status FROM sales_invoices WHERE id = ?').get(d.sales_invoice_id) : null;
      return inv && inv.status !== 'Cancelled' ? `Cannot delete ${d.dispatch_no}: Sales Invoice ${inv.invoice_no} (${inv.status}) is linked to it. Cancel that invoice first.` : null;
    })();
  if (blocker) return res.status(400).json({ error: blocker });
  const lines = db.prepare(`
    SELECT COALESCE(soi.description, fdi.description) AS description, COALESCE(soi.unit, fdi.unit) AS unit, fdi.quantity FROM fg_dispatch_items fdi LEFT JOIN sales_order_items soi ON soi.id = fdi.sales_order_item_id
    WHERE fdi.dispatch_id = ? ORDER BY fdi.sort_order, fdi.id
  `).all(d.id);
  const lineSummary = lines.map(l => `${l.description} x ${l.quantity}${l.unit ? ' ' + l.unit : ''}`).join('; ') || 'no lines';
  const step2Files = [];
  const result = db.transaction(() => {
    const approvalIds = db.prepare(`SELECT id FROM approvals WHERE entity_type = 'fg_dispatch' AND entity_id = ?`).all(d.id).map(r => r.id);
    if (d.approval_id && !approvalIds.includes(d.approval_id)) approvalIds.push(d.approval_id);
    const approvedAt = d.status === 'Dispatched' && approvalIds.length
      ? (db.prepare(`SELECT MAX(acted_at) AS t FROM approval_actions WHERE approval_id IN (${approvalIds.map(() => '?').join(',')}) AND action = 'Approved'`).get(...approvalIds).t
        || db.prepare(`SELECT MIN(created_at) AS t FROM approvals WHERE id IN (${approvalIds.map(() => '?').join(',')})`).get(...approvalIds).t)
      : null;
    db.prepare('DELETE FROM fg_dispatch_items WHERE dispatch_id = ?').run(d.id);
    db.prepare('DELETE FROM fg_dispatch_vehicles WHERE dispatch_id = ?').run(d.id);
    db.prepare('DELETE FROM fg_dispatch_emails WHERE dispatch_id = ?').run(d.id);
    step2Files.push(...db.prepare(`SELECT file_path FROM attachments WHERE entity_type = 'fg_dispatch' AND entity_id = ? AND document_type IN (${STEP2_TAG_LIST.map(() => '?').join(',')})`).all(d.id, ...STEP2_TAG_LIST).map(r => r.file_path));
    db.prepare(`DELETE FROM attachments WHERE entity_type = 'fg_dispatch' AND entity_id = ?`).run(d.id);
    db.prepare('DELETE FROM fg_dispatches WHERE id = ?').run(d.id);
    approvalIds.forEach(id => {
      db.prepare('DELETE FROM approval_actions WHERE approval_id = ?').run(id);
      db.prepare('DELETE FROM approvals WHERE id = ?').run(id);
    });
    const jobCards = d.status === 'Dispatched' ? reopenDispatchJobCards(d, approvedAt, req.user.id) : { reopened: [], kept: [] };
    if (d.sales_order_id) syncSalesOrderDispatchStatus(d.sales_order_id, req.user.id, { allowRevert: true, silent: true });
    const orderStatus = d.sales_order_id ? db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(d.sales_order_id).status : null;
    const details = `${d.dispatch_no} (was ${d.status}) deleted by ${req.user.full_name}. Lines: ${lineSummary}. `
      + (!d.sales_order_id ? 'Pre-ERP dispatch (no ERP order).' : orderStatus === d.order_status ? `Order status stays ${orderStatus}.` : `Order status ${d.order_status} -> ${orderStatus}.`)
      + (jobCards.reopened.length ? ` Job cards reopened: ${jobCards.reopened.join(', ')}.` : '')
      + (jobCards.kept.length ? ` Job cards left Completed (${jobCards.kept.map(k => `${k.stage}: ${k.reason}`).join('; ')}).` : '');
    const audit = db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)');
    if (d.sales_order_id) audit.run(req.user.id, 'dispatch_deleted', 'sales_order', d.sales_order_id, details);
    audit.run(req.user.id, 'dispatch_deleted', 'fg_dispatch', d.id, `${d.order_no}: ${details}`);
    return { orderStatus, jobCards };
  })();
  step2Files.forEach(f => dropFile(resolveUploadPath(f))); // Step 2 files go with the dispatch (the older document slots keep theirs)
  res.json({ ok: true, dispatch_no: d.dispatch_no, order_no: d.order_no, previous_status: d.status, previous_order_status: d.order_status,
    order_status: result.orderStatus, job_cards_reopened: result.jobCards.reopened, job_cards_kept: result.jobCards.kept });
});
router.get('/dispatches/:id/pdf', async (req, res) => {
  const bundle = dispatchBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(bundle.dispatch.client_id);
  let gen;
  try {
    gen = await generateFgDispatchPdf(bundle.dispatch, bundle.items, client, getCompanySettings());
    // Filename reads Dispatch No, Client & Date - not just the dispatch
    // number - per the owner's explicit ask (2026-11-14).
    const filename = buildDownloadFilename({
      reference: bundle.dispatch.dispatch_no,
      partyName: client && (client.legal_name || client.name),
      date: bundle.dispatch.dispatch_date ? localDateFromValue(bundle.dispatch.dispatch_date) : null,
    });
    res.download(gen.outPath, filename, () => {
      fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});
// The dispatch's customer plus the address to deliver to: their default
// Shipping address, else the client's main address.
function dispatchParty(dispatch) {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(dispatch.client_id);
  const ship = client && db.prepare(`SELECT * FROM client_addresses WHERE client_id = ? AND address_type = 'Shipping' ORDER BY is_default DESC, id LIMIT 1`).get(client.id);
  const shipTo = ship
    ? [ship.line1, ship.line2, [ship.city, ship.state, ship.pincode].filter(Boolean).join(', ')].filter(Boolean).join('\n')
    : (client && client.address) || '';
  // The state the vehicle is actually being sent to - the Shipping address's
  // own state, falling back to the Billing address's if no Shipping address
  // is on file. Used by the Vehicle Request filename (buildDownloadFilename).
  let shipState = ship && ship.state;
  if (!shipState && client) {
    const bill = db.prepare(`SELECT state FROM client_addresses WHERE client_id = ? AND address_type = 'Billing' ORDER BY is_default DESC, id LIMIT 1`).get(client.id);
    shipState = bill && bill.state;
  }
  return { client, shipTo, shipState };
}
// Post-departure logistics + invoice info - freely re-editable on any
// dispatch that isn't Cancelled/Rejected (typo / vehicle-replacement fixes).
router.post('/dispatches/:id/finalize-logistics', requirePermission('sales_order.manage'), (req, res) => {
  const dispatch = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(req.params.id);
  if (!dispatch) return res.status(404).json({ error: 'Not found' });
  if (['Cancelled', 'Rejected'].includes(dispatch.status)) {
    return res.status(400).json({ error: `This dispatch is ${dispatch.status} and cannot be updated.` });
  }
  const t = (k) => String((req.body && req.body[k]) || '').trim() || null;
  // Notes are touched only when sent, so a save that omits them keeps the existing remark.
  const notes = req.body && req.body.dispatch_notes !== undefined ? dispatchNotes(req.body.dispatch_notes) : dispatch.dispatch_notes;
  if (req.body && req.body.dispatch_notes !== undefined && notes && notes.length > DISPATCH_NOTES_MAX) return res.status(400).json({ error: DISPATCH_NOTES_TOO_LONG });
  const created = []; // ids of the trucks created by this save, in the order their cards were sent (the UI uploads their files next)
  try {
    db.transaction(() => {
      db.prepare(`UPDATE fg_dispatches SET invoice_number = ?, insurance_number = ?, dispatch_notes = ? WHERE id = ?`)
        .run(t('invoice_number'), t('insurance_number'), notes, dispatch.id);
      const t1 = dispatchTrucks.ensureTruck1(dispatch.id);
      if (Array.isArray(req.body.trucks)) {
        // Multi-truck save: rows with an id are updated (must belong to this dispatch); rows without one are added. Nothing is deleted here.
        for (const row of req.body.trucks) {
          if (!row) continue;
          if (row.id) {
            const own = db.prepare('SELECT id FROM fg_dispatch_vehicles WHERE id = ? AND dispatch_id = ?').get(row.id, dispatch.id);
            if (!own) throw Object.assign(new Error('That truck does not belong to this dispatch.'), { http: 400 });
            dispatchTrucks.updateLogistics(own.id, row);
          } else { // a new truck card: always creates the truck (the UI only sends cards the user added), cap enforced by addTruck
            const tid = dispatchTrucks.addTruck(dispatch.id);
            dispatchTrucks.updateLogistics(tid, row);
            created.push(tid);
          }
        }
      } else dispatchTrucks.updateLogistics(t1.id, { vehicle_no: t('vehicle_no'), transporter_name: t('transporter_name'), eway_bill_no: t('eway_bill_no') });
      dispatchTrucks.syncTruck1(dispatch.id);
    })();
  } catch (e) { if (e.http) return res.status(e.http).json({ error: e.message }); throw e; }
  res.json({ ok: true, created });
});
// ---- Step 2: Packing & Loading (2026-12-16) ----
// Loading measurements (mm / kg) plus three attachment kinds, each capped at 1 MB. These tags are NOT in the generic
// attachments route's VALID_DOCUMENT_TYPES on purpose, so the 1 MB rule cannot be bypassed through it.
const STEP2_MAX_BYTES = 1024 * 1024;
const STEP2_TAGS = {
  packing_list_xlsx: { exts: ['.xlsx', '.xls', '.csv'], multi: false, label: 'Packing list' },
  vehicle_photo: { exts: ['.jpg', '.jpeg', '.png', '.webp'], multi: true, label: 'Vehicle photo' },
  weighment_receipt: { exts: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'], multi: false, label: 'Weighment receipt' },
};
const STEP2_MAX_PHOTOS = 10;
const STEP2_TAG_LIST = Object.keys(STEP2_TAGS);
// Multer's ceiling is only a disk guard (phone photos are shrunk to 1 MB below); the 1 MB rule is enforced per file in the handler.
const step2Upload = makeUpload('attachments', 15).single('file');
const tooBig = (name, bytes) => `${name} is ${(bytes / 1048576).toFixed(1)} MB - the limit is 1 MB. Reduce the file size and upload it again.`;
const dropFile = (p) => { try { fs.unlinkSync(p); } catch (e) { /* already gone */ } };
// Per-truck loading measurements + packing notes (Sales and Manufacturing). Without truck_id it edits Truck #1 (the pre-multi-truck behaviour).
router.post('/dispatches/:id/loading-details', requirePermission('sales_order.manage'), (req, res) => {
  const d = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Not found' });
  if (['Cancelled', 'Rejected'].includes(d.status)) return res.status(400).json({ error: `This dispatch is ${d.status} and cannot be updated.` });
  const t1 = dispatchTrucks.ensureTruck1(d.id);
  const truck = req.body && req.body.truck_id ? db.prepare('SELECT * FROM fg_dispatch_vehicles WHERE id = ? AND dispatch_id = ?').get(req.body.truck_id, d.id) : t1;
  if (!truck) return res.status(400).json({ error: 'That truck does not belong to this dispatch.' });
  try { dispatchTrucks.updateLoading(truck.id, req.body || {}); dispatchTrucks.syncTruck1(d.id); }
  catch (e) { if (e.http) return res.status(e.http).json({ error: e.message }); throw e; }
  res.json({ ok: true });
});
// Add / remove a truck. Manufacturing may add a truck's loading entry and remove one that has no logistics data (vehicle, LR, e-Way Bill...) yet.
router.post('/dispatches/:id/trucks', requirePermission('sales_order.manage'), (req, res) => {
  const d = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Not found' });
  if (['Cancelled', 'Rejected'].includes(d.status)) return res.status(400).json({ error: `This dispatch is ${d.status} and cannot be updated.` });
  try {
    const id = db.transaction(() => {
      const tid = dispatchTrucks.addTruck(d.id);
      if (!isManufacturingDispatchOnly(req.user) && req.body) dispatchTrucks.updateLogistics(tid, req.body);
      return tid;
    })();
    res.json({ id });
  } catch (e) { if (e.http) return res.status(e.http).json({ error: e.message }); throw e; }
});
router.delete('/dispatches/:id/trucks/:tid', requirePermission('sales_order.manage'), (req, res) => {
  const d = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).json({ error: 'Not found' });
  if (['Cancelled', 'Rejected'].includes(d.status)) return res.status(400).json({ error: `This dispatch is ${d.status} and cannot be updated.` });
  const trucks = dispatchTrucks.listTrucks(d.id);
  const t = trucks.find(x => x.id === Number(req.params.tid));
  if (!t) return res.status(404).json({ error: 'Not found' });
  if (t.id === trucks[0].id) return res.status(400).json({ error: 'Truck 1 cannot be removed.' });
  if (isManufacturingDispatchOnly(req.user) && dispatchTrucks.hasLogistics(t)) return res.status(403).json({ error: 'Manufacturing can only remove a truck that has no vehicle / LR / e-Way Bill details yet.' });
  const files = db.prepare(`SELECT id, file_path FROM attachments WHERE entity_type = 'fg_dispatch' AND entity_id = ? AND truck_id = ?`).all(d.id, t.id);
  db.transaction(() => { files.forEach(f => db.prepare('DELETE FROM attachments WHERE id = ?').run(f.id)); db.prepare('DELETE FROM fg_dispatch_vehicles WHERE id = ?').run(t.id); })();
  files.forEach(f => dropFile(resolveUploadPath(f.file_path)));
  res.json({ ok: true });
});
router.post('/dispatches/:id/step2-files/:tag', requirePermission('sales_order.manage'), (req, res) => {
  step2Upload(req, res, async (mErr) => {
    const file = req.file;
    const fail = (code, msg) => { if (file) dropFile(file.path); return res.status(code).json({ error: msg }); };
    try {
      if (mErr) return fail(400, mErr.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 15 MB - the limit for this upload is 1 MB.' : mErr.message);
      const tag = STEP2_TAGS[req.params.tag];
      if (!tag) return fail(400, 'Unknown upload type.');
      if (!file) return fail(400, 'No file uploaded.');
      const d = db.prepare('SELECT id, status FROM fg_dispatches WHERE id = ?').get(req.params.id);
      if (!d) return fail(404, 'Not found');
      if (['Cancelled', 'Rejected'].includes(d.status)) return fail(400, `This dispatch is ${d.status} and cannot be updated.`);
      // Vehicle photos belong to one truck (?truck_id=, default Truck #1); the packing list and weighment receipt stay per dispatch.
      let truckId = null, t1 = null;
      if (req.params.tag === 'vehicle_photo') {
        t1 = dispatchTrucks.ensureTruck1(d.id);
        truckId = req.query.truck_id ? Number(req.query.truck_id) : t1.id;
        if (!db.prepare('SELECT 1 FROM fg_dispatch_vehicles WHERE id = ? AND dispatch_id = ?').get(truckId, d.id)) return fail(400, 'That truck does not belong to this dispatch.');
      }
      const ext = path.extname(file.path).toLowerCase();
      if (!tag.exts.includes(ext)) return fail(400, `${tag.label}: only ${tag.exts.join(', ')} files are accepted.`);
      let filename = path.basename(file.path);
      if (file.size > STEP2_MAX_BYTES) {
        // images are shrunk to fit; documents (Excel / PDF) cannot be, so they are refused
        if (ext === '.pdf' || ext === '.xlsx' || ext === '.xls' || ext === '.csv') return fail(400, tooBig(file.originalname, file.size));
        const c = await compressImageToLimit(fs.readFileSync(file.path), STEP2_MAX_BYTES);
        if (!c) return fail(400, tooBig(file.originalname, file.size) + ' It could not be compressed enough automatically.');
        filename = path.basename(file.path, ext) + '.jpg';
        fs.writeFileSync(path.join(path.dirname(file.path), filename), c.buffer);
        if (filename !== path.basename(file.path)) dropFile(file.path);
      }
      const filePath = '/uploads/attachments/' + filename;
      const stale = [];
      let id;
      try {
        db.transaction(() => {
          let existing = db.prepare(`SELECT id, file_path, truck_id FROM attachments WHERE entity_type = 'fg_dispatch' AND entity_id = ? AND document_type = ?`).all(d.id, req.params.tag);
          // a photo saved before multi-truck (truck_id NULL) belongs to Truck #1
          if (truckId) existing = existing.filter(x => (x.truck_id || t1.id) === truckId);
          if (tag.multi && existing.length >= dispatchTrucks.MAX_PHOTOS_PER_TRUCK) throw Object.assign(new Error(`At most ${dispatchTrucks.MAX_PHOTOS_PER_TRUCK} vehicle photos per truck - remove one first.`), { http: 400 });
          if (!tag.multi) for (const old of existing) { stale.push(old.file_path); db.prepare('DELETE FROM attachments WHERE id = ?').run(old.id); }
          id = db.prepare(`INSERT INTO attachments (entity_type, entity_id, file_path, original_name, uploaded_by, document_type, truck_id) VALUES ('fg_dispatch',?,?,?,?,?,?)`)
            .run(d.id, filePath, file.originalname, req.user.id, req.params.tag, truckId).lastInsertRowid;
        })();
      } catch (e) { dropFile(resolveUploadPath(filePath)); if (e.http) return res.status(e.http).json({ error: e.message }); throw e; }
      stale.filter(f => f !== filePath).forEach(f => dropFile(resolveUploadPath(f)));
      res.json({ id, file_path: filePath, document_type: req.params.tag, original_name: file.originalname });
    } catch (e) { console.error(e); fail(500, e.message); }
  });
});
router.delete('/dispatches/:id/step2-files/:attId', requirePermission('sales_order.manage'), (req, res) => {
  const a = db.prepare(`SELECT a.*, fd.status FROM attachments a JOIN fg_dispatches fd ON fd.id = a.entity_id WHERE a.id = ? AND a.entity_type = 'fg_dispatch' AND a.entity_id = ?`).get(req.params.attId, req.params.id);
  if (!a || !STEP2_TAG_LIST.includes(a.document_type)) return res.status(404).json({ error: 'Not found' });
  if (['Cancelled', 'Rejected'].includes(a.status)) return res.status(400).json({ error: `This dispatch is ${a.status} and cannot be updated.` });
  db.prepare('DELETE FROM attachments WHERE id = ?').run(a.id);
  dropFile(resolveUploadPath(a.file_path));
  res.json({ ok: true });
});
// Shared by the covering letter and envelope downloads.
function streamDispatchDoc(generator, suffix) {
  return async (req, res) => {
    const bundle = dispatchBundle(req.params.id);
    if (!bundle) return res.status(404).json({ error: 'Not found' });
    const { client, shipTo } = dispatchParty(bundle.dispatch);
    let gen;
    try {
      gen = await generator({ dispatch: bundle.dispatch, items: bundle.items, client, shipTo, company: getCompanySettings() });
      // Same Dispatch No / Client / Date naming the plain PDF and Customer
      // Bundle downloads already use, rather than this route's own older
      // dispatch_no-only pattern.
      const filename = buildDownloadFilename({
        docType: suffix,
        reference: bundle.dispatch.dispatch_no,
        partyName: client && (client.legal_name || client.name),
        date: bundle.dispatch.dispatch_date ? localDateFromValue(bundle.dispatch.dispatch_date) : null,
      });
      res.download(gen.outPath, filename, () => {
        fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
      });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: e.message });
    }
  };
}
router.get('/dispatches/:id/covering-letter', streamDispatchDoc(generateCustomerCoveringLetterPdf, 'covering-letter'));
// Single consolidated customer PDF: covering letter, then the uploaded
// E-Way Bill, Invoice, Transporter Receipt, Insurance Copy and Packing List
// (each slot's latest upload; empty/unreadable slots are skipped and listed
// in the X-Bundle-Skipped response header).
const BUNDLE_SLOTS = [
  ['E-Way Bill', 'eway_bill_file'], ['Invoice', 'invoice_file'], ['Transporter Receipt', 'transporter_receipt_file'],
  ['Insurance Copy', 'insurance_file'], ['Packing List', 'packing_list_file'],
];
// Covering letter + the uploaded slot documents as ONE PDF buffer (shared by the download route and Send Email).
// E-Way Bill / Transporter Receipt (LR) are per truck, then each truck's loading photos; every other slot is one file per dispatch.
function dispatchBundleSlots(id) {
  const latest = (tag) => db.prepare(`SELECT file_path FROM attachments WHERE entity_type = 'fg_dispatch' AND entity_id = ? AND document_type = ? ORDER BY id DESC LIMIT 1`).get(id, tag);
  const trucks = dispatchTrucks.trucksWithFiles(id);
  const multi = trucks.length > 1;
  const tl = (t, base) => multi ? `${base} - Truck ${t.truck_seq}${t.vehicle_no ? ' (' + t.vehicle_no + ')' : ''}` : base;
  const slots = [];
  for (const [label, tag] of BUNDLE_SLOTS) {
    if (multi && ['eway_bill_file', 'transporter_receipt_file'].includes(tag)) {
      trucks.forEach(t => { const f = t.files.filter(x => x.document_type === tag).pop(); slots.push({ label: tl(t, label), file: f ? resolveUploadPath(f.file_path) : null }); });
    } else {
      const row = latest(tag);
      slots.push({ label, file: row ? resolveUploadPath(row.file_path) : null });
    }
  }
  // Loading photos only appear for a dispatch with more than one truck (a single-truck bundle stays exactly as before).
  if (multi) trucks.forEach(t => t.files.filter(x => x.document_type === 'vehicle_photo').forEach((f, i) => slots.push({ label: `Loading Photo ${i + 1} - Truck ${t.truck_seq}`, file: resolveUploadPath(f.file_path) })));
  return slots;
}
function dispatchFilenameBase(bundle, client) {
  return { reference: bundle.dispatch.dispatch_no, partyName: client && (client.legal_name || client.name),
    date: bundle.dispatch.dispatch_date ? localDateFromValue(bundle.dispatch.dispatch_date) : null };
}
async function buildCustomerBundle(bundle) {
  const { client, shipTo } = dispatchParty(bundle.dispatch);
  let gen;
  try {
    gen = await generateCustomerCoveringLetterPdf({ dispatch: bundle.dispatch, items: bundle.items, client, shipTo, company: getCompanySettings() });
    const out = await assembleCustomerBundle(fs.readFileSync(gen.outPath), dispatchBundleSlots(bundle.dispatch.id));
    // Filename names the customer, dispatch date, and Customer PO No alongside the dispatch no.
    const filename = buildDownloadFilename({ docType: 'FG_Dispatch_Bundle', ...dispatchFilenameBase(bundle, client), version: bundle.dispatch.po_number || undefined });
    return { out, filename };
  } finally {
    if (gen) fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
  }
}
// The bundle appends the uploaded invoice / paperwork, which carries prices.
router.get('/dispatches/:id/customer-bundle', requireSoAmounts, async (req, res) => {
  const bundle = dispatchBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  try {
    const { out, filename } = await buildCustomerBundle(bundle);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'X-Bundle-Included': out.included.join(', '),
      'X-Bundle-Skipped': out.skipped.map(s => `${s.label} (${s.reason})`).join(', '),
      'X-Bundle-Warning': out.overLimit ? `Bundle is ${(out.size / 1048576).toFixed(1)} MB (over 3 MB)` : '',
      'Access-Control-Expose-Headers': 'X-Bundle-Included, X-Bundle-Skipped, X-Bundle-Warning',
    });
    res.send(out.buffer);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ---- Send Email (fg_dispatch_send workflow) ----
const DISPATCH_EMAIL_RE = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;
const splitDispatchEmails = (v) => String(Array.isArray(v) ? v.join(',') : v || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
function loadEmailableDispatch(req, res) {
  const bundle = dispatchBundle(req.params.id);
  if (!bundle) { res.status(404).json({ error: 'Not found' }); return null; }
  if (['Cancelled', 'Rejected'].includes(bundle.dispatch.status)) { res.status(400).json({ error: `This dispatch is ${bundle.dispatch.status}; it cannot be emailed.` }); return null; }
  return bundle;
}
// Templates the Send Email window can offer: the Admin-assigned one for this workflow, plus every custom template that only
// uses placeholders this workflow fills in.
function dispatchEmailTemplateChoices() {
  const { getEmailTemplateCatalog, validateTemplateAssignment } = require('../lib/emailTemplates');
  return getEmailTemplateCatalog().filter(t => t.is_custom && !validateTemplateAssignment('fg_dispatch_send', 'fg_dispatch_send', t.key)).map(t => ({ key: t.key, label: t.label }));
}
function dispatchEmailContext(bundle, user) {
  const d = bundle.dispatch;
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(d.client_id) || {};
  const proj = d.project_id ? db.prepare('SELECT title FROM projects WHERE id = ?').get(d.project_id) : null;
  const so = db.prepare('SELECT description FROM sales_orders WHERE id = ?').get(d.sales_order_id) || {};
  const offer = db.prepare('SELECT contact_person, contact_email FROM offers WHERE sales_order_id = ? ORDER BY id DESC LIMIT 1').get(d.sales_order_id) || {};
  return {
    client, contactEmail: offer.contact_email || client.email || '',
    vars: { dispatch_no: d.dispatch_no || '', so_no: d.order_no || '', client_name: client.name || '',
      contact_name: offer.contact_person || client.contact_person || client.name || 'Sir / Madam',
      project_name: (proj && proj.title) || so.description || '', dispatch_date: d.dispatch_date ? formatDate(d.dispatch_date) : '',
      transporter_name: d.transporter_name || '-', vehicle_no: d.vehicle_no || '-', eway_bill_no: d.eway_bill_no || '-',
      invoice_number: d.invoice_number || '-', sender_name: user.full_name || user.username || '' },
  };
}
router.get('/dispatches/:id/email-draft', requirePermission('sales_order.manage'), (req, res) => {
  const bundle = loadEmailableDispatch(req, res); if (!bundle) return;
  const choices = dispatchEmailTemplateChoices();
  const want = String(req.query.template || '');
  const { getEmailTemplate } = require('../lib/emailTemplates');
  const tpl = want && choices.some(c => c.key === want) ? getEmailTemplate(want) : getWorkflowTemplate('fg_dispatch_send', 'fg_dispatch_send');
  const ctx = dispatchEmailContext(bundle, req.user);
  const t = renderTemplate(tpl, ctx.vars);
  // Channel defaults (Company Settings > System Outbound Channels): extras ride in Cc, or are the only recipients when the
  // channel's "include default recipients" is off. Same rule sendMail({workflow}) applies, shown here so the sender can edit it.
  const chan = getEmailChannel(getWorkflowChannel('fg_dispatch_send')) || {};
  const extras = chan.extra_recipients || [];
  const onlyExtras = chan.include_default_recipients === false && extras.length;
  const contact = splitDispatchEmails(ctx.contactEmail);
  const last = db.prepare('SELECT e.sent_at, u.full_name AS sent_by FROM fg_dispatch_emails e LEFT JOIN users u ON u.id = e.sent_by WHERE e.dispatch_id = ? ORDER BY e.id DESC LIMIT 1').get(bundle.dispatch.id);
  const slots = dispatchBundleSlots(bundle.dispatch.id).filter(x => x.file);
  const base = dispatchFilenameBase(bundle, ctx.client);
  res.json({
    to: onlyExtras ? extras : contact, cc: onlyExtras ? [] : extras.filter(a => !contact.some(c => c.toLowerCase() === a.toLowerCase())), bcc: [],
    subject: t.subject, body: t.body, status: bundle.dispatch.status, last_emailed: last || null,
    templates: choices, template: want && choices.some(c => c.key === want) ? want : '',
    challan_name: buildDownloadFilename(base), bundle_name: buildDownloadFilename({ docType: 'FG_Dispatch_Bundle', ...base, version: bundle.dispatch.po_number || undefined }),
    bundle_documents: slots.map(x => x.label),
  });
});
router.post('/dispatches/:id/send-email', requirePermission('sales_order.manage'), async (req, res) => {
  const bundle = loadEmailableDispatch(req, res); if (!bundle) return;
  const to = splitDispatchEmails(req.body.to), cc = splitDispatchEmails(req.body.cc), bcc = splitDispatchEmails(req.body.bcc);
  const subject = String(req.body.subject || '').trim(), body = String(req.body.body || '').trim();
  if (!to.length) return res.status(400).json({ error: 'Enter at least one recipient in To.' });
  const bad = [...to, ...cc, ...bcc].filter(a => !DISPATCH_EMAIL_RE.test(a));
  if (bad.length) return res.status(400).json({ error: 'Invalid email address: ' + bad.join(', ') });
  if (!subject || !body) return res.status(400).json({ error: 'Subject and message are required.' });
  const on = (v) => v === true || v === 1 || v === 'true';
  const wantChallan = on(req.body.attach_challan), wantBundle = on(req.body.attach_bundle);
  const client = dispatchParty(bundle.dispatch).client;
  let gen = null;
  try {
    const attachments = [], names = [];
    if (wantChallan) {
      gen = await generateFgDispatchPdf(bundle.dispatch, bundle.items, client, getCompanySettings());
      const name = buildDownloadFilename(dispatchFilenameBase(bundle, client));
      attachments.push({ filename: name, content: fs.readFileSync(gen.outPath), contentType: 'application/pdf' }); names.push(name);
    }
    if (wantBundle) {
      const { out, filename } = await buildCustomerBundle(bundle);
      if (out.overLimit && !on(req.body.confirm_large_bundle)) {
        return res.status(409).json({ error: `Bundle is ${(out.size / 1048576).toFixed(1)} MB (over 3 MB). The recipient's mail server may reject it.`, needs_confirm: true });
      }
      attachments.push({ filename, content: out.buffer, contentType: 'application/pdf' }); names.push(filename);
    }
    // The window is authoritative (it was pre-filled with the channel defaults), so send through the channel directly.
    const r = await sendMail({ channel: getWorkflowChannel('fg_dispatch_send'), to: to.join(', '), cc: cc.length ? cc : undefined, bcc: bcc.length ? bcc.join(', ') : undefined,
      subject, text: body, attachments, skipDefaultCc: true });
    if (!r.sent) return res.status(502).json({ error: r.reason || 'Email is not configured or failed to send.' });
    db.transaction(() => {
      db.prepare('INSERT INTO fg_dispatch_emails (dispatch_id, sent_by, to_addrs, cc_addrs, bcc_addrs, subject, attachments) VALUES (?,?,?,?,?,?,?)')
        .run(bundle.dispatch.id, req.user.id, to.join(', '), cc.join(', '), bcc.join(', '), subject, names.join('; '));
      db.prepare('INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?,?,?,?,?)')
        .run(req.user.id, 'dispatch_emailed', 'fg_dispatch', bundle.dispatch.id, `${localDateTimeStr()} - to ${to.join(', ')}${cc.length ? '; cc ' + cc.join(', ') : ''}; subject "${subject}"; attached: ${names.join('; ') || 'none'}`);
    })();
    logSalesOrderEvent(req.user.id, 'dispatch_emailed', bundle.dispatch.sales_order_id, `${bundle.dispatch.dispatch_no} documents emailed to the customer.`);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  } finally {
    if (gen && gen.tmpDir) fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
  }
});
router.get('/dispatches/:id/envelope', streamDispatchDoc(generateEnvelopePdf, 'envelope'));

// Vehicle Request to Transporter - POST (not GET) since it takes the
// operator's pick-up date; streams the PDF straight back. Ship-To address
// (default one first) falls back to the client's main address.
router.post('/dispatches/:id/request-vehicle', requirePermission('report.view_all', 'sales_order.manage'), async (req, res) => {
  const bundle = dispatchBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  if (['Cancelled', 'Rejected'].includes(bundle.dispatch.status)) {
    return res.status(400).json({ error: `This dispatch is ${bundle.dispatch.status} - no vehicle can be requested for it.` });
  }
  const pickupDate = String((req.body && req.body.pickupDate) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate)) return res.status(400).json({ error: 'Enter the date of pick-up to be arranged.' });
  const { client, shipTo, shipState } = dispatchParty(bundle.dispatch);
  const reqVehicles = Array.isArray(req.body.vehicles) ? req.body.vehicles : [];
  if (reqVehicles.length > dispatchTrucks.MAX_TRUCKS) return res.status(400).json({ error: `A dispatch can have at most ${dispatchTrucks.MAX_TRUCKS} trucks.` });
  // load figures come from Packing & Loading when that truck already has them (vehicle N = truck N)
  const vehicles = reqVehicles.map((v, i) => {
    const t = (bundle.dispatch.trucks || [])[i] || {};
    const dims = [t.load_length_mm, t.load_width_mm, t.load_height_mm];
    const load = dims.some(x => x != null) || t.load_weight_kg != null
      ? `${dims.map(x => x == null ? '-' : x).join(' x ')}${t.load_weight_kg != null ? ' / ' + t.load_weight_kg + ' kg' : ''}` : '';
    return { type: String(v.type || '').slice(0, 120), notes: String(v.notes || '').slice(0, 500), load };
  });
  let gen;
  try {
    gen = await generateTransporterRequestPdf(bundle.dispatch, bundle.items, client, shipTo, getCompanySettings(), pickupDate, vehicles);
    // Filename names the document type, date of pick-up to be arranged,
    // customer name and state, per the owner's explicit ask.
    const filename = buildDownloadFilename({
      docType: 'Vehicle_Request',
      date: pickupDate,
      partyName: client && (client.legal_name || client.name),
      version: shipState || undefined,
    });
    res.download(gen.outPath, filename, () => {
      fs.rm(gen.tmpDir, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ===================== Sale Rejection MRN =====================
router.get('/mrns', requirePermission('report.view_all', 'sales_order.manage'), (req, res) => {
  res.json(db.prepare(`
    SELECT m.*, fd.dispatch_no, so.order_no, c.name as client_name,
      (SELECT id FROM sales_credit_notes WHERE sale_rejection_mrn_id = m.id AND status != 'Cancelled' LIMIT 1) as credit_note_id,
      (SELECT id FROM foc_requests WHERE source_mrn_id = m.id LIMIT 1) as foc_request_id
    FROM sale_rejection_mrns m
    JOIN fg_dispatches fd ON fd.id = m.fg_dispatch_id JOIN sales_orders so ON so.id = m.sales_order_id LEFT JOIN clients c ON c.id = m.client_id
    ORDER BY m.id DESC
  `).all());
});
// Lines on this dispatch that still have quantity left to reject - a
// PendingApproval MRN already reserves its quantity (lib/soItems.js's
// dispatchItemRejectableQty()), so two MRNs can't over-claim the same units.
router.get('/dispatches/:id/rejectable-lines', requirePermission('sales_order.manage'), (req, res) => {
  const dispatch = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(req.params.id);
  if (!dispatch) return res.status(404).json({ error: 'Not found' });
  if (dispatch.status !== 'Dispatched') return res.json([]);
  const items = db.prepare(`
    SELECT fdi.*, soi.description, soi.hsn_code, soi.unit, soi.rate
    FROM fg_dispatch_items fdi JOIN sales_order_items soi ON soi.id = fdi.sales_order_item_id
    WHERE fdi.dispatch_id = ? ORDER BY fdi.sort_order, fdi.id
  `).all(dispatch.id);
  res.json(items.map(it => ({ ...it, rejectable_qty: dispatchItemRejectableQty(it) })).filter(it => it.rejectable_qty > 0));
});
const MRN_DISPOSITIONS = ['Rework', 'Scrap', 'ReturnToStock'];
router.post('/mrns', requirePermission('sales_order.manage'), (req, res) => {
  const { fg_dispatch_id, reason, description, disposition } = req.body;
  const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  const dispatch = db.prepare('SELECT * FROM fg_dispatches WHERE id = ?').get(fg_dispatch_id);
  if (!dispatch) return res.status(400).json({ error: 'That dispatch no longer exists - refresh the page and pick again.' });
  if (!dispatch.sales_order_id) return res.status(400).json({ error: 'This dispatch is for an order that is not in the ERP, so a rejection cannot be raised against it here.' });
  if (dispatch.status !== 'Dispatched') return res.status(400).json({ error: 'Only a fully Dispatched shipment can have a rejection raised against it.' });
  if (!lines.length) return res.status(400).json({ error: 'Add at least one rejected line item.' });
  const dispatchItems = new Map(db.prepare('SELECT * FROM fg_dispatch_items WHERE dispatch_id = ?').all(dispatch.id).map(i => [i.id, i]));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const item = dispatchItems.get(Number(l.fg_dispatch_item_id));
    if (!item) return res.status(400).json({ error: `Line ${i + 1}: that dispatched line no longer exists.` });
    const qty = Number(l.quantity_rejected);
    if (!qty || qty <= 0) return res.status(400).json({ error: `Line ${i + 1}: enter a quantity greater than 0.` });
    const rejectable = dispatchItemRejectableQty(item);
    if (qty > rejectable + 0.0001) {
      return res.status(400).json({ error: `Line ${i + 1}: only ${rejectable} still rejectable on this dispatch line, not ${qty}.` });
    }
  }
  const dispositionValue = MRN_DISPOSITIONS.includes(disposition) ? disposition : 'Rework';
  const mrnNo = nextSeqNo('MRN', 'mrn');
  const soItemRates = new Map(db.prepare('SELECT id, rate FROM sales_order_items').all().map(r => [r.id, r.rate]));
  const totalValue = lines.reduce((s, l) => {
    const item = dispatchItems.get(Number(l.fg_dispatch_item_id));
    return s + Number(l.quantity_rejected) * (item ? (soItemRates.get(item.sales_order_item_id) || 0) : 0);
  }, 0);

  const tx = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO sale_rejection_mrns (mrn_no, fg_dispatch_id, sales_order_id, project_id, client_id, reason, description, disposition, status, created_by)
      VALUES (?,?,?,?,?,?,?,?, 'PendingApproval', ?)
    `).run(mrnNo, dispatch.id, dispatch.sales_order_id, dispatch.project_id, dispatch.client_id, reason || null, description || null, dispositionValue, req.user.id);
    const mrnId = info.lastInsertRowid;
    const insertItem = db.prepare(`INSERT INTO sale_rejection_mrn_items (mrn_id, fg_dispatch_item_id, quantity_rejected, sort_order) VALUES (?,?,?,?)`);
    lines.forEach((l, i) => insertItem.run(mrnId, l.fg_dispatch_item_id, Number(l.quantity_rejected), i));
    return mrnId;
  });
  const mrnId = tx();
  const approvalId = approvals.startApproval('SaleRejectionMRN', 'sale_rejection_mrn', mrnId, totalValue, req.user.id);
  db.prepare('UPDATE sale_rejection_mrns SET approval_id = ? WHERE id = ?').run(approvalId, mrnId);
  res.json({ id: mrnId, mrn_no: mrnNo, status: 'PendingApproval' });
});
function mrnBundle(id) {
  const mrn = db.prepare(`
    SELECT m.*, fd.dispatch_no, so.order_no FROM sale_rejection_mrns m
    JOIN fg_dispatches fd ON fd.id = m.fg_dispatch_id JOIN sales_orders so ON so.id = m.sales_order_id WHERE m.id = ?
  `).get(id);
  if (!mrn) return null;
  const items = db.prepare(`
    SELECT mi.*, soi.description, soi.hsn_code, soi.unit, soi.rate, soi.gst_rate
    FROM sale_rejection_mrn_items mi
    JOIN fg_dispatch_items fdi ON fdi.id = mi.fg_dispatch_item_id
    JOIN sales_order_items soi ON soi.id = fdi.sales_order_item_id
    WHERE mi.mrn_id = ? ORDER BY mi.sort_order, mi.id
  `).all(id);
  const creditNote = db.prepare(`SELECT * FROM sales_credit_notes WHERE sale_rejection_mrn_id = ? AND status != 'Cancelled' LIMIT 1`).get(id);
  const focRequest = db.prepare(`SELECT * FROM foc_requests WHERE source_mrn_id = ? LIMIT 1`).get(id);
  return { mrn, items, creditNote, focRequest };
}
router.get('/mrns/:id', requirePermission('report.view_all', 'sales_order.manage'), (req, res) => {
  const bundle = mrnBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  res.json(bundle);
});
router.post('/mrns/:id/cancel', requirePermission('sales_order.manage'), (req, res) => {
  const mrn = db.prepare('SELECT * FROM sale_rejection_mrns WHERE id = ?').get(req.params.id);
  if (!mrn) return res.status(404).json({ error: 'Not found' });
  if (!['PendingApproval', 'InfoRequested'].includes(mrn.status)) {
    return res.status(400).json({ error: `This MRN is ${mrn.status} and can no longer be cancelled.` });
  }
  db.prepare(`UPDATE sale_rejection_mrns SET status = 'Cancelled' WHERE id = ?`).run(mrn.id);
  if (mrn.approval_id) {
    db.prepare(`UPDATE approvals SET status = 'Cancelled' WHERE id = ? AND status IN ('Pending', 'InfoRequested')`).run(mrn.approval_id);
  }
  res.json({ ok: true });
});

// ---- MRN resolution: Sales Credit Note or FOC Replacement (manual, never automatic) ----
router.post('/mrns/:id/resolve-credit-note', requirePermission('sales_order.manage'), (req, res) => {
  const bundle = mrnBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  const { mrn, items } = bundle;
  if (mrn.status !== 'Approved') return res.status(400).json({ error: 'This MRN must be Approved before a resolution can be recorded.' });
  if (mrn.resolution !== 'Unresolved') return res.status(400).json({ error: `This MRN is already resolved (${mrn.resolution}).` });
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(mrn.client_id);
  const company = getCompanySettings();
  const invoice = db.prepare(`SELECT * FROM sales_invoices WHERE sales_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`).get(mrn.sales_order_id);
  const buyerState = invoice ? invoice.buyer_state : '';
  const sameState = buyerState && company.state && buyerState.trim().toLowerCase() === company.state.trim().toLowerCase();
  let taxableTotal = 0, cgst = 0, sgst = 0, igst = 0;
  items.forEach(it => {
    const taxable = it.quantity_rejected * it.rate;
    taxableTotal += taxable;
    const taxAmt = taxable * (it.gst_rate || 0) / 100;
    if (sameState) { cgst += taxAmt / 2; sgst += taxAmt / 2; } else { igst += taxAmt; }
  });
  const total = taxableTotal + cgst + sgst + igst;
  const creditNoteNo = nextSeqNo('SCN', 'sales_credit_note');
  const info = db.prepare(`
    INSERT INTO sales_credit_notes (credit_note_no, sale_rejection_mrn_id, sales_invoice_id, client_id, reason, taxable_value, cgst, sgst, igst, total_value, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `).run(creditNoteNo, mrn.id, invoice ? invoice.id : null, mrn.client_id, mrn.reason || null, taxableTotal, cgst, sgst, igst, total, req.user.id);
  db.prepare(`UPDATE sale_rejection_mrns SET resolution = 'CreditNote' WHERE id = ?`).run(mrn.id);
  res.json({ id: info.lastInsertRowid, credit_note_no: creditNoteNo });
});
router.post('/mrns/:id/resolve-foc', requirePermission('sales_order.manage'), (req, res) => {
  const bundle = mrnBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  const { mrn, items } = bundle;
  if (mrn.status !== 'Approved') return res.status(400).json({ error: 'This MRN must be Approved before a resolution can be recorded.' });
  if (mrn.resolution !== 'Unresolved') return res.status(400).json({ error: `This MRN is already resolved (${mrn.resolution}).` });
  const totalQty = items.reduce((s, it) => s + it.quantity_rejected, 0);
  const totalValue = items.reduce((s, it) => s + it.quantity_rejected * it.rate, 0);
  const { quantity, unit, estimated_value } = req.body;
  const focNo = 'FOC-' + Date.now();
  const info = db.prepare(`
    INSERT INTO foc_requests (foc_no, sales_order_id, project_id, department_id, requested_by, client_id, item_description, quantity, unit, estimated_value, reason, source_mrn_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(focNo, mrn.sales_order_id, mrn.project_id, req.user.department_id, req.user.id, mrn.client_id,
    `Replacement for ${mrn.mrn_no}${mrn.description ? ': ' + mrn.description : ''}`,
    quantity || totalQty, unit || (items[0] && items[0].unit) || 'Nos', estimated_value !== undefined ? estimated_value : totalValue,
    mrn.reason || null, mrn.id);
  db.prepare(`UPDATE sale_rejection_mrns SET resolution = 'ReplacementFOC' WHERE id = ?`).run(mrn.id);
  res.json({ id: info.lastInsertRowid, foc_no: focNo });
});

// ===================== Sales Credit Notes =====================
router.get('/credit-notes', requirePermission('report.view_all', 'sales_order.manage'), (req, res) => {
  res.json(db.prepare(`
    SELECT scn.*, c.name as client_name, m.mrn_no FROM sales_credit_notes scn
    LEFT JOIN clients c ON c.id = scn.client_id LEFT JOIN sale_rejection_mrns m ON m.id = scn.sale_rejection_mrn_id
    ORDER BY scn.id DESC
  `).all());
});
router.post('/credit-notes/:id/cancel', requirePermission('sales_order.manage'), (req, res) => {
  const cn = db.prepare('SELECT * FROM sales_credit_notes WHERE id = ?').get(req.params.id);
  if (!cn) return res.status(404).json({ error: 'Not found' });
  if (cn.status === 'Cancelled') return res.status(400).json({ error: 'This credit note is already cancelled.' });
  db.prepare(`UPDATE sales_credit_notes SET status = 'Cancelled' WHERE id = ?`).run(cn.id);
  db.prepare(`UPDATE sale_rejection_mrns SET resolution = 'Unresolved' WHERE id = ?`).run(cn.sale_rejection_mrn_id);
  res.json({ ok: true });
});

// ===================== Sales Return =====================
// Standalone - may optionally link to a Sale Rejection MRN/dispatch/order for
// context, but doesn't require one (per the owner's locked answer). Starts
// Draft (freely editable), moves to PendingApproval on submit, and only once
// the Store HOD approves does a 'Good' line actually credit real stock - see
// syncEntityStatus's 'sales_return' case in routes/approvals.js for that and
// the auto-generated Sales Return Challan.
// A Store-role user needs the Supervisor or HOD flag on top of the permission.
function salesReturnAccess(...codes) {
  const check = requirePermission(...codes, 'sales_return.manage');
  return (req, res, next) => {
    const u = req.user;
    if (u.role_name === 'Store' && !u.is_supervisor && !u.is_hod) return res.status(403).json({ error: 'Access denied: only a Store Supervisor or HOD can use Sales Returns.' });
    check(req, res, next);
  };
}
router.get('/returns', salesReturnAccess('report.view_all', 'sales_order.manage'), (req, res) => {
  res.json(db.prepare(`
    SELECT r.*, c.name as client_name, so.order_no, fd.dispatch_no, m.mrn_no,
      (SELECT COUNT(*) FROM sales_return_items ri WHERE ri.return_id = r.id) as line_count
    FROM sales_returns r
    LEFT JOIN clients c ON c.id = r.client_id
    LEFT JOIN sales_orders so ON so.id = r.sales_order_id
    LEFT JOIN fg_dispatches fd ON fd.id = r.fg_dispatch_id
    LEFT JOIN sale_rejection_mrns m ON m.id = r.mrn_id
    ORDER BY r.id DESC
  `).all());
});
router.post('/returns', salesReturnAccess('sales_order.manage'), (req, res) => {
  const { client_id, sales_order_id, fg_dispatch_id, mrn_id, reason } = req.body;
  const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  const client = db.prepare('SELECT id FROM clients WHERE id = ?').get(client_id);
  if (!client) return res.status(400).json({ error: 'Select a real customer.' });
  if (fg_dispatch_id && !db.prepare('SELECT sales_order_id FROM fg_dispatches WHERE id = ?').get(fg_dispatch_id)?.sales_order_id) return res.status(400).json({ error: 'That dispatch is for an order that is not in the ERP, so a return cannot be linked to it here.' });
  if (!lines.length) return res.status(400).json({ error: 'Add at least one returned line item.' });
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.item_text || !String(l.item_text).trim()) return res.status(400).json({ error: `Line ${i + 1}: a description is required.` });
    if (!Number(l.quantity) || Number(l.quantity) <= 0) return res.status(400).json({ error: `Line ${i + 1}: enter a quantity greater than 0.` });
    if (!['Good', 'Damaged', 'Repair'].includes(l.condition_status)) return res.status(400).json({ error: `Line ${i + 1}: condition must be Good, Damaged, or Repair.` });
  }
  const returnNo = nextSeqNo('SRN', 'sales_return');
  const returnId = db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO sales_returns (return_no, client_id, sales_order_id, fg_dispatch_id, mrn_id, reason, created_by)
      VALUES (?,?,?,?,?,?,?)
    `).run(returnNo, client_id, sales_order_id || null, fg_dispatch_id || null, mrn_id || null, reason || null, req.user.id);
    const id = info.lastInsertRowid;
    const insertItem = db.prepare(`
      INSERT INTO sales_return_items (return_id, item_id, item_text, quantity, unit, condition_status, sort_order)
      VALUES (?,?,?,?,?,?,?)
    `);
    lines.forEach((l, i) => insertItem.run(id, l.item_id || null, l.item_text, Number(l.quantity), l.unit || 'Nos', l.condition_status, i));
    return id;
  })();
  res.json({ id: returnId, return_no: returnNo, status: 'Draft' });
});
function salesReturnBundle(id) {
  const ret = db.prepare(`
    SELECT r.*, c.name as client_name, so.order_no, fd.dispatch_no, m.mrn_no
    FROM sales_returns r LEFT JOIN clients c ON c.id = r.client_id
    LEFT JOIN sales_orders so ON so.id = r.sales_order_id LEFT JOIN fg_dispatches fd ON fd.id = r.fg_dispatch_id
    LEFT JOIN sale_rejection_mrns m ON m.id = r.mrn_id WHERE r.id = ?`).get(id);
  if (!ret) return null;
  const items = db.prepare('SELECT * FROM sales_return_items WHERE return_id = ? ORDER BY sort_order, id').all(id);
  return { ret, items };
}
router.get('/returns/:id', salesReturnAccess('report.view_all', 'sales_order.manage'), (req, res) => {
  const bundle = salesReturnBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  res.json(bundle);
});
router.post('/returns/:id/submit-for-approval', salesReturnAccess('sales_order.manage'), (req, res) => {
  const bundle = salesReturnBundle(req.params.id);
  if (!bundle) return res.status(404).json({ error: 'Not found' });
  const { ret } = bundle;
  if (ret.status !== 'Draft') return res.status(400).json({ error: `This return is already ${ret.status}.` });
  const approvalId = approvals.startApproval('SalesReturn', 'sales_return', ret.id, 0, req.user.id);
  db.prepare(`UPDATE sales_returns SET status = 'PendingApproval', approval_id = ? WHERE id = ?`).run(approvalId, ret.id);
  res.json({ ok: true });
});
// Send Back to Customer - a plain logistics record on one line (date/ref/
// notes), never a stock movement: a Damaged/Repair line was never credited
// to stock in the first place, so there's nothing to reverse, and no second
// approval is needed - it's recording what already physically happened.
router.post('/returns/:id/items/:itemId/send-back', salesReturnAccess('sales_order.manage'), (req, res) => {
  const ret = db.prepare('SELECT * FROM sales_returns WHERE id = ?').get(req.params.id);
  if (!ret) return res.status(404).json({ error: 'Not found' });
  if (ret.status !== 'Approved') return res.status(400).json({ error: 'This return must be Approved before a line can be sent back to the customer.' });
  const item = db.prepare('SELECT * FROM sales_return_items WHERE id = ? AND return_id = ?').get(req.params.itemId, ret.id);
  if (!item) return res.status(404).json({ error: 'Line item not found on this return.' });
  if (!['Damaged', 'Repair'].includes(item.condition_status)) return res.status(400).json({ error: 'Only a Damaged or Repair line can be sent back to the customer.' });
  if (item.sent_back_at) return res.status(400).json({ error: 'This line has already been sent back to the customer.' });
  const { ref, notes } = req.body;
  db.prepare(`UPDATE sales_return_items SET sent_back_at = (datetime('now','localtime')), sent_back_ref = ?, sent_back_notes = ? WHERE id = ?`)
    .run(ref || null, notes || null, item.id);
  res.json({ ok: true });
});
router.post('/returns/:id/cancel', salesReturnAccess('sales_order.manage'), (req, res) => {
  const ret = db.prepare('SELECT * FROM sales_returns WHERE id = ?').get(req.params.id);
  if (!ret) return res.status(404).json({ error: 'Not found' });
  if (!['Draft', 'PendingApproval', 'InfoRequested'].includes(ret.status)) {
    return res.status(400).json({ error: `This return is ${ret.status} and can no longer be cancelled.` });
  }
  db.prepare(`UPDATE sales_returns SET status = 'Rejected' WHERE id = ?`).run(ret.id);
  if (ret.approval_id) {
    db.prepare(`UPDATE approvals SET status = 'Cancelled' WHERE id = ? AND status IN ('Pending', 'InfoRequested')`).run(ret.approval_id);
  }
  res.json({ ok: true });
});

module.exports = router;
// Attached onto the router (a function, so extra properties are harmless to
// server.js's app.use(...)) so routes/orderConfirmation.js can trigger the
// same auto-regeneration when Annexure Notes is saved (2026-11-21) - the
// printed Notes field would otherwise sit stale in the stored .docx until
// someone separately clicked "Regenerate Annexure".
module.exports.regenerateAnnexureIfUnlocked = regenerateAnnexureIfUnlocked;
module.exports.loadAnnexureData = loadAnnexureData;
module.exports.dispatchBundle = dispatchBundle;
