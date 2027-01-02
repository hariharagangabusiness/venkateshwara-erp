// admin.js - Offer Options/PDF Designer, Users, Access, Approval Matrix, Company Settings, Assets, Tickets,
// Full Data Export, Backups, Org Hierarchy, Data Import.

// ---- Offer Field Options (Application / Type of System / Material of Construction) ----
const OFFER_OPTION_FIELDS = [['application', 'Application'], ['type_of_system', 'Type Of System'], ['material_of_construction', 'Material Of Construction'], ['unit', 'Unit'], ['spares_machine_type', 'Machine Type (Spares)']];
let OFFER_OPTIONS_TAB = 'application';
// ---- Offer Clause Library categories - ids must match routes/offers.js's CLAUSE_CATEGORIES ----
const CLAUSE_CATEGORIES = [['term', 'Terms & Conditions'], ['inclusion', 'Inclusions'], ['exclusion', 'Exclusions'], ['utilities', 'Utilities Requirement'], ['instrument_air', 'Instrument Air Supply']];
let CLAUSE_LIBRARY_TAB = 'term';
// Plain <input>/<textarea> fields, not contenteditable spans - contenteditable
// text selection/replacement is unreliable with real mouse clicks (e.g. a
// triple-click meant to select-all and retype instead inserts the new text
// mid-string), which is what made these look broken/uneditable in practice
// even though the save wiring underneath was fine.
function renderOfferOptionRows(rows, isAdmin) {
  return `<table><thead><tr><th>Value</th><th>Sort</th><th>Active</th>${isAdmin ? '<th></th>' : ''}</tr></thead><tbody>
    ${rows.map(o => `<tr>
      <td>${isAdmin ? `<input type="text" value="${esc(o.value)}" onchange="editOfferOption(${o.id}, 'value', this.value)" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(o.value)}</td>
      <td>${isAdmin ? `<input type="number" value="${o.sort_order}" onchange="editOfferOption(${o.id}, 'sort_order', this.value)" style="width:80px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : o.sort_order}</td>
      <td>${o.active ? 'Yes' : 'No'}</td>
      ${isAdmin ? `<td><button class="btn small outline" onclick="editOfferOption(${o.id}, 'active', ${o.active ? 0 : 1})">${o.active ? 'Deactivate' : 'Activate'}</button></td>` : ''}
    </tr>`).join('') || `<tr><td colspan="${isAdmin ? 4 : 3}" class="empty">No options yet.</td></tr>`}
  </tbody></table>`;
}
function renderSectionTitleRows(rows, isAdmin) {
  return `<table><thead><tr><th>Title</th><th>Description</th><th>Summary</th><th>Picture</th>${isAdmin ? '<th></th>' : ''}</tr></thead><tbody>
    ${rows.map(s => `<tr>
      <td>${isAdmin ? `<input type="text" value="${esc(s.title)}" onchange="editSectionTitle(${s.id}, 'title', this.value, this)" style="width:100%;min-width:160px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(s.title)}</td>
      <td style="max-width:220px;">${isAdmin ? `<textarea onchange="editSectionTitle(${s.id}, 'description', this.value, this)" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;font-family:inherit;">${esc(s.description)}</textarea>` : (esc(s.description)||'-')}</td>
      <td style="max-width:220px;">${isAdmin ? `<textarea onchange="editSectionTitle(${s.id}, 'summary', this.value, this)" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;font-family:inherit;">${esc(s.summary)}</textarea>` : (esc(s.summary)||'-')}</td>
      <td>
        ${s.image_path ? `<img src="${esc(s.image_path)}" style="max-width:50px;max-height:50px;display:block;margin-bottom:4px;">` : ''}
        ${isAdmin ? `<input type="file" accept="image/*" onchange="replaceSectionTitleImage(${s.id}, this)" style="font-size:11px;width:110px;">` : (s.image_path ? '' : '-')}
      </td>
      ${isAdmin ? `<td><button class="btn small outline" onclick="moveLibraryEntry('section-titles', ${s.id}, 'move-to-spares')">Move to Spares</button> <button class="btn small red" onclick="deleteSectionTitle(${s.id})">Delete</button></td>` : ''}
    </tr>`).join('') || `<tr><td colspan="${isAdmin ? 5 : 4}" class="empty">No section titles yet.</td></tr>`}
  </tbody></table>`;
}
// Options come from the Admin-managed 'spares_machine_type' list; a retired value stays selectable.
function sparesMachineTypeSelect(attrs, current, id) {
  const vals = (window.__MT_OPTS || []).map(o => o.value);
  if (current && !vals.includes(current)) vals.unshift(current);
  return `<select ${id ? `id="${id}"` : ''} ${attrs || ''} style="max-width:170px;"><option value="">-- None --</option>${vals.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
}
function renderSparesLibraryRows(rows, isAdmin) {
  return `<table><thead><tr><th>Title</th><th>Store Item</th><th>Make / Brand</th><th>Part Code</th><th>HSN</th><th>Description</th><th>Summary</th><th>Rate</th><th>Unit</th><th>Machine Type</th><th>Picture</th>${isAdmin ? '<th></th>' : ''}</tr></thead><tbody>
    ${rows.map(s => `<tr>
      <td>${isAdmin ? `<input type="text" value="${esc(s.title)}" onchange="editSparesLibraryEntry(${s.id}, 'title', this.value, this)" style="width:100%;min-width:140px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(s.title)}</td>
      <td style="min-width:120px;">${s.store_item_id ? `<span class="badge" title="${esc((s.store_item_name||'') + ' - stock ' + (s.store_item_stock||0) + ' ' + (s.store_item_unit||''))}" style="font-weight:600;">${esc(s.store_item_code||'#'+s.store_item_id)}</span>` : '<span class="muted">-</span>'}${isAdmin ? `<div><button class="btn small outline" onclick="openStoreItemPicker('spare', ${s.id})">${s.store_item_id ? 'Change' : 'Link'}</button>${s.store_item_id ? ` <button class="btn small outline" title="Remove the Store item link" onclick="clearSparesStoreItem(${s.id})">&times;</button>` : ''}</div>` : ''}</td>
      <td>${isAdmin ? `<input type="text" aria-label="Make / Brand" value="${esc(s.make||'')}" onchange="editSparesLibraryEntry(${s.id}, 'make', this.value, this)" style="width:90px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(s.make||'-')}</td>
      <td>${isAdmin ? `<input type="text" value="${esc(s.part_code||'')}" onchange="editSparesLibraryEntry(${s.id}, 'part_code', this.value, this)" style="width:90px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(s.part_code||'-')}</td>
      <td>${isAdmin ? `<input type="text" value="${esc(s.hsn_code||'')}" onchange="editSparesLibraryEntry(${s.id}, 'hsn_code', this.value, this)" style="width:80px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(s.hsn_code||'-')}</td>
      <td style="max-width:200px;">${isAdmin ? `<textarea onchange="editSparesLibraryEntry(${s.id}, 'description', this.value, this)" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;font-family:inherit;">${esc(s.description)}</textarea>` : (esc(s.description)||'-')}</td>
      <td style="max-width:200px;">${isAdmin ? `<textarea onchange="editSparesLibraryEntry(${s.id}, 'summary', this.value, this)" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;font-family:inherit;">${esc(s.summary)}</textarea>` : (esc(s.summary)||'-')}</td>
      <td>${isAdmin ? `<input type="number" value="${s.rate||0}" onchange="editSparesLibraryEntry(${s.id}, 'rate', this.value, this)" style="width:90px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : ('₹' + fmt(s.rate||0))}</td>
      <td>${isAdmin ? `<input type="text" value="${esc(s.unit||'Nos')}" onchange="editSparesLibraryEntry(${s.id}, 'unit', this.value, this)" style="width:70px;border:1px solid var(--border);border-radius:4px;padding:5px;">` : esc(s.unit||'Nos')}</td>
      <td>${isAdmin ? sparesMachineTypeSelect(`onchange="editSparesLibraryEntry(${s.id}, 'machine_type', this.value, this)"`, s.machine_type) : esc(s.machine_type || '-')}</td>
      <td>
        ${s.image_path ? `<img src="${esc(s.image_path)}" style="max-width:50px;max-height:50px;display:block;margin-bottom:4px;">` : ''}
        ${isAdmin ? `<input type="file" accept="image/*" onchange="replaceSparesLibraryImage(${s.id}, this)" style="font-size:11px;width:110px;">` : (s.image_path ? '' : '-')}
      </td>
      ${isAdmin ? `<td><button class="btn small outline" onclick="moveLibraryEntry('spares-library', ${s.id}, 'move-to-machine')">Move to Machine</button> <button class="btn small red" onclick="deleteSparesLibraryEntry(${s.id})">Delete</button></td>` : ''}
    </tr>`).join('') || `<tr><td colspan="${isAdmin ? 11 : 10}" class="empty">No spares in the library yet.</td></tr>`}
  </tbody></table>`;
}
// Pending Spares / Machine Library entries for review (cross-check + Approve / Merge / Reject); shared by the full page and the reviewer-only page.
function sparesSuggestionsPanelHTML(suggestions, isAdmin) {
  return `<div class="panel"><h3>Pending Library Entries for Review (${suggestions.length})</h3>
      <p class="muted">Typed on an offer, added on the Spares Library form or from a bulk upload. Open <b>Cross-check</b> to see the library entries each one may duplicate: Approve to add it, <b>Merge into existing</b> to link it to a spare already in the library, or Reject. An exact duplicate cannot be approved - merge it instead.</p>
      ${tableHTML(['Add to', 'Title', 'Description', 'Summary', 'Picture', 'Offer', 'Suggested By', 'Cross-check', 'Store Item', ''], suggestions, s => {
        const m = s.matches || { exact: [], near: [] };
        const all = [...m.exact, ...m.near];
        const libMatches = all.filter(x => x.source === 'library');
        const hasExactLib = m.exact.some(x => x.source === 'library');
        return `<tr>
          <td>${isAdmin ? `<select id="sug-lib-${s.id}" title="Which library to add this to"><option value="Machine" ${s.library_type !== 'Spares' ? 'selected' : ''}>Machine Library</option><option value="Spares" ${s.library_type === 'Spares' ? 'selected' : ''}>Spares Library</option></select>` : 'Spares Library'}</td>
          <td>${esc(s.title)}${s.part_code || s.hsn_code ? `<div class="muted" style="font-size:12px;">${s.part_code ? 'Part ' + esc(s.part_code) : ''} ${s.hsn_code ? 'HSN ' + esc(s.hsn_code) : ''}</div>` : ''}</td>
          <td style="white-space:pre-wrap;max-width:200px;">${esc(s.description)||'-'}</td>
          <td style="white-space:pre-wrap;max-width:200px;">${esc(s.summary)||'-'}</td>
          <td>${s.image_path ? `<img src="${esc(s.image_path)}" style="max-width:50px;max-height:50px;">` : '-'}</td>
          <td>${esc(s.offer_no)||'-'}</td>
          <td>${esc(s.suggested_by_name)||'-'}</td>
          <td style="min-width:220px;">${s.library_type !== 'Spares' ? '<span class="muted">-</span>' : !all.length ? '<span style="color:var(--green);">No matches</span>' : `<details><summary style="cursor:pointer;color:${m.exact.length ? 'var(--red)' : '#a06b00'};">${m.exact.length ? m.exact.length + ' exact' : ''}${m.exact.length && m.near.length ? ', ' : ''}${m.near.length ? m.near.length + ' similar' : ''}</summary>
              <ul style="margin:6px 0 6px 16px;padding:0;font-size:12px;">${all.map(x => `<li><b>${esc(x.title)}</b> (${esc(x.unit||'Nos')}${x.rate ? ', ₹' + esc(x.rate) : ''}${x.part_code ? ', ' + esc(x.part_code) : ''}${x.hsn_code ? ', HSN ' + esc(x.hsn_code) : ''}) &middot; ${esc(x.status)} &middot; <span class="muted">${esc(x.reason)}</span></li>`).join('')}</ul>
              ${libMatches.length ? `<select id="sug-merge-${s.id}">${libMatches.map(x => `<option value="${x.id}">${esc(x.title)}</option>`).join('')}</select> <button class="btn small outline" onclick="mergeSectionTitleSuggestion(${s.id})">Merge into existing</button>` : ''}</details>`}</td>
          <td style="min-width:200px;">${s.library_type !== 'Spares' ? '<span class="muted">-</span>' : storeItemCellHTML(s)}</td>
          <td>${actionButtonsCell(`<button class="btn small green" ${hasExactLib ? 'disabled title="Exact duplicate of a library entry - merge it instead"' : ''} onclick="approveSectionTitleSuggestion(${s.id})">Approve</button>
          <button class="btn small red" onclick="rejectSectionTitleSuggestion(${s.id})">Reject</button>`)}</td>
        </tr>`; })}
    </div>`;
}
// Store item chooser on a pending spare: matches pre-selected only when exactly one is high-confidence; "Search..." finds any other item.
function storeItemCellHTML(s) {
  const c = s.store_candidates || { high: [], near: [] };
  const opts = [...c.high, ...c.near];
  if (s.store_item && !opts.some(o => o.id === s.store_item.id)) opts.unshift(s.store_item);
  const pre = s.store_item ? s.store_item.id : (c.high.length === 1 ? c.high[0].id : '');
  return `<select id="sug-store-${s.id}" style="max-width:240px;"><option value="">-- Not linked --</option>${opts.map(o => `<option value="${o.id}" ${Number(pre) === o.id ? 'selected' : ''}>${esc(o.item_code)} - ${esc(o.name)}${o.current_stock != null ? ' (' + esc(o.current_stock) + ' ' + esc(o.unit || '') + ')' : ''}</option>`).join('')}</select>
    <button class="btn small outline" onclick="openStoreItemPicker('suggestion', ${s.id})">Search...</button>`;
}
function sparesStoreMatchPanelHTML() {
  return collapsiblePanel('spares-store-match', 'Match & Assign Store Item Codes (Spares Library)', `
      <p class="muted">Compares every spare that has no Store item with the approved Store Inventory items. <b>Confident matches</b> (same name and numbers as one Store item, or part code = item code) can be assigned together; <b>possible matches</b> are listed so you can pick the right item. Nothing changes until you press Assign. A blank HSN on the spare is filled from the Store item; part code, unit and rate are left alone.</p>
      <button class="btn outline" id="ssm-btn" onclick="previewStoreMatch()">Preview Matches</button>
      <div id="ssm-result" style="margin-top:10px;"></div>
    `);
}
function sparesDupScanPanelHTML() {
  return collapsiblePanel('spares-dup-scan', 'Find & Merge Possible Duplicates (Spares Library)', `
      <p class="muted">Scans the existing Spares Library for entries that look like the same spare (same title ignoring case, punctuation and word order, near spellings, same part code, or same HSN with a close title). Pick the one to <b>Keep</b>, then merge each duplicate into it: every offer line linked to the duplicate is re-pointed to the kept spare, blank rate / picture / codes are filled from the duplicate, and the duplicate is deleted.</p>
      <button class="btn outline" id="spd-scan-btn" onclick="scanSparesDuplicates()">Scan Existing Spares for Duplicates</button>
      <div id="spd-result" style="margin-top:10px;"></div>
    `);
}
// A holder of spares_library.review without offer access gets just the review queue + duplicate cleanup (the rest of the page's data needs offer permissions).
async function renderSparesReviewerPage(el) {
  const suggestions = await api('/offers/section-title-suggestions');
  el.innerHTML = `<div class="page-header"><h2>Spares Library Review</h2></div>${suggestions.length ? sparesSuggestionsPanelHTML(suggestions, false) : '<div class="panel"><p class="muted">No spares are waiting for review.</p></div>'}${sparesDupScanPanelHTML()}`;
}
PAGES['offer-options'] = async (el) => {
  // Field options / Section Title library are master template controls
  // (values every Sales user's offers draw from) - only Admin can add,
  // edit, deactivate or delete entries; everyone else gets a read-only
  // view to browse what's available while building an offer. The bulk
  // admin listing (incl. inactive, for toggling) is Admin-only now, so
  // everyone else reads just the active options for the open tab - the
  // same endpoint the offer builder itself uses to populate its dropdowns.
  const isAdmin = ME.role === 'Admin';
  const canReview = isAdmin || has('spares_library.review'); // Admin, or the delegated Spares Library reviewer
  if (!isAdmin && canReview && !has('sales_order.manage', 'lead.manage')) return renderSparesReviewerPage(el);
  const [rows, sectionTitles, sparesLibrary, pdfTemplate, governance, clauses, suggestions, offerTemplates, mtOpts] = await Promise.all([
    isAdmin ? api('/offers/field-options').then(all => all.filter(o => o.field_name === OFFER_OPTIONS_TAB)) : api('/offers/field-options/' + OFFER_OPTIONS_TAB),
    api('/offers/section-titles'),
    api('/offers/spares-library'),
    api('/offers/pdf-template').catch(() => null), // Admin-only - null for everyone else, panel just doesn't render
    api('/offers/governance').catch(() => null), // Admin-only - same
    isAdmin ? api('/offers/clause-library') : Promise.resolve([]), // Admin-only bulk (incl. inactive) view
    canReview ? api('/offers/section-title-suggestions') : Promise.resolve([]), // review queue (reviewers see Spares entries only)
    api('/offers/templates'), // everyone with offer access browses; only Admin gets Edit/Delete/New below
    api('/offers/field-options/spares_machine_type').catch(() => []),
  ]);
  window.__MT_OPTS = mtOpts;
  el.innerHTML = `
    <div class="panel">
      ${collapsiblePanel('offer-templates', `Offer Templates (${offerTemplates.length})`, `
        <p class="muted">Standard, reusable offers not tied to any customer - Admin builds out a template's scope, specs, terms and pictures here; anyone with offer access can start a real customer offer from one via "Create Offer from Template", which copies its full content into a brand-new, fully independent, fully-editable offer.</p>
        ${isAdmin ? `<div class="form-grid">
          <div><label>New Template Name</label><input id="ot-subject" placeholder="e.g. Standard Electronic Weighing &amp; Bagging System"></div>
        </div>
        <button class="btn" onclick="createOfferTemplate()">New Template</button>
        <div id="ot-err" class="msg err" style="display:none;margin-top:10px;"></div>` : ''}
        <div style="margin-top:14px;">
        ${tableHTML(['Name', 'Application', 'Type Of System', 'Updated', ''], offerTemplates, t => `
          <tr><td>${esc(t.subject)||'-'}</td><td>${esc(t.application)||'-'}</td><td>${esc(t.type_of_system)||'-'}</td><td>${new Date(t.updated_at).toLocaleDateString()}</td>
          <td>${actionButtonsCell(`<button class="btn small outline" onclick="useTemplate(${t.id}, '${esc(t.subject)}')">Create Offer from Template</button>
          ${isAdmin ? `<button class="btn small outline" onclick="openOfferBuilder(${t.id})">Edit</button>
          <button class="btn small red" onclick="deleteOfferTemplate(${t.id})">Delete</button>` : ''}`)}</td></tr>`)}
        </div>
      `)}
    </div>
    <div class="panel">
      <div class="tabs">${OFFER_OPTION_FIELDS.map(([id, label]) => `<div class="tab ${OFFER_OPTIONS_TAB === id ? 'active' : ''}" onclick="switchOfferOptionsTab('${id}')">${label}</div>`).join('')}</div>
      ${isAdmin ? `<div style="margin-top:14px;" class="form-grid">
        <div><label>New Value</label><input id="oo-value"></div>
        <div><label>Sort Order</label><input id="oo-sort" type="number" value="0"></div>
      </div>
      <button class="btn" onclick="addOfferOption()">Add Option</button>` : ''}
      <div style="margin-top:14px;">
      ${collapsiblePanel('offer-field-values', `Values (${rows.length})`, `
        ${renderListSearch('offer-field-values', rows, ['value'], (filtered) => {
          document.getElementById('oo-table-wrap').innerHTML = renderOfferOptionRows(filtered, isAdmin);
        }, 'Search values...')}
        <div id="oo-table-wrap">${renderOfferOptionRows(rows, isAdmin)}</div>
      `)}
      </div>
    </div>
    ${canReview && suggestions.length ? sparesSuggestionsPanelHTML(suggestions, isAdmin) : ''}
    <div class="panel">
      ${collapsiblePanel('section-title-library', `Machine Library (${sectionTitles.length})`, `
        <p class="muted">Named machinery/scope lines with a default description, summary and picture - picking one on a Standard offer's "Add Machinery / Scope Line" form auto-fills the line instead of retyping it every time. A Spares-format offer uses the separate Spares Library below instead.</p>
        ${renderListSearch('section-title-library', sectionTitles, ['title', 'description', 'summary'], (filtered) => {
          document.getElementById('stl-table-wrap').innerHTML = renderSectionTitleRows(filtered, isAdmin);
        }, 'Search title, description, summary...')}
        <div id="stl-table-wrap">${renderSectionTitleRows(sectionTitles, isAdmin)}</div>
        ${isAdmin ? `<h4>Add to Machine Library</h4>
        <div class="form-grid">
          <div><label>Title</label><input id="stl-title" placeholder="e.g. Electronic Net Weighing And Bagging System"></div>
          <div><label>Picture (optional)</label><input id="stl-image" type="file" accept="image/*"></div>
        </div>
        <label>Description</label>
        <textarea id="stl-desc" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea>
        <label>Summary</label>
        <textarea id="stl-summary" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;" placeholder="Short reference note"></textarea>
        <div style="margin-top:8px;"><button class="btn" onclick="addSectionTitle()">Add to Library</button></div>
        <div id="stl-err" class="msg err" style="display:none;margin-top:10px;"></div>` : ''}
      `)}
    </div>
    <div class="panel">
      ${collapsiblePanel('spares-library', `Spares Library (${sparesLibrary.length})`, `
        <p class="muted">Reusable spare parts with a default description, summary, rate and unit - picking one on a Spares-format offer's "Add Line" form auto-fills the line instead of retyping it every time.</p>
        ${renderListSearch('spares-library', sparesLibrary, ['title', 'description', 'summary', 'part_code', 'store_item_code'], (filtered) => {
          document.getElementById('spl-table-wrap').innerHTML = renderSparesLibraryRows(filtered, isAdmin);
        }, 'Search title, description, summary...')}
        <div id="spl-table-wrap">${renderSparesLibraryRows(sparesLibrary, isAdmin)}</div>
        ${isAdmin ? `<h4>Add to Spares Library</h4>
        <div class="form-grid">
          <div><label>Title</label><input id="spl-title" placeholder="e.g. Ball Bearing 6205" oninput="splSimilarCheck()"></div>
          <div><label>Part Code (optional)</label><input id="spl-part" oninput="splSimilarCheck()"></div>
          <div><label>HSN (optional)</label><input id="spl-hsn" oninput="splSimilarCheck()"></div>
          <div><label>Rate (₹)</label><input id="spl-rate" type="number" value="0"></div>
          <div><label>Unit</label><input id="spl-unit" value="Nos"></div>
          <div><label>Machine Type</label>${sparesMachineTypeSelect('', '', 'spl-mtype')}</div>
          <div><label>Picture (optional)</label><input id="spl-image" type="file" accept="image/*"></div>
        </div>
        <label>Description</label>
        <textarea id="spl-desc" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea>
        <label>Summary</label>
        <textarea id="spl-summary" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;" placeholder="Short reference note"></textarea>
        <div id="spl-similar"></div>
        <label style="display:flex;gap:6px;align-items:center;margin-top:8px;font-weight:normal;"><input id="spl-direct" type="checkbox" style="width:auto;"> Add straight to library (I checked) - otherwise it goes to the review queue above</label>
        <div style="margin-top:8px;"><button class="btn" onclick="addSparesLibraryEntry()">Add Spare</button></div>
        <div id="spl-err" class="msg err" style="display:none;margin-top:10px;"></div>
        <h4 style="margin-top:18px;">Bulk Upload via Excel</h4>
        <p class="muted">Columns: Title / Description / Summary / Rate / Unit / Machine Type (+ Part Code, HSN when there is a header row; with no header, read in the first six columns' order). Rows go to the review queue; a title that already exists in the library or the queue is blocked and reported, never overwritten.</p>
        <label style="display:flex;gap:6px;align-items:center;font-weight:normal;"><input id="spl-bulk-direct" type="checkbox" style="width:auto;"> Add straight to library (I checked)</label>
        <input id="spl-bulk-file" type="file" accept=".xlsx,.xls,.csv">
        <button class="btn outline" onclick="uploadSparesLibraryBulk()">Upload</button>
        <div id="spl-bulk-msg" class="msg" style="display:none;margin-top:10px;"></div>` : ''}
      `)}
    </div>
    ${canReview ? sparesDupScanPanelHTML() : ''}
    ${isAdmin ? sparesStoreMatchPanelHTML() : ''}
    ${isAdmin ? collapsiblePanel('offer-clause-library', 'Offer Clause Library', `
      <p class="muted">Pre-approved Terms &amp; Conditions / Inclusions / Exclusions / Utilities Requirement / Instrument Air Supply clauses - Sales picks from these on the offer builder's Terms and Inclusions/Exclusions tabs instead of always typing from scratch.</p>
      <div class="tabs">${CLAUSE_CATEGORIES.map(([id, label]) => `<div class="tab ${CLAUSE_LIBRARY_TAB === id ? 'active' : ''}" onclick="switchClauseLibraryTab('${id}')">${label}</div>`).join('')}</div>
      <table style="margin-top:14px;"><thead><tr><th>Label</th><th>Clause Text</th><th>Sort</th><th>Active</th><th></th></tr></thead><tbody>
        ${clauses.filter(c => c.category === CLAUSE_LIBRARY_TAB).map(c => `<tr>
          <td><input type="text" value="${esc(c.label)}" onchange="editClause(${c.id}, 'label', this.value)" style="width:100%;min-width:120px;border:1px solid var(--border);border-radius:4px;padding:5px;"></td>
          <td style="max-width:320px;"><textarea onchange="editClause(${c.id}, 'body', this.value)" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;font-family:inherit;">${esc(c.body)}</textarea></td>
          <td><input type="number" value="${c.sort_order}" onchange="editClause(${c.id}, 'sort_order', this.value)" style="width:70px;border:1px solid var(--border);border-radius:4px;padding:5px;"></td>
          <td>${c.active ? 'Yes' : 'No'}</td>
          <td>${actionButtonsCell(`<button class="btn small outline" onclick="editClause(${c.id}, 'active', ${c.active ? 0 : 1})">${c.active ? 'Deactivate' : 'Activate'}</button>
              <button class="btn small red" onclick="deleteClause(${c.id})">Delete</button>`)}</td>
        </tr>`).join('') || '<tr><td colspan="5" class="empty">No clauses yet in this category.</td></tr>'}
      </tbody></table>
      <h4>Add Clause</h4>
      <div class="form-grid">
        <div><label>Label</label><input id="cl-label" placeholder="e.g. Payment Terms"></div>
        <div><label>Sort Order</label><input id="cl-sort" type="number" value="0"></div>
      </div>
      <label>Clause Text</label>
      <textarea id="cl-body" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea>
      <div style="margin-top:8px;"><button class="btn" onclick="addClause()">Add to Library</button></div>
      <div id="cl-err" class="msg err" style="display:none;margin-top:10px;"></div>
    `) : ''}
    ${pdfTemplate ? collapsiblePanel('offer-pdf-template', 'Offer PDF Template (Optional Override)', `
      <p class="muted">Offers use the built-in letterhead by default. Upload a header, footer and/or cover page image below and check "Active" to override just that piece - anything left unchecked keeps using the default, pixel-matched letterhead. Checking "Active" with no image uploaded (yet) has no effect. For a full custom design, use the Offer PDF Layout Designer instead.</p>
      <table><thead><tr><th>Piece</th><th>Current</th><th>Active</th><th>Upload New</th></tr></thead><tbody>
        ${['header', 'footer', 'cover'].map(piece => `<tr>
          <td style="text-transform:capitalize;">${piece}</td>
          <td>${pdfTemplate[piece + '_image_path'] ? `<img src="${esc(pdfTemplate[piece + '_image_path'])}" style="max-height:40px;max-width:120px;">` : '<span class="muted">Default (built-in)</span>'}</td>
          <td><input type="checkbox" id="pt-${piece}-active" ${pdfTemplate[piece + '_active'] ? 'checked' : ''}></td>
          <td><input type="file" id="pt-${piece}-file" accept="image/*"></td>
        </tr>`).join('')}
      </tbody></table>

      <div style="margin-top:14px;">
        <button class="btn" onclick="savePdfTemplate()">Save Template Settings</button>
        <button class="btn outline" onclick="resetPdfTemplate()">Reset All to Default</button>
      </div>
      <div id="pt-err" class="msg err" style="display:none;margin-top:10px;"></div>
    `) : ''}
    ${governance ? collapsiblePanel('offer-governance', 'Offer Governance', `
      <p class="muted">Compliance kill switches - each is instantly reversible, no code change or redeploy needed.</p>
      <label style="display:block;margin-bottom:8px;"><input type="checkbox" id="gov-lock-on-so" ${governance.lock_on_so_conversion ? 'checked' : ''}>
        Lock an offer against further edits once it's converted to a Sales Order (Admin can still unlock a specific offer from its builder page if needed)</label>
      <label style="display:block;margin-bottom:8px;"><input type="checkbox" id="gov-require-library" ${governance.require_library_clauses ? 'checked' : ''}>
        Require Sales to pick Terms/Inclusions/Exclusions from the clause library below rather than typing their own</label>
      <label style="display:block;margin-bottom:8px;"><input type="checkbox" id="gov-restrict-creator" ${governance.restrict_offers_to_creator ? 'checked' : ''}>
        Restrict who can see an Offer - a Sales person sees only their own; a department HOD/supervisor also sees their own department's (Admin/Management always see everything)</label>
      <div class="stg-savebar" style="margin-top:8px;"><button class="btn" onclick="saveOfferGovernance()">Save Governance Settings</button></div>
      <div id="gov-err" class="msg err" style="display:none;margin-top:10px;"></div>
    `) : ''}
    `;
};
window.saveOfferGovernance = async () => {
  const errEl = document.getElementById('gov-err');
  errEl.style.display = 'none';
  try {
    await api('/offers/governance', { method: 'PUT', body: JSON.stringify({
      lock_on_so_conversion: document.getElementById('gov-lock-on-so').checked,
      require_library_clauses: document.getElementById('gov-require-library').checked,
      restrict_offers_to_creator: document.getElementById('gov-restrict-creator').checked,
    })});
    navigate('offer-options');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.switchOfferOptionsTab = (id) => { OFFER_OPTIONS_TAB = id; navigate('offer-options'); };
window.addOfferOption = async () => {
  try {
    await api('/offers/field-options', { method: 'POST', body: JSON.stringify({ field_name: OFFER_OPTIONS_TAB, value: val('oo-value'), sort_order: val('oo-sort') }) });
    navigate('offer-options');
  } catch (e) { alert(e.message); }
};
window.editOfferOption = async (id, field, value) => {
  try { await api('/offers/field-options/' + id, { method: 'PUT', body: JSON.stringify({ [field]: value }) }); navigate('offer-options'); }
  catch (e) { alert(e.message); navigate('offer-options'); }
};
window.addSectionTitle = async () => {
  const errEl = document.getElementById('stl-err');
  errEl.style.display = 'none';
  try {
    const fd = new FormData();
    fd.append('title', val('stl-title'));
    fd.append('description', val('stl-desc'));
    fd.append('summary', val('stl-summary'));
    const fileInput = document.getElementById('stl-image');
    if (fileInput.files[0]) fd.append('image', fileInput.files[0]);
    await apiUpload('/offers/section-titles', fd, 'POST');
    navigate('offer-options');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteSectionTitle = async (id) => {
  if (!confirm('Delete this section title from the library?')) return;
  try { await api('/offers/section-titles/' + id, { method: 'DELETE' }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
// Saves on change only (never on a bare click/blur) and stays on the page - a brief green outline confirms it.
// A failed save alerts and reloads so the field shows the stored value again.
function flashSaved(el) { if (!el) return; el.style.outline = '2px solid #1a7f37'; setTimeout(() => { el.style.outline = ''; }, 900); }
window.editSectionTitle = async (id, field, value, el) => {
  try {
    const fd = new FormData();
    fd.append(field, value);
    await apiUpload('/offers/section-titles/' + id, fd, 'PUT');
    flashSaved(el);
  } catch (e) { alert(e.message); navigate('offer-options'); }
};
window.moveLibraryEntry = async (kind, id, action) => {
  const toSpares = action === 'move-to-spares';
  if (!confirm(toSpares ? 'Move this entry to the Spares Library? Its rate starts blank and unit at Nos - edit them there afterwards.' : 'Move this entry to the Machine Library? Its rate and unit will be dropped.')) return;
  try { await api('/offers/' + kind + '/' + id + '/' + action, { method: 'POST' }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
window.replaceSectionTitleImage = async (id, fileInput) => {
  if (!fileInput.files[0]) return;
  try {
    const fd = new FormData();
    fd.append('image', fileInput.files[0]);
    await apiUpload('/offers/section-titles/' + id, fd, 'PUT');
    navigate('offer-options');
  } catch (e) { alert(e.message); }
};
window.approveSectionTitleSuggestion = async (id) => {
  try { await api('/offers/section-title-suggestions/' + id + '/approve', { method: 'POST', body: JSON.stringify({ library_type: document.getElementById('sug-lib-' + id) ? val('sug-lib-' + id) : undefined, store_item_id: document.getElementById('sug-store-' + id) ? val('sug-store-' + id) : undefined }) }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
window.mergeSectionTitleSuggestion = async (id) => {
  const sel = document.getElementById('sug-merge-' + id);
  if (!sel || !sel.value) return;
  if (!confirm('Merge this entry into "' + sel.options[sel.selectedIndex].text + '"? The offer line that suggested it will be linked to that library spare.')) return;
  try { await api('/offers/section-title-suggestions/' + id + '/merge', { method: 'POST', body: JSON.stringify({ library_id: sel.value, store_item_id: document.getElementById('sug-store-' + id) ? val('sug-store-' + id) : undefined }) }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
window.rejectSectionTitleSuggestion = async (id) => {
  if (!confirm('Reject this suggestion? It will be discarded - the offer item that suggested it is unaffected.')) return;
  try { await api('/offers/section-title-suggestions/' + id + '/reject', { method: 'POST' }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
// Warning only (an exact match is refused by the server on Add with its own specific message).
window.splSimilarCheck = () => dupCheckLater('spl', async () => {
  const box = document.getElementById('spl-similar');
  if (!box) return;
  if (!val('spl-title').trim()) { box.innerHTML = ''; return; }
  const r = await api('/offers/spares-library/check', { method: 'POST', body: JSON.stringify({ title: val('spl-title'), part_code: val('spl-part'), hsn_code: val('spl-hsn') }) });
  box.innerHTML = similarBannerHTML([...r.exact, ...r.near], 'spare');
});
// ---- Store item linking (Spares Library) ----
// kind 'spare' saves the link at once; 'suggestion' only picks it into the review row's select (saved on Approve / Merge).
window.openStoreItemPicker = (kind, id) => {
  window.__SIP = { kind, id };
  openAppModal('Pick a Store Item', `<input type="text" id="sip-q" placeholder="Search Store item code or name..." oninput="sipSearch()" style="width:100%;" autocomplete="off">
    <div id="sip-list" style="margin-top:8px;max-height:320px;overflow:auto;"><span class="muted">Type to search.</span></div>`);
  setTimeout(() => { const q = document.getElementById('sip-q'); if (q) q.focus(); }, 50);
};
window.sipSearch = () => dupCheckLater('sip', async () => {
  const q = val('sip-q').trim(), box = document.getElementById('sip-list');
  if (!box) return;
  if (q.length < 2) { box.innerHTML = '<span class="muted">Type at least 2 characters.</span>'; return; }
  try {
    const rows = await api('/offers/spares-library/store-items?q=' + encodeURIComponent(q));
    window.__SIP_ROWS = rows;
    box.innerHTML = rows.length ? `<table><tbody>${rows.map((r, i) => `<tr><td><b>${esc(r.item_code)}</b></td><td>${esc(r.name)}</td><td>${esc(r.current_stock)} ${esc(r.unit || '')}</td><td><button class="btn small green" onclick="sipPick(${i})">Pick</button></td></tr>`).join('')}</tbody></table>` : '<span class="muted">No approved Store item matches.</span>';
  } catch (e) { box.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
});
window.sipPick = async (i) => {
  const r = (window.__SIP_ROWS || [])[i], t = window.__SIP;
  if (!r || !t) return;
  if (t.kind === 'suggestion') {
    const sel = document.getElementById('sug-store-' + t.id);
    if (sel) { if (![...sel.options].some(o => Number(o.value) === r.id)) sel.add(new Option(`${r.item_code} - ${r.name}`, r.id)); sel.value = r.id; }
    closeAppModal();
    return;
  }
  try {
    const fd = new FormData(); fd.append('store_item_id', r.id);
    await apiUpload('/offers/spares-library/' + t.id, fd, 'PUT');
    closeAppModal(); navigate('offer-options');
  } catch (e) { alert(e.message); }
};
window.clearSparesStoreItem = async (id) => {
  if (!confirm('Remove the Store item link from this spare?')) return;
  try { const fd = new FormData(); fd.append('clear_store_item', '1'); await apiUpload('/offers/spares-library/' + id, fd, 'PUT'); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
// Bulk Match & Assign: preview (read-only) -> tick / pick -> Assign.
window.previewStoreMatch = async () => {
  const box = document.getElementById('ssm-result');
  box.innerHTML = '<span class="muted">Matching...</span>';
  try {
    const r = await api('/offers/spares-library/store-match/preview', { method: 'POST', body: '{}' });
    window.__SSM = r;
    const itemTxt = (x) => `<b>${esc(x.item_code)}</b> ${esc(x.name)} <span class="muted">(${esc(x.current_stock)} ${esc(x.unit || '')})</span>`;
    box.innerHTML = `<div class="muted" style="margin-bottom:6px;">${r.scanned} unlinked spare(s): ${r.auto.length} confident, ${r.review.length} to review, ${r.unmatched} with no match.</div>
      <details style="border:1px solid var(--border);border-radius:6px;padding:6px 10px;margin-bottom:6px;"><summary style="cursor:pointer;"><b>Confident matches (${r.auto.length})</b></summary>
        ${r.auto.length ? `<table style="margin-top:6px;"><thead><tr><th><input type="checkbox" checked style="width:auto;" onchange="document.querySelectorAll('.ssm-auto').forEach(c => c.checked = this.checked)"></th><th>Spare</th><th>Store item</th><th>Why</th></tr></thead><tbody>
          ${r.auto.map((a, i) => `<tr><td><input type="checkbox" class="ssm-auto" data-i="${i}" ${a.shared ? '' : 'checked'} style="width:auto;"></td><td>${esc(a.spare.title)}</td><td>${itemTxt(a.item)}</td><td class="muted">${esc(a.item.reason)}${a.shared ? ' - another spare matches this item too (unticked, check it)' : ''}</td></tr>`).join('')}</tbody></table>
          <button class="btn green" style="margin-top:8px;" onclick="applyStoreMatchAuto()">Assign Ticked Matches</button>` : '<p class="muted">None.</p>'}</details>
      <details style="border:1px solid var(--border);border-radius:6px;padding:6px 10px;"><summary style="cursor:pointer;"><b>Possible matches - pick one (${r.review.length})</b></summary>
        ${r.review.length ? `<table style="margin-top:6px;"><thead><tr><th>Spare</th><th>Candidates</th></tr></thead><tbody>
          ${r.review.map((x, i) => `<tr><td>${esc(x.spare.title)}${x.ambiguous ? '<div class="muted" style="font-size:12px;">several equally good matches</div>' : ''}</td><td>${x.candidates.map((c, ci) => `<div>${itemTxt(c)} <span class="muted">${esc(c.reason)}</span> <button class="btn small outline" onclick="assignStoreMatch(${i}, ${ci})">Assign</button></div>`).join('')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None.</p>'}</details>`;
  } catch (e) { box.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
async function applyStoreMatchPairs(pairs) {
  try {
    const r = await api('/offers/spares-library/store-match/apply', { method: 'POST', body: JSON.stringify({ pairs }) });
    alert(`Linked ${r.linked} spare(s)${r.skipped ? `, skipped ${r.skipped} (already linked or item unavailable)` : ''}.`);
    navigate('offer-options');
  } catch (e) { alert(e.message); }
}
window.applyStoreMatchAuto = () => {
  const pairs = [...document.querySelectorAll('.ssm-auto:checked')].map(c => { const a = window.__SSM.auto[Number(c.dataset.i)]; return { spare_id: a.spare.id, item_id: a.item.id }; });
  if (!pairs.length) return alert('Tick at least one match.');
  if (confirm(`Assign Store item codes to ${pairs.length} spare(s)?`)) applyStoreMatchPairs(pairs);
};
window.assignStoreMatch = (i, ci) => { const x = window.__SSM.review[i]; applyStoreMatchPairs([{ spare_id: x.spare.id, item_id: x.candidates[ci].id }]); };
window.scanSparesDuplicates = async () => {
  const box = document.getElementById('spd-result');
  box.innerHTML = '<span class="muted">Scanning...</span>';
  try {
    const r = await api('/offers/spares-library/duplicates');
    window.__SPD = r.clusters;
    box.innerHTML = !r.clusters.length ? `<div style="color:var(--green);">No suspected duplicates among ${r.scanned} spares.</div>`
      : `<div class="muted" style="margin-bottom:6px;">${r.clusters.length} suspected group(s) among ${r.scanned} spares (all collapsed - open one to review).</div>` + r.clusters.map((c, ci) => `
      <details style="border:1px solid var(--border);border-radius:6px;padding:6px 10px;margin-bottom:6px;">
        <summary style="cursor:pointer;"><b>Group ${ci + 1}</b> - ${c.rows.length} spares: ${c.rows.map(x => esc(x.title)).join(' / ')} <span class="muted">(${c.reasons.map(esc).join(', ')})</span></summary>
        <table style="margin-top:6px;"><thead><tr><th>Keep</th><th>Title</th><th>Part / HSN</th><th>Unit</th><th>Rate</th><th>Picture</th><th>Linked offer lines</th><th></th></tr></thead><tbody>
          ${c.rows.map((x, i) => `<tr><td><input type="radio" name="spd-keep-${ci}" value="${x.id}" ${i === 0 ? 'checked' : ''} style="width:auto;"></td>
            <td>${esc(x.title)}</td><td>${esc(x.part_code||'-')} / ${esc(x.hsn_code||'-')}</td><td>${esc(x.unit||'Nos')}</td><td>${x.rate ? '₹' + esc(x.rate) : '-'}</td>
            <td>${x.image_path ? `<img src="${esc(x.image_path)}" style="max-width:40px;max-height:40px;">` : '-'}</td><td>${x.linked_offer_items}</td>
            <td><button class="btn small outline" onclick="mergeSparesDuplicate(${ci}, ${x.id})">Merge into kept</button></td></tr>`).join('')}
        </tbody></table></details>`).join('');
  } catch (e) { box.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
window.mergeSparesDuplicate = async (ci, dupId) => {
  const keepEl = document.querySelector(`input[name="spd-keep-${ci}"]:checked`);
  if (!keepEl) return;
  const keepId = Number(keepEl.value);
  if (keepId === dupId) { alert('This is the spare you chose to keep - pick another row to merge into it.'); return; }
  const g = (window.__SPD || [])[ci].rows;
  const keep = g.find(x => x.id === keepId), dup = g.find(x => x.id === dupId);
  if (!confirm(`Merge "${dup.title}" into "${keep.title}"?\n\n${dup.linked_offer_items} offer line(s) will be re-pointed to the kept spare and "${dup.title}" will be deleted. This cannot be undone.`)) return;
  try {
    const r = await api('/offers/spares-library/merge', { method: 'POST', body: JSON.stringify({ keep_id: keepId, duplicate_id: dupId }) });
    alert(`Merged. ${r.moved} offer line(s) re-pointed.`);
    await scanSparesDuplicates();
  } catch (e) { alert(e.message); }
};
window.addSparesLibraryEntry = async () => {
  const errEl = document.getElementById('spl-err');
  errEl.style.display = 'none';
  try {
    const fd = new FormData();
    fd.append('title', val('spl-title'));
    fd.append('description', val('spl-desc'));
    fd.append('summary', val('spl-summary'));
    fd.append('rate', val('spl-rate'));
    fd.append('unit', val('spl-unit'));
    fd.append('machine_type', val('spl-mtype'));
    fd.append('part_code', val('spl-part'));
    fd.append('hsn_code', val('spl-hsn'));
    if (document.getElementById('spl-direct').checked) fd.append('direct', '1');
    const fileInput = document.getElementById('spl-image');
    if (fileInput.files[0]) fd.append('image', fileInput.files[0]);
    const r = await apiUpload('/offers/spares-library', fd, 'POST');
    if (r.status === 'Queued') alert('Sent to the review queue (Pending Library Entries for Review) - it joins the library once approved.');
    navigate('offer-options');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteSparesLibraryEntry = async (id) => {
  if (!confirm('Delete this spare from the library?')) return;
  try { await api('/offers/spares-library/' + id, { method: 'DELETE' }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
window.editSparesLibraryEntry = async (id, field, value, el) => {
  try {
    const fd = new FormData();
    fd.append(field, value);
    await apiUpload('/offers/spares-library/' + id, fd, 'PUT');
    flashSaved(el);
  } catch (e) { alert(e.message); navigate('offer-options'); }
};
window.replaceSparesLibraryImage = async (id, fileInput) => {
  if (!fileInput.files[0]) return;
  try {
    const fd = new FormData();
    fd.append('image', fileInput.files[0]);
    await apiUpload('/offers/spares-library/' + id, fd, 'PUT');
    navigate('offer-options');
  } catch (e) { alert(e.message); }
};
window.uploadSparesLibraryBulk = async () => {
  const msgEl = document.getElementById('spl-bulk-msg');
  msgEl.style.display = 'none';
  const fileInput = document.getElementById('spl-bulk-file');
  if (!fileInput.files[0]) { alert('Choose a file first.'); return; }
  try {
    const fd = new FormData();
    fd.append('file', fileInput.files[0]);
    if (document.getElementById('spl-bulk-direct').checked) fd.append('direct', '1');
    const r = await apiUpload('/offers/spares-library/bulk-upload', fd, 'POST');
    msgEl.className = 'msg ok';
    const detail = r.rows.filter(x => x.result !== 'added' && x.result !== 'queued' || (x.near && x.near.length));
    msgEl.innerHTML = `Done: <b>${r.added}</b> added, <b>${r.queued}</b> queued for review, <b>${r.blocked}</b> blocked as duplicate, ${r.skipped} skipped.` +
      (detail.length ? `<details style="margin-top:6px;"><summary style="cursor:pointer;">Row report (${detail.length})</summary><ul style="margin:6px 0 0 18px;">${detail.map(x => `<li>Row ${x.row} &middot; ${esc(x.title) || '-'} &middot; <b>${esc(x.result)}</b> ${x.reason ? '&middot; ' + esc(x.reason) : ''}${x.near && x.near.length ? '&middot; similar to ' + x.near.map(esc).join(', ') : ''}</li>`).join('')}</ul></details>` : '');
    msgEl.style.display = 'block';
    if (r.added || r.queued) { const again = document.getElementById('spl-bulk-file'); again.value = ''; }
  } catch (e) { msgEl.className = 'msg err'; msgEl.textContent = e.message; msgEl.style.display = 'block'; }
};
window.switchClauseLibraryTab = (id) => { CLAUSE_LIBRARY_TAB = id; navigate('offer-options'); };
window.addClause = async () => {
  const errEl = document.getElementById('cl-err');
  errEl.style.display = 'none';
  try {
    await api('/offers/clause-library', { method: 'POST', body: JSON.stringify({
      category: CLAUSE_LIBRARY_TAB, label: val('cl-label'), body: val('cl-body'), sort_order: val('cl-sort'),
    })});
    navigate('offer-options');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.editClause = async (id, field, value) => {
  try { await api('/offers/clause-library/' + id, { method: 'PUT', body: JSON.stringify({ [field]: value }) }); navigate('offer-options'); }
  catch (e) { alert(e.message); navigate('offer-options'); }
};
window.deleteClause = async (id) => {
  if (!confirm('Delete this clause from the library?')) return;
  try { await api('/offers/clause-library/' + id, { method: 'DELETE' }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
window.savePdfTemplate = async () => {
  const errEl = document.getElementById('pt-err');
  errEl.style.display = 'none';
  try {
    const fd = new FormData();
    ['header', 'footer', 'cover'].forEach(piece => {
      fd.append(piece + '_active', document.getElementById(`pt-${piece}-active`).checked);
      const fileEl = document.getElementById(`pt-${piece}-file`);
      if (fileEl.files[0]) fd.append(piece + '_image', fileEl.files[0]);
    });
    await apiUpload('/offers/pdf-template', fd, 'POST');
    navigate('offer-options');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.resetPdfTemplate = async () => {
  if (!confirm('Reset the Offer PDF template to the default letterhead? This removes any uploaded header/footer/cover images.')) return;
  try { await api('/offers/pdf-template', { method: 'DELETE' }); navigate('offer-options'); }
  catch (e) { alert(e.message); }
};
// ===================== Offer PDF Layout Designer (GrapesJS) =====================
// Visual header/footer/cover-page builder backing routes/offers.js's
// /offers/pdf-layout endpoints (see lib/settings.js for storage). GrapesJS
// and its webpage preset are heavy and only needed on this one page, so
// they're loaded lazily (see loadOfferPdfDesignerAssets) rather than in
// index.html's <head>.
//
// Keep this token list in sync with lib/offerPdf.js's mergeTokenMap - an
// unrecognized {{token}} is left as literal text in the rendered PDF rather
// than silently disappearing, so this is the one true list admins should
// pick from instead of typing tokens by hand.
const PDF_DESIGNER_TOKENS = [
  'client.name', 'offer.no', 'offer.subject', 'offer.date', 'offer.version',
  'offer.application', 'offer.type_of_system', 'offer.material_of_construction',
  'company.legal_name', 'company.registered_address', 'company.gstin', 'company.pan',
];
// width/height approximate real print dimensions at 96dpi (A4 width, and the
// PDF's actual top/bottom margins for header/footer) so proportions look
// right while designing - see setDevice('PDF') in initOfferPdfDesignerTab.
// smallText mirrors the fact that Puppeteer's header/footer template
// rendering context (NOT the cover, which renders as part of the normal PDF
// body flow) doesn't inherit the page's CSS at all - lib/offerPdf.js wraps
// designed header/footer content in a 10px Arial default so it isn't
// invisible in the actual PDF, so the canvas should default to roughly the
// same thing while designing.
const PDF_DESIGNER_PIECES = [
  { id: 'header', label: 'Header', width: 794, height: 110, smallText: true },
  { id: 'footer', label: 'Footer', width: 794, height: 98, smallText: true },
  { id: 'cover', label: 'Cover Page', width: 794, height: 1123, smallText: false },
];
let PDF_DESIGNER_TAB = 'header';
let PDF_DESIGNER_LAYOUT = null; // { header, footer, cover }, each { active, html, css, project }
let PDF_DESIGNER_EDITORS = {}; // piece id -> live grapesjs Editor instance for this page visit
let PDF_DESIGNER_ASSETS_PROMISE = null; // guards against loading the vendor <script>/<link> tags twice

function loadOfferPdfDesignerAssets() {
  if (PDF_DESIGNER_ASSETS_PROMISE) return PDF_DESIGNER_ASSETS_PROMISE;
  PDF_DESIGNER_ASSETS_PROMISE = new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/vendor/grapesjs/css/grapes.min.css';
    document.head.appendChild(link);
    const gjsScript = document.createElement('script');
    gjsScript.src = '/vendor/grapesjs/grapes.min.js';
    gjsScript.onload = () => {
      const presetScript = document.createElement('script');
      presetScript.src = '/vendor/grapesjs-preset-webpage/index.js';
      presetScript.onload = () => {
        // grapesjs-preset-webpage's own default block set is just Link/Quote/
        // Text (3 blocks total) - this adds Image and 1/2/3-column layout
        // blocks, the actual capability a header/footer/cover designer needs
        // (e.g. a logo image beside company text in two columns).
        const blocksScript = document.createElement('script');
        blocksScript.src = '/vendor/grapesjs-blocks-basic/index.js';
        blocksScript.onload = () => resolve();
        blocksScript.onerror = () => reject(new Error('Failed to load the GrapesJS basic blocks plugin.'));
        document.head.appendChild(blocksScript);
      };
      presetScript.onerror = () => reject(new Error('Failed to load the GrapesJS webpage preset.'));
      document.head.appendChild(presetScript);
    };
    gjsScript.onerror = () => reject(new Error('Failed to load GrapesJS.'));
    document.head.appendChild(gjsScript);
  });
  return PDF_DESIGNER_ASSETS_PROMISE;
}

function renderOfferPdfDesignerPanel(piece) {
  const data = (PDF_DESIGNER_LAYOUT && PDF_DESIGNER_LAYOUT[piece.id]) || { active: false };
  return `
  <div class="pdfd-panel" data-piece="${piece.id}" style="${PDF_DESIGNER_TAB === piece.id ? '' : 'display:none;'}">
    <label style="display:block;margin-bottom:10px;">
      <input type="checkbox" id="pdfd-active-${piece.id}" ${data.active ? 'checked' : ''}>
      Active (use this designed ${esc(piece.label.toLowerCase())} on offer PDFs instead of the built-in default)
    </label>
    <div class="pdfd-body">
      <div class="pdfd-canvas-col">
        <div class="pdfd-gjs-wrap"><div id="pdfd-canvas-${piece.id}"></div></div>
      </div>
      <div class="pdfd-side">
        <h4 style="margin-top:0;">Merge Fields</h4>
        <p class="muted" style="font-size:12px;">Select an element on the canvas, then click a field to insert it there. With nothing selected, it's copied to the clipboard instead.</p>
        <div class="pdfd-tokens">
          ${PDF_DESIGNER_TOKENS.map(t => `<button type="button" class="pdfd-token-btn" onclick="insertOfferPdfDesignerToken('${piece.id}','${t}')">{{${t}}}</button>`).join('')}
        </div>
        <div style="margin-top:16px;">
          <button class="btn" onclick="saveOfferPdfDesignerPiece('${piece.id}')">Save ${esc(piece.label)}</button><br>
          ${piece.id !== 'cover' ? `<button class="btn outline" onclick="previewOfferPdfDesignerFullPage('${piece.id}')" style="margin-top:8px;">Preview in Full Page</button><br>` : ''}
          <button class="btn outline" onclick="resetOfferPdfDesignerPiece('${piece.id}')" style="margin-top:8px;">Reset ${esc(piece.label)}</button>
        </div>
        <div id="pdfd-err-${piece.id}" class="msg err" style="display:none;margin-top:10px;"></div>
        <div id="pdfd-ok-${piece.id}" class="msg ok" style="display:none;margin-top:10px;"></div>
      </div>
    </div>
  </div>`;
}

PAGES['offer-pdf-designer'] = async (el) => {
  if (ME.role !== 'Admin') {
    el.innerHTML = `<div class="panel"><p class="muted">This page is only available to Admins.</p></div>`;
    return;
  }
  // Tear down any editors left over from a previous visit to this page in
  // this session - the containers below are about to be recreated, so their
  // old iframes/listeners would otherwise just leak.
  Object.values(PDF_DESIGNER_EDITORS).forEach(ed => { try { ed.destroy(); } catch (e) {} });
  PDF_DESIGNER_EDITORS = {};
  const [layout, template] = await Promise.all([api('/offers/pdf-layout'), api('/offers/pdf-template')]);
  PDF_DESIGNER_LAYOUT = layout;
  el.innerHTML = `
    <div class="panel">
      <h3>Offer PDF Layout Designer</h3>
      <p class="muted">Design the offer PDF's header, footer and cover page visually. Each piece can be toggled active independently - leaving a piece inactive keeps the existing built-in default for it. Changes here only apply once you click that piece's Save button.</p>
      <div class="tabs">
        ${PDF_DESIGNER_PIECES.map(p => `<div class="tab pdfd-tab ${PDF_DESIGNER_TAB === p.id ? 'active' : ''}" data-tab="${p.id}" onclick="switchOfferPdfDesignerTab('${p.id}')">${esc(p.label)}</div>`).join('')}
      </div>
      ${PDF_DESIGNER_PIECES.map(p => renderOfferPdfDesignerPanel(p)).join('')}
    </div>
    ${collapsiblePanel('custom-body-template', 'Full Custom Body Template (Word Upload)', `
      <p class="muted">Upload a Word (.docx) document to replace the entire offer body (everything except the header/footer/cover above) with your own layout. The upload is converted to HTML once for you to review and mark up below - it isn't saved or activated until you click Save.</p>
      <p class="muted">Use <code>{{client.name}}</code>, <code>{{offer.subject}}</code>, <code>{{offer.grand_total}}</code>, etc. anywhere as merge fields (unrecognized tokens are left as literal text, so a typo is obvious rather than silently blank). For the scope-of-supply line items, wrap a row template in <code>{{#offer_items}}...{{/offer_items}}</code> - inside it, use <code>{{item.description}}</code>, <code>{{item.qty}}</code>, <code>{{item.unit_price}}</code>, <code>{{item.total_price}}</code>, <code>{{item.item_code}}</code>.</p>
      <input type="file" id="cbt-file" accept=".docx">
      <button class="btn small outline" type="button" onclick="convertCustomBodyDocx()">Convert Uploaded Word Doc to HTML</button>
      <div id="cbt-convert-msg" class="msg" style="display:none;margin-top:8px;"></div>
      <div style="margin-top:10px;">
        <label>Template HTML (edit freely, or paste your own)</label>
        <textarea id="cbt-html" rows="16" style="width:100%;font-family:monospace;font-size:12px;">${esc(template.custom_body_html)}</textarea>
      </div>
      <label style="display:block;margin-top:8px;"><input type="checkbox" id="cbt-active" ${template.custom_body_active ? 'checked' : ''}> Active - use this template instead of the built-in offer body</label>
      <button class="btn small" type="button" onclick="saveCustomBodyTemplate()" style="margin-top:8px;">Save</button>
      <div id="cbt-err" class="msg err" style="display:none;margin-top:8px;"></div>
    `)}`;
  await loadOfferPdfDesignerAssets();
  initOfferPdfDesignerTab(PDF_DESIGNER_TAB);
};
window.convertCustomBodyDocx = async () => {
  const fileInput = document.getElementById('cbt-file');
  const msgEl = document.getElementById('cbt-convert-msg');
  if (!fileInput.files.length) { alert('Choose a .docx file first.'); return; }
  const fd = new FormData();
  fd.append('docx', fileInput.files[0]);
  msgEl.className = 'msg'; msgEl.style.display = 'block'; msgEl.textContent = 'Converting...';
  try {
    const r = await apiUpload('/offers/pdf-template/convert-docx', fd);
    document.getElementById('cbt-html').value = r.html;
    msgEl.className = 'msg ok';
    msgEl.textContent = r.warnings && r.warnings.length ? `Converted, with ${r.warnings.length} note(s): ${r.warnings.join('; ')}` : 'Converted - review and edit the HTML below before saving.';
  } catch (e) { msgEl.className = 'msg err'; msgEl.textContent = e.message; }
};
window.saveCustomBodyTemplate = async () => {
  const errEl = document.getElementById('cbt-err');
  errEl.style.display = 'none';
  try {
    await api('/offers/pdf-template/custom-body', { method: 'PUT', body: JSON.stringify({
      active: document.getElementById('cbt-active').checked, html: val('cbt-html'),
    })});
    navigate('offer-pdf-designer');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};

// GrapesJS canvases need to be visible/sized to lay themselves out
// correctly, so each tab's editor is only created the first time that tab
// is actually switched to (or, for the initial tab, right after this page's
// markup lands in the DOM) - not eagerly for all three up front.
async function initOfferPdfDesignerTab(pieceId) {
  if (PDF_DESIGNER_EDITORS[pieceId]) return; // already mounted this page visit - don't recreate and lose in-progress edits
  await loadOfferPdfDesignerAssets();
  const pieceCfg = PDF_DESIGNER_PIECES.find(p => p.id === pieceId);
  const data = (PDF_DESIGNER_LAYOUT && PDF_DESIGNER_LAYOUT[pieceId]) || {};
  const editor = grapesjs.init({
    container: '#pdfd-canvas-' + pieceId,
    height: pieceId === 'cover' ? '760px' : '340px',
    width: 'auto',
    fromElement: false,
    storageManager: false,
    plugins: ['grapesjs-preset-webpage', 'gjs-blocks-basic'],
    pluginsOpts: {
      'grapesjs-preset-webpage': {},
      // video/map are excluded - neither renders meaningfully in a static
      // printed PDF, so they'd just be dead weight in the block list.
      'gjs-blocks-basic': { blocks: ['column1', 'column2', 'column3', 'text', 'image', 'link'] },
    },
    deviceManager: {
      devices: [
        { id: 'pdf-' + pieceId, name: 'PDF', width: pieceCfg.width + 'px', height: pieceCfg.height + 'px' },
      ],
    },
  });
  try { editor.setDevice('PDF'); } catch (e) { /* non-fatal - editor still usable at its default device */ }
  // Style Manager's "Dimension" sector (margin/padding/width/height) starts
  // collapsed by default and is easy to miss behind a generic accordion
  // label - spacing is the single most-needed control when laying out a
  // header/footer, so auto-open it whenever something gets selected.
  editor.on('component:selected', () => {
    try {
      const dim = editor.StyleManager.getSector('dimension');
      if (dim) dim.set('open', true);
    } catch (e) { /* non-fatal - Style Manager still usable, just collapsed */ }
  });
  if (pieceCfg.smallText) {
    // Puppeteer's header/footer template context doesn't inherit the page's
    // CSS at all (see lib/offerPdf.js) - approximate its 10px Arial default
    // here too, so what's designed isn't wildly bigger than the real PDF.
    editor.on('load', () => {
      const doc = editor.Canvas.getDocument();
      if (!doc || !doc.body) return;
      doc.body.style.fontSize = '10px';
      doc.body.style.fontFamily = 'Arial, sans-serif';
      if (!doc.getElementById('pdfd-base-style')) {
        const style = doc.createElement('style');
        style.id = 'pdfd-base-style';
        style.textContent = 'body{font-size:10px;font-family:Arial,sans-serif;}';
        doc.head.appendChild(style);
      }
    });
  }
  if (data.project) {
    try { editor.loadProjectData(data.project); }
    catch (e) { console.error('offer-pdf-designer: failed to load saved project data for ' + pieceId, e); }
  }
  PDF_DESIGNER_EDITORS[pieceId] = editor;
}

window.switchOfferPdfDesignerTab = (id) => {
  if (PDF_DESIGNER_TAB === id) return;
  PDF_DESIGNER_TAB = id;
  document.querySelectorAll('.pdfd-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === id));
  document.querySelectorAll('.pdfd-panel').forEach(p => { p.style.display = p.dataset.piece === id ? '' : 'none'; });
  initOfferPdfDesignerTab(id);
};

function offerPdfDesignerToast(pieceId, msg, isErr) {
  const okEl = document.getElementById('pdfd-ok-' + pieceId);
  const errEl = document.getElementById('pdfd-err-' + pieceId);
  if (isErr) {
    if (okEl) okEl.style.display = 'none';
    if (errEl) { errEl.textContent = msg; errEl.style.display = 'block'; }
  } else {
    if (errEl) errEl.style.display = 'none';
    if (okEl) { okEl.textContent = msg; okEl.style.display = 'block'; }
  }
}

window.insertOfferPdfDesignerToken = (pieceId, token) => {
  const text = '{{' + token + '}}';
  const editor = PDF_DESIGNER_EDITORS[pieceId];
  const selected = editor && editor.getSelected();
  if (selected) {
    try {
      selected.append(text);
      offerPdfDesignerToast(pieceId, 'Inserted ' + text + ' into the selected element.');
      return;
    } catch (e) { /* fall through to clipboard */ }
  }
  const copied = () => offerPdfDesignerToast(pieceId, 'Copied ' + text + ' to the clipboard - select a text element on the canvas first, or paste it in now.');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(copied).catch(() => alert('Merge field: ' + text));
  } else {
    alert('Merge field: ' + text);
  }
};

window.saveOfferPdfDesignerPiece = async (pieceId) => {
  const editor = PDF_DESIGNER_EDITORS[pieceId];
  if (!editor) { offerPdfDesignerToast(pieceId, 'Editor is not ready yet - try again in a moment.', true); return; }
  try {
    const html = editor.getHtml();
    const css = editor.getCss() || '';
    const project = editor.getProjectData();
    const active = document.getElementById('pdfd-active-' + pieceId).checked;
    // The endpoint returns the FULL {header,footer,cover} layout (matching
    // GET), not just this one piece - replace the whole cached copy, don't
    // nest it under pieceId.
    PDF_DESIGNER_LAYOUT = await api('/offers/pdf-layout/' + pieceId, {
      method: 'PUT',
      body: JSON.stringify({ active, html, css, project }),
    });
    offerPdfDesignerToast(pieceId, 'Saved.');
  } catch (e) { offerPdfDesignerToast(pieceId, e.message, true); }
};

// Shows the designed header/footer inside a full A4 page mockup, at the
// exact proportions generateOfferPdf() actually renders at (page.pdf()'s
// margin: top 30mm, bottom 26mm, left/right 15mm - lib/offerPdf.js). The
// isolated per-piece canvas above only ever shows the header/footer's own
// small strip, which was the whole complaint: no way to see how it sits
// against real body content or the page's other margins. Unlike the body,
// a designed header/footer spans the FULL page width with no left/right
// inset (see headerTemplate()/footerTemplate()'s Layout-Designer branch,
// which wraps designed html with no margin, vs the built-in default's own
// `margin:0 15mm`) - so this mockup deliberately does NOT inset the piece
// being previewed, only the placeholder body text, to show that difference
// rather than hide it.
window.previewOfferPdfDesignerFullPage = (pieceId) => {
  const editor = PDF_DESIGNER_EDITORS[pieceId];
  if (!editor) { offerPdfDesignerToast(pieceId, 'Editor is not ready yet - try again in a moment.', true); return; }
  const html = editor.getHtml();
  const css = editor.getCss() || '';
  const otherId = pieceId === 'header' ? 'footer' : 'header';
  const otherLabel = pieceId === 'header' ? 'Footer' : 'Header';
  const pieceLabel = pieceId === 'header' ? 'Header' : 'Footer';
  const placeholderBody = `
    <h2 style="font-size:14px;text-decoration:underline;margin:0 0 10px;">Sample Section Title</h2>
    <p style="margin:0 0 10px;">This placeholder text stands in for the offer's actual body content (Company Profile, Project Data Sheet, Scope Of Supply, etc.) so you can see how much room is left between the ${pieceLabel.toLowerCase()} and the rest of the page.</p>
    <p style="margin:0 0 10px;">Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.</p>
    <p style="margin:0;">Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.</p>`;
  const otherPlaceholder = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:#aaa;font-size:11px;font-family:Arial,sans-serif;border:1px dashed #ccc;box-sizing:border-box;">${esc(otherLabel)} area (design it on the ${esc(otherLabel)} tab to see it here too)</div>`;
  const headerContent = pieceId === 'header' ? `<style>${css}</style><div style="font-size:10px;font-family:Arial,sans-serif;">${html}</div>` : otherPlaceholder;
  const footerContent = pieceId === 'footer' ? `<style>${css}</style><div style="font-size:10px;font-family:Arial,sans-serif;">${html}</div>` : otherPlaceholder;
  const pageMockup = `
    <div style="width:210mm;min-height:297mm;background:#fff;margin:20px auto;box-shadow:0 0 12px rgba(0,0,0,.25);position:relative;overflow:hidden;font-family:Arial,sans-serif;">
      <div style="position:absolute;top:0;left:0;right:0;height:30mm;box-sizing:border-box;overflow:hidden;border-bottom:1px dotted #c00;">${headerContent}</div>
      <div style="position:absolute;top:30mm;bottom:26mm;left:15mm;right:15mm;box-sizing:border-box;overflow:hidden;">${placeholderBody}</div>
      <div style="position:absolute;bottom:0;left:0;right:0;height:26mm;box-sizing:border-box;overflow:hidden;border-top:1px dotted #c00;">${footerContent}</div>
    </div>`;
  const bodyHTML = `
    <p class="muted" style="font-size:12px;">Actual A4 proportions (210mm x 297mm) at the real page margins this offer PDF prints with. The dotted red lines mark where the header/footer strip ends and the body's own margin begins - notice the header/footer span the full page width, while body text is inset 15mm on each side.</p>
    <div style="max-height:75vh;overflow:auto;background:#eee;padding:12px;border-radius:6px;">${pageMockup}</div>`;
  openMiniModal(pieceLabel + ' - Full Page Preview', bodyHTML, 860);
};

window.resetOfferPdfDesignerPiece = async (pieceId) => {
  if (!confirm('Reset this ' + pieceId + ' back to blank/inactive? This discards its saved design and cannot be undone.')) return;
  try {
    await api('/offers/pdf-layout/' + pieceId, { method: 'DELETE' });
    navigate('offer-pdf-designer');
  } catch (e) { alert(e.message); }
};

// ---- Users & Roles ----
// Roles whose Job Cards workbench depends on the user's ROLE matching one
// of these exactly (see lib/pipeline.js PIPELINE_STAGES/SUB_STAGES, plus
// Service) - used only to warn the Admin in the UI when department is left
// blank or looks mismatched, since that silently breaks the account's job
// card visibility with no obvious symptom (a real, previously-reported bug:
// an HOD set on a role but the tab was empty/missing because the account's
// department was blank or the role picked didn't actually match).
const DEPT_SCOPED_ROLE_NAMES = ['Design', 'Purchase', 'Electrical', 'Store', 'LaserBending', 'Manufacturing',
  'Fitting', 'Tacking', 'Welding', 'BuffingSandblast', 'Painting', 'Assembling', 'Packing', 'Shipping', 'Installation', 'Service'];
PAGES.users = async (el) => {
  const users = await api('/masters/users');
  const roles = await api('/masters/roles');
  const depts = await api('/masters/departments');
  const freeEmployees = await api('/masters/employees-without-login');
  const dlg = await api('/approvals/delegations');
  window.__FREE_EMPLOYEES = freeEmployees;
  window.__USER_ROLES = roles; window.__USER_DEPTS = depts; window.__USER_CACHE = users;
  setTimeout(() => renderAuditHistoryPanel({ containerId: 'users-history-box', title: 'Users & Roles Change History', sections: ['Users', 'Roles'] }), 0);
  el.innerHTML = `
    <div class="panel"><h3>Add User</h3>
      <div class="form-grid">
        <div><label>Username</label><input id="us-username"></div>
        <div><label>Full Name</label><input id="us-name"></div>
        <div><label>Email (for welcome email &amp; password reset)</label><input id="us-email" type="email"></div>
        <div><label>Password</label><input id="us-pass" type="text" placeholder="Leave blank to auto-generate + email"></div>
        <div><label>Role</label><select id="us-role" onchange="checkUserDeptWarning()">${roles.map(r => `<option value="${r.id}" data-name="${esc(r.name)}">${esc(r.name)}</option>`).join('')}</select></div>
        <div><label>Department</label><select id="us-dept" onchange="checkUserDeptWarning()"><option value="">-</option>${depts.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
        <div><label><input id="us-supervisor" type="checkbox"> Supervisor (team / floor lead: acts on every card in this role's queue, allocates work, sees the department report)</label></div>
        <div><label><input id="us-hod" type="checkbox" onchange="checkUserDeptWarning()"> HOD (Head of Department: department approvals, HOD reminders and digests, To-Dos, plus everything a Supervisor can do)</label></div>
        <div><label>Employee (links this login to their HR/payroll record)</label>
          <select id="us-employee">
            <option value="">- No linked employee -</option>
            ${freeEmployees.map(e => `<option value="${e.id}">${esc(e.employee_code || '')} - ${esc(e.full_name)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div id="us-dept-warning" class="msg err" style="display:none;margin-top:8px;"></div>
      <div id="us-hod-warning" class="msg warn" style="display:none;margin-top:8px;"></div>
      <div class="stg-savebar"><button class="btn" onclick="addUser()">Create User</button></div>
    </div>
    ${collapsiblePanel('users-list', `Users (${users.length})`, `
      ${tableHTML(['Username', 'Name', 'Email', 'Role', 'Department', 'Supervisor', 'HOD', 'Linked Employee', 'Status', 'Action'], users, u => `
        <tr><td>${esc(u.username)}</td><td>${esc(u.full_name)}</td><td>${esc(u.email)||'<span class="muted">Not set</span>'}</td><td>${esc(u.role)}</td><td>${esc(u.department)||'<span class="muted">Not set</span>'}</td>
        <td>${u.is_supervisor ? '<span class="badge active">Supervisor</span>' : '-'}</td>
        <td>${u.is_hod ? '<span class="badge active">HOD</span>' : '-'}</td>
        <td>${u.employee_id ? esc(u.employee_code || '') + ' - ' + esc(u.employee_name) : '<span class="muted">Not linked</span>'}</td>
        <td>${badge(u.is_active ? 'active' : 'Rejected')}${u.must_change_password ? ' <span class="badge Pending" title="Must set their own password at next login">Pending activation</span>' : ''}</td>
        <td>${actionButtonsCell(`
          <button class="btn small outline" onclick="openEditUser(${u.id})">Edit</button>
          <button class="btn small outline" onclick="toggleUser(${u.id})">${u.is_active ? 'Deactivate' : 'Activate'}</button>
          <button class="btn small outline" onclick="linkUserEmployee(${u.id})">${u.employee_id ? 'Change Link' : 'Link Employee'}</button>
        `)}</td></tr>`)}
    `)}
    ${hodDelegationsPanelHTML(dlg)}
    <div class="panel" id="user-edit-panel" style="display:none;"><h3>Edit User</h3><div id="user-edit-body"></div></div>
    <div id="users-history-box"></div>`;
};
// Admin view of HOD out-of-office delegations (collapsed by default); Manage
// opens the same modal HODs use from My Approvals (openDelegationModal).
function hodDelegationsPanelHTML(dlg) {
  const live = dlg.active.map(a => `<tr><td>${esc(a.hod_name)}</td><td>${esc(a.delegate_name)}</td><td>${a.source === 'leave' ? 'Approved leave' : 'Manual'}</td><td>${a.to_date ? fmtDMY(a.to_date) : 'Until ended'}</td></tr>`).join('');
  const upcoming = dlg.rows.filter(r => r.from_date > dlg.today).map(r => `<tr><td>${esc(r.hod_name)}</td><td>${esc(r.delegate_name)}</td><td>Starts ${fmtDMY(r.from_date)}</td><td>${r.to_date ? fmtDMY(r.to_date) : 'Until ended'}</td></tr>`).join('');
  return collapsiblePanel('hod-delegations', `HOD Delegations <span class="muted" style="font-weight:normal;">(${dlg.active.length} active)</span>`, `
    <p class="muted" style="margin-top:0;">An HOD on leave or out of office hands HOD authority to a Supervisor of their department. Both can act while it is active.</p>
    <button class="btn small" type="button" onclick="openDelegationModal()">Manage Delegations</button>
    ${live || upcoming ? `<div style="overflow-x:auto;margin-top:10px;"><table><thead><tr><th>HOD</th><th>Delegate</th><th>Type</th><th>Until</th></tr></thead><tbody>${live}${upcoming}</tbody></table></div>` : '<div class="empty">No active or upcoming delegations.</div>'}`);
}
// A role like Design/Purchase/LaserBending/etc. only gets its own "Job
// Cards" sidebar tab and workbench if the account ALSO has a Department set
// (see boot()'s DEPT_OWN_GROUP logic) - the role decides WHICH cards show,
// the department decides WHETHER the tab appears at all. Leaving department
// blank on one of these roles silently produces an account with no Job
// Cards tab whatsoever, which is easy to miss when creating a user.
window.checkUserDeptWarning = (prefix) => {
  prefix = prefix || 'us';
  const roleSel = document.getElementById(prefix + '-role');
  const deptSel = document.getElementById(prefix + '-dept');
  const warnEl = document.getElementById(prefix + '-dept-warning');
  if (!roleSel || !deptSel || !warnEl) return;
  const roleName = roleSel.selectedOptions[0] && roleSel.selectedOptions[0].getAttribute('data-name');
  if (DEPT_SCOPED_ROLE_NAMES.includes(roleName) && !deptSel.value) {
    warnEl.style.display = 'block';
    warnEl.textContent = `The "${roleName}" role needs a Department set, or this user won't get a Job Cards tab at all.`;
  } else {
    warnEl.style.display = 'none';
  }
  checkHodWarning(prefix);
};
// Soft, non-blocking: more than one HOD per department is allowed (leave
// cover), but Admin should notice when ticking a second one.
function checkHodWarning(prefix) {
  const box = document.getElementById(prefix + '-hod');
  const warnEl = document.getElementById(prefix + '-hod-warning');
  const dept = document.getElementById(prefix + '-dept');
  if (!box || !warnEl || !dept) return;
  const editingId = prefix === 'ue' ? window.__EDITING_USER_ID : null;
  const others = box.checked && dept.value
    ? (window.__USER_CACHE || []).filter(u => u.is_hod && u.is_active && String(u.department_id) === dept.value && u.id !== editingId)
    : [];
  warnEl.style.display = others.length ? 'block' : 'none';
  warnEl.textContent = others.length
    ? `Note: ${others.map(u => u.full_name).join(', ')} ${others.length > 1 ? 'are' : 'is'} already HOD of this department. Both will receive this department's HOD approvals and reminders.`
    : '';
}
window.addUser = async () => {
  try {
    const r = await api('/masters/users', { method: 'POST', body: JSON.stringify({
      username: val('us-username'), password: val('us-pass'), full_name: val('us-name'), email: val('us-email'), role_id: val('us-role'),
      department_id: val('us-dept') || null, employee_id: val('us-employee') || null,
      is_supervisor: document.getElementById('us-supervisor').checked,
      is_hod: document.getElementById('us-hod').checked,
    })});
    if (r.welcome_email && r.welcome_email.attempted) {
      alert(r.welcome_email.sent
        ? 'User created. A welcome email with login details was sent.'
        : `User created, but the welcome email was not sent: ${r.welcome_email.reason || 'unknown reason'}.${r.password_used ? ' Temporary password: ' + r.password_used : ''}`);
    } else if (r.password_used) {
      alert(`User created. No email on file, so nothing was sent - temporary password: ${r.password_used}`);
    }
    navigate('users');
  } catch (e) { alert(e.message); }
};
// Edit User (2026-10-13: converted from a bottom-of-page scroll-to panel to
// the generic popup - see openEditVendor's own comment for why). The
// #user-edit-panel bottom panel stays in the page for linkUserEmployee's
// own Change Link flow (not part of this ask) - independent now, no
// conflict since the popup is a floating overlay.
window.openEditUser = (id) => {
  const u = (window.__USER_CACHE || []).find(x => x.id === id);
  if (!u) return;
  const roles = window.__USER_ROLES || [];
  const depts = window.__USER_DEPTS || [];
  window.__EDITING_USER_ID = id;
  openAppModal('Edit User — ' + esc(u.username), `<div class="stg-modal">
    <div class="form-grid">
      <div><label>Full Name</label><input id="ue-name" value="${esc(u.full_name)}"></div>
      <div><label>Email</label><input id="ue-email" type="email" value="${esc(u.email)}"></div>
      <div><label>Role</label><select id="ue-role" onchange="checkUserDeptWarning('ue')">${roles.map(r => `<option value="${r.id}" data-name="${esc(r.name)}" ${r.id===u.role_id?'selected':''}>${esc(r.name)}</option>`).join('')}</select></div>
      <div><label>Department</label><select id="ue-dept" onchange="checkUserDeptWarning('ue')"><option value="">-</option>${depts.map(d => `<option value="${d.id}" ${d.id===u.department_id?'selected':''}>${esc(d.name)}</option>`).join('')}</select></div>
      <div><label><input id="ue-supervisor" type="checkbox" ${u.is_supervisor?'checked':''}> Supervisor (team / floor lead)</label></div>
      <div><label><input id="ue-hod" type="checkbox" ${u.is_hod?'checked':''} onchange="checkUserDeptWarning('ue')"> HOD (Head of Department)</label></div>
      <div><label>Reset Password (optional)</label><input id="ue-pass" type="text" placeholder="Leave blank to keep current password"></div>
    </div>
    <div id="ue-dept-warning" class="msg err" style="display:none;margin-top:8px;"></div>
    <div id="ue-hod-warning" class="msg warn" style="display:none;margin-top:8px;"></div>
    <button class="btn" id="ue-save-btn" onclick="saveEditUser(${id})">Save Changes</button>
    <div id="ue-err" class="msg err" style="display:none;margin-top:8px;"></div></div>`);
  checkUserDeptWarning('ue');
};
window.saveEditUser = async (id) => {
  const errEl = document.getElementById('ue-err');
  try {
    const body = {
      full_name: val('ue-name'), email: val('ue-email'), role_id: val('ue-role'), department_id: val('ue-dept') || null,
      is_supervisor: document.getElementById('ue-supervisor').checked,
      is_hod: document.getElementById('ue-hod').checked,
    };
    if (val('ue-pass').trim()) body.password = val('ue-pass').trim();
    await api(`/masters/users/${id}`, { method: 'PUT', body: JSON.stringify(body) });
    confirmSavedThenClose('ue-save-btn', 'users');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.toggleUser = async (id) => {
  await api(`/masters/users/${id}/toggle`, { method: 'PATCH' });
  navigate('users');
};
// Opens the shared Edit-panel area with a searchable employee picker instead
// of the old native prompt() numbered list (2026-10-08) - that list was every
// active employee without a login, which in a real install runs into the
// hundreds; Chrome's prompt() dialog has no scrollbar once its text exceeds
// a fixed height, so anything past roughly the first 20 entries was simply
// unreachable, with no error or indication more existed beyond the "..." cutoff.
window.linkUserEmployee = async (id) => {
  const u = (window.__USER_CACHE || []).find(x => x.id === id);
  if (!u) return;
  const freeEmployees = window.__FREE_EMPLOYEES || await api('/masters/employees-without-login');
  // employees-without-login deliberately excludes every already-linked
  // employee, including this user's own current one - re-add it here so
  // "Change Link" shows (and defaults to) what's actually linked today,
  // not an empty/blank picker that looks like nothing is set.
  const options = u.employee_id && !freeEmployees.some(e => e.id === u.employee_id)
    ? [{ id: u.employee_id, employee_code: u.employee_code, full_name: u.employee_name }, ...freeEmployees]
    : freeEmployees;
  const panel = document.getElementById('user-edit-panel');
  document.getElementById('user-edit-body').innerHTML = `
    <h3 style="margin-top:0;">${u.employee_id ? 'Change' : 'Link'} Employee - ${esc(u.full_name)}</h3>
    <div class="form-grid">
      <div><label>Employee</label>${employeePickerHTML('lue-employee', options, u.employee_id)}</div>
    </div>
    <button class="btn" type="button" onclick="saveLinkUserEmployee(${id})">Save</button>
    <button class="btn outline" type="button" onclick="document.getElementById('user-edit-panel').style.display='none'">Cancel</button>
    ${u.employee_id ? `<button class="btn outline" type="button" style="margin-left:6px;" onclick="unlinkUserEmployee(${id})">Unlink</button>` : ''}
    <div id="lue-err" class="msg err" style="display:none;margin-top:8px;"></div>`;
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};
window.saveLinkUserEmployee = async (id) => {
  const errEl = document.getElementById('lue-err');
  errEl.style.display = 'none';
  const employee_id = val('lue-employee');
  if (!employee_id) { errEl.textContent = 'Pick an employee, or use Unlink to remove the current link.'; errEl.style.display = 'block'; return; }
  try {
    await api(`/masters/users/${id}/link-employee`, { method: 'PATCH', body: JSON.stringify({ employee_id: Number(employee_id) }) });
    navigate('users');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.unlinkUserEmployee = async (id) => {
  if (!confirm('Unlink this employee from the login?')) return;
  try {
    await api(`/masters/users/${id}/link-employee`, { method: 'PATCH', body: JSON.stringify({ employee_id: null }) });
    navigate('users');
  } catch (e) { alert(e.message); }
};

// ---- User Access (Admin only): which pages each role can see ----
PAGES.access = async (el) => {
  const data = await api('/admin/access');
  setTimeout(() => renderAuditHistoryPanel({ containerId: 'access-history-box', title: 'User Access, Roles & Permissions Change History', sections: ['User Access', 'Roles'] }), 0);
  el.innerHTML = `
    <div class="panel">
      <h3>Access by User</h3>
      <p class="muted">Pick a person to see and change exactly what they can see, grouped the same way as the sidebar. Tick a whole group to grant every page in it at once, then expand the group to remove specific pages within it. Anything you don't touch here just follows their role's default access, configured further down.</p>
      <select id="au-user-select" onchange="loadUserAccess(this.value)"><option value="">Loading users...</option></select>
      <div id="au-body" style="margin-top:12px;"></div>
    </div>
    ${collapsiblePanel('extra-page-access', 'Grant Extra Page Access (Round 3)', `
      <p class="muted">On top of the role-based matrix below, grant one page either to an entire department (applies to every current AND future user in it) or to specific individual users. Useful for one-off exceptions without changing a whole role's config. This only makes a page <b>visible</b> - if it's a page where the user needs to actually submit/approve/manage something (e.g. Service & Spares), also grant Extra Permission Access or Cross-Department Oversight below for that role, or they'll see the page but get "Access denied: missing permission" when they try to act on it.</p>
      <div id="extra-access-form"></div>
      <div id="extra-access-list"></div>
    `)}
    ${collapsiblePanel('extra-permission-access', 'Grant Extra Permission Access', `
      <p class="muted">The other half of Extra Page Access above: grant one specific action permission (e.g. store.manage) to an entire department or to specific individual users, without widening it to their whole role via the Role Permissions matrix below. Pair this with Extra Page Access when someone needs to both see a page and actually act on it, without granting the whole role those rights.</p>
      <div id="extra-perm-form"></div>
      <div id="extra-perm-list"></div>
    `)}
    ${collapsiblePanel('role-oversight', 'Cross-Department Oversight (Round 22)', `
      <p class="muted">Grant a specific user full supervisor-level reach into another role's domain - Job Cards allocation, To-Do oversight, and any permission-gated page that role has - without changing that user's own role or department. For a real-world HOD who covers two departments (e.g. Electrical & Service) rather than actually merging those departments/roles. This grants back-end authority only; pair it with Extra Page Access above if their own role's page list doesn't already show the other department's pages.</p>
      <div id="role-oversight-form"></div>
      <div id="role-oversight-list"></div>
    `)}
    ${collapsiblePanel('access-by-role', 'User Access by Role', `
      <p class="muted">Tick the pages a role is allowed to see in the sidebar. A role with nothing configured (marked "Unrestricted") sees every page, same as today - saving any selection for a role switches it to that fixed list. Admin can always see everything and can't be restricted.</p>
      <div id="access-body"></div>
    `)}
    ${collapsiblePanel('role-permissions', 'Role Permissions', `
      <p class="muted">Tick the actions a role is allowed to perform (separate from page visibility above - a role can see a page and still be blocked from acting on it if it's missing the permission that page's actions check). Unlike page visibility, there's no "unrestricted by default" here - a role's own starting set is whatever was granted when the app was built; use this to add or remove from it, e.g. letting a non-Store role manage Item Master.</p>
      <div class="panel" style="margin-bottom:12px;">
        <label style="font-weight:600;">Scope for "Plan / Edit Department Targets - Spares projects"</label>
        <p class="muted" style="margin-top:2px;">Whoever is granted this permission below can open the Targets sheet's Plan/Edit Department Targets without needing Project Manager/Admin access. This one setting decides how far that reach goes, for every role it's granted to.</p>
        <select id="rp-spares-mode" style="margin-top:6px;">
          <option value="spares_only">Spares projects only (default) - a Standard project still needs project.manage</option>
          <option value="same_as_manage">Same as full Plan access - any project</option>
        </select>
        <button class="btn small" style="margin-left:8px;" onclick="saveProjectPlanSparesMode()">Save Scope</button>
      </div>
      <div id="role-perm-body"></div>
    `)}
    <div id="access-history-box"></div>`;
  const sparesMode = await api('/settings/project-plan-spares-mode');
  document.getElementById('rp-spares-mode').value = sparesMode.mode;
  await renderUserAccessPanel(data.pageCatalog);
  await renderExtraAccessPanel(data.pageCatalog);
  await renderExtraPermissionAccessPanel();
  await renderRoleOversightPanel();
  await renderRolePermissionsPanel();
  const body = document.getElementById('access-body');
  // "User Access" and "Approval Matrix" are always Admin-only regardless of
  // any role's configured pages (see NAV's hardcoded filter), so offering
  // them as checkboxes here would be meaningless - ticking them would have
  // no visible effect for anyone but Admin.
  const catalogForRoles = filterAccessCatalog(data.pageCatalog);
  body.innerHTML = data.roles.filter(r => r.name !== 'Admin').map(r => `
    <div class="panel access-role-panel collapsed" style="margin-bottom:12px;" id="access-panel-${r.id}">
      <h4 class="access-role-head" onclick="toggleAccessRolePanel(${r.id})">
        <span>${esc(r.name)} ${r.configured ? '<span class="badge OnHold">Restricted</span>' : '<span class="muted">(Unrestricted - sees everything)</span>'}</span>
        <span class="chev">&#9660;</span>
      </h4>
      <div class="access-grid" id="access-role-${r.id}">
        ${catalogForRoles.map(g => {
          const groupIds = g.items.map(it => it.id);
          const checkedCount = groupIds.filter(id => !r.configured || (r.allowedPages||[]).includes(id)).length;
          return `
          <div class="access-group">
            <div class="access-group-title">
              <label style="margin:0;cursor:pointer;font-weight:inherit;">
                <input type="checkbox" class="ar-group-toggle" data-role="${r.id}" data-group="${esc(g.group)}" ${checkedCount === groupIds.length ? 'checked' : ''} onchange="toggleArGroup(this)">
                ${esc(g.group)}
              </label>
            </div>
            ${g.items.map(it => `
              <label class="access-item"><input type="checkbox" class="ar-page" data-role="${r.id}" data-group="${esc(g.group)}" value="${it.id}" ${(!r.configured || (r.allowedPages||[]).includes(it.id)) ? 'checked' : ''}> ${esc(it.label)}</label>
            `).join('')}
          </div>`;
        }).join('')}
      </div>
      <div class="access-role-actions stg-savebar" style="margin-top:10px;">
        <button class="btn small" onclick="saveAccess(${r.id})">Save Access for ${esc(r.name)}</button>
        ${r.configured ? `<button class="btn small outline" onclick="resetAccess(${r.id})">Reset to Unrestricted</button>` : ''}
      </div>
    </div>`).join('');
};
window.toggleAccessRolePanel = (roleId) => {
  const panel = document.getElementById(`access-panel-${roleId}`);
  if (panel) panel.classList.toggle('collapsed');
};
// Module/group-level "select all" header (2026-10-08) - ticking the group
// checkbox grants or revokes every page in that module for this role at
// once, instead of clicking each page individually; mirrors the per-user
// screen's own au-group-toggle above, just scoped by role too since every
// role's panel renders on this same page simultaneously (the per-user
// screen only ever shows one user's panel at a time, so it didn't need the
// extra scoping).
window.toggleArGroup = (checkbox) => {
  const role = checkbox.dataset.role, group = checkbox.dataset.group;
  document.querySelectorAll('.ar-page').forEach(cb => {
    if (cb.dataset.role === role && cb.dataset.group === group) cb.checked = checkbox.checked;
  });
};
// "User Access" and "Approval Matrix" are always Admin-only client-side
// (see NAV's hardcoded filter above) no matter what any role/user access
// config says - shared by the role matrix and the per-user screen below so
// neither offers a checkbox that can never actually do anything.
function filterAccessCatalog(pageCatalog) {
  return pageCatalog
    .map(g => ({ group: g.group, items: g.items.filter(it => it.id !== 'access' && it.id !== 'approval-matrix') }))
    .filter(g => g.items.length);
}
// Role Permissions (2026-10-09) - grant/revoke an action-level permission
// code per role, admin-UI-driven and freely revocable (unlike a boot-time
// bootstrap*() grant in db/index.js, which re-applies on every restart and
// so can never actually be taken away through the app). Same accordion/
// group-toggle/checkbox shape as the User Access by Role matrix above, just
// over lib/permissionCatalog.js's PERMISSION_CATALOG instead of pages.
async function renderRolePermissionsPanel() {
  const data = await api('/admin/permissions');
  window.__PERMISSION_CATALOG = data.permissionCatalog;
  const body = document.getElementById('role-perm-body');
  body.innerHTML = data.roles.map(r => `
    <div class="panel access-role-panel collapsed" style="margin-bottom:12px;" id="rp-panel-${r.id}">
      <h4 class="access-role-head" onclick="toggleRolePermPanel(${r.id})">
        <span>${esc(r.name)} <span class="muted">(${r.grantedCodes.length} permission${r.grantedCodes.length === 1 ? '' : 's'} granted)</span></span>
        <span class="chev">&#9660;</span>
      </h4>
      <div class="access-grid" id="rp-role-${r.id}">
        ${data.permissionCatalog.map(g => {
          const groupCodes = g.items.map(it => it.code);
          const checkedCount = groupCodes.filter(c => r.grantedCodes.includes(c)).length;
          return `
          <div class="access-group">
            <div class="access-group-title">
              <label style="margin:0;cursor:pointer;font-weight:inherit;">
                <input type="checkbox" class="rp-group-toggle" data-role="${r.id}" data-group="${esc(g.group)}" ${checkedCount === groupCodes.length ? 'checked' : ''} onchange="toggleRpGroup(this)">
                ${esc(g.group)}
              </label>
            </div>
            ${g.items.map(it => `
              <label class="access-item"><input type="checkbox" class="rp-code" data-role="${r.id}" data-group="${esc(g.group)}" value="${esc(it.code)}" ${r.grantedCodes.includes(it.code) ? 'checked' : ''}> ${esc(it.label)}</label>
            `).join('')}
          </div>`;
        }).join('')}
      </div>
      <div class="access-role-actions stg-savebar" style="margin-top:10px;">
        <button class="btn small" onclick="saveRolePermissions(${r.id})">Save Permissions for ${esc(r.name)}</button>
      </div>
    </div>`).join('');
}
window.toggleRolePermPanel = (roleId) => {
  const panel = document.getElementById(`rp-panel-${roleId}`);
  if (panel) panel.classList.toggle('collapsed');
};
window.saveProjectPlanSparesMode = async () => {
  const mode = document.getElementById('rp-spares-mode').value;
  try {
    await api('/settings/project-plan-spares-mode', { method: 'PUT', body: JSON.stringify({ mode }) });
    alert('Scope saved.');
  } catch (e) { alert(e.message); }
};
window.toggleRpGroup = (checkbox) => {
  const role = checkbox.dataset.role, group = checkbox.dataset.group;
  document.querySelectorAll('.rp-code').forEach(cb => {
    if (cb.dataset.role === role && cb.dataset.group === group) cb.checked = checkbox.checked;
  });
};
window.saveRolePermissions = async (roleId) => {
  const codes = Array.from(document.querySelectorAll(`.rp-code[data-role="${roleId}"]:checked`)).map(cb => cb.value);
  try {
    await api(`/admin/permissions/${roleId}`, { method: 'PUT', body: JSON.stringify({ codes }) });
    await renderRolePermissionsPanel();
  } catch (e) { alert(e.message); }
};
async function renderUserAccessPanel(pageCatalog) {
  const users = await api('/masters/users');
  const selectEl = document.getElementById('au-user-select');
  const selectable = users.filter(u => u.role !== 'Admin' && u.is_active);
  selectEl.innerHTML = `<option value="">- Select a user -</option>` +
    selectable.map(u => `<option value="${u.id}">${esc(u.full_name)} (${esc(u.role)}${u.department ? ' - ' + esc(u.department) : ''})</option>`).join('');
}
window.loadUserAccess = async (userId) => {
  const bodyEl = document.getElementById('au-body');
  if (!userId) { bodyEl.innerHTML = ''; return; }
  const data = await api('/admin/access/user/' + userId);
  window.__AU_DATA = data;
  const catalog = filterAccessCatalog(data.pageCatalog);
  const allIds = catalog.flatMap(g => g.items.map(it => it.id));
  const effective = new Set(data.baselinePages === null ? allIds : data.baselinePages.filter(id => allIds.includes(id)));
  Object.entries(data.overrides).forEach(([pid, access]) => {
    if (access === 'granted') effective.add(pid); else effective.delete(pid);
  });
  bodyEl.innerHTML = `
    <p class="muted">${esc(data.user.full_name)} &mdash; Role: ${esc(data.user.role_name)}${data.user.department_name ? ' &middot; ' + esc(data.user.department_name) : ''}
      ${data.roleConfigured ? '' : ' <span class="muted">(role is Unrestricted by default - everything below starts checked unless you uncheck it)</span>'}</p>
    ${catalog.map(g => {
      const groupIds = g.items.map(it => it.id);
      const checkedCount = groupIds.filter(id => effective.has(id)).length;
      const groupKey = 'au-group-' + g.group.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      return collapsiblePanel(groupKey, `
        <label style="margin:0;" onclick="event.stopPropagation();">
          <input type="checkbox" class="au-group-toggle" data-group="${esc(g.group)}" ${checkedCount === groupIds.length ? 'checked' : ''} onchange="toggleAuGroup(this)">
          <b>${esc(g.group)}</b>
        </label> <span class="muted">(${checkedCount}/${groupIds.length})</span>
      `, `
        ${g.items.map(it => `<label class="access-item"><input type="checkbox" class="au-page" data-group="${esc(g.group)}" value="${it.id}" ${effective.has(it.id) ? 'checked' : ''}> ${esc(it.label)}</label>`).join('')}
      `);
    }).join('')}
    <div class="stg-savebar" style="margin-top:10px;">
      <button class="btn" onclick="saveUserAccess()">Save Access for ${esc(data.user.full_name)}</button>
      <button class="btn outline" onclick="resetUserAccess()">Reset to Role Default</button>
    </div>
    <div id="au-err" class="msg err" style="display:none;margin-top:10px;"></div>`;
};
window.toggleAuGroup = (checkbox) => {
  const group = checkbox.dataset.group;
  document.querySelectorAll('.au-page').forEach(cb => { if (cb.dataset.group === group) cb.checked = checkbox.checked; });
};
window.saveUserAccess = async () => {
  const data = window.__AU_DATA;
  if (!data) return;
  const baselineSet = new Set(data.baselinePages === null ? ALL_PAGE_CATALOG_IDS(data.pageCatalog) : data.baselinePages);
  const overrides = {};
  document.querySelectorAll('.au-page').forEach(cb => {
    const inBaseline = baselineSet.has(cb.value);
    if (cb.checked && !inBaseline) overrides[cb.value] = 'granted';
    else if (!cb.checked && inBaseline) overrides[cb.value] = 'revoked';
    // else matches the role/extra-access baseline already - no override needed
  });
  const errEl = document.getElementById('au-err');
  try {
    await api('/admin/access/user/' + data.user.id, { method: 'PUT', body: JSON.stringify({ overrides }) });
    loadUserAccess(data.user.id);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.resetUserAccess = async () => {
  const data = window.__AU_DATA;
  if (!data) return;
  if (!confirm(`Reset ${data.user.full_name}'s access back to their role's default? This removes every individual override for them.`)) return;
  await api('/admin/access/user/' + data.user.id, { method: 'PUT', body: JSON.stringify({ overrides: {} }) });
  loadUserAccess(data.user.id);
};
function ALL_PAGE_CATALOG_IDS(pageCatalog) { return pageCatalog.flatMap(g => g.items.map(it => it.id)); }
async function renderExtraAccessPanel(pageCatalog) {
  const [depts, users, extras] = await Promise.all([api('/masters/departments'), api('/masters/users'), api('/admin/extra-access')]);
  const allPages = pageCatalog.flatMap(g => g.items);
  const formEl = document.getElementById('extra-access-form');
  formEl.innerHTML = `
    <div class="form-grid">
      <div><label>Scope</label><select id="ea-scope" onchange="toggleEAscope()"><option value="Department">Entire Department</option><option value="User">Specific Users</option></select></div>
      <div id="ea-dept-wrap"><label>Department</label><select id="ea-dept">${depts.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
      <div id="ea-users-wrap" style="display:none;grid-column:1/-1;"><label>Users</label>
        <div style="max-height:120px;overflow:auto;border:1px solid var(--border);border-radius:5px;padding:6px;">
          ${users.map(u => `<label style="display:block;font-weight:normal;"><input type="checkbox" class="ea-user" value="${u.id}"> ${esc(u.full_name)} (${esc(u.department)||'-'})</label>`).join('')}
        </div>
      </div>
      <div><label>Page</label><select id="ea-page">${allPages.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}</select></div>
    </div>
    <button class="btn small" onclick="saveExtraAccess()">Grant Access</button>`;
  const listEl = document.getElementById('extra-access-list');
  listEl.innerHTML = extras.length ? tableHTML(['Scope', 'Target', 'Page', ''], extras, e => `
    <tr><td>${esc(e.scope)}</td><td>${esc(e.scope === 'Department' ? e.department_name : e.user_name)}</td><td>${esc((allPages.find(p=>p.id===e.page_id)||{}).label || e.page_id)}</td>
    <td><button class="btn small outline" onclick="removeExtraAccess(${e.id})">Remove</button></td></tr>`) : '<div class="empty">No extra grants yet.</div>';
}
window.toggleEAscope = () => {
  const isDept = val('ea-scope') === 'Department';
  document.getElementById('ea-dept-wrap').style.display = isDept ? '' : 'none';
  document.getElementById('ea-users-wrap').style.display = isDept ? 'none' : '';
};
window.saveExtraAccess = async () => {
  const scope = val('ea-scope');
  const page_id = val('ea-page');
  try {
    if (scope === 'Department') {
      await api('/admin/extra-access', { method: 'POST', body: JSON.stringify({ scope, department_id: val('ea-dept'), page_id }) });
    } else {
      const ids = Array.from(document.querySelectorAll('.ea-user:checked')).map(b => Number(b.value));
      if (!ids.length) { alert('Pick at least one user.'); return; }
      await api('/admin/extra-access', { method: 'POST', body: JSON.stringify({ scope, user_ids: ids, page_id }) });
    }
    navigate('access');
  } catch (e) { alert(e.message); }
};
window.removeExtraAccess = async (id) => {
  await api('/admin/extra-access/' + id, { method: 'DELETE' });
  navigate('access');
};
async function renderExtraPermissionAccessPanel() {
  const [depts, users, permData, extras] = await Promise.all([
    api('/masters/departments'), api('/masters/users'), api('/admin/permissions'), api('/admin/extra-permission-access')
  ]);
  const allCodes = permData.permissionCatalog.flatMap(g => g.items);
  const formEl = document.getElementById('extra-perm-form');
  formEl.innerHTML = `
    <div class="form-grid">
      <div><label>Scope</label><select id="epa-scope" onchange="toggleEPAscope()"><option value="Department">Entire Department</option><option value="User">Specific Users</option></select></div>
      <div id="epa-dept-wrap"><label>Department</label><select id="epa-dept">${depts.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
      <div id="epa-users-wrap" style="display:none;grid-column:1/-1;"><label>Users</label>
        <div style="max-height:120px;overflow:auto;border:1px solid var(--border);border-radius:5px;padding:6px;">
          ${users.map(u => `<label style="display:block;font-weight:normal;"><input type="checkbox" class="epa-user" value="${u.id}"> ${esc(u.full_name)} (${esc(u.department)||'-'})</label>`).join('')}
        </div>
      </div>
      <div><label>Permission</label><select id="epa-code">${permData.permissionCatalog.map(g => `<optgroup label="${esc(g.group)}">${g.items.map(it => `<option value="${esc(it.code)}">${esc(it.label)}</option>`).join('')}</optgroup>`).join('')}</select></div>
    </div>
    <button class="btn small" onclick="saveExtraPermissionAccess()">Grant Permission</button>`;
  const listEl = document.getElementById('extra-perm-list');
  listEl.innerHTML = extras.length ? tableHTML(['Scope', 'Target', 'Permission', ''], extras, e => `
    <tr><td>${esc(e.scope)}</td><td>${esc(e.scope === 'Department' ? e.department_name : e.user_name)}</td><td>${esc((allCodes.find(p=>p.code===e.permission_code)||{}).label || e.permission_code)}</td>
    <td><button class="btn small outline" onclick="removeExtraPermissionAccess(${e.id})">Remove</button></td></tr>`) : '<div class="empty">No extra permission grants yet.</div>';
}
window.toggleEPAscope = () => {
  const isDept = val('epa-scope') === 'Department';
  document.getElementById('epa-dept-wrap').style.display = isDept ? '' : 'none';
  document.getElementById('epa-users-wrap').style.display = isDept ? 'none' : '';
};
window.saveExtraPermissionAccess = async () => {
  const scope = val('epa-scope');
  const permission_code = val('epa-code');
  try {
    if (scope === 'Department') {
      await api('/admin/extra-permission-access', { method: 'POST', body: JSON.stringify({ scope, department_id: val('epa-dept'), permission_code }) });
    } else {
      const ids = Array.from(document.querySelectorAll('.epa-user:checked')).map(b => Number(b.value));
      if (!ids.length) { alert('Pick at least one user.'); return; }
      await api('/admin/extra-permission-access', { method: 'POST', body: JSON.stringify({ scope, user_ids: ids, permission_code }) });
    }
    navigate('access');
  } catch (e) { alert(e.message); }
};
window.removeExtraPermissionAccess = async (id) => {
  await api('/admin/extra-permission-access/' + id, { method: 'DELETE' });
  navigate('access');
};
async function renderRoleOversightPanel() {
  const [users, roles, grants] = await Promise.all([api('/masters/users'), api('/masters/roles'), api('/admin/role-oversight')]);
  const nonAdminRoles = roles.filter(r => r.name !== 'Admin');
  const formEl = document.getElementById('role-oversight-form');
  formEl.innerHTML = `
    <div class="form-grid">
      <div><label>User (the HOD/supervisor being granted oversight)</label>
        <select id="ro-user">${users.map(u => `<option value="${u.id}">${esc(u.full_name)} (${esc(u.department)||'-'})</option>`).join('')}</select></div>
      <div><label>Grant Oversight Of Role</label>
        <select id="ro-role">${nonAdminRoles.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select></div>
    </div>
    <button class="btn small" onclick="saveRoleOversight()">Grant Oversight</button>`;
  const listEl = document.getElementById('role-oversight-list');
  listEl.innerHTML = grants.length ? tableHTML(['User', 'Oversees Role', ''], grants, g => `
    <tr><td>${esc(g.user_name)}</td><td>${esc(g.oversees_role_name)}</td>
    <td><button class="btn small outline" onclick="removeRoleOversight(${g.id})">Revoke</button></td></tr>`) : '<div class="empty">No cross-department oversight grants yet.</div>';
}
window.saveRoleOversight = async () => {
  try {
    await api('/admin/role-oversight', { method: 'POST', body: JSON.stringify({ user_id: val('ro-user'), oversees_role_id: val('ro-role') }) });
    navigate('access');
  } catch (e) { alert(e.message); }
};
window.removeRoleOversight = async (id) => {
  await api('/admin/role-oversight/' + id, { method: 'DELETE' });
  navigate('access');
};
window.saveAccess = async (roleId) => {
  // Only the per-page checkboxes carry a real page id as their value - the
  // group-level "select all" checkboxes added above have none, and would
  // otherwise leak a bogus empty/"on" entry into pageIds if selected here too.
  const boxes = document.querySelectorAll(`#access-role-${roleId} input.ar-page`);
  const pageIds = Array.from(boxes).filter(b => b.checked).map(b => b.value);
  try {
    await api(`/admin/access/${roleId}`, { method: 'PUT', body: JSON.stringify({ page_ids: pageIds }) });
    navigate('access');
  } catch (e) { alert(e.message); }
};
window.resetAccess = async (roleId) => {
  await api(`/admin/access/${roleId}`, { method: 'DELETE' });
  navigate('access');
};

// ---- Approval Matrix (Admin only) ----
PAGES['approval-matrix'] = async (el) => {
  const data = await api('/admin/approval-matrix');
  el.innerHTML = `
    <div class="panel">
      <h3>Approval Matrix</h3>
      <p class="muted">Configure who approves each kind of request, in order, and at what value each step kicks in. "Who in role" picks who holding that role can act: anyone, its Supervisors (team leads; its HOD if it has none), or its HOD only. Admin can always act at any step regardless of this matrix. "Requester's Team / Department HOD" sends the step to the HOD of whoever raised the request (walking up the Org Hierarchy if their department has none, and never to the requester themselves); "Requester's Team / Department Supervisor" sends it to that department's Supervisors, or its HOD if it has none. If nobody qualifies the step is skipped and logged, and a final step stays with Admin. Nobody approves twice in a row: a following step the same person would approve again is skipped and logged.</p>
    </div>
    <div id="matrix-body"></div>`;
  const body = document.getElementById('matrix-body');
  body.innerHTML = data.chains.map(c => `
    <div class="panel" style="margin-bottom:12px;">
      <h4 style="margin:0 0 4px;">${esc(c.name)}</h4>
      <p class="muted" style="margin-top:0;">${esc(c.description)||''}</p>
      <div id="matrix-chain-${c.id}"></div>
      <button class="btn small outline" type="button" onclick="addMatrixStep(${c.id})">+ Add Step</button>
      <button class="btn small" onclick="saveMatrixChain(${c.id})" style="margin-left:8px;">Save ${esc(c.name)}</button>
    </div>`).join('');
  window.__MATRIX_ROLES = data.roles;
  data.chains.forEach(c => renderMatrixSteps(c.id, c.steps));
};
// Approver dropdown: the two requester's-team options first, then fixed roles.
const MATRIX_REQUESTER_TYPES = { requester_hod: "Requester's Team / Department HOD", requester_supervisor: "Requester's Team / Department Supervisor" };
function matrixApproverOptions(step) {
  const roles = window.__MATRIX_ROLES || [];
  const type = step && MATRIX_REQUESTER_TYPES[step.approver_type] ? step.approver_type : 'role';
  return Object.entries(MATRIX_REQUESTER_TYPES).map(([v, label]) => `<option value="${v}" ${type === v ? 'selected' : ''}>${esc(label)}</option>`).join('')
    + roles.map(r => `<option value="${r.id}" ${type === 'role' && step && r.id === step.approver_role_id ? 'selected' : ''}>${esc(r.name)}</option>`).join('');
}
// "Who in role" for a role step: anyone holding it / its Supervisors (falls back to HOD) / its HOD only.
function matrixLevelOptions(step) {
  const level = !step ? 'any' : step.requires_supervisor ? 'hod' : step.requires_team_supervisor ? 'supervisor' : 'any';
  return [['any', 'Anyone in role'], ['supervisor', 'Supervisor only'], ['hod', 'HOD only']]
    .map(([v, l]) => `<option value="${v}" ${level === v ? 'selected' : ''}>${l}</option>`).join('');
}
window.matrixApproverChanged = (sel) => {
  const lvl = sel.closest('tr').querySelector('.mx-level');
  const isRequester = !!MATRIX_REQUESTER_TYPES[sel.value];
  lvl.disabled = isRequester;
  if (isRequester) lvl.value = 'any';
};
function renderMatrixSteps(chainId, steps) {
  const el = document.getElementById('matrix-chain-' + chainId);
  el.innerHTML = `<table><thead><tr><th>Step</th><th>Approver</th><th>Min. Amount (₹)</th><th>Who in role</th><th></th></tr></thead>
    <tbody id="matrix-rows-${chainId}">
      ${steps.map((s, i) => `
        <tr>
          <td>${i + 1}</td>
          <td><select class="mx-role" onchange="matrixApproverChanged(this)">${matrixApproverOptions(s)}</select></td>
          <td><input class="mx-amount" type="number" value="${s.min_amount||0}" style="width:110px;"></td>
          <td><select class="mx-level" ${MATRIX_REQUESTER_TYPES[s.approver_type] ? 'disabled' : ''}>${matrixLevelOptions(MATRIX_REQUESTER_TYPES[s.approver_type] ? null : s)}</select></td>
          <td><button class="btn small outline" type="button" onclick="this.closest('tr').remove()">Remove</button></td>
        </tr>`).join('')}
    </tbody></table>`;
}
window.addMatrixStep = (chainId) => {
  const tbody = document.getElementById('matrix-rows-' + chainId);
  const roles = window.__MATRIX_ROLES || [];
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td>${tbody.children.length + 1}</td>
    <td><select class="mx-role" onchange="matrixApproverChanged(this)">${matrixApproverOptions(roles[0] ? { approver_type: 'role', approver_role_id: roles[0].id } : null)}</select></td>
    <td><input class="mx-amount" type="number" value="0" style="width:110px;"></td>
    <td><select class="mx-level">${matrixLevelOptions(null)}</select></td>
    <td><button class="btn small outline" type="button" onclick="this.closest('tr').remove()">Remove</button></td>`;
  tbody.appendChild(tr);
};
window.saveMatrixChain = async (chainId) => {
  const rows = document.querySelectorAll(`#matrix-rows-${chainId} tr`);
  const steps = Array.from(rows).map(tr => {
    const v = tr.querySelector('.mx-role').value;
    const isRequester = !!MATRIX_REQUESTER_TYPES[v];
    const level = isRequester ? 'any' : tr.querySelector('.mx-level').value;
    return {
      approver_type: isRequester ? v : 'role',
      approver_role_id: isRequester ? null : Number(v),
      min_amount: Number(tr.querySelector('.mx-amount').value) || 0,
      requires_supervisor: level === 'hod',
      requires_team_supervisor: level === 'supervisor',
    };
  });
  try {
    await api(`/admin/approval-matrix/${chainId}`, { method: 'PUT', body: JSON.stringify({ steps }) });
    navigate('approval-matrix');
  } catch (e) { alert(e.message); }
};

// ===================== Round 5: Company Settings =====================
// ---- Zoho WorkDrive customer-document sync ----
function workdriveSettingsHTML(w) {
  const q = w.queue || { counts: {}, recent: [] };
  const redirect = location.origin + w.callback_path;
  return `
    <p class="muted">Copies customer documents into one folder per client inside the root folder below. Create a <b>Server-based Application</b> in the Zoho API Console with this Authorized Redirect URI:<br><code id="wdz-redirect">${esc(redirect)}</code></p>
    <div class="form-grid">
      <div><label>Data Center</label><select id="wdz-dc">${w.data_centers.map(d => `<option value="${esc(d)}" ${d === w.dc ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></div>
      <div><label>Client ID</label><input id="wdz-client-id" value="${esc(w.client_id)}" autocomplete="off"></div>
      <div><label>Client Secret</label><input id="wdz-secret" type="password" value="${esc(w.client_secret)}" autocomplete="new-password"></div>
      <div><label>Root Folder ID</label><input id="wdz-root" value="${esc(w.root_folder_id)}"></div>
    </div>
    <label><input type="checkbox" id="wdz-enabled" ${w.enabled ? 'checked' : ''}> Enabled (sync documents)</label>
    <p>${w.connected ? '<span class="badge active">Connected</span>' : '<span class="badge">Not connected</span>'}</p>
    <p class="muted">Files over 250 MB need an extra Zoho permission: if you connected before 5 December 2026, click Connect / Authorize once more.</p>
    <h4>Database backups</h4>
    <p class="muted">Each daily database backup is uploaded to this folder once WorkDrive is connected, even while document sync is off, and new or changed attachments are copied into its <code>attachments</code> folder. The last 14 days and the first backup of each month for 12 months are kept; older ones go to Zoho Trash. Leave blank to turn this off. The database holds salaries and passwords, so keep the folder's member list tight.${w.backup.source === '.env' ? ' <b>The ZOHO_WORKDRIVE_* keys are set in .env, so they are used instead of this connection and folder.</b>' : ''}</p>
    <div style="max-width:420px;"><label>Backup Folder ID</label><input id="wdz-backup" value="${esc(w.backup_folder_id)}" autocomplete="off" style="width:100%;"></div>
    <p id="wdz-backup-status">${workdriveBackupStatus(w.backup)}</p>
    <p><button type="button" class="btn outline" id="wdz-backup-run" onclick="runWorkdriveBackup()">Run Backup Upload Now</button></p>
    <div class="hig-savebar" style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn" onclick="saveWorkdrive()">Save</button>
      <button type="button" class="btn outline" onclick="connectWorkdrive()">Connect / Authorize Zoho WorkDrive</button>
      <button type="button" class="btn outline" onclick="testWorkdrive()">Test Connection</button>
      <button type="button" class="btn outline" onclick="backfillWorkdrive()">Backfill New / Changed Documents</button>
      <button type="button" class="btn outline" onclick="backfillWorkdrive(true)">Force Re-upload All</button>
    </div>
    <div id="wdz-msg" class="msg" style="display:none;"></div>
    <p class="muted">Queue: ${['Pending', 'Running', 'Done', 'Failed', 'Skipped', 'Skipped (unchanged)'].map(s => `${s} ${q.counts[s] || 0}`).join(' &middot; ')}</p>
    ${q.recent.length ? collapsibleSubsection('workdrive-problems', `Recent problems and skips (${q.recent.length})`, `
      ${tableHTML(['Document', 'Status', 'Reason', 'Updated'], q.recent, r => `<tr><td>${esc(r.file_name || r.job_type + ' #' + r.entity_id)}</td><td>${esc(r.status)}</td><td>${esc(r.last_error)}</td><td>${esc(r.updated_at)}</td></tr>`)}
      <button type="button" class="btn small outline" onclick="retryWorkdrive()">Retry Failed</button>`) : ''}`;
}
function workdriveBackupStatus(b) {
  const using = b.source ? `Backups upload using <b>${esc(b.source)}</b>.` : 'Backups are not being uploaded.';
  const r = b.latest;
  const db = !r ? '<span class="muted">No backup has run yet.</span>'
    : `Latest database backup (${esc(r.trigger_type)}, ${esc(r.started_at)}): ${r.zoho_uploaded ? `<span class="badge active">Uploaded</span>${r.zoho_source ? ' using ' + esc(r.zoho_source) : ''}`
      : r.status === 'Running' ? 'still running' : '<span class="badge Rejected">Not uploaded</span>'}`;
  const a = b.attachments;
  const files = !a ? 'Attachments: not copied yet.'
    : a.running ? `Attachments: copying, ${a.uploaded} sent, ${a.pending} to go.`
      : `Attachments: last run ${esc(a.finished_at || a.started_at)} sent ${a.uploaded} of ${a.total} file(s), ${a.pending} waiting.`;
  const warnings = b.warnings.map(w => `<span class="msg err" style="display:block;">${esc(w)}</span>`).join('');
  return `<span style="display:block;overflow-wrap:anywhere;">${using}<br>${db}<br>${files}${warnings}</span>`;
}
window.runWorkdriveBackup = async () => {
  const btn = document.getElementById('wdz-backup-run');
  btn.disabled = true;
  try {
    await api('/settings/workdrive', { method: 'PUT', body: JSON.stringify({ backup_folder_id: val('wdz-backup') }) });
    workdriveMsg('Running a backup and uploading it...', true);
    const r = await api('/backups/run', { method: 'POST' });
    await navigate('company-settings');
    workdriveMsg(r.zohoUploaded ? `Database backup uploaded to Zoho WorkDrive (using ${r.zohoSource}). Attachments are being copied in the background.` : `Backup saved on the server but NOT uploaded: ${r.zohoError}`, r.zohoUploaded);
  } catch (e) { btn.disabled = false; workdriveMsg(e.message); }
};
function workdriveMsg(text, ok) {
  const el = document.getElementById('wdz-msg');
  el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = text; el.style.display = 'block';
}
const saveWorkdriveSettings = () => api('/settings/workdrive', { method: 'PUT', body: JSON.stringify({
  dc: val('wdz-dc'), client_id: val('wdz-client-id'), client_secret: val('wdz-secret'), root_folder_id: val('wdz-root'), backup_folder_id: val('wdz-backup'),
  enabled: document.getElementById('wdz-enabled').checked,
}) });
window.saveWorkdrive = async () => {
  try { await saveWorkdriveSettings(); await navigate('company-settings'); workdriveMsg('Saved.', true); } catch (e) { workdriveMsg(e.message); }
};
window.connectWorkdrive = async () => {
  try {
    document.getElementById('wdz-enabled').checked = false;
    await saveWorkdriveSettings();
    const r = await api('/settings/workdrive/authorize', { method: 'POST', body: JSON.stringify({ redirect_uri: document.getElementById('wdz-redirect').textContent }) });
    location.href = r.url;
  } catch (e) { workdriveMsg(e.message); }
};
window.testWorkdrive = async () => {
  workdriveMsg('Testing...', true);
  try { const r = await api('/settings/workdrive/test', { method: 'POST' }); workdriveMsg(`Connected. Root folder "${r.name}" holds ${r.folders} folder(s).`, true); } catch (e) { workdriveMsg(e.message); }
};
window.backfillWorkdrive = async (force) => {
  try {
    const run = (dry_run) => api('/settings/workdrive/backfill', { method: 'POST', body: JSON.stringify({ dry_run, force: !!force }) });
    const dry = await run(true);
    if (!dry.total) return workdriveMsg('Every document is already uploaded and unchanged.', true);
    if (!confirm(`${force ? 'Upload ALL documents again, including unchanged ones?' : 'Queue new and changed documents for upload?'} (${dry.total})\n\n${Object.entries(dry.counts).map(([k, n]) => `${k.replace(/_/g, ' ')}: ${n}`).join('\n')}`)) return;
    const r = await run(false);
    await navigate('company-settings'); workdriveMsg(`${r.total} document(s) queued.`, true);
  } catch (e) { workdriveMsg(e.message); }
};
window.retryWorkdrive = async () => {
  try { const r = await api('/settings/workdrive/retry-failed', { method: 'POST' }); await navigate('company-settings'); workdriveMsg(`${r.retried} job(s) queued again.`, true); } catch (e) { workdriveMsg(e.message); }
};

// Reusable Admin audit-history panel (settings_audit_log). Collapsed by default; loads on first expand; search + refresh.
// sections: array of section names to filter on (empty = all); sectionOptions: show a section dropdown.
window.renderAuditHistoryPanel = ({ containerId, title, sections = [], defaultCollapsed = true, sectionOptions = null }) => {
  const box = document.getElementById(containerId);
  if (!box) return;
  const key = 'audit-' + containerId;
  if (!defaultCollapsed && loadExpandedPanels()[key] === undefined) { const ex = loadExpandedPanels(); ex[key] = true; saveExpandedPanels(ex); }
  box.innerHTML = collapsiblePanel(key, esc(title), `
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap;">
      ${sectionOptions ? `<select id="${key}-sec"><option value="">All sections</option>${sectionOptions.map(x => `<option>${esc(x)}</option>`).join('')}</select>` : ''}
      <input id="${key}-q" placeholder="Search role, user, who changed it..." style="min-width:240px;">
      <button class="btn small outline" type="button" id="${key}-refresh">Refresh</button>
    </div>
    <div id="${key}-table" class="muted">Loading...</div>`);
  const load = async () => {
    const tbl = document.getElementById(key + '-table');
    if (!tbl) return;
    const secSel = document.getElementById(key + '-sec');
    const sec = secSel && secSel.value ? secSel.value : sections.join(',');
    try {
      const rows = await api('/settings/history?section=' + encodeURIComponent(sec) + '&q=' + encodeURIComponent(document.getElementById(key + '-q').value));
      tbl.innerHTML = rows.length ? tableHTML(['When', 'Changed By', 'Area', 'Target', 'Change Details'], rows, r => `
        <tr><td>${fmtDMY(r.changed_at, true)}</td><td>${esc(r.changed_by_name) || '-'}${r.changed_by_username ? ` <span class="muted">(${esc(r.changed_by_username)})</span>` : ''}</td><td>${esc(r.section)}</td><td>${esc(r.setting_key) || '-'}</td><td style="white-space:pre-wrap;word-break:break-word;">${esc(r.summary).replace(/; /g, '<br>')}</td></tr>`)
        : '<p class="muted">No changes recorded yet.</p>';
    } catch (e) { tbl.textContent = e.message; }
  };
  let loaded = false;
  const ensure = () => { if (!loaded) { loaded = true; load(); } };
  const panel = document.getElementById('cp-' + key);
  panel.querySelector('.panel-head').addEventListener('click', () => { if (!panel.classList.contains('collapsed')) ensure(); });
  document.getElementById(key + '-refresh').onclick = () => { loaded = true; load(); };
  document.getElementById(key + '-q').oninput = () => { clearTimeout(window.__ahT); window.__ahT = setTimeout(() => { loaded = true; load(); }, 300); };
  const secSel = document.getElementById(key + '-sec');
  if (secSel) secSel.onchange = () => { loaded = true; load(); };
  if (!panel.classList.contains('collapsed')) ensure();
};
PAGES['company-settings'] = async (el) => {
  const [company, email, inboundMail, purchaseInboundMail, purchaseSettings, departments, sidebarOrderResp, emailTemplates, weeklyDigest, dailyPurchaseDigest, emailChannels, emailWorkflows, challanDigest, workdrive, messaging] = await Promise.all([
    api('/settings/company'), api('/settings/email').catch(() => null),
    api('/settings/inbound-mail').catch(() => null), api('/settings/purchase-inbound-mail').catch(() => null),
    api('/settings/purchase').catch(() => null),
    api('/masters/departments'),
    api('/settings/sidebar-group-order').catch(() => ({ order: [] })),
    api('/admin/email-templates').catch(() => []),
    api('/settings/weekly-digest').catch(() => null),
    api('/settings/daily-purchase-digest').catch(() => null),
    api('/settings/email-channels').catch(() => null),
    api('/settings/email-workflows').catch(() => []),
    api('/settings/returnable-challan-digest').catch(() => null),
    api('/settings/workdrive').catch(() => null),
    api('/settings/messaging').catch(() => null),
  ]);
  // Every group label the Admin might want to position: the 11 static NAV
  // groups, plus every real department name (covers both the per-login
  // "<department> Job Cards" own-group and, since the Admin/PM per-department
  // tabs - Design/Laser & Bending Processing/Manufacturing - are themselves
  // named after real departments, those too). Deduped since a department can
  // share a label with a static group (e.g. "Purchase").
  const sidebarGroupLabels = Array.from(new Set([...NAV.map(g => g.group), ...departments.map(d => d.name)]));
  const sidebarGroupOrder = resolvePanelOrder(sidebarOrderResp.order, sidebarGroupLabels);
  setTimeout(() => renderAuditHistoryPanel({ containerId: 'settings-history-box', title: 'Settings Change History', sectionOptions: ['Company & Letterhead', 'Email & Workflows', 'Purchase Settings', 'Service Settings', 'Offer Governance', 'Approval Matrix', 'Templates', 'Users', 'Roles', 'User Access', 'WorkDrive', 'Backups', 'Finance Settings', 'Other Settings'] }), 0);
  el.innerHTML = `
    <div id="settings-history-box"></div>
    ${collapsiblePanel('company-details', 'Company Details', `
      <div class="form-grid">
        <div><label>Legal Name</label><input id="cs-legal" value="${esc(company.legal_name)}"></div>
        <div><label>Trade Name</label><input id="cs-trade" value="${esc(company.trade_name)}"></div>
        <div><label>GSTIN</label><input id="cs-gstin" value="${esc(company.gstin)}"></div>
        <div><label>PAN</label><input id="cs-pan" value="${esc(company.pan)}"></div>
        <div><label>CIN</label><input id="cs-cin" value="${esc(company.cin)}"></div>
        <div><label>State</label>${statePickerHTML('cs-state', company.state)}</div>
        <div><label>State Code</label><input id="cs-state-code" value="${esc(company.state_code)}"></div>
        <div><label>Default Place of Supply</label><input id="cs-pos" value="${esc(company.default_place_of_supply)}"></div>
        <div><label>Default GST Rate (%)</label><input id="cs-gst-rate" type="number" value="${esc(company.default_gst_rate)}"></div>
      </div>
      <div><label>Registered Address</label><textarea id="cs-reg-addr" rows="2" style="width:100%;">${esc(company.registered_address)}</textarea></div>
      <div><label>Factory/Branch Address</label><textarea id="cs-factory-addr" rows="2" style="width:100%;">${esc(company.factory_address)}</textarea></div>
      <h4>Bank Details (for receiving payments)</h4>
      <div class="form-grid">
        <div><label>Bank Name</label><input id="cs-bank-name" value="${esc(company.bank_name)}"></div>
        <div><label>Account Number</label><input id="cs-bank-acc" value="${esc(company.bank_account_number)}"></div>
        <div><label>IFSC</label><input id="cs-bank-ifsc" value="${esc(company.bank_ifsc)}"></div>
        <div><label>Branch</label><input id="cs-bank-branch" value="${esc(company.bank_branch)}"></div>
      </div>
      <h4>Authorized Signatory</h4>
      <p class="muted">Every signed document prints "Authorized Signatory" as line 1; the designation below prints as line 2, per document type (e.g. "Head of Purchase", "Head of Sales").</p>
      <div class="form-grid">
        <div><label>Purchase Order</label><input id="cs-sig-po" value="${esc(company.po_signatory_designation)}" placeholder="e.g. Head of Purchase"></div>
        <div><label>Sales Invoice</label><input id="cs-sig-sinv" value="${esc(company.sales_invoice_signatory_designation)}" placeholder="e.g. Head of Sales"></div>
        <div><label>Proforma Invoice</label><input id="cs-sig-proforma" value="${esc(company.proforma_signatory_designation)}" placeholder="e.g. Head of Sales"></div>
        <div><label>Order Confirmation</label><input id="cs-sig-oc" value="${esc(company.order_confirmation_signatory_designation)}" placeholder="e.g. Head of Sales"></div>
        <div><label>Foreign Payment</label><input id="cs-sig-fp" value="${esc(company.foreign_payment_signatory_designation)}" placeholder="e.g. Head of Accounts"></div>
      </div>
      <h4>Logo</h4>
      ${company.logo_path ? `<img src="${esc(company.logo_path)}" style="max-height:60px;display:block;margin-bottom:8px;">` : ''}
      <input type="file" id="cs-logo-file" accept="image/*">
      <button class="btn small outline" type="button" onclick="uploadCompanyLogo()">Upload Logo</button>
      <div class="stg-savebar" style="margin-top:12px;">
        <button class="btn" onclick="saveCompanySettings()">Save Company Details</button>
      </div>
      <div id="cs-err" class="msg err" style="display:none;margin-top:8px;"></div>
    `)}
    <div id="co-addresses-panel"></div>
    ${workdrive ? collapsiblePanel('workdrive-settings', 'Zoho WorkDrive', workdriveSettingsHTML(workdrive)) : ''}
    ${messaging ? collapsiblePanel('messaging-settings', 'SMS Gateway (OTP)', messagingSettingsHTML(messaging)) : ''}
    ${collapsiblePanel('email-settings', 'Email Settings', `
      ${email ? collapsibleSubsection('email-settings-smtp', 'SMTP Settings', `
        <p class="muted">DB values here override the SMTP_* environment variables. Leave blank to fall back to env vars. If neither is set, automated emails are skipped gracefully with a clear message.</p>
        <div class="form-grid">
          <div><label>SMTP Host</label><input id="es-host" value="${esc(email.smtp_host)}"></div>
          <div><label>SMTP Port</label><input id="es-port" type="number" value="${esc(email.smtp_port)}"></div>
          <div><label>SMTP User</label><input id="es-user" value="${esc(email.smtp_user)}"></div>
          <div><label>SMTP Password</label><input id="es-pass" type="password" value="${esc(email.smtp_pass)}"></div>
          <div><label>Use TLS/SSL (secure)</label><select id="es-secure"><option value="false" ${!email.smtp_secure ? 'selected' : ''}>No</option><option value="true" ${email.smtp_secure ? 'selected' : ''}>Yes</option></select></div>
          <div><label>From Name</label><input id="es-from-name" value="${esc(email.from_name)}"></div>
          <div><label>From Address</label><input id="es-from-addr" value="${esc(email.from_address)}"></div>
        </div>
        <div><label>Always CC (comma-separated)</label><input id="es-cc" style="width:100%;" value="${esc((email.cc_list||[]).join(', '))}"></div>
        <div class="stg-savebar"><button class="btn" onclick="saveEmailSettings()">Save Email Settings</button></div>
        <div id="es-err" class="msg err" style="display:none;margin-top:8px;"></div>
        <div style="margin-top:16px;border-top:1px solid var(--border);padding-top:12px;">
          <div class="form-grid">
            <div><label>Send Test Email To</label><input id="es-test-to" placeholder="you@example.com"></div>
            <div style="align-self:end;"><button class="btn small outline" type="button" onclick="sendTestEmail()">Send Test Email</button></div>
          </div>
          <p class="muted">Sends a one-off test message using whatever's saved above (or the SMTP_* env vars if left blank) - the quickest way to confirm delivery actually works.</p>
          <div id="es-test-result" class="msg" style="display:none;"></div>
        </div>
      `) : ''}
      ${emailChannels ? collapsibleSubsection('email-channels', 'System Outbound Channels', `
        <p class="muted">Automated system emails each go out from their own sender address instead of the shared one above. Host, port and TLS come from the SMTP Settings above. If the mail server only lets a mailbox send as itself, enter that mailbox's own SMTP username and password here; leave them blank to authenticate with the global account and send <i>as</i> this address (the mail server must allow that alias). If the server rejects a channel's sender, the email is retried once from the normal sender so it isn't lost.</p>
        ${Object.keys(emailChannels).map(k => { const c = emailChannels[k]; return `
          <div class="panel-sub">
            <h4 style="margin:0 0 8px;">${esc(c.label)}${c.custom ? ` <button class="btn small red" type="button" style="margin-left:8px;" onclick="deleteEmailChannel('${k}')">Delete</button>` : ''}</h4>
            <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr));">
              <div><label>From Email</label><input id="ec-${k}-addr" value="${esc(c.from_address)}"></div>
              <div><label>From Display Name</label><input id="ec-${k}-name" value="${esc(c.from_name)}"></div>
              <div><label>Channel SMTP Username (optional)</label><input id="ec-${k}-user" value="${esc(c.smtp_user)}" autocomplete="off"></div>
              <div><label>Channel SMTP Password (optional)</label><input id="ec-${k}-pass" type="password" value="${esc(c.smtp_pass)}" autocomplete="new-password"></div>
            </div>
            ${ecxEditorHTML(k, c, emailWorkflows)}
            <div class="form-grid">
              <div><label>Send Test Email To</label><input id="ec-${k}-to" placeholder="you@example.com"></div>
              <div style="align-self:end;"><button class="btn small outline" type="button" onclick="sendChannelTest('${k}')">Send Test Email</button></div>
            </div>
            <div id="ec-${k}-result" class="msg" style="display:none;"></div>
            <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));margin-top:8px;">
              <div><label>Send Using Template</label><select id="ect-${k}-tpl">${ectOptionsHTML(emailTemplates)}</select></div>
              <div><label>To</label><input id="ect-${k}-to" placeholder="you@example.com"></div>
              <div style="align-self:end;"><button class="btn small outline" type="button" onclick="sendChannelTemplate('${k}')">Send Using Template</button></div>
            </div>
            <div id="ect-${k}-result" class="msg" style="display:none;"></div>
          </div>`; }).join('')}
        <div class="stg-savebar"><button class="btn" id="ec-save-btn" onclick="saveEmailChannels()">Save Outbound Channels</button></div>
        <div id="ec-err" class="msg err" style="display:none;margin-top:8px;"></div>
        <div style="margin-top:14px;">
          <button class="btn small outline" type="button" onclick="document.getElementById('ecn-form').style.display = document.getElementById('ecn-form').style.display === 'none' ? '' : 'none'">+ Add Outbound Channel</button>
          <div id="ecn-form" class="panel-sub" style="display:none;margin-top:8px;">
            <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(min(380px,100%),1fr));">
              <div><label>Channel Name</label><input id="ecn-label" placeholder="e.g. Service Reports"></div>
              <div><label>From Email</label><input id="ecn-addr" placeholder="name@venkateshwaraengineers.com"></div>
              <div><label>From Display Name</label><input id="ecn-name"></div>
              <div><label>Channel SMTP Username (optional)</label><input id="ecn-user" autocomplete="off"></div>
              <div><label>Channel SMTP Password (optional)</label><input id="ecn-pass" type="password" autocomplete="new-password"></div>
            </div>
            <button class="btn small" type="button" onclick="addEmailChannel()">Create Channel</button>
            <span class="muted"> Save it, then use its own Send Test Email.</span>
            <div id="ecn-err" class="msg err" style="display:none;margin-top:8px;"></div>
          </div>
        </div>
        <h4 style="margin:16px 0 6px;">Which channel each automated email uses</h4>
        <div class="stg-wf" style="overflow-x:auto;"><table class="stg-wf-table"><thead><tr><th>Automated email / report</th><th>Sends through</th><th>Template</th></tr></thead><tbody>
          ${emailWorkflows.map(w => `<tr><td data-label="Workflow">${esc(w.label)}</td>
            <td data-label="Sends through"><select id="ew-${w.key}">${Object.keys(emailChannels).map(k => `<option value="${k}" ${k === w.channel ? 'selected' : ''}>${esc(emailChannels[k].label)} &lt;${esc(emailChannels[k].from_address)}&gt;</option>`).join('')}</select></td>
            <td data-label="Template">${w.templates.length ? w.templates.map(t => {
              const lab = (emailTemplates.find(x => x.key === t) || {}).label || t;
              const cur = (w.template_assignments || {})[t] || '';
              return `<div class="stg-wf-tpl"><div class="muted">${esc(lab)}</div>
                <select class="ewt-sel" data-wf="${w.key}" data-tpl="${t}"><option value="">Default (built-in)</option>${emailTemplates.filter(x => x.is_custom).map(x => `<option value="${esc(x.key)}" ${x.key === cur ? 'selected' : ''}>${esc(x.label)} (Custom)</option>`).join('')}</select>
                <a href="#" class="stg-link" onclick="ewtEdit(this);return false;">Edit Template</a></div>`; }).join('') : '<span class="muted">Built into the report</span>'}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="stg-actions" style="margin-top:12px;"><button class="btn small" id="ew-save-btn" type="button" onclick="saveEmailWorkflows()">Save Assignments</button></div>
        <div id="ew-err" class="msg err" style="display:none;margin-top:8px;"></div>
      `) : ''}
      ${inboundMail ? collapsibleSubsection('inbound-mail-settings', 'Inbound Mail (Service Requests via Email)', `
        <p class="muted">Reads a dedicated mailbox over IMAP. A genuinely new request automatically creates a Service Request and routes it to the Service HOD/Supervisor for approval (My Approvals) - a follow-up in an existing conversation is appended to that request instead of creating a new one, and a message that can't be processed automatically is quarantined for manual review. See the Service Requests page's Incoming Requests panel for the acknowledgement-email template and the review queue.</p>
        <div class="form-grid">
          <div><label>Enabled</label><select id="im-enabled"><option value="false" ${!inboundMail.enabled ? 'selected' : ''}>No</option><option value="true" ${inboundMail.enabled ? 'selected' : ''}>Yes</option></select></div>
          <div><label>IMAP Host</label><input id="im-host" value="${esc(inboundMail.imap_host)}"></div>
          <div><label>IMAP Port</label><input id="im-port" type="number" value="${esc(inboundMail.imap_port)}"></div>
          <div><label>Use TLS/SSL (secure)</label><select id="im-secure"><option value="false" ${!inboundMail.imap_secure ? 'selected' : ''}>No</option><option value="true" ${inboundMail.imap_secure ? 'selected' : ''}>Yes</option></select></div>
          <div><label>Mailbox Username</label><input id="im-user" value="${esc(inboundMail.imap_user)}"></div>
          <div><label>Mailbox Password</label><input id="im-pass" type="password" value="${esc(inboundMail.imap_pass)}"></div>
          <div><label>Folder</label><input id="im-mailbox" value="${esc(inboundMail.mailbox)}"></div>
          <div><label>Poll Every (minutes)</label><input id="im-poll" type="number" value="${esc(inboundMail.poll_minutes)}"></div>
          <div><label>Scan Window (days)</label><input id="im-scan-window" type="number" value="${esc(inboundMail.scan_window_days)}"></div>
        </div>
        <p class="muted" style="font-size:12px;">Scan Window bounds how far back each poll looks for unread mail - turning this on for the first time (or after an extended outage) won't flood the approval queue with a mailbox's entire unread backlog.</p>
        <div class="stg-savebar">
          <button class="btn" onclick="saveInboundMailSettings()">Save Inbound Mail Settings</button>
          <button class="btn small outline" type="button" onclick="testInboundMailConnection()">Test Connection</button>
        </div>
        ${inboundMail.last_poll ? (inboundMail.last_poll.ok
          ? `<p class="muted">Last poll ${esc(inboundMail.last_poll.at)}: healthy (${inboundMail.last_poll.created} SR created, ${inboundMail.last_poll.quarantined} quarantined, ${inboundMail.last_poll.failed} failed).</p>`
          : inboundMail.last_poll.notRunning ? `<p class="muted">Poller not running (${esc(inboundMail.last_poll.message)})</p>`
          : `<div class="msg err">Last poll ${esc(inboundMail.last_poll.at)} FAILED: ${esc(inboundMail.last_poll.message)}${inboundMail.last_poll.lastSuccessAt ? ` (last success ${esc(inboundMail.last_poll.lastSuccessAt)})` : ''}</div>`)
          : '<p class="muted">No poll recorded yet.</p>'}
        <div id="im-err" class="msg err" style="display:none;margin-top:8px;"></div>
        <div id="im-test-result" class="msg" style="display:none;margin-top:8px;"></div>
      `) : ''}
      ${purchaseInboundMail ? collapsibleSubsection('purchase-inbound-mail-settings', 'Inbound Mail (Vendor Quote Responses via Email)', `
        <p class="muted">Reads a dedicated mailbox over IMAP - separate from the Service inbox above - and drops each vendor reply into the Purchase team's Vendor Quote Responses queue (see the Purchase Requests page) for confirmation into a real quote. Nothing is auto-created from an email without a human confirming it.</p>
        <div class="form-grid">
          <div><label>Enabled</label><select id="pim-enabled"><option value="false" ${!purchaseInboundMail.enabled ? 'selected' : ''}>No</option><option value="true" ${purchaseInboundMail.enabled ? 'selected' : ''}>Yes</option></select></div>
          <div><label>IMAP Host</label><input id="pim-host" value="${esc(purchaseInboundMail.imap_host)}"></div>
          <div><label>IMAP Port</label><input id="pim-port" type="number" value="${esc(purchaseInboundMail.imap_port)}"></div>
          <div><label>Use TLS/SSL (secure)</label><select id="pim-secure"><option value="false" ${!purchaseInboundMail.imap_secure ? 'selected' : ''}>No</option><option value="true" ${purchaseInboundMail.imap_secure ? 'selected' : ''}>Yes</option></select></div>
          <div><label>Mailbox Username</label><input id="pim-user" value="${esc(purchaseInboundMail.imap_user)}"></div>
          <div><label>Mailbox Password</label><input id="pim-pass" type="password" value="${esc(purchaseInboundMail.imap_pass)}"></div>
          <div><label>Folder</label><input id="pim-mailbox" value="${esc(purchaseInboundMail.mailbox)}"></div>
          <div><label>Poll Every (minutes)</label><input id="pim-poll" type="number" value="${esc(purchaseInboundMail.poll_minutes)}"></div>
        </div>
        <div class="stg-savebar">
          <button class="btn" onclick="savePurchaseInboundMailSettings()">Save Inbound Mail Settings</button>
          <button class="btn small outline" type="button" onclick="testPurchaseInboundMailConnection()">Test Connection</button>
        </div>
        <div id="pim-err" class="msg err" style="display:none;margin-top:8px;"></div>
        <div id="pim-test-result" class="msg" style="display:none;margin-top:8px;"></div>
      `) : ''}
      ${email ? collapsibleSubsection('department-email-identities', 'Department Email Identities', `
        <p class="muted">Each department can have its own genuinely separate SMTP mailbox - not just a "From" display name riding on the one shared account above - so a department's own emails actually authenticate as that department's own mailbox instead of risking a "Sender is not allowed to relay" rejection when the From address doesn't match the account that logged in. Leave a department's SMTP fields blank and it keeps relaying through the global Email Settings account above, with just its From Name/Address (also optional) shown on the mail. Expand a department to configure either.</p>
        ${departments.map(d => collapsiblePanel('dept-email-' + d.id, `${esc(d.name)}${d.smtp_host ? ' <span class="badge active" style="font-size:10px;">Own SMTP</span>' : (d.email_from_address ? ' <span class="muted" style="font-size:11px;">(From override only)</span>' : '')}`, `
          <div class="form-grid">
            <div><label>From Name</label><input id="dept-from-name-${d.id}" value="${esc(d.email_from_name)}" placeholder="${esc(email ? email.from_name : '')}"></div>
            <div><label>From Address</label><input id="dept-from-addr-${d.id}" value="${esc(d.email_from_address)}" placeholder="${esc(email ? email.from_address : '')}"></div>
          </div>
          <h5 style="margin:12px 0 4px;">Separate SMTP Account <span class="muted" style="font-weight:normal;">(optional - leave blank to keep relaying through the global account above)</span></h5>
          <div class="form-grid">
            <div><label>SMTP Host</label><input id="dept-smtp-host-${d.id}" value="${esc(d.smtp_host)}"></div>
            <div><label>SMTP Port</label><input id="dept-smtp-port-${d.id}" type="number" value="${esc(d.smtp_port)}"></div>
            <div><label>Use TLS/SSL (secure)</label><select id="dept-smtp-secure-${d.id}"><option value="" ${d.smtp_secure === null || d.smtp_secure === undefined ? 'selected' : ''}>- Use global default -</option><option value="false" ${d.smtp_secure === 0 ? 'selected' : ''}>No</option><option value="true" ${d.smtp_secure === 1 ? 'selected' : ''}>Yes</option></select></div>
            <div><label>Mailbox Username</label><input id="dept-smtp-user-${d.id}" value="${esc(d.smtp_user)}"></div>
            <div><label>Mailbox Password</label><input id="dept-smtp-pass-${d.id}" type="password" value="${esc(d.smtp_pass)}"></div>
          </div>
          <div class="stg-savebar" style="margin-top:8px;">
            <button class="btn small" type="button" onclick="saveDepartmentEmailIdentity(${d.id})">Save</button>
            <button class="btn small outline" type="button" onclick="testDepartmentEmail(${d.id}, '${esc(d.name).replace(/'/g, "\\'")}')">Send Test Email</button>
          </div>
          <div id="dept-email-err-${d.id}" class="msg err" style="display:none;margin-top:8px;"></div>
        `)).join('')}
      `) : ''}
    `)}
    ${purchaseSettings ? collapsiblePanel('purchase-settings', 'Purchase Settings', `
      <div class="form-grid">
        <div><label>Vendor Quote Threshold (₹)</label><input id="ps-quote-threshold" type="number" value="${esc(purchaseSettings.quote_threshold)}"></div>
        <div><label>RFQ Portal Link Validity (days)</label><input id="ps-rfq-expiry" type="number" min="1" max="365" value="${esc(purchaseSettings.rfq_default_expiry_days || 14)}"></div>
      </div>
      <label>Payment Terms Options <span class="muted">(one per line - feeds the Payment Terms dropdown on the Purchase Order form)</span></label>
      <textarea id="ps-payment-terms" rows="6" style="width:100%;">${esc((purchaseSettings.payment_terms_options||[]).join('\n'))}</textarea>
      <div style="margin-top:10px;">
        <label><input type="checkbox" id="ps-allow-pending-email" ${purchaseSettings.allow_pending_po_email ? 'checked' : ''}>
          <span>Allow emailing/downloading a Purchase Order that's still pending approval <span class="muted">(shows a "Pending Approval" banner on the document - off by default, since a PO can't be sent to a vendor until Purchase HOD/Management sign off)</span></span></label>
      </div>
      <h4 style="margin-top:18px;">PO Document Template</h4>
      <p class="muted">Controls every Purchase Order PDF/Word document generated from now on - not a per-order setting.</p>
      <label>Default Terms &amp; Conditions <span class="muted">(pre-fills a new PO's Terms field when left blank; also what the document falls back to if a specific PO's own Terms is blank)</span></label>
      ${richTextToolbarHTML('ps-default-po-terms')}
      <textarea id="ps-default-po-terms" rows="4" style="width:100%;">${esc(purchaseSettings.default_po_terms)}</textarea>
      ${richTextLegendHTML()}
      <label style="margin-top:10px;">Delivery Guidelines <span class="muted">(a standing instruction - packaging, labeling, delivery-slip requirements etc. - printed identically on every PO, right after Terms & Conditions; not editable per-order)</span></label>
      ${richTextToolbarHTML('ps-delivery-guidelines')}
      <textarea id="ps-delivery-guidelines" rows="4" style="width:100%;">${esc(purchaseSettings.delivery_guidelines)}</textarea>
      ${richTextLegendHTML()}
      <label style="margin-top:10px;display:block;">Fields visible on the PO document</label>
      <div class="form-grid">
        ${[
          ['delivery_date', 'Delivery Date'], ['payment_terms', 'Payment Terms'], ['ld_terms', 'LD Terms'],
          ['freight', 'Freight / Freight GST'], ['status', 'Status'], ['vendor_contact', 'Vendor Contact (address/phone)'],
          ['terms', 'Terms & Conditions'], ['delivery_guidelines', 'Delivery Guidelines'],
        ].map(([key, label]) => `<div><label><input type="checkbox" class="ps-po-vis" data-key="${key}" ${(purchaseSettings.po_visible_fields||{})[key] !== false ? 'checked' : ''}> ${esc(label)}</label></div>`).join('')}
      </div>
      <div class="stg-savebar"><button class="btn" onclick="savePurchaseSettings()">Save Purchase Settings</button></div>
      <div id="ps-err" class="msg err" style="display:none;margin-top:8px;"></div>
    `) : ''}
    ${collapsiblePanel('email-template-customizer', 'Email Template Customizer', `
      <p class="muted">Pick a template to see and edit its current subject/body - a template left untouched keeps sending the same built-in text it always has. {{tokens}} are plain mail-merge placeholders filled in automatically when the email is sent; leave them exactly as shown to keep that behavior.</p>
      <div class="form-grid">
        <div><label>Template</label><select id="etc-key" onchange="etcTemplateChanged()">
          ${emailTemplates.map(t => `<option value="${esc(t.key)}">${esc(t.label)}${t.is_custom ? ' (Custom)' : (t.is_customized ? ' (customized)' : '')}</option>`).join('')}
        </select></div>
        ${ME.role === 'Admin' ? `<div style="align-self:end;"><button class="btn small outline" type="button" onclick="openAddEmailTemplate()">+ Add Email Template</button></div>` : ''}
      </div>
      <div id="etc-body"></div>
    `)}
    ${weeklyDigest ? collapsiblePanel('weekly-digest', 'Weekly Approval Digest', `
      <p class="muted">A weekly, department-wise email summarizing every pending approval sitting with that department, color-coded by how many days it's been waiting - separate from the per-item "awaiting your approval" email and the 24h/12h escalation reminder, which keep firing as before. This is the one approval-related email that still copies the Company Settings Email Settings CC list. A department with nothing pending still gets a short "all clear" email that week.</p>
      <div class="form-grid">
        <div><label><input type="checkbox" id="wd-enabled" ${weeklyDigest.enabled ? 'checked' : ''}> Enabled</label></div>
        <div><label>Day of week</label><select id="wd-day">
          ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => `<option value="${i}" ${Number(weeklyDigest.day_of_week) === i ? 'selected' : ''}>${d}</option>`).join('')}
        </select></div>
        <div><label>Hour (server time, 24h)</label><select id="wd-hour">
          ${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${Number(weeklyDigest.hour) === h ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('')}
        </select></div>
      </div>
      <div class="form-grid" style="margin-top:4px;">
        <div><label>Green bucket - up to this many days</label><input id="wd-bucket1" type="number" min="0" value="${esc(weeklyDigest.bucket1_max_days)}"></div>
        <div><label>Amber bucket - up to this many days</label><input id="wd-bucket2" type="number" min="1" value="${esc(weeklyDigest.bucket2_max_days)}"></div>
        <div><label class="muted" style="display:block;margin-top:24px;">Beyond the amber cutoff is Red.</label></div>
      </div>
      <div class="stg-savebar"><button class="btn" id="wd-save-btn" onclick="saveWeeklyDigestSettings()">Save Weekly Digest Settings</button></div>
      <div id="wd-err" class="msg err" style="display:none;margin-top:8px;"></div>
      ${weeklyDigest.last_sent_at ? `<p class="muted" style="margin-top:6px;">Last sent ${new Date(weeklyDigest.last_sent_at).toLocaleString()}.</p>` : `<p class="muted" style="margin-top:6px;">Not sent yet.</p>`}
    `) : ''}
    ${dailyPurchaseDigest ? collapsiblePanel('daily-purchase-digest', 'Daily Purchase Digest', `
      <p class="muted">A daily email with the Purchase Velocity snapshot (PR → PO, PO → Approval, PO → GRN, Open POs and PRs), a call-out of every open PO and PR older than 5 days, and an Excel attachment listing all open PO lines and PR items. Sent once a day at the time below (IST); a restart never re-sends it.</p>
      <div class="form-grid">
        <div><label><input type="checkbox" id="dpd-enabled" ${dailyPurchaseDigest.enabled ? 'checked' : ''}> Enabled</label></div>
        <div><label>Send time (IST, 24h)</label><input type="time" id="dpd-time" value="${esc(dailyPurchaseDigest.send_time)}"></div>
        <div><label><input type="checkbox" id="dpd-hod" ${dailyPurchaseDigest.include_hod_management ? 'checked' : ''}> Also send to Purchase HOD(s) and Management</label></div>
      </div>
      <div style="margin-top:4px;"><label class="muted" style="display:block;margin-bottom:3px;">Extra recipients (comma-separated emails; shared with the Daily Reports outbound channel)</label>
        <textarea id="dpd-recipients" rows="2" style="width:100%;" placeholder="name@company.com, other@company.com">${esc(dailyPurchaseDigest.recipients)}</textarea></div>
      <div class="stg-savebar" style="margin-top:10px;">
        <button class="btn" id="dpd-save-btn" onclick="saveDailyPurchaseDigest()">Save Daily Purchase Digest</button>
        <button class="btn outline" id="dpd-send-btn" onclick="sendDailyPurchaseDigestNow()">Send Daily Purchase Report Now</button>
      </div>
      <div id="dpd-err" class="msg err" style="display:none;margin-top:8px;"></div>
      <div id="dpd-ok" class="msg ok" style="display:none;margin-top:8px;"></div>
      ${dailyPurchaseDigest.last_sent_at ? `<p class="muted" style="margin-top:6px;">Last scheduled send ${esc(dailyPurchaseDigest.last_sent_at)}.</p>` : `<p class="muted" style="margin-top:6px;">No scheduled send yet.</p>`}
    `) : ''}
    ${challanDigest && ME.role === 'Admin' ? challanDigestPanelHTML(challanDigest, emailChannels, emailWorkflows) : ''}
    ${collapsiblePanel('sidebar-group-order', 'Sidebar Group Order', `
      <p class="muted">Sets one sidebar group order that applies to every user, replacing the default alphabetical order. Includes every department-specific "Job Cards" group (a department's own tab, and the Admin/Project Manager per-department tabs) alongside the regular menu groups, so those can be positioned too instead of always sitting wherever they land by default.</p>
      <p class="muted">Drag a group by its ⠿ handle to rearrange, then Save Order.</p>
      <div class="stg-actions" style="margin:0 0 10px;">
        <button class="btn small outline" type="button" onclick="saveSidebarGroupOrder()">Save Order</button>
        <button class="btn small outline" type="button" onclick="resetSidebarGroupOrder()">Reset to Default</button>
      </div>
      <div id="sidebar-order-list">${sidebarGroupOrder.map(label => `
        <div class="reorder-panel" draggable="true" data-key="${esc(label)}"
          ondragstart="panelDragStart(event)" ondragover="panelDragOver(event,'sidebar-order-list')" ondragend="panelDragEnd(event)"
          style="padding:8px 10px;border:1px solid var(--border,#ddd);border-radius:6px;margin-bottom:4px;cursor:move;">
          <span style="color:var(--muted,#888);">&#10021;</span> ${esc(label)}
        </div>`).join('')}</div>
      <div id="sg-err" class="msg err" style="display:none;margin-top:8px;"></div>
    `)}
  `;
  window.__EMAIL_TEMPLATES = emailTemplates;
  renderCompanyAddressesPanel();
  etcTemplateChanged();
};
window.etcTemplateChanged = () => {
  const bodyEl = document.getElementById('etc-body');
  if (!bodyEl) return;
  const key = val('etc-key');
  const tpl = (window.__EMAIL_TEMPLATES || []).find(t => t.key === key);
  if (!tpl) { bodyEl.innerHTML = ''; return; }
  bodyEl.innerHTML = `
    <p class="muted" style="margin-top:10px;">${tpl.is_custom ? '<span class="badge Draft">Custom</span> ' : ''}${esc(tpl.description)}</p>
    <p><b>${tpl.is_custom ? 'Placeholders (hint)' : 'Variables available'}:</b> ${tpl.variables.map(v => `<code>{{${esc(v)}}}</code>`).join(', ')}</p>
    <div style="margin-bottom:10px;"><label for="etc-subject">Subject</label><input id="etc-subject" value="${esc(tpl.subject)}" style="width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></div>
    <div><label for="etc-body-text">Body</label><textarea id="etc-body-text" rows="16" style="width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;resize:vertical;">${esc(tpl.body)}</textarea></div>
    <div class="stg-savebar" style="margin-top:10px;">
      <button class="btn" id="etc-save-btn" onclick="saveEmailTemplate()">Save Template</button>
      ${tpl.is_custom ? `<button class="btn small red" type="button" onclick="deleteCustomEmailTemplate()">Delete Template</button>` : (tpl.is_customized ? `<button class="btn small outline" type="button" onclick="resetEmailTemplateField()">Reset to Default</button>` : '')}
    </div>
    <div id="etc-err" class="msg err" style="display:none;margin-top:8px;"></div>
    ${tpl.is_customized || tpl.is_custom ? `<p class="muted" style="margin-top:6px;">Last ${tpl.is_custom ? 'edited' : 'customized'} ${new Date(tpl.updated_at).toLocaleString()}.</p>` : ''}
  `;
};
window.resetEmailTemplateField = async () => {
  if (!confirm('Restore this template to its original built-in wording? Your customization will be lost.')) return;
  const key = val('etc-key');
  try {
    await api(`/admin/email-templates/${key}`, { method: 'DELETE' });
    navigate('company-settings');
  } catch (e) { alert(e.message); }
};
window.saveEmailTemplate = async () => {
  const errEl = document.getElementById('etc-err');
  errEl.style.display = 'none';
  const key = val('etc-key');
  try {
    await api(`/admin/email-templates/${key}`, { method: 'PUT', body: JSON.stringify({
      subject: val('etc-subject'), body: document.getElementById('etc-body-text').value,
    })});
    confirmSavedThenClose('etc-save-btn', 'company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.saveWeeklyDigestSettings = async () => {
  const errEl = document.getElementById('wd-err');
  errEl.style.display = 'none';
  try {
    await api('/settings/weekly-digest', { method: 'PUT', body: JSON.stringify({
      enabled: document.getElementById('wd-enabled').checked,
      day_of_week: val('wd-day'), hour: val('wd-hour'),
      bucket1_max_days: val('wd-bucket1'), bucket2_max_days: val('wd-bucket2'),
    })});
    confirmSavedThenClose('wd-save-btn', 'company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// Daily Purchase Digest settings (see lib/purchaseDailyDigest.js)
const dpdBody = () => ({
  enabled: document.getElementById('dpd-enabled').checked,
  send_time: val('dpd-time'),
  include_hod_management: document.getElementById('dpd-hod').checked,
  recipients: val('dpd-recipients'),
});
window.saveDailyPurchaseDigest = async () => {
  const errEl = document.getElementById('dpd-err');
  errEl.style.display = 'none';
  try {
    await api('/settings/daily-purchase-digest', { method: 'PUT', body: JSON.stringify(dpdBody()) });
    confirmSavedThenClose('dpd-save-btn', 'company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// Saves what's on screen first, so the test send uses the recipients just typed, then sends immediately.
window.sendDailyPurchaseDigestNow = async () => {
  const errEl = document.getElementById('dpd-err'), okEl = document.getElementById('dpd-ok'), btn = document.getElementById('dpd-send-btn');
  errEl.style.display = 'none'; okEl.style.display = 'none';
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Sending...';
  try {
    await api('/settings/daily-purchase-digest', { method: 'PUT', body: JSON.stringify(dpdBody()) });
    const r = await api('/settings/daily-purchase-digest/send', { method: 'POST' });
    okEl.textContent = `Sent to ${r.recipients.length} recipient(s): ${r.recipients.join(', ')}. ${r.open_pos} open PO(s) (${r.over_5_pos} older than 5 days), ${r.open_prs} open PR(s) (${r.over_5_prs} older than 5 days).`;
    okEl.style.display = 'block';
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
  finally { btn.disabled = false; btn.textContent = label; }
};
// Daily + Weekly Returnable Challan digests (see lib/returnableChallanDigest.js)
function challanDigestPanelHTML(cfg, channels, workflows) {
  // Which channel each digest sends through, with a warning when its "default recipients" switch is off.
  const channelNote = (kind) => {
    const wf = (workflows || []).find(w => w.key === 'returnable_challan_' + kind);
    const ch = wf && channels && channels[wf.channel];
    if (!ch) return '';
    if (ch.include_default_recipients !== false) return `<p class="muted" style="margin:4px 0 0;">Sends through the <b>${esc(ch.label)}</b> outbound channel; that channel's extra recipients are copied too.</p>`;
    return `<div class="msg err" style="display:block;margin-top:6px;">The <b>${esc(ch.label)}</b> outbound channel has "Also send to default workflow recipients" switched off${wf.channel === 'daily_reports' ? " (the same switch as the Daily Purchase Digest's HOD / Management checkbox)" : ''}. This digest goes ONLY to that channel's extra recipients; the list and HOD / Management setting here are ignored.</div>`;
  };
  const block = (kind, label) => {
    const s = cfg[kind];
    return `<h4 style="margin:14px 0 6px;">${label}</h4>
      <div class="form-grid">
        <div><label><input type="checkbox" id="rcd-${kind}-enabled" ${s.enabled ? 'checked' : ''}> Enabled</label></div>
        ${kind === 'weekly' ? `<div><label>Day of week</label><select id="rcd-weekly-day">${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => `<option value="${i}" ${Number(s.day_of_week) === i ? 'selected' : ''}>${d}</option>`).join('')}</select></div>` : ''}
        <div><label>Send time (IST, 24h)</label><input type="time" id="rcd-${kind}-time" value="${esc(s.send_time)}"></div>
      </div>
      <div style="margin-top:4px;"><label class="muted" style="display:block;margin-bottom:3px;">Extra recipients (comma-separated emails)</label>
        <textarea id="rcd-${kind}-recipients" rows="2" style="width:100%;" placeholder="name@company.com, other@company.com">${esc(s.recipients)}</textarea></div>
      ${channelNote(kind)}
      <p class="muted" style="margin:4px 0;">${s.last_sent_at ? 'Last scheduled send ' + esc(fmtDMY(s.last_sent_at, true)) + '.' : 'No scheduled send yet.'}</p>
      <button class="btn outline" id="rcd-${kind}-send" type="button" onclick="sendChallanDigestNow('${kind}')">Send ${label} Now</button>`;
  };
  return collapsiblePanel('returnable-challan-digests', 'Returnable Challan Digests', `
    <p class="muted">Email summaries (with an Excel attachment) of returnable challans not yet fully received back. Daily: what is overdue or falling due; skipped when nothing is open. Weekly: the same lists plus aging, parties, a comparison with last week and Job Work challans open over 300 days. On the Weekly\'s day the Daily is not sent, and the Weekly also goes to the Daily recipients.</p>
    <div class="form-grid">
      <div><label>Default return period (days) when no Expected Return Date</label><input type="number" id="rcd-days" min="1" max="365" value="${esc(cfg.default_return_days)}"></div>
      <div><label><input type="checkbox" id="rcd-hod" ${cfg.include_hod_management ? 'checked' : ''}> Send to Store and Purchase HOD(s) and Management</label></div>
    </div>
    ${block('daily', 'Daily Summary')}
    ${block('weekly', 'Weekly Summary')}
    <div class="stg-savebar" style="margin-top:10px;"><button class="btn" id="rcd-save-btn" onclick="saveChallanDigest()">Save Challan Digest Settings</button></div>
    <div id="rcd-err" class="msg err" style="display:none;margin-top:8px;"></div>
    <div id="rcd-ok" class="msg ok" style="display:none;margin-top:8px;"></div>
  `);
}
const rcdBody = () => {
  const kind = (k) => ({ enabled: document.getElementById(`rcd-${k}-enabled`).checked, send_time: val(`rcd-${k}-time`), recipients: val(`rcd-${k}-recipients`) });
  return { default_return_days: val('rcd-days'), include_hod_management: document.getElementById('rcd-hod').checked,
    daily: kind('daily'), weekly: { ...kind('weekly'), day_of_week: val('rcd-weekly-day') } };
};
window.saveChallanDigest = async () => {
  const errEl = document.getElementById('rcd-err');
  errEl.style.display = 'none';
  try {
    await api('/settings/returnable-challan-digest', { method: 'PUT', body: JSON.stringify(rcdBody()) });
    confirmSavedThenClose('rcd-save-btn', 'company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// Saves what's on screen first, then sends immediately (ignores Enabled and the schedule).
window.sendChallanDigestNow = async (kind) => {
  const errEl = document.getElementById('rcd-err'), okEl = document.getElementById('rcd-ok'), btn = document.getElementById(`rcd-${kind}-send`);
  errEl.style.display = 'none'; okEl.style.display = 'none';
  btn.disabled = true; const label = btn.textContent; btn.textContent = 'Sending...';
  try {
    await api('/settings/returnable-challan-digest', { method: 'PUT', body: JSON.stringify(rcdBody()) });
    const r = await api('/settings/returnable-challan-digest/send/' + kind, { method: 'POST' });
    okEl.textContent = `Sent to ${r.recipients.length} recipient(s): ${r.recipients.join(', ')}. ${r.open} open, ${r.overdue} overdue.`;
    okEl.style.display = 'block';
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
  finally { btn.disabled = false; btn.textContent = label; }
};
window.saveSidebarGroupOrder = async () => {
  const order = Array.from(document.querySelectorAll('#sidebar-order-list .reorder-panel')).map(w => w.dataset.key);
  const errEl = document.getElementById('sg-err');
  errEl.style.display = 'none';
  try {
    const r = await api('/settings/sidebar-group-order', { method: 'PUT', body: JSON.stringify({ order }) });
    SIDEBAR_GROUP_ORDER = r.order || order;
    renderSidebar();
    alert('Sidebar group order saved.');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.resetSidebarGroupOrder = async () => {
  if (!confirm('Reset the sidebar back to its default order?')) return;
  try {
    const r = await api('/settings/sidebar-group-order', { method: 'PUT', body: JSON.stringify({ order: [] }) });
    SIDEBAR_GROUP_ORDER = r.order || [];
    renderSidebar();
    navigate('company-settings');
  } catch (e) { alert(e.message); }
};
window.saveDepartmentEmailIdentity = async (id) => {
  const errEl = document.getElementById(`dept-email-err-${id}`);
  errEl.style.display = 'none';
  const secureVal = val(`dept-smtp-secure-${id}`);
  try {
    await api(`/masters/departments/${id}`, { method: 'PUT', body: JSON.stringify({
      email_from_name: val(`dept-from-name-${id}`), email_from_address: val(`dept-from-addr-${id}`),
      smtp_host: val(`dept-smtp-host-${id}`), smtp_port: val(`dept-smtp-port-${id}`),
      smtp_user: val(`dept-smtp-user-${id}`), smtp_pass: val(`dept-smtp-pass-${id}`),
      smtp_secure: secureVal === '' ? undefined : secureVal === 'true',
    })});
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.testDepartmentEmail = async (id, deptName) => {
  const to = prompt(`Send a test email using ${deptName}'s mail settings to:`);
  if (!to) return;
  const errEl = document.getElementById(`dept-email-err-${id}`);
  errEl.style.display = 'none';
  try {
    const r = await api(`/masters/departments/${id}/test-email`, { method: 'POST', body: JSON.stringify({ to }) });
    alert(r.sent ? `Sent successfully to ${to}. Check that inbox to confirm.` : (r.reason || 'Failed to send.'));
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
async function renderCompanyAddressesPanel() {
  const panel = document.getElementById('co-addresses-panel');
  if (!panel) return;
  const addresses = await api('/settings/company-addresses');
  const addrRow = (a) => `<tr>
      <td>${esc(a.address_type)}${a.is_default ? ' <span class="badge active">Default</span>' : ''}</td>
      <td>${esc(a.label)||'-'}</td>
      <td>${[a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).map(esc).join(', ')}</td>
      <td>${esc(a.gstin)||'-'}</td>
      <td><button class="btn small outline" onclick="deleteCompanyAddress(${a.id})">Delete</button></td>
    </tr>`;
  panel.innerHTML = collapsiblePanel('company-addresses', 'Company Bill-to / Ship-to Addresses', `
      <p class="muted">Separate factory/office locations, each selectable when creating a Purchase Order so the right address flows into the PO's PDF/Word document.</p>
      ${tableHTML(['Type', 'Label', 'Address', 'GSTIN', ''], addresses, addrRow)}
      <div class="form-grid" style="margin-top:10px;">
        <div><label>Type</label><select id="coaddr-type"><option value="Billing">Billing</option><option value="Shipping">Shipping</option></select></div>
        <div><label>Label</label><input id="coaddr-label" placeholder="e.g. Head Office, Factory - Faridabad"></div>
        <div><label>GSTIN</label><input id="coaddr-gstin"></div>
        <div style="grid-column:1/-1;"><label>Address Line 1</label><input id="coaddr-line1"></div>
        <div style="grid-column:1/-1;"><label>Address Line 2</label><input id="coaddr-line2"></div>
        <div><label>City</label><input id="coaddr-city"></div>
        <div><label>State</label>${statePickerHTML('coaddr-state', '')}</div>
        <div><label>State Code</label><input id="coaddr-state-code" placeholder="e.g. 06"></div>
        <div><label>Pincode</label><input id="coaddr-pincode"></div>
        <div><label><input id="coaddr-default" type="checkbox"> Set as default for this type</label></div>
      </div>
      <button class="btn" onclick="addCompanyAddress()">Add Address</button>
      <div id="coaddr-err" class="msg err" style="display:none;margin-top:10px;"></div>
    `);
}
window.addCompanyAddress = async () => {
  const errEl = document.getElementById('coaddr-err');
  errEl.style.display = 'none';
  try {
    await api('/settings/company-addresses', { method: 'POST', body: JSON.stringify({
      address_type: val('coaddr-type'), label: val('coaddr-label'), line1: val('coaddr-line1'), line2: val('coaddr-line2'),
      city: val('coaddr-city'), state: val('coaddr-state'), state_code: val('coaddr-state-code'), pincode: val('coaddr-pincode'),
      gstin: val('coaddr-gstin'), is_default: document.getElementById('coaddr-default').checked,
    })});
    renderCompanyAddressesPanel();
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteCompanyAddress = async (id) => {
  if (!confirm('Delete this address?')) return;
  try { await api('/settings/company-addresses/' + id, { method: 'DELETE' }); renderCompanyAddressesPanel(); }
  catch (e) { alert(e.message); }
};
window.saveCompanySettings = async () => {
  const errEl = document.getElementById('cs-err'); errEl.style.display = 'none';
  try {
    await api('/settings/company', { method: 'PUT', body: JSON.stringify({
      legal_name: val('cs-legal'), trade_name: val('cs-trade'), gstin: val('cs-gstin'), pan: val('cs-pan'), cin: val('cs-cin'),
      state: val('cs-state'), state_code: val('cs-state-code'), default_place_of_supply: val('cs-pos'), default_gst_rate: val('cs-gst-rate'),
      registered_address: val('cs-reg-addr'), factory_address: val('cs-factory-addr'),
      bank_name: val('cs-bank-name'), bank_account_number: val('cs-bank-acc'), bank_ifsc: val('cs-bank-ifsc'), bank_branch: val('cs-bank-branch'),
      po_signatory_designation: val('cs-sig-po'), sales_invoice_signatory_designation: val('cs-sig-sinv'),
      proforma_signatory_designation: val('cs-sig-proforma'), order_confirmation_signatory_designation: val('cs-sig-oc'),
      foreign_payment_signatory_designation: val('cs-sig-fp'),
    })});
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.uploadCompanyLogo = async () => {
  const fileEl = document.getElementById('cs-logo-file');
  if (!fileEl.files.length) { alert('Choose a logo image first.'); return; }
  const fd = new FormData(); fd.append('logo', fileEl.files[0]);
  try { await apiUpload('/settings/company/logo', fd, 'POST'); navigate('company-settings'); } catch (e) { alert(e.message); }
};
// SMS gateway for the OTP on the customer feedback page. Only the fields of the chosen provider are used.
function messagingSettingsHTML(m) {
  const field = (key, label, type) => `<div><label for="ms-${key}">${label}</label><input id="ms-${key}" type="${type || 'text'}" autocomplete="off" value="${esc(m[key])}"></div>`;
  const options = [['none', 'Not used'], ['msg91', 'MSG91'], ['fast2sms', 'Fast2SMS'], ['http', 'Custom SMS HTTP gateway']];
  return `<p class="muted">Sends the 6-digit code on the customer feedback page. Until a provider is filled in, customers cannot submit feedback.</p>
    <div class="form-grid">
      <div><label for="ms-provider">Provider</label><select id="ms-provider">${options.map(([v, l]) => `<option value="${v}" ${(m.provider || 'none') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${field('msg91_api_key', 'MSG91 auth key', 'password')}${field('msg91_template_id', 'MSG91 OTP template ID')}${field('fast2sms_api_key', 'Fast2SMS API key', 'password')}${field('fast2sms_sender_id', 'Fast2SMS DLT sender ID (optional)')}${field('fast2sms_dlt_id', 'Fast2SMS DLT message ID (optional)')}
      ${field('secret_url', 'HTTP gateway URL')}${field('secret_header', 'HTTP header (Name: value)', 'password')}${field('http_body', 'HTTP body ({{mobile}} {{otp}} {{message}})')}
    </div>
    <div class="stg-savebar"><button class="btn" onclick="saveMessagingSettings()">Save SMS Settings</button></div>
    <div id="ms-err" class="msg err" style="display:none;margin-top:8px;"></div>
    <div class="form-grid" style="margin-top:12px;"><div><label for="smstest-mobile">Test mobile number</label><input id="smstest-mobile" type="tel" autocomplete="off"></div></div>
    <button class="btn outline" type="button" id="smstest-btn" onclick="sendTestSms()">Send Test OTP</button>
    <p class="muted">Uses the saved settings and sends a real SMS, charged by your provider.</p>
    <div id="smstest-out" class="msg" style="display:none;overflow-wrap:anywhere;" role="status"></div>`;
}
window.saveMessagingSettings = async () => {
  const errEl = document.getElementById('ms-err'); errEl.style.display = 'none';
  const body = Object.fromEntries([...document.querySelectorAll('[id^="ms-"]:is(input, select)')].map((el) => [el.id.slice(3), el.value]));
  try {
    await api('/settings/messaging', { method: 'PUT', body: JSON.stringify(body) });
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};

window.sendTestSms = async () => {
  const out = document.getElementById('smstest-out'), btn = document.getElementById('smstest-btn');
  const show = (cls, text) => { out.className = 'msg ' + cls; out.textContent = text; out.style.display = 'block'; };
  btn.disabled = true;
  try {
    const r = await api('/settings/sms-otp/test', { method: 'POST', body: JSON.stringify({ mobile: val('smstest-mobile') }) });
    show('ok', `Gateway accepted OTP ${r.otp}. Reply: ${r.response}`);
  } catch (e) { show('err', e.message); }
  btn.disabled = false;
};

window.saveEmailSettings = async () => {
  const errEl = document.getElementById('es-err'); errEl.style.display = 'none';
  try {
    await api('/settings/email', { method: 'PUT', body: JSON.stringify({
      smtp_host: val('es-host'), smtp_port: val('es-port'), smtp_user: val('es-user'), smtp_pass: val('es-pass'),
      smtp_secure: val('es-secure') === 'true', from_name: val('es-from-name'), from_address: val('es-from-addr'), cc_list: val('es-cc'),
    })});
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// Extra Recipients editor on each System Outbound Channel card (chips + "also send to default recipients" checkbox).
// Saved with the rest of the channel; applied by lib/mailer.js sendMail({ workflow }).
window.__ECX = {};
const ECX_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function ecxChipsHTML(k) {
  return (window.__ECX[k] || []).map((e, i) => `<span class="stg-chip" style="display:inline-flex;align-items:center;gap:4px;max-width:100%;background:#eef2f7;border:1px solid var(--border);border-radius:999px;padding:2px 4px 2px 10px;font-size:12px;margin:0 6px 6px 0;word-break:break-all;">${esc(e)}<button type="button" class="stg-chip-x" aria-label="Remove ${esc(e)}" onclick="ecxRemove('${k}',${i})" style="background:none;border:none;cursor:pointer;font-size:16px;line-height:1;min-width:28px;min-height:28px;color:var(--muted);">&times;</button></span>`).join('');
}
function ecxEditorHTML(k, c, workflows) {
  window.__ECX[k] = [...(c.extra_recipients || [])];
  const mine = (workflows || []).filter(w => w.channel === k);
  const usable = mine.filter(w => w.applies_extras), blocked = mine.filter(w => !w.applies_extras);
  const names = (arr) => arr.map(w => esc(w.label)).join('; ');
  if (mine.length && !usable.length) {
    return `<div style="margin:10px 0;"><label>Extra Recipients</label><p class="muted" style="margin:0;">Not available on this channel: ${names(blocked)} carries login details or goes to clients/vendors, so extra recipients are never added to it.</p></div>`;
  }
  return `<div style="margin:10px 0;min-width:0;">
    <label for="ecx-${k}-in">Extra Recipients</label>
    <div id="ecx-${k}-chips">${ecxChipsHTML(k)}</div>
    <input id="ecx-${k}-in" placeholder="Type an email, press Enter or comma" autocomplete="off" style="width:100%;max-width:420px;box-sizing:border-box;"
      onkeydown="if(event.key==='Enter'||event.key===','){event.preventDefault();ecxAdd('${k}');}" onpaste="setTimeout(()=>ecxAdd('${k}'),0)" onblur="ecxAdd('${k}')">
    <div id="ecx-${k}-err" class="msg err" style="display:none;margin-top:6px;"></div>
    <label style="display:flex;align-items:center;gap:8px;font-weight:normal;margin:10px 0 0;">
      <input type="checkbox" id="ecx-${k}-def" ${c.include_default_recipients !== false ? 'checked' : ''} onchange="ecxWarn('${k}')" style="width:auto;margin:0;flex:none;">
      <span>Also send to default workflow recipients (HODs / Approvers / Requestor)</span></label>
    <div id="ecx-${k}-warn" class="msg err" style="display:none;margin-top:6px;"></div>
    <p class="muted" style="margin:6px 0 0;">${usable.length ? 'Applies to: ' + names(usable) + '. Extras are added in Cc.' : 'Not used by any workflow yet.'}${blocked.length ? ' Never added to: ' + names(blocked) + '.' : ''}</p>
  </div>`;
}
window.ecxWarn = (k) => {
  const w = document.getElementById(`ecx-${k}-warn`), cb = document.getElementById(`ecx-${k}-def`);
  if (!w || !cb) return;
  if (cb.checked) { w.style.display = 'none'; return; }
  w.textContent = (window.__ECX[k] || []).length
    ? 'Switched off: only the extra recipients above will receive these emails - the normal recipients (HODs, approvers, requestors) will NOT.'
    : 'Switched off with no extra recipients: nobody will receive these emails.';
  w.style.display = 'block';
};
window.ecxAdd = (k) => {
  const inp = document.getElementById(`ecx-${k}-in`), err = document.getElementById(`ecx-${k}-err`);
  if (!inp) return;
  const list = window.__ECX[k] || (window.__ECX[k] = []);
  const bad = [];
  inp.value.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean).forEach(e => {
    if (!ECX_RE.test(e)) { bad.push(e); return; }
    if (!list.some(x => x.toLowerCase() === e.toLowerCase())) list.push(e);
  });
  inp.value = bad.join(', ');
  if (err) { err.textContent = bad.length ? 'Not a valid email address: ' + bad.join(', ') : ''; err.style.display = bad.length ? 'block' : 'none'; }
  document.getElementById(`ecx-${k}-chips`).innerHTML = ecxChipsHTML(k);
  ecxWarn(k);
};
window.ecxRemove = (k, i) => {
  (window.__ECX[k] || []).splice(i, 1);
  document.getElementById(`ecx-${k}-chips`).innerHTML = ecxChipsHTML(k);
  ecxWarn(k);
};
// System Outbound Channels (see lib/mailer.js sendMail({ channel })): save all four, or save then test one.
const ecBody = () => {
  const channels = {};
  document.querySelectorAll('[id^="ec-"][id$="-addr"]').forEach(el => {
    const k = el.id.slice(3, -5);
    channels[k] = { from_address: val(`ec-${k}-addr`), from_name: val(`ec-${k}-name`), smtp_user: val(`ec-${k}-user`), smtp_pass: val(`ec-${k}-pass`) };
    if (document.getElementById(`ecx-${k}-in`)) {
      ecxAdd(k);
      const left = val(`ecx-${k}-in`).trim();
      if (left) throw new Error('Not a valid email address: ' + left);
      channels[k].extra_recipients = window.__ECX[k];
      channels[k].include_default_recipients = document.getElementById(`ecx-${k}-def`).checked;
    }
  });
  return { channels };
};
window.saveEmailChannels = async () => {
  const errEl = document.getElementById('ec-err'); errEl.style.display = 'none';
  try {
    await api('/settings/email-channels', { method: 'PUT', body: JSON.stringify(ecBody()) });
    confirmSavedThenClose('ec-save-btn', 'company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.addEmailChannel = async () => {
  const errEl = document.getElementById('ecn-err'); errEl.style.display = 'none';
  try {
    await api('/settings/email-channels', { method: 'POST', body: JSON.stringify({ label: val('ecn-label'), from_address: val('ecn-addr'), from_name: val('ecn-name'), smtp_user: val('ecn-user'), smtp_pass: val('ecn-pass') }) });
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteEmailChannel = async (k) => {
  if (!confirm('Delete this outbound channel?')) return;
  try { await api('/settings/email-channels/' + k, { method: 'DELETE' }); navigate('company-settings'); }
  catch (e) { alert(e.message); }
};
window.saveEmailWorkflows = async () => {
  const errEl = document.getElementById('ew-err'); errEl.style.display = 'none';
  const workflows = {};
  document.querySelectorAll('select[id^="ew-"]').forEach(s => { workflows[s.id.slice(3)] = s.value; });
  try {
    const templates = {};
    document.querySelectorAll('select.ewt-sel').forEach(sel => { templates[sel.dataset.wf + '|' + sel.dataset.tpl] = sel.value; });
    await api('/settings/email-workflows', { method: 'PUT', body: JSON.stringify({ workflows, templates }) });
    confirmSavedThenClose('ew-save-btn', 'company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// ---- Custom email templates (Admin) + per-workflow template pick + "Send Using Template" on a channel ----
function ectOptionsHTML(list) {
  const opt = (t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`;
  const custom = list.filter(t => t.is_custom), builtIn = list.filter(t => !t.is_custom);
  return (custom.length ? `<optgroup label="Custom templates">${custom.map(opt).join('')}</optgroup>` : '') + `<optgroup label="Built-in templates">${builtIn.map(opt).join('')}</optgroup>`;
}
window.ewtEdit = (a) => { const sel = a.parentElement.querySelector('select'); editEmailContent(sel.value || sel.dataset.tpl); };
window.sendChannelTemplate = async (k) => {
  const resultEl = document.getElementById(`ect-${k}-result`);
  const to = val(`ect-${k}-to`), template = val(`ect-${k}-tpl`);
  if (!to) { alert('Enter an email address to send to.'); return; }
  resultEl.className = 'msg'; resultEl.style.display = 'block'; resultEl.textContent = 'Sending...';
  try {
    await api('/settings/email-channels', { method: 'PUT', body: JSON.stringify(ecBody()) });
    const r = await api(`/settings/email-channels/${k}/send-template`, { method: 'POST', body: JSON.stringify({ template, to }) });
    resultEl.className = r.sent ? 'msg ok' : 'msg err';
    resultEl.textContent = r.sent ? `Sent from ${r.from} to ${to} using this template (placeholders show as [name]; the channel's extra recipients are in Cc).` : (r.reason || 'Failed to send - check the channel settings.');
  } catch (e) { resultEl.className = 'msg err'; resultEl.textContent = e.message; }
};
window.openAddEmailTemplate = () => {
  openAppModal('Add Email Template', `<div class="stg-modal">
    <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));">
      <div><label for="ntpl-name">Template Name</label><input id="ntpl-name" oninput="ntplNameChanged()" placeholder="e.g. Dispatch Notice"></div>
      <div><label for="ntpl-key">Template Key</label><input id="ntpl-key" oninput="this.dataset.touched='1'" placeholder="custom_dispatch_notice"></div>
    </div>
    <div><label for="ntpl-desc">Description / Category</label><input id="ntpl-desc" placeholder="What this email is for"></div>
    <div><label for="ntpl-vars">Placeholders (optional, comma-separated)</label><input id="ntpl-vars" placeholder="recipient_name, order_no"></div>
    <div><label for="ntpl-subject">Subject</label><input id="ntpl-subject" style="width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></div>
    <div><label for="ntpl-body">Body</label><textarea id="ntpl-body" rows="14" style="width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;resize:vertical;"></textarea></div>
    <p class="muted" style="font-size:12px;">Write <code>{{placeholder}}</code> where a value should be filled in. To use this template for an automated email (Company Settings &rarr; System Outbound Channels &rarr; Template), it may only use the placeholders that email provides - the assignment is refused otherwise.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;">
      <button class="btn small outline" type="button" onclick="ntplPreview()">Preview</button>
      <button class="btn" id="ntpl-save-btn" type="button" onclick="saveNewEmailTemplate()">Create Template</button>
    </div>
    <pre id="ntpl-preview" style="display:none;white-space:pre-wrap;word-break:break-word;background:#f7f9fb;border:1px solid var(--border);border-radius:6px;padding:10px;font-family:inherit;font-size:13px;margin:0 0 10px;"></pre>
    <div id="ntpl-err" class="msg err" style="display:none;"></div></div>`);
};
window.ntplNameChanged = () => {
  const key = document.getElementById('ntpl-key');
  if (key && !key.dataset.touched) key.value = 'custom_' + val('ntpl-name').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
};
window.ntplPreview = () => {
  const fill = (t) => String(t || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => '[' + k + ']');
  const el = document.getElementById('ntpl-preview');
  el.textContent = 'Subject: ' + fill(val('ntpl-subject')) + '\n\n' + fill(document.getElementById('ntpl-body').value);
  el.style.display = 'block';
};
window.saveNewEmailTemplate = async () => {
  const errEl = document.getElementById('ntpl-err'); errEl.style.display = 'none';
  try {
    const r = await api('/settings/email-templates', { method: 'POST', body: JSON.stringify({
      name: val('ntpl-name'), key: val('ntpl-key'), description: val('ntpl-desc'), placeholders: val('ntpl-vars'),
      subject: val('ntpl-subject'), body: document.getElementById('ntpl-body').value,
    })});
    closeAppModal();
    await navigate('company-settings');
    for (let i = 0; i < 20 && !document.querySelector(`#etc-key option[value="${r.key}"]`); i++) await new Promise(res => setTimeout(res, 250));
    editEmailContent(r.key);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteCustomEmailTemplate = async () => {
  const key = val('etc-key');
  if (!confirm('Delete this custom template? This cannot be undone.')) return;
  try {
    await api('/settings/email-templates/' + key, { method: 'DELETE' });
    navigate('company-settings');
  } catch (e) { alert(e.message); }
};
// Jump to the Email Template Customizer with this template selected.
window.editEmailContent = (key) => {
  const panel = document.getElementById('cp-email-template-customizer');
  if (panel && panel.classList.contains('collapsed')) toggleCollapsiblePanel('email-template-customizer');
  const sel = document.getElementById('etc-key');
  if (!sel) return;
  sel.value = key; etcTemplateChanged();
  sel.scrollIntoView({ behavior: 'smooth', block: 'center' });
};
window.sendChannelTest = async (k) => {
  const resultEl = document.getElementById(`ec-${k}-result`);
  const to = val(`ec-${k}-to`);
  if (!to) { alert('Enter an email address to send the test to.'); return; }
  resultEl.className = 'msg'; resultEl.style.display = 'block'; resultEl.textContent = 'Sending...';
  try {
    await api('/settings/email-channels', { method: 'PUT', body: JSON.stringify(ecBody()) });
    const r = await api(`/settings/email-channels/${k}/test`, { method: 'POST', body: JSON.stringify({ to }) });
    resultEl.className = r.sent ? 'msg ok' : 'msg err';
    resultEl.textContent = r.sent ? `Sent from ${r.from} to ${to}. Check that inbox to confirm.` : (r.reason || 'Failed to send - check the channel settings.');
  } catch (e) { resultEl.className = 'msg err'; resultEl.textContent = e.message; }
};
window.sendTestEmail = async () => {
  const resultEl = document.getElementById('es-test-result');
  const to = val('es-test-to');
  if (!to) { alert('Enter an email address to send the test to.'); return; }
  resultEl.className = 'msg';
  resultEl.style.display = 'block';
  resultEl.textContent = 'Sending...';
  try {
    const r = await api('/settings/email/test', { method: 'POST', body: JSON.stringify({ to }) });
    resultEl.className = r.sent ? 'msg ok' : 'msg err';
    resultEl.textContent = r.sent ? `Sent successfully to ${to}. Check that inbox to confirm.` : (r.reason || 'Failed to send - check the SMTP settings above.');
  } catch (e) {
    resultEl.className = 'msg err';
    resultEl.textContent = e.message;
  }
};
// Lightweight formatting toolbar for the two PO Document Template textareas
// (2026-10-09) - deliberately NOT a contenteditable/WYSIWYG editor (this app
// has no rich-text editor anywhere else to reuse, and browser-generated
// contenteditable HTML is inconsistent across browsers to parse reliably).
// Instead the buttons wrap/prefix the textarea's own plain-text selection
// with a small fixed token vocabulary (**bold**, *italic*, ++underline++,
// [color=NAME]/[size=NAME], a leading "- "/"1. " for lists) that
// lib/richText.js (both lib/poPdf.js and lib/poDocx.js) parses the exact
// same way server-side. Storage stays a plain string - a value saved before
// this existed has no tokens in it, so it renders identically to before, no
// migration needed. Color/size buttons just wrap the current selection like
// bold/italic/underline do, so they freely nest/combine with each other and
// with bold/italic/underline (e.g. bold a selection, then re-select the same
// now-**wrapped** text and apply a color) - a deliberately small closed
// palette/size set (not a free color picker/arbitrary pt size) so the
// printed PO can't end up looking like an accidental mix of colors/sizes;
// must match lib/richText.js's own COLOR_HEX/SIZE_PX keys exactly.
const RT_COLORS = [['red', '#C0392B'], ['blue', '#2563EB'], ['green', '#15803D'], ['orange', '#D97706']];
function richTextToolbarHTML(textareaId) {
  return `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px;align-items:center;">
    <button type="button" class="btn small outline" onclick="rtWrapSelection('${textareaId}','**','**')" title="Bold"><b>B</b></button>
    <button type="button" class="btn small outline" onclick="rtWrapSelection('${textareaId}','*','*')" title="Italic"><i>I</i></button>
    <button type="button" class="btn small outline" onclick="rtWrapSelection('${textareaId}','++','++')" title="Underline"><u>U</u></button>
    <button type="button" class="btn small outline" onclick="rtPrefixLines('${textareaId}','bullet')" title="Bullet list">&bull; List</button>
    <button type="button" class="btn small outline" onclick="rtPrefixLines('${textareaId}','number')" title="Numbered list">1. List</button>
    <button type="button" class="btn small outline" onclick="rtPrefixLines('${textareaId}','none')" title="Remove list formatting">Clear List</button>
    <span style="width:1px;height:20px;background:var(--border);display:inline-block;margin:0 2px;"></span>
    ${RT_COLORS.map(([name, hex]) => `<button type="button" class="btn small outline" style="padding:2px 8px;" onclick="rtWrapSelection('${textareaId}','[color=${name}]','[/color]')" title="${esc(name[0].toUpperCase()+name.slice(1))} text"><span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${hex};vertical-align:middle;"></span></button>`).join('')}
    <button type="button" class="btn small outline" onclick="rtWrapSelection('${textareaId}','[size=small]','[/size]')" title="Small text">A<sub>-</sub></button>
    <button type="button" class="btn small outline" onclick="rtWrapSelection('${textareaId}','[size=large]','[/size]')" title="Large text">A<sup>+</sup></button>
  </div>`;
}
function richTextLegendHTML() {
  return `<p class="muted" style="margin:2px 0 0;font-size:11px;">Formatting: <b>**bold**</b>, <i>*italic*</i>, <u>++underline++</u>, [color=red/blue/green/orange]...[/color], [size=small/large]...[/size], a line starting with "- " for a bullet, "1. " for a numbered list - or just use the buttons above (color/size buttons apply to whatever text is currently selected).</p>`;
}
window.rtWrapSelection = (textareaId, before, after) => {
  const ta = document.getElementById(textareaId);
  if (!ta) return;
  const start = ta.selectionStart, end = ta.selectionEnd;
  const selected = ta.value.slice(start, end) || 'text';
  ta.value = ta.value.slice(0, start) + before + selected + after + ta.value.slice(end);
  ta.focus();
  ta.setSelectionRange(start + before.length, start + before.length + selected.length);
};
window.rtPrefixLines = (textareaId, mode) => {
  const ta = document.getElementById(textareaId);
  if (!ta) return;
  const value = ta.value;
  const lineStart = value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
  let lineEnd = value.indexOf('\n', ta.selectionEnd);
  if (lineEnd === -1) lineEnd = value.length;
  let n = 1;
  const newBlock = value.slice(lineStart, lineEnd).split('\n').map(line => {
    const stripped = line.replace(/^(-\s+|\d+\.\s+)/, '');
    if (mode === 'bullet') return '- ' + stripped;
    if (mode === 'number') return (n++) + '. ' + stripped;
    return stripped;
  }).join('\n');
  ta.value = value.slice(0, lineStart) + newBlock + value.slice(lineEnd);
  ta.focus();
  ta.setSelectionRange(lineStart, lineStart + newBlock.length);
};
window.savePurchaseSettings = async () => {
  const errEl = document.getElementById('ps-err'); errEl.style.display = 'none';
  try {
    const paymentTerms = document.getElementById('ps-payment-terms').value.split('\n').map(s => s.trim()).filter(Boolean);
    // po_visible_fields is a nested object stored via a shallow Object.assign
    // merge server-side (lib/settings.js) - always send every key, never a
    // partial diff, or an untouched key would be silently dropped.
    const poVisibleFields = {};
    document.querySelectorAll('.ps-po-vis').forEach(cb => { poVisibleFields[cb.dataset.key] = cb.checked; });
    await api('/settings/purchase', { method: 'PUT', body: JSON.stringify({
      quote_threshold: val('ps-quote-threshold'), rfq_default_expiry_days: Number(val('ps-rfq-expiry')) || 14, payment_terms_options: paymentTerms,
      allow_pending_po_email: document.getElementById('ps-allow-pending-email').checked,
      default_po_terms: val('ps-default-po-terms'), delivery_guidelines: val('ps-delivery-guidelines'), po_visible_fields: poVisibleFields,
    })});
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.saveInboundMailSettings = async () => {
  const errEl = document.getElementById('im-err'); errEl.style.display = 'none';
  try {
    await api('/settings/inbound-mail', { method: 'PUT', body: JSON.stringify({
      enabled: val('im-enabled') === 'true', imap_host: val('im-host'), imap_port: val('im-port'),
      imap_secure: val('im-secure') === 'true', imap_user: val('im-user'), imap_pass: val('im-pass'),
      mailbox: val('im-mailbox'), poll_minutes: val('im-poll'), scan_window_days: val('im-scan-window'),
    })});
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.testInboundMailConnection = async () => {
  const resultEl = document.getElementById('im-test-result');
  resultEl.className = 'msg';
  resultEl.style.display = 'block';
  resultEl.textContent = 'Connecting...';
  try {
    const r = await api('/settings/inbound-mail/test', { method: 'POST' });
    resultEl.className = r.ok ? 'msg ok' : 'msg err';
    resultEl.textContent = r.ok ? 'Connected successfully.' : (r.reason || 'Connection failed.');
  } catch (e) {
    resultEl.className = 'msg err';
    resultEl.textContent = e.message;
  }
};
window.savePurchaseInboundMailSettings = async () => {
  const errEl = document.getElementById('pim-err'); errEl.style.display = 'none';
  try {
    await api('/settings/purchase-inbound-mail', { method: 'PUT', body: JSON.stringify({
      enabled: val('pim-enabled') === 'true', imap_host: val('pim-host'), imap_port: val('pim-port'),
      imap_secure: val('pim-secure') === 'true', imap_user: val('pim-user'), imap_pass: val('pim-pass'),
      mailbox: val('pim-mailbox'), poll_minutes: val('pim-poll'),
    })});
    navigate('company-settings');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.testPurchaseInboundMailConnection = async () => {
  const resultEl = document.getElementById('pim-test-result');
  resultEl.className = 'msg';
  resultEl.style.display = 'block';
  resultEl.textContent = 'Connecting...';
  try {
    const r = await api('/settings/purchase-inbound-mail/test', { method: 'POST' });
    resultEl.className = r.ok ? 'msg ok' : 'msg err';
    resultEl.textContent = r.ok ? 'Connected successfully.' : (r.reason || 'Connection failed.');
  } catch (e) {
    resultEl.className = 'msg err';
    resultEl.textContent = e.message;
  }
};

// Proforma Invoice surcharge field (2026-11-23) - Packing & Forwarding,
// Courier Charges and Insurance all used to be two separate inputs (a %
// box and a flat-₹-override box shown at once); replaced with one input
// plus a Percentage/Amount type selector so only the relevant field shows.
// Whichever mode is selected is simply the one key sent to the backend
// (the other is sent blank) - computeProformaCharges() in routes/finance.js
// already treats "amount given" as an override of percent, so no backend
// schema/logic change was needed beyond adding the new Insurance pair of
// columns. Shared by both the New Proforma form (prefix "pf") and the Edit
// Draft Proforma popup (prefix "pfe") so the two forms can't drift apart.
function proformaChargeFieldHTML(idPrefix, label, percentVal, amountVal) {
  // A stored % always wins the mode guess (same priority the old two-field
  // layout had: typing a % hid the computed flat-amount column) - only
  // falls to "amount" when there's no % on file at all.
  const mode = (Number(percentVal) || 0) > 0 ? 'percent' : ((Number(amountVal) || 0) > 0 ? 'amount' : 'percent');
  const value = mode === 'amount' ? (amountVal || '') : (percentVal || '');
  return `<div>
    <label>${esc(label)}</label>
    <div style="display:flex;gap:6px;">
      <select id="${idPrefix}-mode" style="width:128px;flex:0 0 auto;" onchange="proformaChargeModeChanged('${idPrefix}')">
        <option value="percent" ${mode === 'percent' ? 'selected' : ''}>Percentage (%)</option>
        <option value="amount" ${mode === 'amount' ? 'selected' : ''}>Fixed Amount (₹)</option>
      </select>
      <input id="${idPrefix}-value" type="number" value="${esc(value)}" placeholder="${mode === 'percent' ? 'e.g. 2.5' : 'Flat amount in ₹'}" style="flex:1;">
    </div>
  </div>`;
}
window.proformaChargeModeChanged = (idPrefix) => {
  const inp = document.getElementById(idPrefix + '-value');
  if (!inp) return;
  inp.placeholder = val(idPrefix + '-mode') === 'percent' ? 'e.g. 2.5' : 'Flat amount in ₹';
};
// Reads one charge field back into the two request-body keys the backend
// expects - whichever mode isn't selected is sent blank, so it can never
// linger from a previous save made in the other mode.
function proformaChargePayload(idPrefix, percentKey, amountKey) {
  const mode = val(idPrefix + '-mode');
  const value = val(idPrefix + '-value') || '';
  return mode === 'amount' ? { [percentKey]: '', [amountKey]: value } : { [percentKey]: value, [amountKey]: '' };
}

// ===================== Round 5: Asset Management =====================
PAGES['assets'] = async (el) => {
  const [assets, vendors, depts, employees] = await Promise.all([
    api('/assets'), api('/masters/vendors'), api('/masters/departments'), api('/hr/employees').catch(() => []),
  ]);
  el.innerHTML = `
    <div class="panel"><h3>Add Asset</h3>
      <div class="form-grid">
        <div><label>Asset Code</label><input id="as-code" placeholder="Auto if blank"></div>
        <div><label>Name</label><input id="as-name"></div>
        <div><label>Category</label><input id="as-category"></div>
        <div><label>Purchase Date</label><input id="as-purchase-date" type="date"></div>
        <div><label>Purchase Value (₹)</label><input id="as-purchase-value" type="number"></div>
        <div><label>Vendor</label><select id="as-vendor"><option value="">-</option>${vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></div>
        <div><label>Department/Location</label><select id="as-dept"><option value="">-</option>${depts.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
        <div><label>Custodian</label><select id="as-custodian"><option value="">-</option>${(employees||[]).map(e => `<option value="${e.id}">${esc(e.full_name)}</option>`).join('')}</select></div>
        <div><label>Useful Life (Years)</label><input id="as-life" type="number" value="5"></div>
        <div><label>Salvage Value (₹)</label><input id="as-salvage" type="number" value="0"></div>
      </div>
      <button class="btn" onclick="addAsset()">Add Asset</button>
      <div id="as-err" class="msg err" style="display:none;margin-top:8px;"></div>
    </div>
    <div class="panel"><h3>Filter</h3>
      <div class="form-grid">
        <div><label>Status</label><select id="as-filter-status" onchange="navigateAssetsFilter()"><option value="">All</option><option>Active</option><option>UnderMaintenance</option><option>Disposed</option><option>EOL</option></select></div>
      </div>
    </div>
    ${collapsiblePanel('asset-register-list', `Asset Register (${assets.length})`, `
      ${tableHTML(['Code', 'Name', 'Category', 'Dept', 'Custodian', 'Purchase Value', 'Book Value', 'Status', ''], assets, a => `
        <tr><td>${esc(a.asset_code)}</td><td>${esc(a.name)}</td><td>${esc(a.category)||'-'}</td><td>${esc(a.department_name)||'-'}</td>
        <td>${esc(a.custodian_name)||'-'}</td><td>₹${fmt(a.purchase_value)}</td><td>₹${fmt(a.book_value)}</td><td>${badge(a.status)}</td>
        <td><button class="btn small outline" type="button" onclick="viewAsset(${a.id})">Maintenance Log</button></td></tr>`)}
    `)}
    <div class="panel" id="as-detail-panel" style="display:none;"><h3>Asset Detail</h3><div id="as-detail-body"></div></div>`;
};
window.navigateAssetsFilter = () => navigate('assets');
window.addAsset = async () => {
  const errEl = document.getElementById('as-err'); errEl.style.display = 'none';
  try {
    await api('/assets', { method: 'POST', body: JSON.stringify({
      asset_code: val('as-code'), name: val('as-name'), category: val('as-category'), purchase_date: val('as-purchase-date'),
      purchase_value: val('as-purchase-value'), vendor_id: val('as-vendor') || null, department_id: val('as-dept') || null,
      custodian_id: val('as-custodian') || null, useful_life_years: val('as-life'), salvage_value: val('as-salvage'),
    })});
    navigate('assets');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.viewAsset = async (id) => {
  const { asset, logs } = await api('/assets/' + id);
  const panel = document.getElementById('as-detail-panel');
  document.getElementById('as-detail-body').innerHTML = `
    <p><b>${esc(asset.name)}</b> (${esc(asset.asset_code)}) — Book Value: ₹${fmt(asset.book_value)} — Status: ${badge(asset.status)}</p>
    <div class="form-grid">
      <div><label>Log Date</label><input id="ml-date" type="date"></div>
      <div><label>Type</label><select id="ml-type"><option>Preventive</option><option>Breakdown</option><option>Repair</option></select></div>
      <div><label>Cost (₹)</label><input id="ml-cost" type="number"></div>
      <div><label>Performed By</label><input id="ml-performed-by"></div>
      <div><label>Next Due Date</label><input id="ml-next-due" type="date"></div>
    </div>
    <div><label>Description</label><input id="ml-desc" style="width:100%;"></div>
    <button class="btn" onclick="addMaintenanceLog(${id})" style="margin-top:8px;">Add Maintenance Entry</button>
    ${tableHTML(['Date', 'Type', 'Description', 'Cost', 'Performed By', 'Next Due'], logs, l => `
      <tr><td>${new Date(l.log_date).toLocaleDateString()}</td><td>${esc(l.type)}</td><td>${esc(l.description)}</td><td>₹${fmt(l.cost)}</td><td>${esc(l.performed_by)}</td><td>${esc(l.next_due_date)||'-'}</td></tr>`)}
    <div class="form-grid" style="margin-top:12px;">
      <div><label>Status</label><select id="ml-status">
        ${['Active','UnderMaintenance','Disposed','EOL'].map(s => `<option ${s===asset.status?'selected':''}>${s}</option>`).join('')}
      </select></div>
      <div><label>Disposal Date</label><input id="ml-disposal-date" type="date" value="${esc(asset.disposal_date)||''}"></div>
      <div><label>Disposal Value (₹)</label><input id="ml-disposal-value" type="number" value="${asset.disposal_value||''}"></div>
    </div>
    <button class="btn outline" type="button" onclick="updateAssetStatus(${id})" style="margin-top:8px;">Update Status</button>`;
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};
window.addMaintenanceLog = async (assetId) => {
  try {
    await api(`/assets/${assetId}/maintenance`, { method: 'POST', body: JSON.stringify({
      log_date: val('ml-date') || undefined, type: val('ml-type'), description: val('ml-desc'), cost: val('ml-cost'),
      performed_by: val('ml-performed-by'), next_due_date: val('ml-next-due') || null,
    })});
    viewAsset(assetId);
  } catch (e) { alert(e.message); }
};
window.updateAssetStatus = async (assetId) => {
  try {
    await api(`/assets/${assetId}`, { method: 'PUT', body: JSON.stringify({
      status: val('ml-status'), disposal_date: val('ml-disposal-date') || null, disposal_value: val('ml-disposal-value') || null,
    })});
    navigate('assets');
  } catch (e) { alert(e.message); }
};
PAGES['assets-maintenance'] = async (el) => {
  const [due, eol] = await Promise.all([api('/assets/due-for-maintenance'), api('/assets/nearing-eol')]);
  el.innerHTML = `
    <div class="panel"><h3>Assets Due for Maintenance (next 30 days)</h3>
      ${tableHTML(['Code', 'Name', 'Next Due'], due, d => `<tr><td>${esc(d.asset_code)}</td><td>${esc(d.name)}</td><td>${esc(d.next_due_date)}</td></tr>`)}
    </div>
    <div class="panel"><h3>Assets Nearing End of Life (book value ≤ 15% of purchase value)</h3>
      ${tableHTML(['Code', 'Name', 'Purchase Value', 'Book Value'], eol, a => `<tr><td>${esc(a.asset_code)}</td><td>${esc(a.name)}</td><td>₹${fmt(a.purchase_value)}</td><td>₹${fmt(a.book_value)}</td></tr>`)}
    </div>`;
};

// ===================== Round 5: Ticketing =====================
PAGES['tickets-raise'] = async (el) => {
  const depts = await api('/masters/departments');
  el.innerHTML = `
    <div class="panel"><h3>Raise a Ticket</h3>
      <div class="form-grid">
        <div><label>Subject</label><input id="tk-subject"></div>
        <div><label>Category</label><input id="tk-category" placeholder="IT / Facilities / HR / Other"></div>
        <div><label>Priority</label><select id="tk-priority"><option>Low</option><option selected>Medium</option><option>High</option><option>Urgent</option></select></div>
        <div><label>Target Department</label><select id="tk-dept">${depts.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
      </div>
      <div><label>Description</label><textarea id="tk-desc" rows="3"></textarea></div>
      <div><label>Attachment (optional)</label><input id="tk-file" type="file"></div>
      <button class="btn" onclick="raiseTicket()">Submit Ticket</button>
      <div id="tk-err" class="msg err" style="display:none;"></div>
    </div>`;
};
window.raiseTicket = async () => {
  const errEl = document.getElementById('tk-err'); errEl.style.display = 'none';
  try {
    const result = await api('/tickets', { method: 'POST', body: JSON.stringify({
      subject: val('tk-subject'), description: val('tk-desc'), category: val('tk-category'), priority: val('tk-priority'), department_id: val('tk-dept'),
    })});
    const fileEl = document.getElementById('tk-file');
    if (fileEl && fileEl.files.length) {
      const fd = new FormData();
      fd.append('file', fileEl.files[0]);
      await apiUpload(`/attachments/ticket/${result.id}`, fd, 'POST');
    }
    navigate('tickets-mine');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
PAGES['tickets-mine'] = async (el) => renderTicketQueue(el, '/tickets/mine', 'My Tickets');
PAGES['tickets-department'] = async (el) => renderTicketQueue(el, '/tickets/department', "Department Tickets");
async function renderTicketQueue(el, apiPath, title) {
  const rows = await api(apiPath);
  const key = 'tickets-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const renderRows = (rs) => tableHTML(['Ticket No', 'Subject', 'Priority', 'Status', 'Department', 'Assigned To', ''], rs, t => `
        <tr><td>${esc(t.ticket_no)}</td><td>${esc(t.subject)}</td><td>${badge(t.priority)}</td><td>${badge(t.status)}</td>
        <td>${esc(t.department_name)||'-'}</td><td>${esc(t.assigned_to_name)||'-'}</td>
        <td><button class="btn small outline" type="button" onclick="viewTicket(${t.id})">Open</button></td></tr>`);
  el.innerHTML = `
    ${collapsiblePanel(key, `<span id="${key}-count">${esc(title)} (${rows.length})</span>`, `
      ${renderListSearch(key, rows, ['ticket_no', 'subject', 'department_name', 'assigned_to_name', 'status'], (filtered) => {
        document.getElementById(key + '-table').innerHTML = renderRows(filtered);
        document.getElementById(key + '-count').textContent = title + ' (' + filtered.length + ')';
      }, 'Search by ticket no, subject, department, assignee, status...')}
      <div id="${key}-table">${renderRows(rows)}</div>
    `)}
    <div class="panel" id="tk-detail-panel" style="display:none;"><h3>Ticket Detail</h3><div id="tk-detail-body"></div></div>`;
  window.__TICKET_REFRESH = () => renderTicketQueue(el, apiPath, title);
}
window.viewTicket = async (id) => {
  const { ticket, comments } = await api('/tickets/' + id);
  const panel = document.getElementById('tk-detail-panel');
  document.getElementById('tk-detail-body').innerHTML = `
    <p><b>${esc(ticket.subject)}</b> — ${badge(ticket.priority)} ${badge(ticket.status)}<br>
    Department: ${esc(ticket.department_name)||'-'} &nbsp; Raised by: ${esc(ticket.raised_by_name)||'-'} &nbsp; Assigned to: ${esc(ticket.assigned_to_name)||'Unassigned'}</p>
    <p>${esc(ticket.description)||''}</p>
    <div class="form-grid">
      <div><label>Status</label><select id="tk-status">${['Open','InProgress','Resolved','Closed','Reopened'].map(s => `<option ${s===ticket.status?'selected':''}>${s}</option>`).join('')}</select></div>
    </div>
    <button class="btn outline" type="button" onclick="updateTicket(${id})">Update Status</button>
    <h4>Comments</h4>
    <div>${comments.map(c => `<div class="ticket-comment"><b>${esc(c.user_name)}</b> <span class="muted">${new Date(c.created_at).toLocaleString()}</span><br>${esc(c.comment)}</div>`).join('') || '<span class="muted">No comments yet.</span>'}</div>
    <textarea id="tk-comment" rows="2" placeholder="Add a reply..."></textarea>
    <button class="btn" onclick="addTicketComment(${id})">Post Comment</button>
    <h4>Attachments</h4>
    <div id="tk-attachments-${id}"></div>`;
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  renderAttachmentsWidget('ticket', id, document.getElementById(`tk-attachments-${id}`));
};
window.updateTicket = async (id) => {
  try { await api(`/tickets/${id}`, { method: 'PATCH', body: JSON.stringify({ status: val('tk-status') }) }); if (window.__TICKET_REFRESH) window.__TICKET_REFRESH(); else viewTicket(id); }
  catch (e) { alert(e.message); }
};
window.addTicketComment = async (id) => {
  const comment = val('tk-comment');
  if (!comment.trim()) return;
  try { await api(`/tickets/${id}/comments`, { method: 'POST', body: JSON.stringify({ comment }) }); viewTicket(id); }
  catch (e) { alert(e.message); }
};

// ===================== Full Data Export (Admin only) =====================
// Every raw column of any table in the system, straight to xlsx, for
// external deep-dive analysis in Power BI/Python - see lib/tableExport.js
// for exactly what's excluded (credentials, internal ACL plumbing) and why.
PAGES['full-data-export'] = async (el) => {
  const tables = await api('/reports/export/tables');
  el.innerHTML = `
    <div class="panel"><h3>Full Data Export</h3>
      <p class="muted">Every raw field of a table - including internal IDs, foreign keys, and timestamps not shown on any screen - as a single Excel file. For loading into Power BI, Python/pandas, or similar external analysis, not for everyday reporting (see the built-in report pages for that).</p>
      <div class="form-grid">
        <div><label>Table</label><select id="fde-table">${tables.map(t => `<option value="${t}">${t}</option>`).join('')}</select></div>
      </div>
      <button class="btn" onclick="downloadFullTableExport()">Download Export</button>
    </div>`;
};
window.downloadFullTableExport = () => {
  const table = val('fde-table');
  downloadTemplateFile(`/reports/export/${table}`, `${table}_full_export.xlsx`);
};

// ===================== Backups (Admin only) =====================
// Daily automated database backup plus a manual
// "run now" - see lib/backup.js for what each run actually does. This page
// is the audit log an Admin uses to check backup health and grab the
// right file to migrate to a new server.
function fmtBytes(n) {
  if (n === null || n === undefined) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
PAGES['backups'] = async (el) => {
  el.innerHTML = `
    <div class="panel"><h3>Daily Backups</h3>
      <p class="muted">Once a day the database is saved as <code>erp-db-DATE.sqlite.gz</code> and uploaded to Zoho WorkDrive (Company Settings &gt; Zoho WorkDrive). New or changed attachments are copied straight to WorkDrive; no second copy is kept on this server. Kept: the last 14 days and the first backup of each month for 12 months. Backups are never emailed.</p>
      <p class="muted"><b>To migrate to a new server:</b> download a database backup and all attachments, stop the app there, unzip the backup over <code>erp.db</code> (delete any <code>erp.db-wal</code> / <code>erp.db-shm</code>), unpack the attachments into its uploads folder, then start it again.</p>
      <div id="backup-offsite"></div>
      <button class="btn" onclick="runBackupNow()">Run Backup Now</button>
      <button class="btn outline" type="button" onclick="downloadAllAttachments()">Download all attachments</button>
      <div id="backup-run-result" style="margin-top:8px;"></div>
    </div>
    ${collapsiblePanel('backup-history', 'Backup History', '<div id="backup-history-body"></div>')}`;
  renderBackupHistory();
};
async function renderBackupHistory() {
  const bodyEl = document.getElementById('backup-history-body');
  if (!bodyEl) return;
  const [runs, offsite] = await Promise.all([api('/backups'), api('/backups/offsite')]);
  const offsiteEl = document.getElementById('backup-offsite');
  if (offsiteEl) offsiteEl.innerHTML = `<p>${workdriveBackupStatus(offsite)}</p>`;
  bodyEl.innerHTML = tableHTML(['Started', 'Finished', 'Status', 'Trigger', 'By', 'DB Size', 'Uploads Size', 'Backup Size', 'Zoho WorkDrive', ''], runs, r => `
    <tr>
      <td>${new Date(r.started_at).toLocaleString()}</td>
      <td>${r.finished_at ? new Date(r.finished_at).toLocaleString() : '-'}</td>
      <td>${badge(r.status)}</td>
      <td>${esc(r.trigger_type)}</td>
      <td>${esc(r.triggered_by_name) || '-'}</td>
      <td>${fmtBytes(r.db_size_bytes)}</td>
      <td>${fmtBytes(r.uploads_size_bytes)}</td>
      <td>${fmtBytes(r.total_size_bytes)}</td>
      <td>${r.zoho_uploaded ? '✓' : (r.zoho_error ? `<span class="muted" title="${esc(r.zoho_error)}">No</span>` : '-')}</td>
      <td>${actionButtonsCell(`
        ${r.status === 'Success' && r.is_archive ? `<button class="btn small outline" type="button" onclick="downloadBackup(${r.id})">Download</button>` : ''}
        <button class="btn small outline" type="button" onclick="deleteBackup(${r.id})">Delete</button>
      `)}</td>
    </tr>
    ${r.status === 'Failed' && r.error_message ? `<tr><td></td><td colspan="9" style="padding-top:0;"><span class="muted" style="font-size:12px;">${esc(r.error_message)}</span></td></tr>` : ''}
    ${r.skipped_files ? (() => { const skipped = JSON.parse(r.skipped_files); return `<tr><td></td><td colspan="9" style="padding-top:0;">
      <span style="color:#b45309;font-size:12px;" title="${esc(skipped.map(s => s.path + ': ' + s.error).join('\n'))}">⚠ ${skipped.length} file(s) under uploads could not be read and are missing from this backup - hover for the list.</span>
    </td></tr>`; })() : ''}
  `);
}
window.runBackupNow = async () => {
  const resultEl = document.getElementById('backup-run-result');
  resultEl.innerHTML = '<span class="muted">Running...</span>';
  try {
    const result = await api('/backups/run', { method: 'POST' });
    resultEl.innerHTML = `<div class="msg ok">Backup complete: ${fmtBytes(result.totalSize)}${result.zohoUploaded ? ', uploaded to Zoho WorkDrive' : ', NOT uploaded to Zoho WorkDrive'}${result.attachments ? '; attachments are being copied in the background' : ''}.</div>`;
    renderBackupHistory();
  } catch (e) { resultEl.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
window.downloadBackup = (id) => {
  downloadTemplateFile(`/backups/${id}/download`, `erp-backup-${id}.gz`);
};
window.downloadAllAttachments = async () => {
  try { location.href = (await api('/backups/attachments/link', { method: 'POST' })).url; } catch (e) { alert(e.message); }
};
window.deleteBackup = async (id) => {
  if (!confirm('Delete this backup? This removes the file from disk and its log entry.')) return;
  try { await api(`/backups/${id}`, { method: 'DELETE' }); renderBackupHistory(); }
  catch (e) { alert(e.message); }
};

// ===================== Organizational Hierarchy =====================
// A reporting rollup tree (Region -> Unit -> Department -> Team) that sits
// ABOVE the app's real department/role/HOD model, purely for grouping KPIs -
// it never changes who can see or do what elsewhere in the app. Managing the
// tree (add/edit/delete nodes) is Admin-only; viewing the rollup matches
// whoever can already see cross-department reports (report.view_all).
let ORG_HIERARCHY_SELECTED = null;
PAGES['org-hierarchy'] = async (el) => {
  const [nodes, departments] = await Promise.all([api('/org-hierarchy/tree'), api('/masters/departments')]);
  const isAdmin = ME.role === 'Admin';
  const byParent = {};
  nodes.forEach(n => { const key = n.parent_id || 'root'; (byParent[key] = byParent[key] || []).push(n); });
  const renderNode = (n, depth) => {
    const children = byParent[n.id] || [];
    return `<div style="padding:6px 0 6px ${depth * 22}px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <span class="badge active">${esc(n.node_type)}</span>
      <b>${esc(n.name)}</b>
      ${n.department_name ? `<span class="muted">&rarr; ${esc(n.department_name)}</span>` : ''}
      <button class="btn small outline" onclick="viewOrgRollup(${n.id})">View Rollup</button>
      ${isAdmin ? `<button class="btn small outline" onclick="deleteOrgNode(${n.id})">Delete</button>` : ''}
    </div>${children.map(c => renderNode(c, depth + 1)).join('')}`;
  };
  const roots = byParent.root || [];
  el.innerHTML = `
    ${isAdmin ? `
    <div class="panel"><h3>Add Node</h3>
      <div class="form-grid">
        <div><label>Name</label><input id="on-name" placeholder="e.g. North Region"></div>
        <div><label>Type</label><select id="on-type"><option value="Region">Region</option><option value="Unit">Unit</option><option value="Department">Department</option><option value="Team">Team</option></select></div>
        <div><label>Parent Node (optional)</label><select id="on-parent"><option value="">— top level —</option>${nodes.map(n => `<option value="${n.id}">${esc(n.name)}</option>`).join('')}</select></div>
        <div><label>Maps to Department (optional)</label><select id="on-dept"><option value="">— none —</option>${departments.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></div>
        <div><label>Sort Order</label><input id="on-sort" type="number" value="0"></div>
      </div>
      <button class="btn" onclick="addOrgNode()">Add Node</button>
      <div id="on-err" class="msg err" style="display:none;margin-top:10px;"></div>
    </div>` : ''}
    <div class="panel"><h3>Hierarchy</h3>
      ${roots.length ? roots.map(n => renderNode(n, 0)).join('') : '<div class="empty">No nodes yet.</div>'}
    </div>
    <div class="panel" id="org-rollup-panel" style="display:none;"></div>`;
};
window.addOrgNode = async () => {
  const errEl = document.getElementById('on-err');
  try {
    await api('/org-hierarchy/nodes', { method: 'POST', body: JSON.stringify({
      name: val('on-name'), node_type: val('on-type'), parent_id: val('on-parent') || null, department_id: val('on-dept') || null, sort_order: val('on-sort'),
    })});
    navigate('org-hierarchy');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteOrgNode = async (id) => {
  if (!confirm('Delete this node?')) return;
  try { await api('/org-hierarchy/nodes/' + id, { method: 'DELETE' }); navigate('org-hierarchy'); }
  catch (e) { alert(e.message); }
};
window.viewOrgRollup = async (id) => {
  ORG_HIERARCHY_SELECTED = id;
  const panel = document.getElementById('org-rollup-panel');
  panel.style.display = 'block';
  const data = await api(`/org-hierarchy/nodes/${id}/rollup`);
  panel.innerHTML = `
    <h3>Rollup - ${esc(data.node.name)}</h3>
    <div class="cards">
      <div class="card"><div class="num">${data.totals.headcount}</div><div class="label">Active Headcount</div></div>
      <div class="card"><div class="num">₹${fmt(data.totals.monthly_salary_cost)}</div><div class="label">Monthly Salary Cost</div></div>
    </div>
    ${tableHTML(['Department', 'Headcount', 'Monthly Salary Cost', ''], data.by_department, d => `
      <tr><td>${esc(d.department_name)}</td><td>${d.headcount}</td><td>₹${fmt(d.monthly_salary_cost)}</td>
      <td><button class="btn small outline" onclick="drillOrgDepartment(${d.department_id})">Drill Down</button></td></tr>`)}
    <div id="org-drill-wrap"></div>`;
  panel.scrollIntoView({ behavior: 'smooth' });
};
window.drillOrgDepartment = async (deptId) => {
  const wrap = document.getElementById('org-drill-wrap');
  const employees = await api(`/org-hierarchy/departments/${deptId}/employees`);
  wrap.innerHTML = `<h4 style="margin-top:14px;">Employees</h4>${tableHTML(['Code', 'Name', 'Designation', 'Monthly Salary'], employees, e => `
    <tr><td>${esc(e.employee_code)||'-'}</td><td>${esc(e.full_name)}</td><td>${esc(e.designation)||'-'}</td><td>₹${fmt(e.monthly_salary)}</td></tr>`)}`;
};

// ===================== Data Import (generic migration tool, Admin only) =====================
PAGES['data-import'] = async (el) => {
  const entities = await api('/data-import/entities');
  window.__DI_ENTITIES = entities;
  el.innerHTML = `
    <div class="panel"><h3>Data Import</h3>
      <p class="muted">Bring master/transactional data over from Excel - pick a data type, download its template, fill it in, then upload it. Re-uploading the same file is safe where the entity has a natural key (e.g. item code, employee code, expense category + date); everything else is skipped as a duplicate rather than double-inserted.</p>
      <div class="form-grid">
        <div><label>Data Type</label>
          <select id="di-entity">${entities.map(e => `<option value="${e.id}">${esc(e.label)}</option>`).join('')}</select>
        </div>
      </div>
      <button class="btn outline" type="button" onclick="downloadDataImportTemplate()">Download Template</button>
      ${bulkUploadPanelHTML('di-upload-file')}
      <button class="btn" onclick="uploadDataImportFile()" style="margin-top:6px;">Upload Filled Template</button>
      <div id="di-upload-result" style="margin-top:10px;"></div>
    </div>`;
};
window.downloadDataImportTemplate = () => {
  const entity = val('di-entity');
  downloadTemplateFile(`/data-import/${entity}/template`, `${entity}_import_template.xlsx`);
};
window.uploadDataImportFile = async () => {
  const entity = val('di-entity');
  const resultEl = document.getElementById('di-upload-result');
  const fileEl = document.getElementById('di-upload-file');
  if (!fileEl.files.length) { alert('Choose a filled template file first.'); return; }
  try {
    const fd = new FormData();
    fd.append('file', fileEl.files[0]);
    const result = await apiUpload(`/data-import/${entity}/upload`, fd, 'POST');
    resultEl.innerHTML = `<div class="msg ${result.errors.length ? 'err' : 'ok'}">
      Inserted: <b>${result.inserted}</b>, Skipped: <b>${result.skipped}</b>
      ${result.errors.length ? '<table style="margin-top:8px;"><thead><tr><th>Row error</th></tr></thead><tbody>' + result.errors.map(e => `<tr><td>${esc(e)}</td></tr>`).join('') + '</tbody></table>' : ''}
    </div>`;
  } catch (e) { resultEl.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};

// ===================== Settings UI polish (Apple-HIG pass, 2026-11-26) =====================
// ===================== Inventory Upload (Admin, batch-wise; 2026-11-30) =====================
// Validate & Preview -> Confirm Import (DB snapshot + one transaction) -> per-batch Rollback. Only items listed in the file are touched.
let INV_PREVIEW = null;
let INV_BUSY = false;
PAGES['inventory-upload'] = async (el) => {
  INV_PREVIEW = null;
  el.innerHTML = `
    <div class="panel"><h3>Inventory Upload</h3>
      <p class="muted">Load opening / current stock from the legacy tool, a batch at a time. Only the items listed in your file are changed; nothing else is touched. Every item's balance is <b>set</b> to the file's <code>stock_qty</code>, and the difference is recorded as an ADJUST movement.</p>
      <div class="form-grid">
        <div><label>Excel file (.xlsx)</label><input type="file" id="inv-file" accept=".xlsx,.xls"></div>
        <div style="display:flex;align-items:flex-end;"><label style="display:flex;gap:6px;align-items:center;"><input type="checkbox" id="inv-create"> Create new items for unknown item codes</label></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
        <button class="btn" type="button" id="inv-preview-btn" onclick="invPreview(this)">Validate &amp; Preview</button>
        <button class="btn outline" type="button" onclick="invTemplate(this)">Download Template</button>
      </div>
      <div id="inv-err" class="msg err" style="display:none;"></div>
    </div>
    <div id="inv-preview"></div>
    ${collapsiblePanel('inventory-upload-history', 'Import History', '<div id="inv-history"></div>')}`;
  invHistory();
};
window.invTemplate = async (btn) => {
  const label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparing...';
  try {
    const res = await fetch('/api/inventory-upload/template', { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) throw new Error('Download failed');
    const m = (res.headers.get('Content-Disposition') || '').match(/filename="?([^"]+)"?/);
    openOrDownloadBlob(await res.blob(), m ? m[1] : 'inventory_upload_template.xlsx');
  } catch (e) { alert(e.message); } finally { btn.disabled = false; btn.textContent = label; }
};
function invShowErr(msg) { const e = document.getElementById('inv-err'); e.textContent = msg || ''; e.style.display = msg ? 'block' : 'none'; }
window.invPreview = async (btn) => {
  if (INV_BUSY) return;
  const f = document.getElementById('inv-file').files[0];
  invShowErr('');
  if (!f) return invShowErr('Choose the Excel file first.');
  INV_BUSY = true; const label = btn.textContent; btn.disabled = true; btn.textContent = 'Validating...';
  try {
    const fd = new FormData(); fd.append('file', f); fd.append('create_missing', document.getElementById('inv-create').checked ? '1' : '0');
    const res = await fetch('/api/inventory-upload/preview', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'Could not read that file.');
    INV_PREVIEW = d; invRenderPreview();
  } catch (e) { INV_PREVIEW = null; document.getElementById('inv-preview').innerHTML = ''; invShowErr(e.message); }
  finally { INV_BUSY = false; btn.disabled = false; btn.textContent = label; }
};
function invRenderPreview() {
  const d = INV_PREVIEW, box = document.getElementById('inv-preview');
  if (!d) { box.innerHTML = ''; return; }
  const sm = d.summary, rows = d.rows;
  const group = (title, list, cols, rowFn) => list.length ? `<details style="margin-top:8px;"><summary style="cursor:pointer;font-weight:600;">${esc(title)} (${list.length})</summary>
    <div style="overflow-x:auto;">${tableHTML(cols, list, rowFn)}</div></details>` : '';
  const ok = rows.filter(r => !r.errors.length);
  box.innerHTML = `<div class="panel"><h3>Preview - ${esc(sm.total)} row(s)</h3>
    <p>
      <span class="badge Approved">${sm.update} to update</span> <span class="badge Approved">${sm.create} to create</span>
      <span class="badge ${sm.errors ? 'Rejected' : 'Approved'}">${sm.errors} error(s)</span> <span class="badge ${sm.warnings ? 'Pending' : 'Approved'}">${sm.warnings} warning(s)</span>
    </p>
    ${sm.unknownHeaders && sm.unknownHeaders.length ? `<p class="msg err" style="display:block;">Ignored unknown column(s): ${esc(sm.unknownHeaders.join(', '))}</p>` : ''}
    ${sm.errors ? `<p class="msg err" style="display:block;">Fix the ${sm.errors} error(s) in your file and upload again. Nothing can be imported until the file is clean.</p>` : ''}
    ${group('Errors', rows.filter(r => r.errors.length), ['Row', 'Item Code', 'Problem'], r => `<tr><td>${r.row}</td><td>${esc(r.item_code)}</td><td>${r.errors.map(esc).join('; ')}</td></tr>`)}
    ${group('Items to update', ok.filter(r => r.action === 'update'), ['Row', 'Item Code', 'Name', 'Current', 'New', 'Change', 'Master field updates'], r => `<tr><td>${r.row}</td><td>${esc(r.item_code)}</td><td>${esc(r.name)}</td><td>${fmt(r.current)}</td><td>${fmt(r.new_stock)}</td>
      <td>${r.delta > 0 ? '+' : ''}${fmt(r.delta)}</td><td>${r.changes.length ? r.changes.map(c => `${esc(c.label)}: ${esc(c.from ?? '-')} &rarr; ${esc(c.to)}`).join('<br>') : '-'}</td></tr>`)}
    ${group('Items to create', ok.filter(r => r.action === 'create'), ['Row', 'Item Code', 'Name', 'Unit', 'Opening stock'], r => `<tr><td>${r.row}</td><td>${esc(r.item_code)}</td><td>${esc(r.create.name)}</td><td>${esc(r.create.unit)}</td><td>${fmt(r.new_stock)}</td></tr>`)}
    ${group('Warnings', rows.filter(r => r.warnings.length), ['Row', 'Item Code', 'Warning'], r => `<tr><td>${r.row}</td><td>${esc(r.item_code)}</td><td>${r.warnings.map(esc).join('; ')}</td></tr>`)}
    <div class="hig-savebar" style="margin-top:12px;"><button class="btn" type="button" id="inv-confirm-btn" ${sm.errors ? 'disabled' : ''} onclick="invConfirm(this)">Confirm Import</button>
      <button class="btn outline" type="button" onclick="INV_PREVIEW=null;invRenderPreview()">Cancel</button></div>
    <p class="muted">Confirming first takes a database snapshot, then applies everything in a single transaction.</p></div>`;
}
window.invConfirm = async (btn) => {
  if (INV_BUSY || !INV_PREVIEW) return;
  if (!confirm(`Import ${INV_PREVIEW.summary.update} update(s) and ${INV_PREVIEW.summary.create} new item(s)? A database snapshot is taken first.`)) return;
  INV_BUSY = true; const label = btn.textContent; btn.disabled = true; btn.textContent = 'Importing...';
  try {
    const r = await api('/inventory-upload/import', { method: 'POST', body: JSON.stringify({ batch_id: INV_PREVIEW.batch_id }) });
    INV_PREVIEW = null;
    document.getElementById('inv-preview').innerHTML = `<div class="panel"><h3>Import complete</h3><p>${esc(r.updated)} item(s) updated, ${esc(r.created)} created. Snapshot: <code>${esc(r.snapshot_path)}</code></p></div>`;
    invHistory();
  } catch (e) { invShowErr(e.message); btn.disabled = false; btn.textContent = label; }
  finally { INV_BUSY = false; }
};
async function invHistory() {
  const box = document.getElementById('inv-history');
  if (!box) return;
  const rows = await api('/inventory-upload/batches');
  box.innerHTML = rows.length ? tableHTML(['Batch', 'File', 'Uploaded', 'By', 'Status', 'Updated', 'Created', ''], rows, b => `
    <tr><td>#${b.id}</td><td>${esc(b.filename || '-')}</td><td>${fmtDMY(b.applied_at || b.created_at, true)}</td><td>${esc(b.created_by_name || '-')}</td>
    <td>${badge(b.status)}${b.status === 'Applied' && b.is_last_applied ? ' <span class="muted">(latest)</span>' : ''}</td><td>${b.updated_count}</td><td>${b.created_count}</td>
    <td>${b.status === 'Applied' ? actionButtonsCell(`<button class="btn small red" type="button" ${b.rollback_blocker ? 'disabled' : ''} title="${esc(b.rollback_blocker || 'Restore the items in this batch to their pre-import state')}" onclick="invRollback(${b.id}, this)">Rollback</button>`)
      + (b.rollback_blocker ? `<div class="muted" style="font-size:11px;max-width:260px;">${esc(b.rollback_blocker)}</div>` : '') : ''}</td></tr>`)
    : '<p class="muted">No imports yet.</p>';
}
window.invRollback = async (id, btn) => {
  if (INV_BUSY) return;
  if (!confirm(`Roll back batch #${id}? Every item in it goes back to its stock and details from before the import, and items it created are removed.`)) return;
  INV_BUSY = true; btn.disabled = true;
  try { const r = await api('/inventory-upload/rollback', { method: 'POST', body: JSON.stringify({ batch_id: id }) }); alert(`Rolled back: ${r.restored} item(s) restored.`); }
  catch (e) { alert(e.message); }
  finally { INV_BUSY = false; invHistory(); }
};

// Every Settings page is rendered into <div class="settings-page stg-<page-id>"> by the wrapper below, and every
// rule in STG_CSS is prefixed .settings-page / .stg-*, so no other screen is touched. The two Settings popups
// (Edit User, Add Email Template) wrap their body in .stg-modal and share the control rules via @S.
// Sizing follows the HIG ask (12px cards, 8px controls, 40px / 44px-on-mobile hit areas); colours stay on the
// DESIGN.md tokens. Small row buttons stay 32px on desktop (dense Users/Backups rows), 44px on mobile.
const SETTINGS_PAGE_IDS = ['users', 'access', 'approval-matrix', 'company-settings', 'data-import', 'full-data-export', 'org-hierarchy', 'backups', 'inventory-upload', 'offer-options', 'offer-pdf-designer'];
const STG_CSS = `
.settings-page{font-variant-numeric:tabular-nums;}
/* ---- grouped inset cards ---- */
.settings-page .panel{border-radius:12px;padding:20px;margin-bottom:16px;}
.settings-page .panel > h3,.settings-page .panel > .panel-head{font-size:18px;font-weight:600;letter-spacing:-.012em;line-height:1.3;margin:0 0 16px;padding-bottom:12px;}
.settings-page .panel.collapsible > .panel-head{min-height:28px;}
.settings-page .panel.collapsible > .panel-head .chev{font-size:12px;}
.settings-page .panel.collapsible.collapsed > .panel-head{padding-bottom:0;border-bottom-color:transparent;}
.settings-page .panel .panel{padding:16px;}
.settings-page .panel:has(> .panel.collapsible:only-child){padding:0;border:0;background:transparent;}
.settings-page .panel-sub{background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:16px;margin-top:12px;}
.settings-page .panel-sub:first-child{border-top:1px solid var(--border);padding-top:16px;margin-top:0;}
.settings-page .panel-sub > .panel-head{min-height:28px;margin-bottom:12px;}
.settings-page .panel-sub.collapsed > .panel-head{margin-bottom:0;}
.settings-page .panel-sub > .panel-head h4{font-size:15px;font-weight:600;letter-spacing:-.006em;margin:0;}
.settings-page .panel-sub > .panel-head .chev{font-size:11px;}
.settings-page .panel-sub .panel{border-radius:10px;}
.settings-page .panel h4{font-size:15px;font-weight:600;letter-spacing:-.006em;margin:20px 0 8px;}
.settings-page .panel h4:first-child{margin-top:0;}
.settings-page .panel-sub > .panel-head h4{margin:0;}
.settings-page .panel h5{font-size:13px;font-weight:600;color:var(--primary);margin:14px 0 6px;}
.settings-page .muted{font-size:12px;line-height:1.5;}
.settings-page p.muted{font-size:13px;line-height:1.55;margin:0 0 12px;}
.settings-page .msg{border-radius:8px;padding:10px 12px;font-size:13px;}
.settings-page code{overflow-wrap:anywhere;}
/* ---- form controls (page + popups) ---- */
@S label{font-size:12px;line-height:1.35;font-weight:500;color:var(--muted);}
@S .form-grid label{margin-bottom:4px;}
@S @I,@S select:not([multiple]):not([size]){box-sizing:border-box;min-height:40px;padding:9px 12px;border:1px solid var(--border);border-radius:8px;background-color:#fff;color:var(--text);font:inherit;font-size:13px;line-height:1.4;max-width:100%;transition:border-color .15s ease,box-shadow .15s ease,background-color .15s ease;}
@S textarea{box-sizing:border-box;padding:10px 12px;border:1px solid var(--border);border-radius:8px;color:var(--text);font:inherit;font-size:13px;line-height:1.5;max-width:100%;resize:vertical;transition:border-color .15s ease,box-shadow .15s ease;}
@S select[multiple],@S select[size]{border:1px solid var(--border);border-radius:8px;padding:6px;font:inherit;font-size:13px;max-width:100%;}
@S input[type=file]{max-width:100%;font-size:13px;}
@S @I:disabled,@S select:disabled,@S textarea:disabled{background-color:var(--bg);color:var(--muted);cursor:not-allowed;}
@S @I:focus-visible,@S select:focus-visible,@S textarea:focus-visible{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px rgba(30,58,95,.16);}
.settings-page td @I,.settings-page td select:not([multiple]):not([size]){min-height:36px;padding:6px 10px;}
@S .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:9px 18px;border-radius:8px;font-size:13px;line-height:1.3;transition:background-color .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease;}
@S .btn.small{min-height:32px;padding:5px 12px;font-size:12px;}
@S .btn:focus-visible,@S .tab:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(30,58,95,.28);}
/* ---- checkboxes / radios: always inline with their label ---- */
@S input[type=checkbox],@S input[type=radio]{box-sizing:border-box;width:18px;height:18px;min-height:0;margin:0 8px 0 0;padding:0;flex:none;accent-color:var(--primary);cursor:pointer;vertical-align:-3px;}
@S label:has(> input[type=checkbox]),@S label:has(> input[type=radio]){display:inline-flex;align-items:center;gap:8px;max-width:100%;margin:0;font-size:13px;line-height:1.45;font-weight:400;color:var(--text);cursor:pointer;}
@S label:has(> input[type=checkbox]) > input,@S label:has(> input[type=radio]) > input,@S label.access-item > input{margin:0;}
@S .form-grid > div{display:flex;flex-direction:column;justify-content:flex-end;min-width:0;}
@S .form-grid > div:has(> label > input[type=checkbox]){align-self:end;}
@S .form-grid > div > label:has(> input[type=checkbox]){min-height:40px;}
@S .access-item{display:flex;align-items:center;gap:8px;padding:5px 0;font-size:13px;line-height:1.45;color:var(--text);cursor:pointer;}
@S .access-group-title label{color:var(--primary);font-weight:600;}
/* ---- recipient chips ---- */
.settings-page .stg-chip-x{border-radius:50%;transition:background-color .15s ease,color .15s ease;}
.settings-page .stg-chip-x:hover{background:#dde5ee;color:var(--text);}
/* ---- tabs: one scrolling row of pills, never wider than the page ---- */
.settings-page .tabs{display:flex;gap:6px;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding-bottom:8px;}
.settings-page .tabs::-webkit-scrollbar{display:none;}
.settings-page .tab{flex:none;display:inline-flex;align-items:center;min-height:38px;padding:8px 14px;white-space:nowrap;border:1px solid transparent;border-radius:8px;font-size:13px;transition:background-color .15s ease,color .15s ease,border-color .15s ease;}
.settings-page .tab:hover{background:var(--bg);color:var(--text);}
.settings-page .tab.active{background:color-mix(in srgb,var(--primary) 9%,#fff);border-color:color-mix(in srgb,var(--primary) 22%,#fff);}
/* ---- save bars / action rows ---- */
.settings-page .stg-actions,.settings-page .stg-savebar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}
.settings-page .stg-savebar{margin-top:12px;}
/* ---- workflow assignments ---- */
.settings-page .stg-wf-tpl{margin-bottom:8px;min-width:210px;}
.settings-page .stg-wf-tpl .muted{margin-bottom:3px;}
.settings-page .stg-wf-tpl select{max-width:260px;}
.settings-page .stg-wf-table select[id^="ew-"]{width:100%;max-width:380px;}
.settings-page .stg-link{display:inline-flex;align-items:center;min-height:32px;margin-left:6px;white-space:nowrap;font-weight:600;color:var(--primary);text-decoration:none;}
.settings-page .stg-link:hover{text-decoration:underline;}
/* ---- PDF designer merge-field chips ---- */
.settings-page .pdfd-token-btn{min-height:32px;padding:4px 10px;border-radius:8px;transition:background-color .15s ease;}
/* ---- popups opened from Settings ---- */
.app-modal-box:has(.stg-modal){border-radius:12px;padding:20px;}
.app-modal-box:has(.stg-modal) h3{font-size:18px;font-weight:600;letter-spacing:-.012em;margin:0 0 14px;}
.stg-modal pre{max-width:100%;overflow-x:auto;}
.stg-modal code{overflow-wrap:anywhere;}
@media (max-width:768px){
  .settings-page .panel{padding:14px;margin-bottom:14px;}
  .settings-page .panel .panel{padding:12px;}
  .settings-page .panel:has(> .panel.collapsible:only-child){padding:0;}
  .settings-page .panel.collapsible > .panel-head,.settings-page .panel-sub > .panel-head{min-height:44px;align-items:center;}
  .settings-page .panel-sub{padding:14px;}
  @S @I,@S select:not([multiple]):not([size]){min-height:44px;font-size:16px;}
  .settings-page td @I,.settings-page td select:not([multiple]):not([size]){min-height:44px;padding:8px 10px;}
  @S textarea{font-size:16px;}
  @S .btn,@S .btn.small{min-height:44px;}
  @S label:has(> input[type=checkbox]),@S label:has(> input[type=radio]),@S label.access-item,@S .form-grid > div > label:has(> input[type=checkbox]){min-height:44px;}
  .settings-page .stg-chip-x{min-width:32px;min-height:32px;}
  .settings-page .tab{min-height:44px;}
  .settings-page .stg-link{min-height:44px;margin-left:0;}
  .settings-page .pdfd-token-btn{min-height:44px;padding:8px 12px;}
  .settings-page .pdfd-side{flex:1 1 100%;}
  /* bottom:-14px = the mobile .content padding; Chrome pins a sticky bar to that padding's inner edge, so this puts it flush with the screen bottom */
  .settings-page .stg-savebar{position:sticky;bottom:-14px;z-index:5;background:rgba(255,255,255,.94);-webkit-backdrop-filter:saturate(1.2) blur(8px);backdrop-filter:saturate(1.2) blur(8px);border-top:1px solid var(--border);margin-top:14px;padding:10px 0 calc(10px + env(safe-area-inset-bottom));}
  .settings-page .panel-sub .stg-savebar{background:rgba(244,246,248,.94);}
  /* Workflow table -> one card per workflow, no sideways scroll */
  .settings-page .stg-wf{overflow:visible !important;}
  .settings-page .stg-wf-table,.settings-page .stg-wf-table tbody,.settings-page .stg-wf-table tr,.settings-page .stg-wf-table td{display:block;white-space:normal;overflow:visible;}
  .settings-page .stg-wf-table thead{display:none;}
  .settings-page .stg-wf-table tr{background:#fff;border:1px solid var(--border);border-radius:12px;padding:12px 14px;margin-bottom:10px;}
  .settings-page .stg-wf-table tr:hover td{background:transparent;}
  .settings-page .stg-wf-table td{border:0;padding:6px 0;}
  .settings-page .stg-wf-table td::before{content:attr(data-label);display:block;margin-bottom:4px;font-size:12px;font-weight:600;color:var(--muted);}
  .settings-page .stg-wf-table td:first-child{padding-top:0;font-size:14px;font-weight:600;color:var(--primary);}
  .settings-page .stg-wf-table td:first-child::before{display:none;}
  .settings-page .stg-wf-table select{width:100%;max-width:none;}
  .settings-page .stg-wf-tpl{min-width:0;}
  .settings-page .stg-wf-tpl select{max-width:none;}
  .app-modal-box:has(.stg-modal){padding:16px;}
}
`.replace(/@S/g, ':is(.settings-page,.stg-modal)').replace(/@I/g, 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]):not([type=hidden]):not([type=color])');
function stgInstallCss() {
  if (document.getElementById('stg-css')) return;
  const st = document.createElement('style'); st.id = 'stg-css'; st.textContent = STG_CSS;
  document.head.appendChild(st);
}
// Centre the active tab inside its scrolling row without scrolling the page itself.
function stgRevealTab(t) { const bar = t.parentElement; if (bar) bar.scrollLeft = t.offsetLeft - (bar.clientWidth - t.offsetWidth) / 2; }
SETTINGS_PAGE_IDS.forEach(id => {
  const render = PAGES[id];
  if (!render) return;
  PAGES[id] = async (el) => {
    stgInstallCss();
    const wrap = document.createElement('div');
    wrap.className = 'settings-page stg-' + id;
    el.innerHTML = '';
    el.appendChild(wrap);
    wrap.addEventListener('click', (e) => { const t = e.target.closest('.tab'); if (t) setTimeout(() => stgRevealTab(t), 0); });
    await render(wrap);
    wrap.querySelectorAll('.tabs .tab.active').forEach(stgRevealTab);
  };
});
