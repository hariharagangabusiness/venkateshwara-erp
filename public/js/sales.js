// sales.js - Clients, Leads, Orders, FG Dispatch, MRN, Sales Returns/Credit Notes, Offers, Spares comparison,
// Sales Analytics/Targets.

// fmtDMY() (DD/MM/YYYY for every date / timestamp this file prints) lives in ui.js, shared with the Dashboard.
// deliveryBadge() (ui.js, shared with Purchase) decides the colour and the "(overdue Nd)" text; only the date inside its label is reformatted.
function soDeliveryBadge(d) { return d ? deliveryBadge(d).replace(esc(d), esc(fmtDMY(d))) : deliveryBadge(d); }

// ---- Clients ----
function renderClientRows(rows) {
  return tableHTML(['Client ID', 'Name', 'Group', 'Contact', 'Phone', 'Email', 'Address', 'Source', ''], rows, c => `
    <tr><td>${esc(c.client_code)||'-'}</td><td>${esc(c.name)}</td><td>${esc(c.group_name)||'-'}</td><td>${esc(c.contact_person)}</td><td>${esc(c.phone)}</td><td>${esc(c.email)}</td><td>${esc(c.address)}</td><td>${esc(c.source)}</td>
    <td>${actionButtonsCell(`<button type="button" class="btn small outline" onclick='editClient(${JSON.stringify(c)})'>Edit</button>
    <button type="button" class="btn small outline" onclick="openClient360(${c.id})">View 360</button>
    ${driveLinkHTML(c.workdrive_folder_url)}`)}</td></tr>`);
}
function clientGroupOptionsHTML(selectedId) {
  return `<option value="">- None -</option>${(window.__CLIENT_GROUPS||[]).map(g => `<option value="${g.id}" ${Number(selectedId)===g.id?'selected':''}>${esc(g.name)}</option>`).join('')}`;
}
PAGES.clients = async (el) => {
  const [clients, groups] = await Promise.all([api('/masters/clients'), api('/masters/client-groups')]);
  window.__CLIENT_GROUPS = groups;
  el.innerHTML = `
    <div class="panel">
      <h3 id="cl-form-title">Add Client</h3>
      <div class="form-grid">
        <div><label>Name</label><input id="cl-name"></div>
        <div><label>Contact Person</label><input id="cl-contact"></div>
        <div><label>Phone</label><input id="cl-phone"></div>
        <div><label>Email</label><input id="cl-email"></div>
        <div><label>GSTIN</label><input id="cl-gstin"></div>
        <div><label>Source</label><input id="cl-source" placeholder="Referral / Website / Exhibition"></div>
        <div><label>Customer Group <span class="muted">(optional)</span></label><select id="cl-group">${clientGroupOptionsHTML('')}</select></div>
      </div>
      <label>Address</label>
      <textarea id="cl-address" rows="2"></textarea>
      <div class="hig-savebar"><button type="button" class="btn" id="cl-save-btn" onclick="saveClient()">Add Client</button></div>
    </div>
    ${ME.role === 'Admin' ? collapsiblePanel('client-groups', 'Customer Groups', `
      <p class="muted">A Customer Group is a pure folder - a shared name tying several companies (each its own Client row, GSTIN, address) together, same as how a conglomerate's own filing already works. Nothing about an individual client's own details is shared or duplicated - assigning one to a group only changes how Offers/Sales Orders roll up in their lists and what shows as "sibling companies" on Customer 360.</p>
      <div id="client-groups-list">${clientGroupsListHTML(groups)}</div>
      <div class="form-grid">
        <div><label>New Group Name</label><input id="cg-new-name" placeholder="e.g. Adani Group"></div>
      </div>
      <button class="btn small" type="button" onclick="addClientGroup()">Add Group</button>
      <div id="cg-err" class="msg err" style="display:none;"></div>
    `) : ''}
    <button type="button" class="btn small outline" onclick="reportClients()">Generate Report (CSV)</button>
    ${collapsiblePanel('clients-list', `<span id="cl-count">All Clients (${clients.length})</span>`, `
      ${renderListSearch('clients', clients, ['client_code', 'name', 'group_name', 'contact_person', 'phone', 'email', 'address', 'source', 'gstin'], (rows) => {
        document.getElementById('cl-table-wrap').innerHTML = renderClientRows(rows);
        document.getElementById('cl-count').textContent = 'All Clients (' + rows.length + ')';
      }, 'Search by name, contact, phone, email, GSTIN, address...')}
      <div id="cl-table-wrap">${renderClientRows(clients)}</div>
    `)}`;
};
function clientGroupsListHTML(groups) {
  if (!groups.length) return '<p class="muted">No customer groups yet.</p>';
  return tableHTML(['Name', ''], groups, g => `
    <tr><td><input id="cg-name-${g.id}" value="${esc(g.name)}"></td>
    <td>${actionButtonsCell(`<button class="btn small outline" type="button" onclick="renameClientGroup(${g.id})">Save</button>
    <button class="btn small red" type="button" onclick="deleteClientGroup(${g.id})">Delete</button>`)}</td></tr>`);
}
window.addClientGroup = async () => {
  const errEl = document.getElementById('cg-err');
  errEl.style.display = 'none';
  try {
    await api('/masters/client-groups', { method: 'POST', body: JSON.stringify({ name: val('cg-new-name') }) });
    navigate('clients');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.renameClientGroup = async (id) => {
  const errEl = document.getElementById('cg-err');
  errEl.style.display = 'none';
  try {
    await api('/masters/client-groups/' + id, { method: 'PUT', body: JSON.stringify({ name: val('cg-name-' + id) }) });
    navigate('clients');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteClientGroup = async (id) => {
  if (!confirm('Delete this customer group? Any client still assigned to it must be moved first.')) return;
  const errEl = document.getElementById('cg-err');
  errEl.style.display = 'none';
  try {
    await api('/masters/client-groups/' + id, { method: 'DELETE' });
    navigate('clients');
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// Edit Client (2026-10-13: converted from repurposing the "Add Client" form
// at the top of the page - scroll-to-it, swap its title/button text - into
// the generic popup, see openEditVendor's own comment for why). A separate
// form from Add Client's own (cle- prefixed ids, not cl-) so Add stays
// completely untouched rather than needing an edit-mode branch inside it.
// Shared with openMissingBillingModal() below (the Confirm-Order recovery
// popup, 2026-10-15) so both use the identical fields/ids - only the
// wrapping title and what's appended after it differ. keepOpenOnSave=true
// (the recovery-modal caller) saves without closing the modal/navigating
// away - closing would destroy the "Retry Confirm Order" button and the
// Add Address panel still open underneath it, exactly the context the
// recovery popup exists to keep the user inside.
function clientEditFormHTML(c, keepOpenOnSave) {
  return `
    <div class="form-grid">
      <div><label>Name</label><input id="cle-name" value="${esc(c.name)}"></div>
      <div><label>Contact Person</label><input id="cle-contact" value="${esc(c.contact_person)}"></div>
      <div><label>Phone</label><input id="cle-phone" value="${esc(c.phone)}"></div>
      <div><label>Email</label><input id="cle-email" value="${esc(c.email)}"></div>
      <div><label>GSTIN</label><input id="cle-gstin" value="${esc(c.gstin)}"></div>
      <div><label>Source</label><input id="cle-source" value="${esc(c.source)}" placeholder="Referral / Website / Exhibition"></div>
      <div><label>Customer Group <span class="muted">(optional)</span></label><select id="cle-group">${clientGroupOptionsHTML(c.group_id)}</select></div>
    </div>
    <label>Address</label>
    <textarea id="cle-address" rows="2" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(c.address)}</textarea>
    <div class="hig-savebar"><button type="button" class="btn" id="cle-save-btn" onclick="saveClientEdit(${c.id}, ${!!keepOpenOnSave})">Save Changes</button></div>
    <div id="cle-err" class="msg err" style="display:none;margin-top:8px;"></div>
    <div id="cle-addr-panel" style="margin-top:14px;"></div>`;
}
// 2026-10-15 bug fix: this used to render the Bill-to/Ship-to Addresses
// panel into #cl-addresses-panel, a div sitting on the underlying Clients
// page - invisible once openAppModal() stacks its own full-viewport
// backdrop (z-index 200) on top, so the panel existed in the DOM but was
// completely unreachable. Now built directly into the modal body via
// clientEditFormHTML()'s own #cle-addr-panel placeholder.
window.editClient = (c) => {
  openAppModal('Edit Client — ' + esc(c.name) + (c.client_code ? ' (' + esc(c.client_code) + ')' : ''), clientEditFormHTML(c));
  renderClientAddressesPanel(c.id, 'cle-addr-panel');
};
// Confirm-Order recovery popup (2026-10-15) - POST /offers/:id/confirm's
// missing-billing-details 400 now carries the full client row structured
// (routes/offers.js), so instead of a bare alert() telling the user to go
// find Clients -> Edit themselves, the exact same Edit-Client form opens
// right here with a Retry button, so fixing the GSTIN/address and
// re-attempting confirmation never leaves the Offer Builder.
window.openMissingBillingModal = (c) => {
  openAppModal('Missing Billing Details — ' + esc(c.name), `
    <p class="msg err" style="display:block;">This order can't be confirmed yet - add a Billing address (Line 1, State, State Code) and/or GSTIN below, then retry.</p>
    ${clientEditFormHTML(c, true)}
    <div class="hig-savebar"><button class="btn" type="button" onclick="retryConfirmOfferFromModal()">Retry Confirm Order</button></div>
    <div id="cle-retry-err" class="msg err" style="display:none;"></div>`);
  renderClientAddressesPanel(c.id, 'cle-addr-panel');
};
window.retryConfirmOfferFromModal = async () => {
  const errEl = document.getElementById('cle-retry-err');
  errEl.style.display = 'none';
  try {
    const r = await api(`/offers/${CURRENT_OFFER_ID}/confirm`, { method: 'POST' });
    discardOfferBuilder();
    // Previously closed the popup and navigated away immediately on
    // success - the only way to see the result was the alert() box, with
    // no explicit control over when the window actually closed. Now shows
    // the result inside the still-open modal with its own Close/View
    // Project buttons, so the user decides when (and whether) to leave.
    document.getElementById('app-modal-body').innerHTML = `
      <p class="msg ok" style="display:block;">Sales Order ${esc(r.orderNo)} created. Project ${esc(r.projCode)} queued for execution across all departments.</p>
      <button class="btn" type="button" onclick="closeAppModal(); navigate('projects');">View Project</button>
      <button class="btn small outline" type="button" onclick="closeAppModal();">Close</button>`;
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = 'block';
  }
};
window.saveClientEdit = async (id, keepOpen) => {
  const errEl = document.getElementById('cle-err');
  const payload = {
    name: val('cle-name'), contact_person: val('cle-contact'), phone: val('cle-phone'),
    email: val('cle-email'), gstin: val('cle-gstin'), source: val('cle-source'), address: val('cle-address'),
    group_id: val('cle-group') || null,
  };
  try {
    await api('/masters/clients/' + id, { method: 'PUT', body: JSON.stringify(payload) });
    if (keepOpen) {
      // Missing-billing recovery modal (2026-10-15) - closing here would
      // destroy the still-open Add Address form and the Retry Confirm
      // Order button beneath it, so just confirm the save happened and
      // stay put.
      const btn = document.getElementById('cle-save-btn');
      if (btn) {
        const original = btn.textContent;
        btn.textContent = 'Saved ✓';
        setTimeout(() => { if (btn.textContent === 'Saved ✓') btn.textContent = original; }, 1200);
      }
    } else {
      confirmSavedThenClose('cle-save-btn', 'clients');
    }
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.saveClient = async () => {
  const payload = {
    name: val('cl-name'), contact_person: val('cl-contact'), phone: val('cl-phone'),
    email: val('cl-email'), gstin: val('cl-gstin'), source: val('cl-source'), address: val('cl-address'),
    group_id: val('cl-group') || null,
  };
  try {
    await api('/masters/clients', { method: 'POST', body: JSON.stringify(payload) });
    navigate('clients');
  } catch (e) { alert(e.message); }
};
window.reportClients = async () => {
  const clients = await api('/masters/clients');
  downloadCSV('clients_report.csv', clients, ['id', 'client_code', 'name', 'group_name', 'contact_person', 'phone', 'email', 'address', 'gstin', 'source']);
};

// ---- Bill-to / Ship-to addresses (shown once a client exists to edit) ----
// targetId identifies which placeholder div to render into - both current
// callers (editClient, openMissingBillingModal) use the same modal-internal
// #cle-addr-panel id, but it's threaded through explicitly (not hardcoded)
// so this never silently regresses into rendering behind a modal again.
async function renderClientAddressesPanel(clientId, targetId) {
  const panel = document.getElementById(targetId);
  if (!panel) return;
  const addresses = await api(`/masters/clients/${clientId}/addresses`);
  CLIENT_ADDR_CACHE[targetId] = addresses;
  const addrRow = (a) => `<tr>
      <td>${esc(a.address_type)}${a.is_default ? ' <span class="badge active">Default</span>' : ''}</td>
      <td>${esc(a.label)||'-'}</td>
      <td>${[a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).map(esc).join(', ')}</td>
      <td>${esc(a.gstin)||'-'}</td>
      <td>${actionButtonsCell(`
        <button type="button" class="btn small outline" onclick="editClientAddress(${clientId}, ${a.id}, '${targetId}')">Edit</button>
        <button type="button" class="btn small outline" onclick="deleteClientAddress(${clientId}, ${a.id}, '${targetId}')">Delete</button>`)}</td>
    </tr>`;
  const hasBilling = addresses.some(a => a.address_type === 'Billing');
  CLIENT_ADDR_EDITING[targetId] = null;
  panel.innerHTML = `
    <div class="panel"><h3>Bill-to / Ship-to Addresses</h3>
      ${tableHTML(['Type', 'Label', 'Address', 'GSTIN', ''], addresses, addrRow)}
      <h4 id="ca-form-title" style="margin-bottom:6px;">Add Address</h4>
      <div class="form-grid">
        <div><label>Type</label><select id="ca-type"><option value="Billing">Billing</option><option value="Shipping">Shipping</option></select></div>
        <div><label>Label</label><input id="ca-label" placeholder="e.g. Head Office, Plant 2"></div>
        <div><label>GSTIN</label><input id="ca-gstin"></div>
        <div style="grid-column:1/-1;"><label>Address Line 1</label><input id="ca-line1"></div>
        <div style="grid-column:1/-1;"><label>Address Line 2</label><input id="ca-line2"></div>
        <div><label>City</label><input id="ca-city"></div>
        <div><label>State</label>${statePickerHTML('ca-state', '')}</div>
        <div><label>State Code</label><input id="ca-state-code" placeholder="e.g. 06"></div>
        <div><label>Pincode</label><input id="ca-pincode"></div>
        <div><label><input id="ca-default" type="checkbox"> Set as default for this type</label></div>
      </div>
      <div class="hig-savebar">
      <button class="btn small outline" type="button" ${hasBilling ? '' : 'disabled title="Add a Billing address first."'} onclick="copyBillToShipTo('${targetId}')">Same as Bill-to</button>
      <button class="btn" id="ca-save-btn" type="button" onclick="addClientAddress(${clientId}, '${targetId}')">Add Address</button>
      <button class="btn small outline" id="ca-cancel-btn" type="button" style="display:none;" onclick="cancelClientAddressEdit(${clientId}, '${targetId}')">Cancel</button>
      </div>
      <div id="ca-err" class="msg err" style="display:none;"></div>
    </div>`;
}
// Copies the client's own saved Billing address (default one, else the
// first) into the Add-Address form fields and switches Type to Shipping -
// so a Ship-to that's identical to Bill-to doesn't have to be retyped.
// Still just fills the form; nothing saves until "Add Address" is clicked.
const CLIENT_ADDR_CACHE = {};
window.copyBillToShipTo = (targetId) => {
  const addresses = CLIENT_ADDR_CACHE[targetId] || [];
  const billing = addresses.find(a => a.address_type === 'Billing' && a.is_default) || addresses.find(a => a.address_type === 'Billing');
  if (!billing) { alert('No Billing address on file yet - add one first.'); return; }
  document.getElementById('ca-type').value = 'Shipping';
  document.getElementById('ca-label').value = billing.label || '';
  document.getElementById('ca-gstin').value = billing.gstin || '';
  document.getElementById('ca-line1').value = billing.line1 || '';
  document.getElementById('ca-line2').value = billing.line2 || '';
  document.getElementById('ca-city').value = billing.city || '';
  document.getElementById('ca-state').value = billing.state || '';
  document.getElementById('ca-state-code').value = billing.state_code || '';
  document.getElementById('ca-pincode').value = billing.pincode || '';
};
// Edits an existing address in place, directly in the panel's own Add-
// Address form (not a second, nested openAppModal() popup) - this panel
// itself already lives inside another modal (Edit Client, or the
// Confirm-Order missing-billing recovery popup), and openAppModal() is
// re-entrant: a second call would replace that outer modal's whole content
// (title, Retry Confirm Order button, etc.), losing the very context this
// panel exists inside of. Loading the clicked address's values into the
// same form and switching the button to "Save Changes" avoids that.
const CLIENT_ADDR_EDITING = {};
window.editClientAddress = (clientId, addressId, targetId) => {
  const addresses = CLIENT_ADDR_CACHE[targetId] || [];
  const a = addresses.find(x => x.id === addressId);
  if (!a) return;
  CLIENT_ADDR_EDITING[targetId] = addressId;
  document.getElementById('ca-type').value = a.address_type;
  document.getElementById('ca-type').disabled = true;
  document.getElementById('ca-label').value = a.label || '';
  document.getElementById('ca-gstin').value = a.gstin || '';
  document.getElementById('ca-line1').value = a.line1 || '';
  document.getElementById('ca-line2').value = a.line2 || '';
  document.getElementById('ca-city').value = a.city || '';
  document.getElementById('ca-state').value = a.state || '';
  document.getElementById('ca-state-code').value = a.state_code || '';
  document.getElementById('ca-pincode').value = a.pincode || '';
  document.getElementById('ca-default').checked = !!a.is_default;
  const btn = document.getElementById('ca-save-btn');
  btn.textContent = 'Save Changes';
  document.getElementById('ca-cancel-btn').style.display = '';
  document.getElementById('ca-form-title').textContent = 'Edit Address';
  document.getElementById('ca-form-title').scrollIntoView({ behavior: 'smooth', block: 'center' });
};
window.cancelClientAddressEdit = (clientId, targetId) => {
  renderClientAddressesPanel(clientId, targetId);
};
window.addClientAddress = async (clientId, targetId) => {
  const errEl = document.getElementById('ca-err');
  const editingId = CLIENT_ADDR_EDITING[targetId];
  const payload = {
    label: val('ca-label'), line1: val('ca-line1'), line2: val('ca-line2'),
    city: val('ca-city'), state: val('ca-state'), state_code: val('ca-state-code'), pincode: val('ca-pincode'),
    gstin: val('ca-gstin'), is_default: document.getElementById('ca-default').checked,
  };
  try {
    if (editingId) {
      await api(`/masters/client-addresses/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      payload.address_type = val('ca-type');
      await api(`/masters/clients/${clientId}/addresses`, { method: 'POST', body: JSON.stringify(payload) });
    }
    renderClientAddressesPanel(clientId, targetId);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.deleteClientAddress = async (clientId, id, targetId) => {
  if (!confirm('Delete this address?')) return;
  await api(`/masters/client-addresses/${id}`, { method: 'DELETE' });
  renderClientAddressesPanel(clientId, targetId);
};
function val(id) { return document.getElementById(id).value; }

// ---- Customer 360 ----
const SOA_MODES = ['Cash', 'Cheque', 'NEFT', 'RTGS', 'UPI', 'Other'];
function soaSectionHTML(clientId, ledger) {
  if (!ledger) return '';
  const recent = ledger.rows.slice(-5).reverse();
  return `
    <h4>Statement of Account <span class="muted" style="font-weight:normal;">(closing balance: ₹${fmt(Math.abs(ledger.closingBalance))} ${ledger.closingBalance > 0 ? 'receivable' : ledger.closingBalance < 0 ? 'in credit' : ''})</span></h4>
    ${tableHTML(['Date', 'Type', 'Ref', 'Debit', 'Credit', 'Balance'], recent, r => `
      <tr><td>${fmtDMY(r.date)}</td><td>${esc(r.type)}</td><td>${esc(r.ref)}</td>
      <td>${r.debit ? '₹' + fmt(r.debit) : '-'}</td><td>${r.credit ? '₹' + fmt(r.credit) : '-'}</td><td>₹${fmt(r.balance)}</td></tr>`)}
    <div style="margin:8px 0;"><a href="#" onclick="downloadSoaPdf(${clientId});return false;">Download Full Statement (PDF)</a></div>
    <div class="form-grid" style="margin-top:6px;">
      <div><label>Record Payment - Amount (₹)</label><input id="soa-rcpt-amount" type="number"></div>
      <div><label>Date</label><input id="soa-rcpt-date" type="date" value="${today()}"></div>
      <div><label>Mode</label><select id="soa-rcpt-mode">${SOA_MODES.map(m => `<option>${m}</option>`).join('')}</select></div>
      <div><label>Reference No (optional)</label><input id="soa-rcpt-ref"></div>
    </div>
    <button type="button" class="btn small" onclick="recordPaymentReceipt(${clientId})">Record Payment</button>
    <div id="soa-rcpt-err" class="msg err" style="display:none;margin-top:6px;"></div>
  `;
}
window.openClient360 = async (clientId) => {
  const canSeeSoa = has('payment_receipt.manage', 'soa.manage', 'report.view_all');
  const [d, ledger] = await Promise.all([
    api('/masters/clients/' + clientId + '/360'),
    canSeeSoa ? api('/soa/ledger/' + clientId).catch(() => null) : Promise.resolve(null),
  ]);
  const c = d.client;
  const body = `
    <div class="form-grid">
      <div><label>Contact</label><div>${esc(c.contact_person) || '-'}</div></div>
      <div><label>Phone</label><div>${esc(c.phone) || '-'}</div></div>
      <div><label>Email</label><div>${esc(c.email) || '-'}</div></div>
      <div><label>GSTIN</label><div>${esc(c.gstin) || '-'}</div></div>
      <div><label>Source</label><div>${esc(c.source) || '-'}</div></div>
      <div><label>Customer Group</label><div>${esc(d.group && d.group.name) || '-'}</div></div>
      <div><label>Total Business Value</label><div><b>${soAmt(d.totalBusinessValue)}</b></div></div>
    </div>
    ${d.group ? `<h4>Sibling Companies in "${esc(d.group.name)}" (${d.groupSiblings.length})</h4>
    ${d.groupSiblings.length ? tableHTML(['Client ID', 'Name', ''], d.groupSiblings, s => `
      <tr><td>${esc(s.client_code)||'-'}</td><td>${esc(s.name)}</td><td>${actionButtonsCell(`<button class="btn small outline" type="button" onclick="openClient360(${s.id})">View 360</button>`)}</td></tr>`)
      : '<p class="muted">No other companies in this group yet.</p>'}` : ''}
    <h4>Leads (${d.leads.length})</h4>
    ${tableHTML(['Product', 'Value', 'Stage', 'Owner'], d.leads, l => `
      <tr><td>${esc(l.product_interest)}</td><td>₹${fmt(l.expected_value)}</td><td>${badge(l.stage)}</td><td>${esc(l.owner_name) || '-'}</td></tr>`)}
    <h4>Offers / Quotations (${d.offers.length})</h4>
    ${tableHTML(['Offer No', 'Subject', 'Status', 'Version'], d.offers, o => `
      <tr><td>${esc(o.offer_no)}</td><td>${esc(o.subject)}</td><td>${badge(o.status)}</td><td>v${o.version}</td></tr>`)}
    <h4>Sales Orders (${d.orders.length})</h4>
    ${tableHTML(['Order No', 'Value', 'Status', 'Date'], d.orders, o => `
      <tr><td>${esc(o.order_no)}</td><td>${soAmt(o.order_value)}</td><td>${badge(o.status)}</td><td>${fmtDMY(o.order_date)}</td></tr>`)}
    ${soaSectionHTML(clientId, ledger)}
  `;
  openMiniModal('Customer 360 — ' + c.name, body, true);
};
window.downloadSoaPdf = (clientId) => downloadTemplateFile(`/soa/ledger/${clientId}/pdf`, `SOA-${clientId}.pdf`);
window.recordPaymentReceipt = async (clientId) => {
  const errEl = document.getElementById('soa-rcpt-err');
  errEl.style.display = 'none';
  try {
    await api('/soa/receipts', { method: 'POST', body: JSON.stringify({
      client_id: clientId, amount: val('soa-rcpt-amount'), receipt_date: val('soa-rcpt-date'),
      mode: val('soa-rcpt-mode'), reference_no: val('soa-rcpt-ref'),
    })});
    await openClient360(clientId);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};

// ---- CSV report helper (used by Leads / Offers / Orders / Clients "Generate Report") ----
function downloadCSV(filename, rows, columns, bom) {
  if (!rows.length) { alert('No records to export yet.'); return; }
  const cols = columns || Object.keys(rows[0]);
  const escCsv = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v).replace(/"/g, '""');
    return /[",\n]/.test(s) ? `"${s}"` : s;
  };
  const lines = [cols.join(',')].concat(rows.map(r => cols.map(c => escCsv(r[c])).join(',')));
  const blob = new Blob([(bom ? '\uFEFF' : '') + lines.join('\n')], { type: 'text/csv;charset=utf-8;' }); // bom: Excel reads UTF-8 (₹, accents) correctly
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// ---- Generic small modal (lost-reason capture, lead detail / activities, customer 360) ----
// `wide` is normally a boolean (760px vs 440px), but a number can be passed
// instead for a one-off wider case (e.g. an A4-proportioned preview).
function openMiniModal(title, bodyHTML, wide) {
  closeMiniModal();
  const overlay = document.createElement('div');
  overlay.id = 'mini-modal-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:40px 16px;';
  const maxWidth = typeof wide === 'number' ? wide : (wide ? 760 : 440);
  overlay.innerHTML = `<div class="panel" style="max-width:${maxWidth}px;width:100%;margin:0;">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <h3 style="margin:0;">${esc(title)}</h3>
      <button class="btn small outline" type="button" onclick="closeMiniModal()">Close</button>
    </div>
    <div style="margin-top:10px;">${bodyHTML}</div>
  </div>`;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeMiniModal(); });
  document.body.appendChild(overlay);
  return overlay;
}
window.closeMiniModal = () => { const o = document.getElementById('mini-modal-overlay'); if (o) o.remove(); };

const LEAD_SOURCES = ['Website', 'Referral', 'Cold Call', 'Exhibition', 'Existing Client', 'Advertisement', 'Other'];
const LEAD_STAGES = ['New', 'Quoted', 'Negotiation', 'Won', 'Lost'];
const LOST_REASONS = ['Price', 'Timeline', 'Competitor', 'No Budget', 'No Response', 'Requirement Changed', 'Other'];
let LEADS_VIEW = 'list';

// ---- Leads ----
PAGES.leads = async (el) => { await renderLeadsPage(el); };
PAGES.pipeline = async (el) => { LEADS_VIEW = 'kanban'; await renderLeadsPage(el); };

async function renderLeadsPage(el) {
  const leads = await api('/sales/leads');
  el.innerHTML = `
    <div class="panel">
      <h3>New Lead / Enquiry</h3>
      <div class="form-grid">
        <div><label>Client</label><select id="ld-client"></select></div>
        <div><label>Product Interest</label>
          <select id="ld-product"><option>Weighing Systems</option><option>Bagging Systems</option><option>Material Handling</option><option>Fertilizer Plant Equipment</option></select>
        </div>
        <div><label>Lead Source</label><select id="ld-source"><option value="">-</option>${LEAD_SOURCES.map(s => `<option>${s}</option>`).join('')}</select></div>
        <div><label>Expected Value (₹)</label><input id="ld-value" type="number"></div>
        <div><label>Enquiry Details</label><textarea id="ld-details" rows="1"></textarea></div>
      </div>
      <div class="hig-savebar"><button type="button" class="btn" onclick="addLead()">Add Lead</button></div>
    </div>
    <div class="toolbar">
      <div class="tabs" style="margin:0;">
        <div class="tab ${LEADS_VIEW === 'list' ? 'active' : ''}" onclick="switchLeadsView('list')">List</div>
        <div class="tab ${LEADS_VIEW === 'kanban' ? 'active' : ''}" onclick="switchLeadsView('kanban')">Kanban</div>
      </div>
      <button type="button" class="btn small outline" onclick="reportLeads()">Generate Report (CSV)</button>
    </div>
    ${collapsiblePanel('leads-list', `<span id="ld-count">All Leads (${leads.length})</span>`, `
      ${renderListSearch('leads', leads, ['client_name', 'product_interest', 'lead_source', 'stage', 'owner_name'], (rows) => {
        document.getElementById('ld-count').textContent = 'All Leads (' + rows.length + ')';
        renderLeadsView(rows);
      }, 'Search by client, product, source, stage, owner...')}
      <div id="leads-view"></div>
    `)}`;
  await loadSelectOptions(document.getElementById('ld-client'), '/masters/clients', 'id', 'name', 'Select client');
  renderLeadsView(leads);
}
window.switchLeadsView = (v) => { LEADS_VIEW = v; navigate(CURRENT_PAGE === 'pipeline' ? 'pipeline' : 'leads'); };

function renderLeadsView(leads) {
  const container = document.getElementById('leads-view');
  if (!container) return;
  if (LEADS_VIEW === 'kanban') return renderLeadsKanban(container, leads);
  container.innerHTML = tableHTML(['Client', 'Product', 'Source', 'Value', 'Stage', 'Owner', 'Days in Stage', ''], leads, l => `
    <tr><td><a href="#" onclick="openLeadDetail(${l.id});return false;">${esc(l.client_name)}</a></td>
    <td>${esc(l.product_interest)}</td><td>${esc(l.lead_source) || '-'}</td><td>₹${fmt(l.expected_value)}</td>
    <td>${badge(l.stage)}${l.stage === 'Lost' && l.lost_reason ? ` <span class="muted" style="font-size:11px;">(${esc(l.lost_reason)})</span>` : ''}</td>
    <td>${esc(l.owner_name)}</td><td>${l.days_in_stage ?? '-'}</td>
    <td>${actionButtonsCell(`${leadStageActions(l)} <button type="button" class="btn small outline" onclick="openLeadDetail(${l.id})">Activities</button>`)}</td></tr>`);
}

function renderLeadsKanban(container, leads) {
  const cols = LEAD_STAGES;
  container.innerHTML = `<div class="kanban-board">
    ${cols.map(stage => {
      const items = leads.filter(l => l.stage === stage);
      const value = items.reduce((a, b) => a + Number(b.expected_value || 0), 0);
      return `<div class="kanban-col" data-stage="${esc(stage)}">
        <div class="kanban-col-header">
          <span>${esc(stage)} (${items.length})</span><span class="muted">₹${fmt(value)}</span>
        </div>
        <div class="kanban-dropzone" data-stage="${esc(stage)}">
          ${items.map(l => `
            <div class="kanban-card" draggable="true" data-lead-id="${l.id}" onclick="openLeadDetail(${l.id})">
              <div class="kanban-card-title">${esc(l.client_name)}</div>
              <div class="muted">₹${fmt(l.expected_value)}</div>
              <div class="muted">${esc(l.owner_name || '-')} &middot; ${l.days_in_stage ?? 0}d in stage</div>
            </div>`).join('') || '<div class="muted">Empty</div>'}
        </div>
      </div>`;
    }).join('')}
  </div>`;
  wireKanbanDragDrop(container);
}
function wireKanbanDragDrop(container) {
  let draggedId = null;
  container.querySelectorAll('.kanban-card').forEach(card => {
    card.addEventListener('dragstart', (e) => {
      draggedId = card.getAttribute('data-lead-id');
      e.dataTransfer.effectAllowed = 'move';
      e.stopPropagation();
    });
  });
  container.querySelectorAll('.kanban-dropzone').forEach(zone => {
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.style.outline = '2px dashed var(--primary)'; });
    zone.addEventListener('dragleave', () => { zone.style.outline = ''; });
    zone.addEventListener('drop', async (e) => {
      e.preventDefault();
      zone.style.outline = '';
      const newStage = zone.getAttribute('data-stage');
      if (!draggedId || !newStage) return;
      await changeLeadStage(Number(draggedId), newStage);
    });
  });
}

async function changeLeadStage(id, stage) {
  const body = { stage };
  if (stage === 'Lost') {
    const captured = await promptLostReason();
    if (!captured) return; // cancelled
    Object.assign(body, captured);
  }
  try {
    await api(`/sales/leads/${id}/stage`, { method: 'PATCH', body: JSON.stringify(body) });
    navigate(CURRENT_PAGE);
  } catch (e) { alert(e.message); }
}
function promptLostReason() {
  return new Promise((resolve) => {
    const body = `
      <div><label>Reason</label>
        <select id="lr-reason">${LOST_REASONS.map(r => `<option>${r}</option>`).join('')}</select>
      </div>
      <div style="margin-top:8px;"><label>Detail (required for "Other", optional otherwise)</label>
        <textarea id="lr-detail" rows="2" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea>
      </div>
      <div class="hig-savebar">
        <button class="btn red" id="lr-confirm" type="button">Mark as Lost</button>
        <button class="btn outline" type="button" onclick="closeMiniModal()">Cancel</button>
      </div>`;
    const overlay = openMiniModal('Lost Reason Required', body);
    let resolved = false;
    overlay.addEventListener('click', (e) => { if (e.target === overlay && !resolved) { resolved = true; resolve(null); } });
    document.getElementById('lr-confirm').onclick = () => {
      const reason = document.getElementById('lr-reason').value;
      const detail = document.getElementById('lr-detail').value.trim();
      if (reason === 'Other' && !detail) { alert('Please provide a detail for "Other".'); return; }
      resolved = true;
      closeMiniModal();
      resolve({ lost_reason: reason, lost_reason_detail: detail || null });
    };
  });
}

window.reportLeads = async () => {
  const leads = await api('/sales/leads');
  downloadCSV('leads_report.csv', leads, ['id', 'client_name', 'product_interest', 'lead_source', 'expected_value', 'stage', 'owner_name', 'lost_reason', 'created_at']);
};
function leadStageActions(l) {
  if (l.stage === 'Won' || l.stage === 'Lost') return '';
  return `<select onchange="changeLeadStage(${l.id}, this.value); this.value='';">
    <option value="">Move to...</option>
    ${LEAD_STAGES.filter(s => s !== l.stage).map(s => `<option value="${s}">${s}</option>`).join('')}
  </select>`;
}
window.addLead = async () => {
  try {
    await api('/sales/leads', { method: 'POST', body: JSON.stringify({
      client_id: val('ld-client'), product_interest: val('ld-product'), expected_value: val('ld-value'),
      enquiry_details: val('ld-details'), lead_source: val('ld-source') || null
    })});
    navigate(CURRENT_PAGE);
  } catch (e) { alert(e.message); }
};

// ---- Lead detail: activity timeline + follow-up scheduling ----
const ACTIVITY_TYPES = ['Call', 'Email', 'Meeting', 'Site Visit', 'Demo', 'Note'];
window.openLeadDetail = async (leadId) => {
  const data = await api('/sales/leads/' + leadId);
  const l = data.lead;
  const body = `
    <div class="muted" style="margin-bottom:8px;">
      ${esc(l.product_interest)} &middot; ₹${fmt(l.expected_value)} &middot; ${badge(l.stage)} &middot; Source: ${esc(l.lead_source) || '-'} &middot; Owner: ${esc(l.owner_name) || '-'}
      ${l.stage === 'Lost' ? `<br>Lost reason: <b>${esc(l.lost_reason)}</b>${l.lost_reason_detail ? ' — ' + esc(l.lost_reason_detail) : ''}` : ''}
    </div>
    <h4 style="margin-bottom:4px;">Log Activity / Schedule Follow-up</h4>
    <div class="form-grid">
      <div><label>Type</label><select id="la-type">${ACTIVITY_TYPES.map(t => `<option>${t}</option>`).join('')}</select></div>
      <div><label>Due Date (optional)</label><input id="la-due" type="date"></div>
      <div style="grid-column:1/-1;"><label>Notes</label><textarea id="la-notes" rows="2"></textarea></div>
    </div>
    <button class="btn small" type="button" onclick="addLeadActivity(${leadId})">Log Activity</button>
    <h4>Activity Timeline</h4>
    <div id="lead-activity-list">${renderActivityList(data.activities)}</div>`;
  openMiniModal('Lead #' + leadId + ' — ' + (l.client_name || ''), body, true);
};
function renderActivityList(activities) {
  if (!activities.length) return '<div class="empty">No activity logged yet.</div>';
  return activities.map(a => `
    <div class="activity-item">
      <div><b>${esc(a.activity_type)}</b> ${a.due_date ? `— due ${esc(fmtDMY(a.due_date))}` : ''}
        ${a.completed_at ? '<span class="badge Completed">Done</span>' : (a.due_date && a.due_date <= today() ? '<span class="badge red">Due</span>' : '')}
      </div>
      ${a.notes ? `<div class="muted">${esc(a.notes)}</div>` : ''}
      <div class="muted">by ${esc(a.created_by_name) || '-'} on ${fmtDMY(a.created_at, true)}</div>
      ${!a.completed_at ? `<button class="btn small outline" type="button" onclick="completeLeadActivity(${a.lead_id || 0}, ${a.id})">Mark Done</button>` : ''}
    </div>`).join('');
}
window.addLeadActivity = async (leadId) => {
  try {
    await api(`/sales/leads/${leadId}/activities`, { method: 'POST', body: JSON.stringify({
      activity_type: val('la-type'), notes: val('la-notes'), due_date: val('la-due') || null
    })});
    openLeadDetail(leadId);
  } catch (e) { alert(e.message); }
};
window.completeLeadActivity = async (leadId, activityId) => {
  await api(`/sales/leads/activities/${activityId}/complete`, { method: 'PATCH' });
  if (leadId) openLeadDetail(leadId); else closeMiniModal();
};

// ---- Today's Follow-ups (own page + dashboard widget) ----
PAGES.followups = async (el) => {
  const items = await api('/sales/leads/followups');
  el.innerHTML = `<div class="panel">
    <h3>Today's Follow-ups (${items.length})</h3>
    <p class="muted">Activities due today or overdue, across your leads (all leads if you're Admin / have report access).</p>
    ${followupsTableHTML(items)}
  </div>`;
};
function followupsTableHTML(items) {
  if (!items.length) return '<div class="empty">Nothing due. Nice work.</div>';
  return tableHTML(['Due Date', 'Client', 'Type', 'Notes', 'Owner', ''], items, a => `
    <tr class="${a.due_date < today() ? 'followup-overdue' : ''}">
      <td>${esc(fmtDMY(a.due_date))}</td><td><a href="#" onclick="openLeadDetail(${a.lead_id});return false;">${esc(a.client_name)}</a></td>
      <td>${esc(a.activity_type)}</td><td>${esc(a.notes) || '-'}</td><td>${esc(a.owner_name) || '-'}</td>
      <td>${actionButtonsCell(`<button type="button" class="btn small outline" onclick="completeLeadActivity(${a.lead_id}, ${a.id})">Mark Done</button>`)}</td></tr>`);
}

// ---- Sales Orders ----
const STAGE_LABELS = {
  Design: 'Design', Purchase: 'Purchase (BOM / Procurement)', Electrical: 'Electrical (Control Panel & Systems)',
  Store: 'Store (GRN / Issue)', LaserBending: 'Laser & Bending Processing',
  Fitting: 'Manufacturing — Fitting', Tacking: 'Manufacturing — Tacking', Welding: 'Manufacturing — Welding',
  BuffingSandblast: 'Manufacturing — Buffing / Sandblast', Painting: 'Manufacturing — Painting',
  Manufacturing: 'Manufacturing', Assembling: 'Assembling',
  Packing: 'Packing', Shipping: 'Shipping', Installation: 'Installation',
};
// Plain department name only (no parenthetical description) - used for
// sidebar group headers, which stay short; STAGE_LABELS' fuller wording is
// still used for page titles and table cells.
const SHORT_STAGE_LABELS = {
  Design: 'Design', Purchase: 'Purchase', Electrical: 'Electrical', Store: 'Store',
  LaserBending: 'Laser & Bending Processing', Manufacturing: 'Manufacturing',
  Assembling: 'Assembling', Packing: 'Packing', Shipping: 'Shipping', Installation: 'Installation',
};

function poTermsBadge(o) {
  if (o.po_terms_status === 'MismatchPending') return `<span class="badge red">PO Mismatch</span>`;
  if (o.po_terms_status === 'MismatchAcknowledged') return `<span class="badge Draft">Mismatch Acknowledged</span>`;
  if (o.po_terms_status === 'Matched') return `<span class="badge active">PO Matched</span>`;
  if (o.po_status === 'NotProvided') return `<span class="muted">No PO</span>`;
  return `<span class="muted">-</span>`;
}
// Column labels + single-row renderer split out of what used to be one
// tableHTML()-calling renderOrderRows(rows) (2026-10-14) - customerGroupedHTML()
// needs a one-row-at-a-time renderer so every group's rows can share one
// <table>/<thead> instead of each group getting its own independently-sized
// table (see customerGroupedHTML's own comment above for why that matters).
const ORDER_LIST_COLUMNS = ['Order No', 'Client', 'Value', 'Status', 'Shipped / Ordered', 'Date', 'Promised Delivery', 'Customer PO', 'Annexure', ''];
// Shipped = approved (Dispatched) dispatches only; per unit of measure, never summed across units. units = shipped_summary from GET /sales/orders.
const soQ = (n) => String(Math.round(Number(n || 0) * 1000) / 1000);
function soUnitText(u) { return `${soQ(u.shipped)}/${soQ(u.ordered)} ${esc(u.unit)}`; }
function soShippedBadge(units) {
  if (!units || !units.length) return '<span class="muted">-</span>';
  const shipped = units.reduce((n, u) => n + u.shipped, 0), done = units.every(u => u.balance <= 0.0001);
  const color = done ? '#15803d' : shipped > 0 ? '#b45309' : '#6b7280';
  const awaiting = units.filter(u => u.awaiting > 0).map(u => `${soQ(u.awaiting)} ${esc(u.unit)}`).join(', ');
  const full = units.map(u => soUnitText(u)).join(' · ');
  const shown = units.slice(0, 2).map(soUnitText).join(' · ') + (units.length > 2 ? ` <span class="muted">+${units.length - 2} more</span>` : '');
  return `<span title="${esc(full.replace(/&amp;/g, '&'))}" style="color:${color};font-weight:600;white-space:nowrap;">${shown}</span>${awaiting ? `<div class="muted" style="font-size:11px;">+${awaiting} awaiting approval</div>` : ''}`;
}
// "6 Nos; 20 Kg" for the CSV export.
function soUnitsPlain(units, key) { return (units || []).map(u => `${soQ(u[key])} ${u.unit}`).join('; '); }
// ---- Terms & Conditions + Inclusions / Exclusions / Utilities, read-only (Offers list and Sales Order panel) ----
// d = { source, terms: [{term_key, term_value, masked}], paymentTerms, paymentMasked, scope: [[label, text], ...] }. Empty blocks are left out.
function scopeTermsHTML(d) {
  const hidden = '<span class="muted">Hidden - needs Sales Order amount access</span>';
  const block = (title, inner) => `<div style="margin:0 0 10px;"><div style="font-weight:600;margin-bottom:3px;">${title}</div>${inner}</div>`;
  const text = (t) => `<div style="white-space:pre-wrap;">${esc(t)}</div>`;
  const parts = [];
  const terms = (d.terms || []).filter(t => t.masked || String(t.term_value || '').trim());
  if (terms.length) parts.push(block(`Terms &amp; Conditions${d.source ? ` <span class="muted" style="font-weight:normal;">(${esc(d.source)})</span>` : ''}`,
    `<table style="width:auto;"><tbody>${terms.map(t => `<tr><td style="vertical-align:top;padding-right:14px;white-space:nowrap;"><b>${esc(t.term_key)}</b></td><td style="white-space:pre-wrap;">${t.masked ? hidden : esc(t.term_value)}</td></tr>`).join('')}</tbody></table>`));
  if (d.paymentMasked) parts.push(block('Payment Terms', hidden));
  else if (d.paymentTerms) parts.push(block('Payment Terms', text(d.paymentTerms)));
  for (const [label, t] of d.scope || []) if (String(t || '').trim()) parts.push(block(esc(label), text(t)));
  return parts.length ? `<div style="padding:6px 4px;">${parts.join('')}</div>` : '<p class="muted">No terms or scope recorded.</p>';
}
const SCOPE_LABELS = [['inclusions', 'Inclusions'], ['exclusions', 'Exclusions'], ['utilities_requirement', 'Utilities Requirement'], ['instrument_air_supply', 'Instrument Air Supply']];
const scopeBlocks = (h) => SCOPE_LABELS.map(([k, l]) => [l, h[k]]);
// Shared by the Sales Order panel and the Service Request screens (GET /sales/orders/:id/terms-scope is open to every signed-in user and masks payment rows server-side).
async function orderScopeHTML(id) {
  const r = await api(`/sales/orders/${id}/terms-scope`);
  return scopeTermsHTML({ source: r.offer_no ? 'from Offer ' + r.offer_no : '', terms: r.terms, paymentTerms: r.payment_terms, paymentMasked: r.payment_terms_masked, scope: scopeBlocks(r) });
}
window.toggleSOScope = async (id) => {
  const row = document.getElementById(`so-scope-row-${id}`), body = document.getElementById(`so-scope-body-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  body.innerHTML = '<span class="muted">Loading...</span>';
  try {
    body.innerHTML = await orderScopeHTML(id);
  } catch (e) { body.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
window.toggleSOServiceReqs = async (id) => {
  const row = document.getElementById(`so-sr-row-${id}`), body = document.getElementById(`so-sr-body-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  body.innerHTML = '<span class="muted">Loading...</span>';
  try {
    const rows = await api(`/sales/orders/${id}/service-requests`);
    body.innerHTML = rows.length ? tableHTML(['SR No', 'Issue', 'Status', 'Scheduled', 'Logged'], rows, r =>
      `<tr><td>${esc(r.sr_no)}</td><td>${esc(r.issue_description) || '-'}</td><td>${badge(r.status)}</td><td>${r.scheduled_date ? fmtDMY(r.scheduled_date) : '-'}</td><td>${fmtDMY(r.created_at)}</td></tr>`)
      : '<p class="muted">No Service Requests are linked to this order.</p>';
  } catch (e) { body.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
window.toggleOfferScope = async (id) => {
  const row = document.getElementById(`of-scope-row-${id}`), body = document.getElementById(`of-scope-body-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  body.innerHTML = '<span class="muted">Loading...</span>';
  try {
    const f = await api(`/offers/${id}`);
    body.innerHTML = scopeTermsHTML({ terms: f.terms, scope: scopeBlocks(f.offer) });
  } catch (e) { body.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
function orderRowHTML(o) {
  return `<tr><td>${esc(o.order_no)}</td><td>${esc(o.client_name)}</td><td>${soAmt(o.order_value)}</td><td>${badge(o.status)} ${badge(o.order_type || 'Standard')}</td><td>${soShippedBadge(o.shipped_summary)}</td><td>${fmtDMY(o.order_date)}</td>
    <td>${soDeliveryBadge(o.promised_delivery_date)}</td>
    <td>${poTermsBadge(o)}</td>
    <td>${actionButtonsCell(o.annexure_path ? `<a class="btn small outline" href="/api/sales/orders/${o.id}/annexure" onclick="return downloadAnnexure(event, ${o.id})">Annex- Word</a> <a class="btn small outline" href="#" onclick="return downloadAnnexure(event, ${o.id}, 'pdf')">Annex- PDF</a>` : `<a class="btn small outline" href="#" onclick="return generateAnnexure(event, ${o.id})">Generate</a>`)}</td>
    <td>${actionButtonsCell(`
    ${ME.role === 'Admin' ? `<button class="btn small outline" type="button" onclick="openEditSalesOrder(${o.id})">Edit</button>` : ''}
    ${has('sales_order.manage') ? `<button class="btn small outline" type="button" onclick="setOrderType(${o.id}, '${o.order_type === 'Spares' ? 'Standard' : 'Spares'}')">Make ${o.order_type === 'Spares' ? 'Standard' : 'Spares'}</button>` : ''}
    <button class="btn small outline" type="button" onclick="toggleSOTerms(${o.id})">Commercial Terms</button>
    <button class="btn small outline" type="button" onclick="toggleSOPo(${o.id})">Customer PO</button>
    <button class="btn small outline" type="button" onclick="toggleSOItems(${o.id})">Items</button>
    <button class="btn small outline" type="button" onclick="toggleSOScope(${o.id})">Terms &amp; Scope</button>
    <button class="btn small outline" type="button" onclick="toggleSOServiceReqs(${o.id})">Service Requests</button>
    <button class="btn small outline" type="button" onclick="openOrderConfirmationModal(${o.id})">Confirmation &amp; Annexure</button>
    <button class="btn small outline" type="button" onclick="emailAnnexureToHODs(${o.id}, this)">Email Annexure to HODs</button>
    <button class="btn small outline" type="button" onclick="openSalesOrderHistory(${o.id}, '${esc(o.order_no)}')">History</button>
    ${driveLinkHTML(o.workdrive_folder_url)}
    ${ME.role === 'Admin' && o.status === 'Confirmed' ? `<button class="btn small red" type="button" onclick="deleteOrderRow(${o.id})">Delete</button>` : ''}
    `)}</td></tr>
    <tr id="so-terms-row-${o.id}" style="display:none;"><td colspan="10">${soTermsForm(o)}</td></tr>
    <tr id="so-po-row-${o.id}" style="display:none;"><td colspan="10"><div id="so-po-body-${o.id}"></div></td></tr>
    <tr id="so-items-row-${o.id}" style="display:none;"><td colspan="10"><div id="so-items-body-${o.id}"></div></td></tr>
    <tr id="so-scope-row-${o.id}" style="display:none;"><td colspan="10"><h4 style="margin:0 0 6px;">Terms &amp; Conditions &middot; Inclusions / Exclusions / Utilities</h4><div id="so-scope-body-${o.id}"></div></td></tr>
    <tr id="so-sr-row-${o.id}" style="display:none;"><td colspan="10"><h4 style="margin:0 0 6px;">Linked Service Requests</h4><div id="so-sr-body-${o.id}"></div></td></tr>`;
}
window.openSalesOrderHistory = async (id, orderNo) => {
  const log = await api(`/sales/orders/${id}/history`).catch(() => []);
  // Event first, so the key column is on screen even when a phone has to scroll the rest sideways.
  openAppModal('History - ' + orderNo, log.length
    ? '<div style="overflow-x:auto;">' + tableHTML(['Event', 'When', 'By', 'Details'], log, l => `
        <tr><td>${esc(l.event)}</td><td style="white-space:nowrap;">${fmtDMY(l.when, true)}</td><td>${esc(l.by) || '-'}</td><td>${esc(l.details) || '-'}</td></tr>`) + '</div>'
    : '<p class="muted">No history recorded for this order yet.</p>');
};
// In-place refresh (navigate('orders') after a save): reopen the customer groups and the Terms / Customer PO / Items rows that were open.
PAGE_STATE_HOOKS.orders = {
  capture: (el) => ({
    groups: [...el.querySelectorAll('tbody[id^="so-grp-"][id$="-body"]')].filter(b => b.style.display !== 'none').map(b => b.id.slice(0, -5)),
    rows: [...el.querySelectorAll('tr[id^="so-terms-row-"], tr[id^="so-po-row-"], tr[id^="so-items-row-"], tr[id^="so-scope-row-"], tr[id^="so-sr-row-"]')].filter(r => r.style.display !== 'none').map(r => r.id),
  }),
  restore: async (el, st) => {
    st.groups.forEach(g => { if (document.getElementById(g + '-body')) toggleCustomerGroupRollup(g); });
    for (const id of st.rows) {
      const m = /^so-(terms|po|items|scope|sr)-row-(\d+)$/.exec(id);
      if (!m || !document.getElementById(id)) continue;
      const fn = { terms: toggleSOTerms, po: toggleSOPo, items: toggleSOItems, scope: toggleSOScope, sr: toggleSOServiceReqs }[m[1]];
      await fn(Number(m[2]));
    }
  },
};
window.toggleSOItems = async (id) => {
  const row = document.getElementById(`so-items-row-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  await loadSOItems(id);
};
// id -> currently-fetched items array, and id -> the one item row (if any)
// being edited inline - so Edit/Save/Cancel on a row never needs a second
// round trip just to redraw. PUT /orders/:id/items/:itemId already accepted
// every one of these fields (description/qty/unit/rate/hsn/gst_rate) from
// the day the route shipped - the frontend simply never offered Edit at
// all, only Remove, which read (and was reported) as "I can only edit the
// order's own header Description, not the item's own details."
let SO_ITEMS_CACHE = {};
let SO_ITEM_EDITING = {};
async function loadSOItems(id) {
  const body = document.getElementById(`so-items-body-${id}`);
  body.innerHTML = '<p class="muted">Loading...</p>';
  SO_ITEMS_CACHE[id] = await api(`/sales/orders/${id}/items`);
  renderSOItemsBody(id);
}
// Rate / GST are only sent when the fields exist (so.view_amounts); a masked form can never post blanks over stored prices.
function soItemMoney(id) {
  return canSoAmt() ? { rate: val(`so-item-rate-${id}`), gst_rate: val(`so-item-gst-${id}`) } : {};
}
// "Dispatched: X (min)" under a quantity box. X is every dispatch that is not Rejected / Cancelled, so it can include ones awaiting approval.
function soFloorNoteHTML(it) {
  const floor = soQ(Number(it.quantity) - Number(it.dispatchable_qty));
  const wait = Number(it.awaiting_qty) > 0 ? soQ(it.awaiting_qty) : 0;
  return `<div class="muted" style="font-size:11px;"${wait ? ` title="The minimum includes ${wait} on dispatches still awaiting approval"` : ''}>Dispatched: ${floor} (min)${wait ? `<br>incl. ${wait} awaiting approval` : ''}</div>`;
}
function soItemLineFieldsHTML(id, it) {
  const lock = it.price_lock_reason ? ` disabled title="Locked: this line ${esc(it.price_lock_reason)}"` : '';
  const edit = it.id !== undefined;
  return `
    <div class="form-grid">
      <div><label>Description</label><textarea id="so-item-desc-${id}" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(it.description)}</textarea></div>
      <div><label>Quantity</label><input id="so-item-qty-${id}" type="number" min="${edit ? Number(it.quantity) - Number(it.dispatchable_qty) : 0}" step="any" value="${it.quantity}"${lock}>${edit ? soFloorNoteHTML(it) : ''}</div>
      <div><label>Unit</label><input id="so-item-unit-${id}" value="${esc(it.unit)}"></div>
      ${canSoAmt() ? `<div><label>Rate (₹)</label><input id="so-item-rate-${id}" type="number" value="${it.rate}"${lock}></div>` : ''}
      <div><label>HSN Code</label><input id="so-item-hsn-${id}" value="${esc(it.hsn_code || '')}"></div>
      ${canSoAmt() ? `<div><label>GST Rate (%)</label><input id="so-item-gst-${id}" type="number" value="${it.gst_rate}"${lock}></div>` : ''}
    </div>
    ${it.price_lock_reason ? `<p class="muted">🔒 Quantity, price and GST are locked: this line ${esc(it.price_lock_reason)}.</p>` : ''}
    ${edit ? `<div><label>Edit reason <span class="muted">(required when quantity, rate or GST % changes)</span></label><input id="so-item-reason-${id}" style="width:100%;"></div>` : ''}`;
}
// Total Ordered / Shipped / Balance pills, one per unit of measure (items come from GET /orders/:id/items).
function soItemsSummaryHTML(items, orderId) {
  const m = new Map();
  items.forEach(it => { const k = (String(it.unit || '').trim() || 'Nos'); const u = m.get(k.toLowerCase()) || { unit: k, o: 0, s: 0, b: 0 }; u.o += Number(it.quantity || 0); u.s += Number(it.shipped_qty || 0); u.b += Number(it.balance_qty || 0); m.set(k.toLowerCase(), u); });
  if (!m.size) return '';
  const pill = (label, v, c) => `<span style="display:inline-block;margin-right:8px;padding:3px 10px;border-radius:999px;background:#f3f4f6;font-size:12px;">${label} <b style="color:${c || 'inherit'}">${v}</b></span>`;
  const sv = items.reduce((n, it) => n + Number(it.shipped_value || 0), 0), bv = items.reduce((n, it) => n + Number(it.balance_value || 0), 0);
  const money = canSoAmt() ? `<div style="margin-bottom:4px;">${pill('Shipped Value', soAmt(sv), '#15803d')}${pill('Balance Value', soAmt(bv), bv > 0 ? '#b45309' : '#15803d')}</div>` : '';
  const btn = `<button class="btn small outline" type="button" onclick="exportSOItemsCSV(${orderId})">&#11015; Export Items CSV</button>`;
  return `<div style="margin:0 0 8px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;"><div>${money}${[...m.values()].map(u => `<div style="margin-bottom:4px;">${pill('Total Ordered', soQ(u.o) + ' ' + esc(u.unit))}${pill('Total Shipped', soQ(u.s) + ' ' + esc(u.unit), '#15803d')}${pill('Balance Remaining', soQ(u.b) + ' ' + esc(u.unit), u.b > 0 ? '#b45309' : '#15803d')}</div>`).join('')}</div>${btn}</div>`;
}
// One row per line, built from the data already on screen (items panel cache + list cache), so it matches the display exactly.
// Money columns stay blank without so.view_amounts (the server already nulls them; canSoAmt() keeps the cells blank regardless).
window.exportSOItemsCSV = (id) => {
  const items = SO_ITEMS_CACHE[id] || [];
  if (!items.length) return;
  const o = (window.__SO_ORDERS_CACHE || []).find(x => x.id === id) || {};
  const amt = canSoAmt();
  const rows = items.map((it, i) => ({
    'Order No': o.order_no || '', 'Client': o.client_name || '', 'Order Date': o.order_date ? fmtDMY(o.order_date) : '', 'Line #': i + 1,
    'Item Code': it.item_code || '', 'Description': it.description, 'Unit': it.unit || '', 'Ordered Qty': it.quantity, 'Shipped Qty': it.shipped_qty,
    'Balance Qty': it.balance_qty, 'Awaiting Approval': it.awaiting_qty, 'Dispatchable': it.dispatchable_qty, 'HSN': it.hsn_code || '',
    'GST %': amt ? it.gst_rate : '', 'Rate': amt ? it.rate : '', 'Ordered Value': amt ? it.value : '', 'Shipped Value': amt ? it.shipped_value : '', 'Balance Value': amt ? it.balance_value : '',
  }));
  const [y, m, d] = localDateStr(new Date()).split('-');
  const safe = String(o.order_no || 'Order' + id).replace(/[^A-Za-z0-9._-]+/g, '_');
  downloadCSV(`${safe}_Items_${d}-${m}-${y}.csv`, rows, Object.keys(rows[0]), true);
};
function renderSOItemsBody(id) {
  const body = document.getElementById(`so-items-body-${id}`);
  if (!body) return;
  const items = SO_ITEMS_CACHE[id] || [];
  const editingItemId = SO_ITEM_EDITING[id];
  body.innerHTML = `
    ${soItemsSummaryHTML(items, id) + tableHTML(['Description', 'Qty', 'Unit', 'Shipped', 'Balance', ...(canSoAmt() ? ['Shipped Val (₹)', 'Balance Val (₹)'] : []), 'Rate (₹)', 'Value (₹)', 'HSN', 'GST %', 'Dispatchable', ''], items, it => editingItemId === it.id ? `
      <tr><td colspan="${canSoAmt() ? 13 : 11}">
        ${soItemLineFieldsHTML('edit-' + id, it)}
        <button class="btn small" type="button" onclick="saveSOItemEdit(${id},${it.id})">Save</button>
        <button class="btn small outline" type="button" onclick="cancelSOItemEdit(${id})">Cancel</button>
      </td></tr>` : `
      <tr><td style="white-space:pre-wrap;">${esc(it.description)}</td><td>${it.quantity}</td><td>${esc(it.unit)}</td><td>${soQ(it.shipped_qty)}</td><td><b>${soQ(it.balance_qty)}</b></td>${canSoAmt() ? `<td>${soAmt(it.shipped_value)}</td><td>${soAmt(it.balance_value)}</td>` : ''}<td>${soAmt(it.rate)}</td><td>${soAmt(it.value)}</td>
      <td>${esc(it.hsn_code)||'-'}</td><td>${canSoAmt() ? it.gst_rate + '%' : '—'}</td><td>${it.dispatchable_qty}${it.awaiting_qty > 0 ? `<div class="muted" style="font-size:11px;">${soQ(it.awaiting_qty)} awaiting approval</div>` : ''}</td>
      <td>${actionButtonsCell(`
        <button class="btn small outline" type="button" onclick="startSOItemEdit(${id},${it.id})">Edit</button>
        ${it.dispatchable_qty === it.quantity ? `<button class="btn small outline" type="button" onclick="removeSOItem(${id},${it.id})">Remove</button>` : ''}
      `)}</td></tr>`)}
    <h5 style="margin:10px 0 6px;">Add Line Item</h5>
    <div class="form-grid">
      <div><label>Description</label><textarea id="so-item-desc-${id}" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea></div>
      <div><label>Quantity</label><input id="so-item-qty-${id}" type="number" value="1"></div>
      <div><label>Unit</label><input id="so-item-unit-${id}" value="Nos"></div>
      ${canSoAmt() ? `<div><label>Rate (₹)</label><input id="so-item-rate-${id}" type="number"></div>` : ''}
      <div><label>HSN Code</label><input id="so-item-hsn-${id}"></div>
      ${canSoAmt() ? `<div><label>GST Rate (%)</label><input id="so-item-gst-${id}" type="number" value="18"></div>` : ''}
    </div>
    <button class="btn small" type="button" onclick="addSOItem(${id})">Add</button>`;
}
window.startSOItemEdit = (id, itemId) => { SO_ITEM_EDITING[id] = itemId; renderSOItemsBody(id); };
window.cancelSOItemEdit = (id) => { SO_ITEM_EDITING[id] = null; renderSOItemsBody(id); };
window.saveSOItemEdit = async (id, itemId) => {
  const p = 'edit-' + id;
  try {
    await api(`/sales/orders/${id}/items/${itemId}`, { method: 'PUT', body: JSON.stringify({
      description: val(`so-item-desc-${p}`), quantity: val(`so-item-qty-${p}`), unit: val(`so-item-unit-${p}`),
      ...soItemMoney(p), hsn_code: val(`so-item-hsn-${p}`), edit_reason: val(`so-item-reason-${p}`),
    })});
    SO_ITEM_EDITING[id] = null;
    await loadSOItems(id);
  } catch (e) { alert(e.message); }
};
window.addSOItem = async (id) => {
  try {
    await api(`/sales/orders/${id}/items`, { method: 'POST', body: JSON.stringify({
      description: val(`so-item-desc-${id}`), quantity: val(`so-item-qty-${id}`), unit: val(`so-item-unit-${id}`),
      ...soItemMoney(id), hsn_code: val(`so-item-hsn-${id}`),
    })});
    await loadSOItems(id);
  } catch (e) { alert(e.message); }
};
window.removeSOItem = async (orderId, itemId) => {
  if (!confirm('Remove this line item?')) return;
  try { await api(`/sales/orders/${orderId}/items/${itemId}`, { method: 'DELETE' }); await loadSOItems(orderId); }
  catch (e) { alert(e.message); }
};

// ---- FG Packing & Dispatch ----
// Internal remarks, shown with their line breaks (also used by the My Approvals drilldown).
function dispatchNotesHTML(notes) {
  return notes ? `<div class="disp-notes" style="flex-basis:100%;white-space:pre-wrap;overflow-wrap:anywhere;margin:2px 0;"><b>Comments / Notes:</b> ${esc(notes)}</div>` : '';
}
function dispatchNotesFieldHTML(id, value) {
  return `<div style="margin:10px 0;"><label for="${id}">Comments / Notes (internal)</label><textarea id="${id}" rows="3" maxlength="1000" style="width:100%;box-sizing:border-box;" placeholder="Remarks for approvers. Not shown to the customer.">${esc(value)}</textarea></div>`;
}
let DISPATCH_LINES = [];
// Amber "this order already has dispatches" banner under the New Dispatch form (2026-11-27). Display only: the over-shipment guard
// is still soLineDispatchableQty() on the server, which is what the Dispatchable figures below the banner come from.
const PRIOR_DISPATCH_LABEL = { Dispatched: 'Dispatched', PendingApproval: 'Pending Approval', InfoRequested: 'Info Requested' };
async function renderPriorDispatches(soId) {
  const box = document.getElementById('disp-prior');
  if (!box) return;
  box.innerHTML = '';
  if (!soId) return;
  let list = [];
  try { list = await api(`/sales/orders/${soId}/active-dispatches`); } catch (e) { return; }
  if (val('disp-so') !== String(soId) || !list.length) return; // the user already picked another order
  box.innerHTML = `<div class="disp-prior" role="status">
    <div class="disp-prior-head">This order already has ${list.length} active dispatch${list.length > 1 ? 'es' : ''}</div>
    ${list.map(d => `<div class="disp-prior-row">
      <span class="disp-prior-no">${esc(d.dispatch_no)}</span><span>${fmtDMY(d.dispatch_date)}</span>
      <span class="badge ${esc(d.status)}">${esc(PRIOR_DISPATCH_LABEL[d.status] || d.status)}</span>
      <span class="disp-prior-lines">${d.lines.map(l => `${esc(l.description)} &times; ${fmt(l.quantity)}${l.unit ? ' ' + esc(l.unit) : ''}`).join('; ')} <b>(total ${fmt(d.total_qty)})</b></span>
      ${dispatchNotesHTML(d.dispatch_notes)}
    </div>`).join('')}
    <div class="disp-prior-note">The Dispatchable quantities below are already net of these dispatches, so this order cannot be over-shipped.</div>
  </div>`;
}
window.loadDispatchableLines = async () => {
  const soId = val('disp-so');
  const el = document.getElementById('disp-lines');
  DISPATCH_LINES = [];
  renderPriorDispatches(soId);
  if (!soId) { renderDispatchLines(); return; }
  if (el) el.innerHTML = '<p class="muted">Loading line items...</p>';
  try {
    // Every line on the order comes back here now, even one that's already
    // fully dispatched/claimed (dispatchable_qty 0) - a line silently
    // filtered out of the response used to look identical to "this order
    // has no line items at all", which was reported as line items simply
    // not showing up after picking an order.
    const lines = await api(`/sales/orders/${soId}/dispatchable-lines`);
    DISPATCH_LINES = lines.map(l => ({ sales_order_item_id: l.id, description: l.description, unit: l.unit, quantity: l.quantity, dispatchable_qty: l.dispatchable_qty, dispatch_qty: l.dispatchable_qty }));
    renderDispatchLines();
  } catch (e) {
    // Any failure (missing permission, a server error) used to fail
    // silently here with nothing ever appearing - surface it visibly
    // instead of leaving the panel stuck on its default message.
    if (el) el.innerHTML = `<p class="msg err" style="display:block;">${esc(e.message)}</p>`;
  }
};
function renderDispatchLines() {
  const el = document.getElementById('disp-lines');
  if (!el) return;
  if (!DISPATCH_LINES.length) {
    el.innerHTML = `<p class="muted">${dispIsPreErp() ? 'Enter what is being dispatched for the old order - each line ships in full.' : 'This order has no line items yet. Enter what is being dispatched - each line is added to the order and shipped in full.'}</p>
      <div id="disp-new-lines">${dispNewLineRowHTML()}</div><button type="button" class="btn small outline" onclick="dispAddNewLine()">+ Add line</button>`;
    return;
  }
  const anyDispatchable = DISPATCH_LINES.some(l => l.dispatchable_qty > 0);
  el.innerHTML = (anyDispatchable ? '' : '<p class="msg err" style="display:block;">Every line on this order is already fully dispatched, or fully claimed by another dispatch still awaiting approval.</p>') +
    tableHTML(['Line', 'Ordered Qty', 'Already Claimed', 'Dispatchable Qty', 'Dispatch Qty', 'Unit'], DISPATCH_LINES, (l, i) => `
    <tr><td>${esc(l.description)}</td><td>${fmt(l.quantity)}</td><td>${fmt(l.quantity - l.dispatchable_qty)}</td><td>${fmt(l.dispatchable_qty)}</td>
    <td>${l.dispatchable_qty > 0
        ? `<input type="number" value="${l.dispatch_qty}" max="${l.dispatchable_qty}" min="0" onchange="DISPATCH_LINES[${i}].dispatch_qty=Number(this.value)" style="width:90px;">`
        : '<span class="muted">Fully claimed</span>'}</td>
    <td>${esc(l.unit)}</td></tr>`);
}
PAGES['fg-dispatches'] = async (el) => {
  const canPreErp = ['Admin', 'Sales', 'Management'].includes(ME.role);
  const [orders, dispatches, clients] = await Promise.all([api('/sales/orders'), api('/sales/dispatches'), canPreErp ? api('/masters/clients') : Promise.resolve([])]);
  el.innerHTML = `
    <div class="panel"><h3>New Dispatch</h3>
      ${canPreErp ? `<div style="margin-bottom:8px;display:flex;gap:18px;flex-wrap:wrap;"><label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="disp-source" value="erp" checked onchange="setDispatchSource()"> Existing ERP order</label>
        <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="disp-source" value="pre" onchange="setDispatchSource()"> Old / Pre-ERP order (not in ERP)</label></div>` : ''}
      <div id="disp-pre-fields" style="display:none;"><div class="form-grid">
        <div><label>Client *</label>${clientPickerHTML('disp-pre-client', clients, '')}</div>
        <div><label>Old SO / Customer PO Ref *</label><input id="disp-pre-ref"></div>
        <div><label>Old SO / PO Date</label><input id="disp-pre-date" type="date"></div></div></div>
      <div class="form-grid">
        <div id="disp-so-wrap"><label>Sales Order</label>${salesOrderPickerHTML('disp-so', orders, '', 'onchange="loadDispatchableLines()"')}</div>
        <div><label>Vehicle No</label><input id="disp-vehicle"></div>
        <div><label>Transporter</label><input id="disp-transporter"></div>
        <div><label>E-Way Bill No</label><input id="disp-eway"></div>
      </div>
      <div id="disp-extra-trucks"></div>
      <div style="margin:6px 0;"><button type="button" class="btn small outline" onclick="addNewDispatchTruck()">+ Add Another Truck</button> <span class="muted" style="font-size:12px;">The fields above are Truck 1. Driver, LR and per-truck documents are added later under 3. Update Dispatch Info.</span></div>
      <div id="disp-prior"></div>
      <div id="disp-lines"><p class="muted">Pick a sales order with dispatchable lines.</p></div>
      ${dispatchNotesFieldHTML('disp-notes', '')}
      ${['Admin', 'Sales', 'Management'].includes(ME.role) ? `<div style="margin:10px 0;"><label style="display:flex;gap:8px;align-items:center;font-weight:600;"><input type="checkbox" id="disp-hist" onchange="toggleHistoricalDispatch()"> Record an already-dispatched (historical) shipment</label>
        <div id="disp-hist-fields" style="display:none;margin-top:8px;"><p class="muted" style="margin:0 0 6px;">For a shipment that already left (e.g. before the ERP). It is recorded straight as Dispatched - no approval, no payment gate, no job cards completed, no reminders. Quantities still count against the order.</p>
          <div class="form-grid"><div><label>Dispatch Date *</label><input id="disp-hist-date" type="date" max="${localDateStr(new Date())}"></div>
          <div><label>Challan / Invoice Ref</label><input id="disp-hist-ref"></div>
          <div><label>Reason *</label><input id="disp-hist-reason" placeholder="e.g. Shipped before ERP go-live"></div></div></div></div>` : ''}
      <div class="hig-savebar"><button type="button" class="btn" id="disp-submit-btn" onclick="submitDispatch()">Dispatch</button></div>
    </div>
    ${collapsiblePanel('dispatches-list', `Dispatches (${dispatches.length})`, `
      ${renderListSearch('fg-dispatches-list', dispatches, ['dispatch_no', 'order_no', 'client_name', 'status'], renderDispatchRows, 'Search by dispatch no, order, client, or status...')}
      <div id="fg-dispatches-rows"></div>
    `)}`;
  renderDispatchRows(dispatches);
  if (isMfgDispatchOnly()) {
    lockDispatchUI(el.querySelector('.panel'));
    if (dispatches[0]) toggleDispatchDetail(dispatches[0].id);
  }
};
// Manufacturing: everything except Packing & Loading and Details is greyed out (server enforces the same).
function lockDispatchUI(root) {
  if (!root || !isMfgDispatchOnly()) return;
  const tip = 'Restricted to Packing & Loading for Manufacturing';
  root.querySelectorAll('input,select,textarea,button,a.btn').forEach(x => {
    const oc = x.getAttribute('onclick') || '';
    if (/openPackingLoading|toggleDispatchDetail/.test(oc)) return;
    x.disabled = true; x.removeAttribute('onclick'); x.removeAttribute('href'); x.tabIndex = -1; x.title = tip;
    x.style.opacity = '.45'; x.style.pointerEvents = 'none'; x.setAttribute('aria-disabled', 'true');
  });
}
function renderDispatchRows(dispatches) {
  document.getElementById('fg-dispatches-rows').innerHTML =
      `${tableHTML(['Dispatch No', 'Order', 'Client', 'Date', 'Status', ''], dispatches, d => `
        <tr><td>${esc(d.dispatch_no)}${d.is_pre_erp ? ' <span class="badge Draft" title="For an old order that is not in the ERP">Pre-ERP</span>' : ''}${d.is_historical ? ' <span class="badge Draft" title="Recorded after the fact - no approval">Historical</span>' : ''}</td><td>${esc(d.order_no)}</td><td>${esc(d.client_name)}</td><td>${fmtDMY(d.dispatch_date)}</td><td>${badge(d.status)}</td>
        <td>${actionButtonsCell(`
          ${!['Cancelled', 'Rejected'].includes(d.status) ? `<button class="btn small grey-outline" type="button" onclick="openRequestVehicle(${d.id}, '${esc(d.dispatch_no)}')">1. Request Vehicle</button>
          <button class="btn small" type="button" onclick="openPackingLoading(${d.id}, '${esc(d.dispatch_no)}')">2. Packing &amp; Loading</button>
          <button class="btn small" type="button" onclick="openUpdateDispatchInfo(${d.id}, '${esc(d.dispatch_no)}')">3. Update Dispatch Info</button>
          <a class="btn small green" href="#" onclick="return downloadDispatchDoc(event, ${d.id}, 'customer-bundle')">4. Customer Bundle PDF</a>` : ''}
          <a class="btn small dark-outline" href="#" onclick="return downloadDispatchDoc(event, ${d.id}, 'envelope')">5. Print Envelope</a>
          <a class="btn small outline" href="/api/sales/dispatches/${d.id}/pdf" onclick="return downloadDispatchPdf(event, ${d.id})">Challan</a>
          ${!['Cancelled', 'Rejected'].includes(d.status) ? `<button class="btn small outline" type="button" onclick="openSendDispatchEmail(${d.id})">Send Email</button>` : ''}
          <button class="btn small outline" type="button" onclick="toggleDispatchDetail(${d.id})">Details</button>
          ${['PendingApproval','InfoRequested'].includes(d.status) ? `<button class="btn small red" type="button" onclick="cancelDispatch(${d.id})">Cancel</button>` : ''}
          ${ME.role === 'Admin' ? `<button class="btn small red" type="button" onclick="openDeleteDispatch(${d.id})">Delete</button>` : ''}
        `)}</td></tr>
        <tr id="disp-detail-row-${d.id}" style="display:none;"><td colspan="6"><div id="disp-detail-${d.id}"></div></td></tr>`)}`;
  lockDispatchUI(document.getElementById('fg-dispatches-rows'));
}
// Extra trucks on the New Dispatch form (Truck 1 is the fixed fields above). Max 10 trucks per dispatch.
window.addNewDispatchTruck = () => {
  const box = document.getElementById('disp-extra-trucks');
  if (box.children.length >= 9) { alert('A dispatch can have at most 10 trucks.'); return; }
  const n = box.children.length + 2;
  const row = document.createElement('div');
  row.className = 'disp-truck-row form-grid';
  row.style.cssText = 'border-top:1px dashed var(--border);padding-top:8px;margin-top:8px;';
  row.innerHTML = `<div><label>Truck ${n} - Vehicle No</label><input class="dt-vehicle"></div><div><label>Transporter</label><input class="dt-transporter"></div><div><label>E-Way Bill No</label><input class="dt-eway"></div>
    <div style="align-self:end;"><button type="button" class="btn small outline" onclick="this.closest('.disp-truck-row').remove(); renumberNewDispatchTrucks()">Remove</button></div>`;
  box.appendChild(row);
};
window.renumberNewDispatchTrucks = () => { [...document.querySelectorAll('#disp-extra-trucks .disp-truck-row')].forEach((r, i) => { r.querySelector('label').textContent = `Truck ${i + 2} - Vehicle No`; }); };
// Pre-ERP mode: no order is picked; the lines are typed (each ships in full) and the old SO / PO reference travels on the dispatch.
const dispIsPreErp = () => !!(document.querySelector('input[name=disp-source]:checked') && document.querySelector('input[name=disp-source]:checked').value === 'pre');
window.setDispatchSource = () => {
  const pre = dispIsPreErp();
  document.getElementById('disp-pre-fields').style.display = pre ? '' : 'none';
  document.getElementById('disp-so-wrap').style.display = pre ? 'none' : '';
  const prior = document.getElementById('disp-prior'); if (prior) prior.innerHTML = '';
  if (pre) { DISPATCH_LINES = []; renderDispatchLines(); } else { loadDispatchableLines(); }
};
window.toggleHistoricalDispatch = () => {
  const on = document.getElementById('disp-hist').checked;
  document.getElementById('disp-hist-fields').style.display = on ? '' : 'none';
  document.getElementById('disp-submit-btn').textContent = on ? 'Record Dispatch' : 'Dispatch';
};
// Legacy / simple order with no lines: the lines are typed here and created with the dispatch (each ships in full).
function dispNewLineRowHTML() {
  return `<div class="disp-new-line" style="display:flex;gap:6px;margin-bottom:6px;flex-wrap:wrap;align-items:center;">
    <input class="dnl-desc" placeholder="Description" style="flex:3 1 200px;min-width:0;"><input class="dnl-qty" type="number" min="0" placeholder="Qty" style="flex:0 1 80px;">
    <input class="dnl-unit" placeholder="Unit" value="Nos" style="flex:0 1 80px;">${canSoAmt() ? '<input class="dnl-rate" type="number" min="0" placeholder="Rate (optional)" style="flex:0 1 120px;">' : ''}
    <button class="btn small red" type="button" onclick="this.closest('.disp-new-line').remove()">Remove</button></div>`;
}
window.dispAddNewLine = () => document.getElementById('disp-new-lines').insertAdjacentHTML('beforeend', dispNewLineRowHTML());
function readDispNewLines() {
  return [...document.querySelectorAll('#disp-new-lines .disp-new-line')].map(r => ({
    description: r.querySelector('.dnl-desc').value, quantity: Number(r.querySelector('.dnl-qty').value),
    unit: r.querySelector('.dnl-unit').value, ...(r.querySelector('.dnl-rate') ? { rate: r.querySelector('.dnl-rate').value } : {}),
  })).filter(l => l.description.trim() || l.quantity);
}
window.submitDispatch = async () => {
  let lines = DISPATCH_LINES.filter(l => l.dispatch_qty > 0).map(l => ({ sales_order_item_id: l.sales_order_item_id, quantity: l.dispatch_qty }));
  const pre = dispIsPreErp();
  const newLines = DISPATCH_LINES.length ? [] : readDispNewLines();
  if (pre && (!val('disp-pre-client') || !val('disp-pre-ref').trim())) { alert('Pick the customer and enter the old SO / PO reference.'); return; }
  if (!lines.length && !newLines.length) { alert(pre ? 'Add at least one line to dispatch.' : 'Pick a sales order and at least one line with quantity > 0.'); return; }
  const hist = document.getElementById('disp-hist') && document.getElementById('disp-hist').checked;
  if (hist && (!val('disp-hist-date') || !val('disp-hist-reason').trim())) { alert('Enter the dispatch date and the reason for recording this shipment.'); return; }
  try {
    await api('/sales/dispatches', { method: 'POST', body: JSON.stringify({
      ...(pre ? { pre_erp: true, client_id: val('disp-pre-client'), external_so_no: val('disp-pre-ref'), external_so_date: val('disp-pre-date') } : { sales_order_id: val('disp-so') }), vehicle_no: val('disp-vehicle'), transporter_name: val('disp-transporter'),
      eway_bill_no: val('disp-eway'), dispatch_notes: val('disp-notes'), lines, ...(newLines.length ? { new_lines: newLines } : {}),
      ...(hist ? { historical: true, dispatch_date: val('disp-hist-date'), historical_reason: val('disp-hist-reason'), challan_ref: val('disp-hist-ref') } : {}),
      ...(document.querySelectorAll('#disp-extra-trucks .disp-truck-row').length ? { trucks: [
        { vehicle_no: val('disp-vehicle'), transporter_name: val('disp-transporter'), eway_bill_no: val('disp-eway') },
        ...[...document.querySelectorAll('#disp-extra-trucks .disp-truck-row')].map(r => ({ vehicle_no: r.querySelector('.dt-vehicle').value, transporter_name: r.querySelector('.dt-transporter').value, eway_bill_no: r.querySelector('.dt-eway').value })),
      ] } : {}),
    })});
    alert(hist ? 'Historical dispatch recorded.' : 'Dispatch submitted for approval - Accounts, then Management.');
    navigate('fg-dispatches');
  } catch (e) { alert(e.message); }
};
window.toggleDispatchDetail = async (id) => {
  const row = document.getElementById(`disp-detail-row-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  const box = document.getElementById(`disp-detail-${id}`);
  box.innerHTML = '<p class="muted">Loading...</p>';
  const [{ dispatch, items }, atts] = await Promise.all([api(`/sales/dispatches/${id}`), api(`/attachments/fg_dispatch/${id}`)]);
  box.innerHTML = `
    <div class="panel">
      ${dispatch.payment_override_note ? `<p class="msg err">${esc(dispatch.payment_override_note)}</p>` : ''}
      ${dispatch.is_historical ? `<p class="muted"><b>Historical record</b> - already dispatched; no approval. Reason: ${esc(dispatch.historical_reason)}</p>` : ''}
      ${!['Cancelled', 'Rejected'].includes(dispatch.status) ? `<p><button class="btn small" type="button" onclick="openSendDispatchEmail(${id})">Send Email</button></p>` : ''}
      <p><b>Vehicle:</b> ${esc(dispatch.vehicle_no)||'-'} &nbsp; <b>Transporter:</b> ${esc(dispatch.transporter_name)||'-'} &nbsp; <b>E-Way Bill:</b> ${esc(dispatch.eway_bill_no)||'-'} &nbsp; <b>Invoice:</b> ${esc(dispatch.invoice_number)||'-'} &nbsp; <b>Insurance:</b> ${esc(dispatch.insurance_number)||'-'}</p>
      ${dispatchNotesHTML(dispatch.dispatch_notes)}
      ${dispatchStep2HTML(dispatch, atts)}
      ${tableHTML(['Description', 'Qty', 'Unit', 'HSN'], items, it => `<tr><td>${esc(it.description)}</td><td>${it.quantity}</td><td>${esc(it.unit)}</td><td>${esc(it.hsn_code)||'-'}</td></tr>`)}
    </div>`;
  lockDispatchUI(box);
};
// Send Email window (fg_dispatch_send workflow): chip inputs for To / CC / BCC, template picker, attachment choices.
window.openSendDispatchEmail = async (id) => {
  try {
    const d = await api(`/sales/dispatches/${id}/email-draft`);
    const hasDocs = d.bundle_documents.length > 0;
    openAppModal('Send Dispatch by Email', `
      ${['PendingApproval', 'InfoRequested'].includes(d.status) ? `<div class="msg err" style="margin-bottom:8px;">This dispatch is not approved yet (${esc(d.status)}). Check it before sending it to the client.</div>` : ''}
      ${d.last_emailed ? `<div class="muted" style="margin-bottom:8px;">Last emailed ${esc(fmtDMY(d.last_emailed.sent_at, true))} by ${esc(d.last_emailed.sent_by || '-')}</div>` : ''}
      <label>To</label>${emailChipsHTML('de-to', d.to)}
      <label>CC</label>${emailChipsHTML('de-cc', d.cc)}
      <label>BCC</label>${emailChipsHTML('de-bcc', d.bcc)}
      ${d.templates.length ? `<label>Template</label><select id="de-tpl" style="width:100%;" onchange="changeDispatchEmailTemplate(${id})"><option value="">Default</option>${d.templates.map(t => `<option value="${esc(t.key)}">${esc(t.label)}</option>`).join('')}</select>` : ''}
      <label>Subject</label><input id="de-subject" type="text" style="width:100%;" value="${esc(d.subject)}">
      <label>Message</label><textarea id="de-body" rows="8" style="width:100%;">${esc(d.body)}</textarea>
      <label style="display:flex;gap:6px;align-items:center;margin-top:6px;"><input id="de-challan" type="checkbox" checked style="width:auto;"> Attach Dispatch Challan <b>${esc(d.challan_name)}</b></label>
      <label style="display:flex;gap:6px;align-items:flex-start;margin-top:4px;"><input id="de-bundle" type="checkbox" ${hasDocs ? 'checked' : ''} style="width:auto;margin-top:3px;"> <span>Attach Customer Bundle <b>${esc(d.bundle_name)}</b><br><span class="muted">${hasDocs ? 'Includes: covering letter, ' + esc(d.bundle_documents.join(', ')) : 'Covering letter only - no E-Way Bill, Invoice, Transporter Receipt, Insurance or Packing List uploaded yet'}</span></span></label>
      <div id="de-err" class="msg err" style="display:none;margin-top:8px;"></div>
      <div style="margin-top:10px;display:flex;gap:8px;">
        <button id="de-send" class="btn" type="button" onclick="sendDispatchEmail(${id})">Send</button>
        <button class="btn outline" type="button" onclick="closeAppModal()">Cancel</button>
      </div>`);
  } catch (e) { alert(e.message); }
};
window.changeDispatchEmailTemplate = async (id) => {
  try {
    const d = await api(`/sales/dispatches/${id}/email-draft?template=${encodeURIComponent(document.getElementById('de-tpl').value)}`);
    document.getElementById('de-subject').value = d.subject; document.getElementById('de-body').value = d.body;
  } catch (e) { alert(e.message); }
};
window.sendDispatchEmail = async (id, confirmLarge) => {
  const btn = document.getElementById('de-send'), err = document.getElementById('de-err');
  btn.disabled = true; btn.textContent = 'Generating PDF & sending...'; err.style.display = 'none';
  try {
    await api(`/sales/dispatches/${id}/send-email`, { method: 'POST', body: JSON.stringify({
      to: emailChipsValue('de-to'), cc: emailChipsValue('de-cc'), bcc: emailChipsValue('de-bcc'),
      subject: document.getElementById('de-subject').value, body: document.getElementById('de-body').value,
      attach_challan: document.getElementById('de-challan').checked, attach_bundle: document.getElementById('de-bundle').checked, confirm_large_bundle: confirmLarge }) });
    closeAppModal();
    alert('Email sent.');
    if (document.getElementById('fg-dispatches-rows') && typeof PAGES !== 'undefined') navigate('fg-dispatches');
  } catch (e) {
    btn.disabled = false; btn.textContent = 'Send';
    if (e.data && e.data.needs_confirm) { if (confirm(e.message + '\n\nSend it anyway?')) return sendDispatchEmail(id, true); return; }
    err.textContent = e.message; err.style.display = '';
  }
};
window.downloadDispatchPdf = async (ev, id) => {
  ev.preventDefault();
  try {
    const res = await fetch(`/api/sales/dispatches/${id}/pdf`, { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Download failed'); }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    openOrDownloadBlob(await res.blob(), match ? match[1] : `dispatch-${id}.pdf`);
  } catch (e) { alert(e.message); }
  return false;
};
// GET-and-preview for the covering letter / envelope PDFs (auth header needed, so not a plain link).
window.downloadDispatchDoc = async (ev, id, kind) => {
  ev.preventDefault();
  try {
    const res = await fetch(`/api/sales/dispatches/${id}/${kind}`, { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Download failed'); }
    const skipped = res.headers.get('X-Bundle-Skipped');
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    openOrDownloadBlob(await res.blob(), match ? match[1] : `dispatch-${id}-${kind}.pdf`);
    const warn = res.headers.get('X-Bundle-Warning');
    if (skipped || warn) alert([warn, skipped && 'Customer bundle opened without: ' + skipped].filter(Boolean).join('\n'));
  } catch (e) { alert(e.message); }
  return false;
};
// ---- Step 2: Packing & Loading ----
const STEP2_LIMIT = 1024 * 1024;
const STEP2_KINDS = {
  packing_list_xlsx: { label: 'Packing List (Excel)', accept: '.xlsx,.xls,.csv', exts: ['xlsx', 'xls', 'csv'] },
  vehicle_photo: { label: 'Vehicle Pictures', accept: '.jpg,.jpeg,.png,.webp', exts: ['jpg', 'jpeg', 'png', 'webp'], image: true },
  weighment_receipt: { label: 'Weighment Receipt', accept: '.pdf,.jpg,.jpeg,.png,.webp', exts: ['pdf', 'jpg', 'jpeg', 'png', 'webp'], image: true },
};
const STEP2_MEASURES = [['load_length_mm', 'Total Length (mm)'], ['load_width_mm', 'Total Width (mm)'], ['load_height_mm', 'Total Height after loading (mm)'], ['load_weight_kg', 'Total Weight (kg)']];
const isImgFile = (a) => /\.(jpe?g|png|webp)$/i.test(a.file_path);
// Read-only view shared by the dispatch Details row and the My Approvals drilldown.
function dispatchStep2HTML(d, atts) {
  if ((d.trucks || []).length > 1) return dispatchMultiTruckHTML(d, atts);
  const by = (t) => atts.filter(a => a.document_type === t);
  const measures = STEP2_MEASURES.map(([k, l]) => `<b>${esc(l)}:</b> ${d[k] === null || d[k] === undefined ? '-' : esc(String(d[k]))}`).join(' &nbsp; ');
  const one = (t) => by(t).map(a => isImgFile(a)
    ? `<a href="${esc(a.file_path)}" target="_blank" rel="noopener"><img src="${esc(a.file_path)}" alt="" style="height:48px;vertical-align:middle;border:1px solid var(--border);border-radius:4px;margin-right:6px;">${esc(a.original_name)}</a>`
    : `<a href="${esc(a.file_path)}" target="_blank" rel="noopener" download>${esc(a.original_name)}</a>`).join('') || '<span class="muted">-</span>';
  const photos = by('vehicle_photo');
  return `<div class="disp-step2" style="margin:6px 0;font-size:13px;">
    <div><b>Packing &amp; Loading</b></div>
    <div style="margin:2px 0;">${measures}</div>
    <div><b>Packing List (Excel):</b> ${one('packing_list_xlsx')} &nbsp; <b>Weighment Receipt:</b> ${one('weighment_receipt')}</div>
    <details style="margin-top:4px;"><summary style="cursor:pointer;"><b>Vehicle Pictures (${photos.length})</b></summary>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;">${photos.map(a => `<a href="${esc(a.file_path)}" target="_blank" rel="noopener" title="${esc(a.original_name)}"><img src="${esc(a.file_path)}" alt="${esc(a.original_name)}" style="height:80px;border:1px solid var(--border);border-radius:4px;"></a>`).join('') || '<span class="muted">None uploaded</span>'}</div>
    </details></div>`;
}
// Dispatch with 2+ trucks: one block per truck (vehicle, LR, e-Way Bill, load, notes, photos, LR / e-Way Bill copies) + the per-dispatch files.
function dispatchMultiTruckHTML(d, atts) {
  const by = (t) => atts.filter(a => a.document_type === t);
  const link = (a) => isImgFile(a)
    ? `<a href="${esc(a.file_path)}" target="_blank" rel="noopener" title="${esc(a.original_name)}"><img src="${esc(a.file_path)}" alt="" style="height:56px;border:1px solid var(--border);border-radius:4px;margin:2px;"></a>`
    : `<a href="${esc(a.file_path)}" target="_blank" rel="noopener" download>${esc(a.original_name)}</a>`;
  const v = (x) => x === null || x === undefined || x === '' ? '-' : esc(String(x));
  const one = (t) => by(t).map(link).join(' ') || '<span class="muted">-</span>';
  return `<div class="disp-step2" style="margin:6px 0;font-size:13px;">
    <div><b>${d.trucks.length} trucks</b></div>
    ${d.trucks.map(t => {
      const files = t.files || [], photos = files.filter(f => f.document_type === 'vehicle_photo'), docs = files.filter(f => f.document_type !== 'vehicle_photo');
      return `<div style="border:1px solid var(--border);border-radius:6px;padding:8px 10px;margin:6px 0;">
        <div><b>Truck ${t.truck_seq}</b> &mdash; ${v(t.vehicle_no)} &nbsp; <b>Transporter:</b> ${v(t.transporter_name)} &nbsp; <b>Driver:</b> ${v(t.driver_name)} ${t.driver_phone ? '(' + esc(t.driver_phone) + ')' : ''}</div>
        <div><b>LR:</b> ${v(t.lr_no)}${t.lr_date ? ' / ' + esc(fmtDMY(t.lr_date)) : ''} &nbsp; <b>E-Way Bill:</b> ${v(t.eway_bill_no)}</div>
        <div>${STEP2_MEASURES.map(([k, l]) => `<b>${esc(l)}:</b> ${v(t[k])}`).join(' &nbsp; ')}</div>
        ${t.packing_notes ? `<div style="white-space:pre-wrap;"><b>Packing notes:</b> ${esc(t.packing_notes)}</div>` : ''}
        ${docs.length ? `<div><b>LR / E-Way Bill copies:</b> ${docs.map(link).join(' ')}</div>` : ''}
        <details style="margin-top:4px;"><summary style="cursor:pointer;"><b>Vehicle Pictures (${photos.length})</b></summary><div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">${photos.map(link).join('')}</div></details>
      </div>`;
    }).join('')}
    <div><b>Packing List (Excel):</b> ${one('packing_list_xlsx')} &nbsp; <b>Weighment Receipt:</b> ${one('weighment_receipt')}</div></div>`;
}
// Pre-upload check. Images up to 15 MB are sent and shrunk to 1 MB by the server; everything else must already fit.
function step2FileCheck(kind, file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (!kind.exts.includes(ext)) return `${file.name}: only ${kind.exts.map(x => '.' + x).join(', ')} files are accepted.`;
  if (file.size > STEP2_LIMIT && !(kind.image && ext !== 'pdf' && file.size <= 15 * STEP2_LIMIT)) {
    return `${file.name} is ${(file.size / STEP2_LIMIT).toFixed(1)} MB - the limit is 1 MB. Reduce the file size and try again.`;
  }
  return '';
}
async function renderPackingLoading(id) {
  const box = document.getElementById('pl-body');
  if (!box) return;
  const [{ dispatch: d }, atts] = await Promise.all([api(`/sales/dispatches/${id}`), api(`/attachments/fg_dispatch/${id}`)]);
  const by = (t) => atts.filter(a => a.document_type === t);
  const fileRow = (a, onRemove) => `<div style="display:flex;gap:8px;align-items:center;font-size:13px;margin:3px 0;">
        ${isImgFile(a) ? `<img src="${esc(a.file_path)}" alt="" style="height:40px;border:1px solid var(--border);border-radius:4px;">` : ''}
        <a href="${esc(a.file_path)}" target="_blank" rel="noopener" download>${esc(a.original_name)}</a>
        <button class="btn small outline" type="button" onclick="${onRemove}">Remove</button></div>`;
  const slot = (tag, multi, truckId, list) => {
    const k = STEP2_KINDS[tag];
    list = list || by(tag);
    return `<div style="padding:10px 0;border-bottom:1px solid var(--border);">
      <label>${k.label} <span class="muted">(max 1 MB${k.image ? '; large photos are shrunk automatically' : ''}${multi ? '; up to 10 per truck' : ''})</span></label>
      ${list.map(a => fileRow(a, `removeStep2File(${id}, ${a.id})`)).join('') || '<div class="muted" style="font-size:13px;">No file yet</div>'}
      <label class="btn small outline" style="display:inline-block;margin:4px 0 0;cursor:pointer;">${list.length && !multi ? 'Replace' : multi ? 'Add Photos' : 'Upload'}
        <input type="file" accept="${k.accept}" ${multi ? 'multiple' : ''} style="display:none;" onchange="uploadStep2Files(${id}, '${tag}', this, ${truckId || 0})"></label>
      <div id="pl-msg-${tag}-${truckId || 0}" style="font-size:12px;color:var(--red);"></div></div>`;
  };
  const trucks = d.trucks || [];
  const card = (t, i) => `<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><b>Truck ${t.truck_seq}${t.vehicle_no ? ' &mdash; ' + esc(t.vehicle_no) : ''}</b>
        ${i > 0 ? `<button class="btn small red" type="button" onclick="removeDispatchTruck(${id}, ${t.id})">Remove Truck</button>` : ''}</div>
      <div class="form-grid" style="margin-bottom:6px;">
        ${STEP2_MEASURES.map(([k, l]) => `<div><label>${l}</label><input id="pl-${t.id}-${k}" type="number" min="0" step="any" value="${t[k] === null || t[k] === undefined ? '' : esc(t[k])}"></div>`).join('')}
        <div style="grid-column:1/-1;"><label>Packing notes / items on this truck</label><textarea id="pl-${t.id}-notes" rows="2" maxlength="1000" style="width:100%;box-sizing:border-box;">${esc(t.packing_notes || '')}</textarea></div>
      </div>
      <div class="hig-savebar" style="margin-bottom:6px;"><button type="button" class="btn" id="pl-save-${t.id}" onclick="saveLoadingDetails(${id}, ${t.id})">Save Truck ${t.truck_seq}</button></div>
      ${slot('vehicle_photo', true, t.id, (t.files || []).filter(f => f.document_type === 'vehicle_photo'))}
    </div>`;
  box.innerHTML = trucks.map(card).join('') +
    (trucks.length < 10 ? `<div style="margin:0 0 10px;"><button type="button" class="btn small outline" onclick="addDispatchTruck(${id})">+ Add Truck</button></div>` : '') +
    `<div style="margin-top:6px;"><b>Whole dispatch</b></div>${slot('packing_list_xlsx', false, 0)}${slot('weighment_receipt', false, 0)}`;
}
window.openPackingLoading = (id, dispatchNo) => {
  openAppModal('Step 2: Packing & Loading - ' + dispatchNo, `<p class="muted">Files upload as soon as you pick them. Measurements and notes are saved per truck with its button. All files are limited to 1 MB.</p><div id="pl-body"><p class="muted">Loading...</p></div>`);
  renderPackingLoading(id).catch(e => alert(e.message));
};
window.saveLoadingDetails = async (id, truckId) => {
  try {
    const body = { truck_id: truckId };
    STEP2_MEASURES.forEach(([k]) => { body[k] = val(`pl-${truckId}-${k}`); });
    body.packing_notes = val(`pl-${truckId}-notes`);
    await api(`/sales/dispatches/${id}/loading-details`, { method: 'POST', body: JSON.stringify(body) });
    const btn = document.getElementById('pl-save-' + truckId);
    if (btn) { const t = btn.textContent; btn.textContent = 'Saved ✓'; setTimeout(() => { if (btn.isConnected) btn.textContent = t; }, 1500); }
  } catch (e) { alert(e.message); }
};
window.addDispatchTruck = async (id) => {
  try { await api(`/sales/dispatches/${id}/trucks`, { method: 'POST', body: '{}' }); await renderPackingLoading(id); }
  catch (e) { alert(e.message); }
};
window.removeDispatchTruck = async (id, truckId) => {
  if (!confirm('Remove this truck and its photos / documents?')) return;
  try { await api(`/sales/dispatches/${id}/trucks/${truckId}`, { method: 'DELETE' }); await renderPackingLoading(id); }
  catch (e) { alert(e.message); }
};
window.uploadStep2Files = async (id, tag, input, truckId) => {
  const files = [...input.files];
  input.value = '';
  const errs = [];
  for (const f of files) {
    const bad = step2FileCheck(STEP2_KINDS[tag], f);
    if (bad) { errs.push(bad); continue; }
    try {
      const fd = new FormData(); fd.append('file', f);
      await apiUpload(`/sales/dispatches/${id}/step2-files/${tag}${truckId ? '?truck_id=' + truckId : ''}`, fd, 'POST');
    } catch (e) { errs.push(f.name + ': ' + e.message); }
  }
  await renderPackingLoading(id);
  const m = document.getElementById(`pl-msg-${tag}-${truckId || 0}`);
  if (m) m.innerHTML = errs.map(esc).join('<br>');
};
window.removeStep2File = async (id, attId) => {
  if (!confirm('Remove this file?')) return;
  try { await api(`/sales/dispatches/${id}/step2-files/${attId}`, { method: 'DELETE' }); await renderPackingLoading(id); }
  catch (e) { alert(e.message); }
};
// Per-dispatch paperwork (invoice, insurance, final packing list); LR copy and e-Way Bill are per truck below.
const DISPATCH_DOC_SLOTS = [
  { tag: 'invoice_file', btn: 'Upload Invoice PDF', fields: [['udi-invoice', 'Invoice Number', 'invoice_number']] },
  { tag: 'insurance_file', btn: 'Upload Insurance Copy', fields: [['udi-insurance', 'Insurance Number', 'insurance_number']] },
  { tag: 'packing_list_file', btn: 'Upload Final Packing List', fields: [] },
];
function dispatchDocStatusHTML(a) {
  return a ? `<span style="color:var(--green);font-weight:600;">&#10003; ${esc(a.original_name)}</span>` : '<span class="muted">No file yet</span>';
}
const UDI_FIELDS = [['vehicle_no', 'Vehicle No'], ['transporter_name', 'Transporter'], ['driver_name', 'Driver Name'], ['driver_phone', 'Driver Phone'], ['lr_no', 'LR No'], ['lr_date', 'LR Date', 'date'], ['eway_bill_no', 'E-Way Bill No']];
window.openUpdateDispatchInfo = async (id, dispatchNo) => {
  try {
    const [{ dispatch: d }, atts] = await Promise.all([api(`/sales/dispatches/${id}`), api(`/attachments/fg_dispatch/${id}`)]);
    const trucks = d.trucks || [];
    const latest = (tag) => atts.filter(a => a.document_type === tag && !a.truck_id)[0]; // list is newest first
    const upload = (tag, btn, truckId, cur) => `<div style="display:flex;flex-direction:column;gap:4px;">
          <label class="btn small outline" style="display:block;text-align:center;margin:0 0 4px;cursor:pointer;">${btn}
            <input type="file" accept="application/pdf,image/*" style="display:none;" onchange="uploadDispatchDoc(${id}, '${tag}', this, ${truckId || 0})"></label>
          <div id="udi-ok-${tag}-${truckId || 0}" style="font-size:12px;word-break:break-all;">${dispatchDocStatusHTML(cur)}</div></div>`;
    const truckCard = (t, i) => {
      const fl = (tag) => (t.files || []).filter(f => f.document_type === tag).pop();
      return `<div class="udi-truck" data-truck-id="${t.id}" style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><b class="udi-title">Truck ${t.truck_seq}</b>
          ${i > 0 ? `<button class="btn small red" type="button" onclick="removeInfoTruck(${id}, ${t.id}, this)">Remove Truck</button>` : ''}</div>
        <div class="form-grid" style="margin:0 0 8px;">${UDI_FIELDS.map(([k, l, ty]) => `<div><label>${l}</label><input id="udi-t${t.id}-${k}" ${ty ? `type="${ty}"` : ''} value="${esc(t[k] || '')}"></div>`).join('')}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">${upload('transporter_receipt_file', 'Upload LR Copy', t.id, fl('transporter_receipt_file'))}${upload('eway_bill_file', 'Upload E-Way Bill PDF', t.id, fl('eway_bill_file'))}</div>
      </div>`;
    };
    const row = (slot) => `
      <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,200px);gap:12px 14px;align-items:end;padding:10px 0;border-bottom:1px solid var(--border);">
        <div class="form-grid" style="margin:0;">
          ${slot.fields.map(([fid, label, key]) => `<div><label>${label}</label><input id="${fid}" value="${esc(d[key])}"></div>`).join('') || `<div><label>Final Packing List</label><span class="muted">Document only</span></div>`}
        </div>
        ${upload(slot.tag, slot.btn, 0, latest(slot.tag))}
      </div>`;
    window.__UDI_TRUCK_IDS = trucks.map(t => t.id);
    window.__UDI_DRAFTS = []; window.__UDI_DRAFT_SEQ = 0;
    openAppModal('Update Dispatch Info - ' + dispatchNo, `
      <p class="muted">Documents for a saved truck upload as soon as you pick them (a new file replaces the previous one for that slot and truck). A truck added here with + Add Truck is created, with its files, when you press Save.</p>
      <div id="udi-trucks">${trucks.map(truckCard).join('')}</div>
      ${isMfgDispatchOnly() ? '' : `<div style="margin:0 0 10px;"><button type="button" class="btn small outline" id="udi-add-truck" onclick="addInfoTruck()">+ Add Truck</button> <span id="udi-cap-note" class="muted" style="font-size:12px;"></span></div>`}
      ${DISPATCH_DOC_SLOTS.map(row).join('')}
      ${dispatchNotesFieldHTML('udi-notes', d.dispatch_notes)}
      <div class="hig-savebar"><button type="button" class="btn" id="udi-save" onclick="saveDispatchInfo(${id})">Save</button></div>`);
    udiRefreshTrucks();
  } catch (e) { alert(e.message); }
};
// Renumber the cards and enforce the 10-truck cap on the + Add Truck button.
function udiRefreshTrucks() {
  const cards = [...document.querySelectorAll('#udi-trucks .udi-truck')];
  cards.forEach((c, i) => { c.querySelector('.udi-title').textContent = `Truck ${i + 1}${c.dataset.draft ? ' (new - saved with the Save button)' : ''}`; });
  const btn = document.getElementById('udi-add-truck');
  if (btn) { btn.disabled = cards.length >= 10; document.getElementById('udi-cap-note').textContent = cards.length >= 10 ? 'Maximum of 10 trucks reached.' : ''; }
}
// A new truck card is only a form until Save: nothing is sent, and the other trucks' typed values stay where they are.
window.addInfoTruck = () => {
  if (document.querySelectorAll('#udi-trucks .udi-truck').length >= 10) return;
  const k = ++window.__UDI_DRAFT_SEQ;
  window.__UDI_DRAFTS.push(k);
  const fileBox = (key, btn) => `<div style="display:flex;flex-direction:column;gap:4px;"><label class="btn small outline" style="display:block;text-align:center;margin:0 0 4px;cursor:pointer;">${btn}
      <input type="file" id="udi-n${k}-${key}" accept="application/pdf,image/*" style="display:none;" onchange="document.getElementById('udi-n${k}-${key}-name').textContent = this.files[0] ? this.files[0].name + ' (uploads on Save)' : ''"></label>
      <div id="udi-n${k}-${key}-name" class="muted" style="font-size:12px;word-break:break-all;"></div></div>`;
  const div = document.createElement('div');
  div.className = 'udi-truck'; div.dataset.draft = k;
  div.style.cssText = 'border:1px dashed var(--border);border-radius:8px;padding:10px 12px;margin-bottom:10px;';
  div.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><b class="udi-title"></b>
      <button class="btn small red" type="button" onclick="removeInfoTruck(0, 0, this)">Remove</button></div>
    <div class="form-grid" style="margin:0 0 8px;">${UDI_FIELDS.map(([key, l, ty]) => `<div><label>${l}</label><input id="udi-n${k}-${key}" ${ty ? `type="${ty}"` : ''}></div>`).join('')}</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">${fileBox('lrfile', 'Upload LR Copy')}${fileBox('ewfile', 'Upload E-Way Bill PDF')}</div>`;
  document.getElementById('udi-trucks').appendChild(div);
  udiRefreshTrucks();
  div.querySelector('input').focus();
};
// Removes a card without touching what is typed in the others. A saved truck is deleted on the server first (its files go with it).
window.removeInfoTruck = async (id, truckId, btn) => {
  const card = btn.closest('.udi-truck');
  if (card.dataset.draft) {
    window.__UDI_DRAFTS = window.__UDI_DRAFTS.filter(k => String(k) !== card.dataset.draft);
    card.remove(); udiRefreshTrucks(); return;
  }
  if (!confirm('Remove this truck and its documents?')) return;
  try {
    await api(`/sales/dispatches/${id}/trucks/${truckId}`, { method: 'DELETE' });
    window.__UDI_TRUCK_IDS = window.__UDI_TRUCK_IDS.filter(x => x !== truckId);
    card.remove(); udiRefreshTrucks();
  } catch (e) { alert(e.message); }
};
window.uploadDispatchDoc = async (id, tag, input, truckId) => {
  const file = input.files[0];
  if (!file) return;
  const status = document.getElementById(`udi-ok-${tag}-${truckId || 0}`);
  status.innerHTML = '<span class="muted">Uploading...</span>';
  try {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('document_type', tag);
    if (truckId) fd.append('truck_id', truckId);
    await apiUpload(`/attachments/fg_dispatch/${id}`, fd, 'POST');
    status.innerHTML = dispatchDocStatusHTML({ original_name: file.name });
  } catch (e) {
    status.innerHTML = `<span style="color:var(--red);">${esc(e.message)}</span>`;
  }
  input.value = '';
};
function dispatchInfoPayload() {
  const keys = UDI_FIELDS.map(f => f[0]);
  const saved = (window.__UDI_TRUCK_IDS || []).map(tid => Object.fromEntries([['id', tid], ...keys.map(k => [k, val(`udi-t${tid}-${k}`)])]));
  // new cards, in the order they appear on screen (that order is how the server's created ids are matched back to their files)
  const drafts = [...document.querySelectorAll('#udi-trucks .udi-truck[data-draft]')].map(c => Object.fromEntries(keys.map(k => [k, val(`udi-n${c.dataset.draft}-${k}`)])));
  return { invoice_number: val('udi-invoice'), insurance_number: val('udi-insurance'), dispatch_notes: val('udi-notes'), trucks: [...saved, ...drafts] };
}
window.saveDispatchInfo = async (id) => {
  try {
    const r = await api(`/sales/dispatches/${id}/finalize-logistics`, { method: 'POST', body: JSON.stringify(dispatchInfoPayload()) });
    // the new trucks exist now: send their chosen LR / e-Way Bill files
    const draftKeys = [...document.querySelectorAll('#udi-trucks .udi-truck[data-draft]')].map(c => c.dataset.draft);
    const failed = [];
    for (let i = 0; i < draftKeys.length; i++) {
      const tid = (r.created || [])[i];
      for (const [key, tag] of [['lrfile', 'transporter_receipt_file'], ['ewfile', 'eway_bill_file']]) {
        const f = document.getElementById(`udi-n${draftKeys[i]}-${key}`).files[0];
        if (!f || !tid) continue;
        try { const fd = new FormData(); fd.append('file', f); fd.append('document_type', tag); fd.append('truck_id', tid); await apiUpload(`/attachments/fg_dispatch/${id}`, fd, 'POST'); }
        catch (e) { failed.push(`Truck ${(window.__UDI_TRUCK_IDS || []).length + i + 1} ${f.name}: ${e.message}`); }
      }
    }
    if (failed.length) { alert('Saved, but some files did not upload - add them again from Update Dispatch Info:\n' + failed.join('\n')); navigate('fg-dispatches'); closeAppModal(); return; }
    confirmSavedThenClose('udi-save', 'fg-dispatches');
  } catch (e) { alert(e.message); }
};
window.openRequestVehicle = async (id, dispatchNo) => {
  let n = 1;
  try { n = Math.max(1, ((await api(`/sales/dispatches/${id}`)).dispatch.trucks || []).length); } catch (e) { /* default 1 */ }
  openAppModal('Request Vehicle - ' + dispatchNo, `
    <div class="form-grid"><div><label>Date of Pick-up to be Arranged</label><input id="rv-date" type="date"></div>
      <div><label>Number of vehicles required (1-10)</label><input id="rv-count" type="number" min="1" max="10" value="${n}" oninput="rvRenderRows()"></div></div>
    <div id="rv-rows"></div>
    <div class="hig-savebar"><button type="button" class="btn" onclick="submitRequestVehicle(${id})">Generate Request</button></div>`);
  rvRenderRows();
};
// Per-vehicle type / notes rows (only when 2+ vehicles); typed values survive a count change.
window.rvRenderRows = () => {
  const box = document.getElementById('rv-rows');
  const n = Math.min(10, Math.max(1, parseInt(val('rv-count'), 10) || 1));
  const old = [...box.querySelectorAll('.rv-row')].map(r => [r.querySelector('.rv-type').value, r.querySelector('.rv-notes').value]);
  box.innerHTML = n < 2 ? '' : Array.from({ length: n }, (_, i) => `<div class="rv-row form-grid" style="border-top:1px dashed var(--border);padding-top:8px;margin-top:8px;">
    <div><label>Vehicle ${i + 1} - Type / Capacity</label><input class="rv-type" maxlength="120" placeholder="e.g. 32 ft container" value="${esc((old[i] || [])[0] || '')}"></div>
    <div><label>Notes</label><input class="rv-notes" maxlength="500" value="${esc((old[i] || [])[1] || '')}"></div></div>`).join('');
};
window.submitRequestVehicle = async (id) => {
  const pickupDate = val('rv-date');
  if (!pickupDate) { alert('Pick the date of pick-up to be arranged.'); return; }
  const n = parseInt(val('rv-count'), 10) || 1;
  if (n < 1 || n > 10) { alert('Vehicles required must be between 1 and 10.'); return; }
  const vehicles = n < 2 ? [] : [...document.querySelectorAll('#rv-rows .rv-row')].map(r => ({ type: r.querySelector('.rv-type').value, notes: r.querySelector('.rv-notes').value }));
  try {
    const res = await fetch(`/api/sales/dispatches/${id}/request-vehicle`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify({ pickupDate, vehicles }) });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Request failed'); }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    openOrDownloadBlob(await res.blob(), match ? match[1] : `vehicle-request-${id}.pdf`);
  } catch (e) { alert(e.message); }
};
window.cancelDispatch = async (id) => {
  if (!confirm('Cancel this dispatch? This cannot be undone.')) return;
  try { await api(`/sales/dispatches/${id}/cancel`, { method: 'POST', body: '{}' }); navigate('fg-dispatches'); }
  catch (e) { alert(e.message); }
};

// Admin-only (the server enforces it): hard-delete a dispatch in ANY status. The modal shows what goes; a refusal from the server
// (a Sale Rejection MRN / Sales Return / linked invoice still points at it) stays inside the modal.
window.openDeleteDispatch = async (id) => {
  let b;
  try { b = await api(`/sales/dispatches/${id}`); } catch (e) { alert(e.message); return; }
  const d = b.dispatch;
  openAppModal('Delete Dispatch - ' + esc(d.dispatch_no), `
    <p class="msg err" style="display:block;">This permanently removes the dispatch, its lines, its approval history and its uploaded-document records. It cannot be undone, and the number ${esc(d.dispatch_no)} is not reused.</p>
    <div class="disp-del-facts">
      <span class="muted">Dispatch</span><span>${esc(d.dispatch_no)}</span>
      <span class="muted">Sales Order</span><span>${esc(d.order_no)}</span>
      <span class="muted">Date</span><span>${fmtDMY(d.dispatch_date)}</span>
      <span class="muted">Status</span><span>${badge(d.status)}</span>
      <span class="muted">Vehicle / Transporter</span><span>${esc(d.vehicle_no) || '-'} / ${esc(d.transporter_name) || '-'}</span>
      <span class="muted">Lines</span><span>${b.items.map(i => `${esc(i.description)} &times; ${fmt(i.quantity)}${i.unit ? ' ' + esc(i.unit) : ''}`).join('<br>') || '-'}</span>
    </div>
    <p class="muted">The order's status is recalculated from the dispatches that remain${d.status === 'Dispatched' ? ', and its Packing / Shipping job cards are reopened if no other approved dispatch covers the order' : ''}. The change is recorded in the order's History.</p>
    <div id="dd-err" class="msg err" style="display:none;"></div>
    <div class="hig-savebar">
      <button class="btn red" id="dd-confirm" type="button" onclick="confirmDeleteDispatch(${id})">Delete Dispatch</button>
      <button class="btn outline" type="button" onclick="closeAppModal()">Cancel</button>
    </div>`);
};
window.confirmDeleteDispatch = async (id) => {
  const err = document.getElementById('dd-err'), btn = document.getElementById('dd-confirm');
  err.style.display = 'none'; btn.disabled = true;
  try { await api(`/sales/dispatches/${id}`, { method: 'DELETE' }); closeAppModal(); navigate('fg-dispatches'); }
  catch (e) { err.textContent = e.message; err.style.display = 'block'; btn.disabled = false; }
};

// ---- Sale Rejection MRN ----
const MRN_DISPOSITIONS = ['Rework', 'Scrap', 'ReturnToStock'];
let MRN_LINES = [];
window.loadRejectableLines = async () => {
  const dispId = val('mrn-dispatch');
  MRN_LINES = [];
  if (!dispId) { renderMrnLines(); return; }
  const lines = await api(`/sales/dispatches/${dispId}/rejectable-lines`);
  MRN_LINES = lines.map(l => ({ fg_dispatch_item_id: l.id, description: l.description, unit: l.unit, rejectable_qty: l.rejectable_qty, quantity_rejected: l.rejectable_qty }));
  renderMrnLines();
};
function renderMrnLines() {
  const el = document.getElementById('mrn-lines');
  if (!el) return;
  if (!MRN_LINES.length) { el.innerHTML = '<p class="muted">Pick a Dispatched shipment with rejectable lines.</p>'; return; }
  el.innerHTML = tableHTML(['Line', 'Rejectable Qty', 'Qty Rejected', 'Unit'], MRN_LINES, (l, i) => `
    <tr><td>${esc(l.description)}</td><td>${l.rejectable_qty}</td>
    <td><input type="number" value="${l.quantity_rejected}" max="${l.rejectable_qty}" onchange="MRN_LINES[${i}].quantity_rejected=Number(this.value)"></td>
    <td>${esc(l.unit)}</td></tr>`);
}
PAGES['sale-rejection-mrns'] = async (el) => {
  const [dispatches, mrns] = await Promise.all([api('/sales/dispatches'), api('/sales/mrns')]);
  const dispatchedOnes = dispatches.filter(d => d.status === 'Dispatched' && !d.is_pre_erp);
  el.innerHTML = `
    <div class="panel"><h3>New Sale Rejection MRN</h3>
      <div class="form-grid">
        <div><label>Dispatch</label><select id="mrn-dispatch" onchange="loadRejectableLines()"><option value="">- Select -</option>${dispatchedOnes.map(d => `<option value="${d.id}">${esc(d.dispatch_no)} - ${esc(d.order_no)} (${esc(d.client_name)})</option>`).join('')}</select></div>
        <div><label>Reason</label><select id="mrn-reason"><option>Quality Issue</option><option>Wrong Specification</option><option>Damaged in Transit</option><option>Customer Cancelled</option><option>Other</option></select></div>
        <div><label>Disposition</label><select id="mrn-disposition">${MRN_DISPOSITIONS.map(d => `<option>${d}</option>`).join('')}</select></div>
      </div>
      <div><label>Description / Notes</label><textarea id="mrn-desc" rows="2"></textarea></div>
      <div id="mrn-lines"><p class="muted">Pick a Dispatched shipment with rejectable lines.</p></div>
      <div class="hig-savebar"><button type="button" class="btn" onclick="submitMrn()">Raise MRN</button></div>
    </div>
    ${collapsiblePanel('mrns-list', `Sale Rejection MRNs (${mrns.length})`, `
      ${tableHTML(['MRN No', 'Dispatch', 'Order', 'Client', 'Disposition', 'Status', 'Resolution', ''], mrns, m => `
        <tr><td>${esc(m.mrn_no)}</td><td>${esc(m.dispatch_no)}</td><td>${esc(m.order_no)}</td><td>${esc(m.client_name)}</td><td>${esc(m.disposition)}</td>
        <td>${badge(m.status)}</td><td>${esc(m.resolution)}</td>
        <td>${actionButtonsCell(`
          <button class="btn small outline" type="button" onclick="toggleMrnDetail(${m.id})">Details</button>
          ${m.status === 'Approved' && m.resolution === 'Unresolved' ? `
            <button class="btn small outline" type="button" onclick="resolveMrnCreditNote(${m.id})">Generate Credit Note</button>
            <button class="btn small outline" type="button" onclick="resolveMrnFoc(${m.id})">Create FOC Replacement</button>` : ''}
          ${['PendingApproval','InfoRequested'].includes(m.status) ? `<button class="btn small red" type="button" onclick="cancelMrn(${m.id})">Cancel</button>` : ''}
        `)}</td></tr>
        <tr id="mrn-detail-row-${m.id}" style="display:none;"><td colspan="8"><div id="mrn-detail-${m.id}"></div></td></tr>`)}
    `)}`;
};
window.submitMrn = async () => {
  const lines = MRN_LINES.filter(l => l.quantity_rejected > 0).map(l => ({ fg_dispatch_item_id: l.fg_dispatch_item_id, quantity_rejected: l.quantity_rejected }));
  if (!lines.length) { alert('Pick a dispatch and at least one line with quantity > 0.'); return; }
  try {
    await api('/sales/mrns', { method: 'POST', body: JSON.stringify({
      fg_dispatch_id: val('mrn-dispatch'), reason: val('mrn-reason'), description: val('mrn-desc'), disposition: val('mrn-disposition'), lines,
    })});
    alert('MRN raised - submitted for Sales HOD approval.');
    navigate('sale-rejection-mrns');
  } catch (e) { alert(e.message); }
};
window.toggleMrnDetail = async (id) => {
  const row = document.getElementById(`mrn-detail-row-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  const box = document.getElementById(`mrn-detail-${id}`);
  box.innerHTML = '<p class="muted">Loading...</p>';
  const { mrn, items, creditNote, focRequest } = await api(`/sales/mrns/${id}`);
  box.innerHTML = `
    <div style="padding:10px;background:#f9f9f9;border-radius:6px;">
      <p style="font-size:13px;"><b>Reason:</b> ${esc(mrn.reason)||'-'} &nbsp; <b>Disposition:</b> ${esc(mrn.disposition)}</p>
      ${mrn.description ? `<p style="font-size:13px;">${esc(mrn.description)}</p>` : ''}
      ${tableHTML(['Description', 'Qty Rejected', 'Unit', 'Rate (₹)'], items, it => `<tr><td>${esc(it.description)}</td><td>${it.quantity_rejected}</td><td>${esc(it.unit)}</td><td>${soAmt(it.rate)}</td></tr>`)}
      ${creditNote ? `<p style="font-size:13px;"><b>Credit Note:</b> ${esc(creditNote.credit_note_no)} - ${soAmt(creditNote.total_value)}</p>` : ''}
      ${focRequest ? `<p style="font-size:13px;"><b>FOC Replacement:</b> ${esc(focRequest.foc_no)} (${esc(focRequest.status)})</p>` : ''}
    </div>`;
};
window.resolveMrnCreditNote = async (id) => {
  if (!confirm('Generate a Sales Credit Note for this MRN?')) return;
  try { await api(`/sales/mrns/${id}/resolve-credit-note`, { method: 'POST', body: '{}' }); navigate('sale-rejection-mrns'); }
  catch (e) { alert(e.message); }
};
window.resolveMrnFoc = async (id) => {
  if (!confirm('Create a replacement FOC request for this MRN? It will need its own FOC approval.')) return;
  try { await api(`/sales/mrns/${id}/resolve-foc`, { method: 'POST', body: '{}' }); navigate('sale-rejection-mrns'); }
  catch (e) { alert(e.message); }
};
window.cancelMrn = async (id) => {
  if (!confirm('Cancel this MRN? This cannot be undone.')) return;
  try { await api(`/sales/mrns/${id}/cancel`, { method: 'POST', body: '{}' }); navigate('sale-rejection-mrns'); }
  catch (e) { alert(e.message); }
};

// ---- Sales Return ----
// A customer sending goods back - standalone or optionally linked to a Sale
// Rejection MRN for context (not MRN-only, per the owner's locked answer).
// Draft -> PendingApproval (Store HOD confirms physical receipt) -> Approved,
// at which point a 'Good' line credits real stock and a paperwork-only Sales
// Return Challan is auto-generated server-side (no GST - that stays on the
// separate Sales Credit Note path).
let SR_RETURN_LINES = [];
const SR_RETURN_GRID_COLS = 'minmax(220px,2fr) 90px 90px 130px 44px';
function renderSalesReturnLines() {
  const el = document.getElementById('sr-return-lines');
  if (!el) return;
  el.innerHTML = gridLineTableHTML(SR_RETURN_GRID_COLS, ['Item Description', 'Quantity', 'Unit', 'Condition', ''], SR_RETURN_LINES, (l, i) => `
      <div><input value="${esc(l.item_text||'')}" placeholder="What's coming back" onchange="SR_RETURN_LINES[${i}].item_text=this.value"></div>
      <div><input type="number" value="${l.quantity}" onchange="SR_RETURN_LINES[${i}].quantity=Number(this.value)"></div>
      <div><input value="${esc(l.unit||'Nos')}" onchange="SR_RETURN_LINES[${i}].unit=this.value"></div>
      <div><select onchange="SR_RETURN_LINES[${i}].condition_status=this.value"><option ${l.condition_status==='Good'?'selected':''}>Good</option><option ${l.condition_status==='Damaged'?'selected':''}>Damaged</option><option ${l.condition_status==='Repair'?'selected':''}>Repair</option></select></div>
      <div>${SR_RETURN_LINES.length > 1 ? `<button class="btn small outline" type="button" onclick="SR_RETURN_LINES.splice(${i},1);renderSalesReturnLines()">✕</button>` : ''}</div>`);
}
window.addSalesReturnLine = () => { SR_RETURN_LINES.push({ item_text: '', quantity: 1, unit: 'Nos', condition_status: 'Good' }); renderSalesReturnLines(); };
PAGES['sales-returns'] = async (el) => {
  const [returns, clients, orders] = await Promise.all([api('/sales/returns'), api('/masters/clients'), api('/sales/orders')]);
  SR_RETURN_LINES = [{ item_text: '', quantity: 1, unit: 'Nos', condition_status: 'Good' }];
  el.innerHTML = `
    <div class="panel"><h3>New Sales Return</h3>
      <div class="form-grid">
        <div><label>Customer</label>${clientPickerHTML('sr-client', clients, '', 'Select customer')}</div>
        <div><label>Linked Sales Order (optional)</label><select id="sr-order"><option value="">-- None --</option>${orders.map(o => `<option value="${o.id}">${esc(o.order_no)} - ${esc(o.client_name)}</option>`).join('')}</select></div>
      </div>
      <div><label>Reason</label><input id="sr-reason" placeholder="Why these goods are coming back"></div>
      <h4>Returned Line Items</h4>
      <div id="sr-return-lines"></div>
      <div class="hig-actions"><button class="btn small outline" type="button" onclick="addSalesReturnLine()">+ Add Line Item</button></div>
      <div class="hig-savebar"><button type="button" class="btn" onclick="createSalesReturn()">Save Return</button></div>
      <div class="muted">Saved as Draft - freely editable until you submit for the Store HOD's approval, which is what actually credits stock for a Good-condition line.</div>
    </div>
    ${collapsiblePanel('sales-returns-list', `Sales Returns (${returns.length})`, `
      ${tableHTML(['Return No', 'Customer', 'Linked Order', 'Linked MRN', 'Lines', 'Status', ''], returns, r => `
        <tr><td>${esc(r.return_no)}</td><td>${esc(r.client_name)}</td><td>${esc(r.order_no)||'-'}</td><td>${esc(r.mrn_no)||'-'}</td><td>${r.line_count}</td>
        <td>${badge(r.status)}</td>
        <td>${actionButtonsCell(`
          <button class="btn small outline" type="button" onclick="toggleSalesReturnDetail(${r.id})">Details</button>
          ${r.status === 'Draft' ? `<button class="btn small" type="button" onclick="submitSalesReturn(${r.id})">Submit for Approval</button>` : ''}
          ${['Draft','PendingApproval','InfoRequested'].includes(r.status) ? `<button class="btn small red" type="button" onclick="cancelSalesReturn(${r.id})">Cancel</button>` : ''}
        `)}</td></tr>
        <tr id="sr-detail-row-${r.id}" style="display:none;"><td colspan="7"><div id="sr-detail-${r.id}"></div></td></tr>`)}
    `)}`;
  renderSalesReturnLines();
};
window.createSalesReturn = async () => {
  const lines = SR_RETURN_LINES.filter(l => l.item_text && l.quantity > 0);
  if (!lines.length) { alert('Add at least one line with a description and quantity > 0.'); return; }
  try {
    await api('/sales/returns', { method: 'POST', body: JSON.stringify({
      client_id: val('sr-client'), sales_order_id: val('sr-order') || null, reason: val('sr-reason'), lines,
    })});
    navigate('sales-returns');
  } catch (e) { alert(e.message); }
};
window.toggleSalesReturnDetail = async (id) => {
  const row = document.getElementById(`sr-detail-row-${id}`);
  const showing = row.style.display !== 'none';
  row.style.display = showing ? 'none' : '';
  if (showing) return;
  const box = document.getElementById(`sr-detail-${id}`);
  box.innerHTML = '<p class="muted">Loading...</p>';
  const { ret, items } = await api(`/sales/returns/${id}`);
  box.innerHTML = `
    <div style="padding:10px;background:#f9f9f9;border-radius:6px;">
      ${ret.reason ? `<p style="font-size:13px;"><b>Reason:</b> ${esc(ret.reason)}</p>` : ''}
      ${tableHTML(['Item', 'Qty', 'Unit', 'Condition', 'Return Status', ''], items, it => `<tr><td>${esc(it.item_text)}</td><td>${it.quantity}</td><td>${esc(it.unit)}</td><td>${badge(it.condition_status)}</td>
        <td>${it.condition_status === 'Good' ? '<span class="muted">Credited to stock</span>' :
             it.sent_back_at ? `<span class="muted">↩ Sent Back · ${esc(fmtDMY(it.sent_back_at))}${it.sent_back_ref ? ' · ' + esc(it.sent_back_ref) : ''}</span>` :
             '<span class="muted">Awaiting disposition</span>'}</td>
        <td>${actionButtonsCell(
          ret.status === 'Approved' && ['Damaged', 'Repair'].includes(it.condition_status) && !it.sent_back_at
            ? `<button class="btn small outline" type="button" onclick="sendBackSalesReturnItem(${ret.id},${it.id})">Send Back to Customer</button>` : ''
        )}</td></tr>`)}
    </div>`;
};
window.sendBackSalesReturnItem = async (returnId, itemId) => {
  const ref = prompt('Courier / challan reference (optional):') || '';
  const notes = prompt('Notes (optional):') || '';
  try {
    await api(`/sales/returns/${returnId}/items/${itemId}/send-back`, { method: 'POST', body: JSON.stringify({ ref, notes }) });
    await toggleSalesReturnDetail(returnId); // collapse
    await toggleSalesReturnDetail(returnId); // re-expand with fresh data
  } catch (e) { alert(e.message); }
};
window.submitSalesReturn = async (id) => {
  if (!confirm('Submit this return for the Store HOD\'s approval?')) return;
  try { await api(`/sales/returns/${id}/submit-for-approval`, { method: 'POST', body: '{}' }); navigate('sales-returns'); }
  catch (e) { alert(e.message); }
};
window.cancelSalesReturn = async (id) => {
  if (!confirm('Cancel this return? This cannot be undone.')) return;
  try { await api(`/sales/returns/${id}/cancel`, { method: 'POST', body: '{}' }); navigate('sales-returns'); }
  catch (e) { alert(e.message); }
};

// ---- Sales Credit Notes ----
PAGES['sales-credit-notes'] = async (el) => {
  const notes = await api('/sales/credit-notes');
  el.innerHTML = `
    <div class="panel"><h3>Sales Credit Notes</h3>
      <p class="muted">Generated from an Approved Sale Rejection MRN - see the Sale Rejection MRN page to raise one.</p>
      ${tableHTML(['Credit Note No', 'Client', 'From MRN', 'Taxable (₹)', 'GST (₹)', 'Total (₹)', 'Status', ''], notes, c => `
        <tr><td>${esc(c.credit_note_no)}</td><td>${esc(c.client_name)}</td><td>${esc(c.mrn_no)||'-'}</td><td>₹${fmt(c.taxable_value)}</td>
        <td>₹${fmt(c.cgst + c.sgst + c.igst)}</td><td>₹${fmt(c.total_value)}</td><td>${badge(c.status)}</td>
        <td>${c.status !== 'Cancelled' ? actionButtonsCell(`<button class="btn small red" type="button" onclick="cancelSalesCreditNote(${c.id})">Cancel</button>`) : ''}</td></tr>`)}
    </div>`;
};
window.cancelSalesCreditNote = async (id) => {
  if (!confirm('Cancel this credit note?')) return;
  try { await api(`/sales/credit-notes/${id}/cancel`, { method: 'POST', body: '{}' }); navigate('sales-credit-notes'); }
  catch (e) { alert(e.message); }
};
let SO_LINES = [];
const SO_LINES_GRID_COLS = 'minmax(220px,2fr) 90px 90px 110px 110px 100px 44px';
function renderSOLines() {
  const el = document.getElementById('so-lines');
  if (!el) return;
  const m = canSoAmt();
  el.innerHTML = gridLineTableHTML(m ? SO_LINES_GRID_COLS : 'minmax(220px,2fr) 90px 90px 100px 44px', m ? ['Description', 'Quantity', 'Unit', 'Rate (₹)', 'HSN Code', 'GST Rate (%)', ''] : ['Description', 'Quantity', 'Unit', 'HSN Code', ''], SO_LINES, (l, i) => `
      <div><input value="${esc(l.description||'')}" onchange="SO_LINES[${i}].description=this.value"></div>
      <div><input type="number" value="${l.quantity}" onchange="SO_LINES[${i}].quantity=Number(this.value)"></div>
      <div><input value="${esc(l.unit||'Nos')}" onchange="SO_LINES[${i}].unit=this.value"></div>
      ${m ? `<div><input type="number" value="${l.rate}" onchange="SO_LINES[${i}].rate=Number(this.value)"></div>` : ''}
      <div><input value="${esc(l.hsn_code||'')}" onchange="SO_LINES[${i}].hsn_code=this.value"></div>
      ${m ? `<div><input type="number" value="${l.gst_rate}" onchange="SO_LINES[${i}].gst_rate=Number(this.value)"></div>` : ''}
      <div><button class="btn small outline" type="button" onclick="SO_LINES.splice(${i},1);renderSOLines()">✕</button></div>`);
}
window.addSOLine = () => { SO_LINES.push({ description: '', quantity: 1, unit: 'Nos', rate: 0, hsn_code: '', gst_rate: 18 }); renderSOLines(); };

// Admin-only Sales Order header Edit (2026-11-12) - covers the fields that
// had no edit path at all (Client/Lead/Description/Order Date/Status, plus
// Order Value when the order has no line items of its own) folded in
// alongside the pre-existing Commercial Terms fields, per the owner's
// confirmed scope - the standalone Commercial Terms panel (soTermsForm)
// stays exactly as-is for everyone else; this is a second, Admin-only way
// to reach those same fields plus the header ones. Uses the shared
// bgTermsFormFields()/readBgTermsFields() helpers that panel already uses.
const SALES_ORDER_STATUSES = ['Confirmed', 'InProduction', 'PartiallyDispatched', 'Dispatched', 'Invoiced', 'Completed', 'Cancelled'];
window.setOrderType = async (id, type) => {
  try {
    await api(`/sales/orders/${id}/order-type`, { method: 'PATCH', body: JSON.stringify({ order_type: type }) });
    navigate('orders');
  } catch (e) { alert(e.message); }
};
// ---- Edit Sales Order (Admin): every Offer field on the order itself, saved in place - no offer version (2026-11-30). ----
// Header / line extras / tech specs / bought-out items / annexure grid live on the order (lib/soContent.js). Sections are <details>,
// collapsed by default. A line already on a live Proforma / Sales Invoice has its qty, price and discount locked server-side too.
const ESO_HEADER_TEXT = [['contact_person', 'Contact Person'], ['contact_phone', 'Contact Phone'], ['contact_email', 'Contact Email'], ['subject', 'Subject / Machine'],
  ['customer_reference', 'Customer Reference'], ['drawing_no', 'GA Drawing No'], ['application', 'Application'], ['type_of_system', 'Type Of System'],
  ['material_of_construction', 'Material Of Construction'], ['utilities_requirement', 'Utilities Requirement'], ['instrument_air_supply', 'Instrument Air Supply']];
const ESO_HEADER_FLAGS = [['show_tech_specs', 'Show Technical Specifications'], ['show_bought_out', 'Show Bought-out Items'], ['show_inclusions_exclusions', 'Show Inclusions / Exclusions']];
const ESO_ED_COLS = {
  tech: [{ k: 'spec_key', label: 'Specification', min: 140 }, { k: 'spec_value', label: 'Value', flex: 2, min: 160 }],
  bo: [{ k: 'component', label: 'Component', min: 140 }, { k: 'make', label: 'Make', min: 140 }],
  an: [{ k: 'description', label: 'Description', flex: 3, min: 160 }, { k: 'qty', label: 'Qty', min: 70 }, { k: 'unit', label: 'Unit', min: 70 }, { k: 'remarks', label: 'Remarks', flex: 2, min: 120 }],
};
function esoEdRowHTML(kind, r) {
  return `<div class="eso-row" style="display:flex;gap:6px;margin-bottom:6px;flex-wrap:wrap;align-items:center;">${ESO_ED_COLS[kind].map(c =>
    `<input data-col="${c.k}" placeholder="${esc(c.label)}" value="${esc(r[c.k] ?? '')}" style="flex:${c.flex || 1} 1 ${c.min || 120}px;min-width:0;">`).join('')}
    <button class="btn small red" type="button" onclick="this.closest('.eso-row').remove()">Remove</button></div>`;
}
function esoEditorHTML(kind, title, rows) {
  return `<details style="margin-top:10px;"><summary style="cursor:pointer;font-weight:600;">${esc(title)} (${rows.length})</summary>
    <div id="eso-ed-${kind}" style="margin-top:8px;">${rows.map(r => esoEdRowHTML(kind, r)).join('')}</div>
    <button class="btn small outline" type="button" onclick="esoAddRow('${kind}')">+ Add row</button></details>`;
}
window.esoAddRow = (kind) => document.getElementById('eso-ed-' + kind).insertAdjacentHTML('beforeend', esoEdRowHTML(kind, {}));
function esoReadRows(kind) {
  return [...document.querySelectorAll(`#eso-ed-${kind} .eso-row`)].map(row => Object.fromEntries(ESO_ED_COLS[kind].map(c => [c.k, row.querySelector(`[data-col="${c.k}"]`).value])));
}
const esoUnitPrice = (it) => (it.unit_price === null || it.unit_price === undefined ? it.rate : it.unit_price);
window.openEditSalesOrder = async (id) => {
  const o = (window.__SO_ORDERS_CACHE || []).find(x => x.id === id);
  if (!o) return alert('Could not find this order - try refreshing the page.');
  const [clients, soItems, content] = await Promise.all([api('/masters/clients'), api(`/sales/orders/${id}/items`).catch(() => []),
    api(`/sales/orders/${id}/content`).catch(() => ({ header: {}, tech_specs: [], bought_out: [], annexure_rows: [] }))]);
  window.__ESO_ITEMS = soItems;
  const wonLeads = window.__SO_WON_LEADS_CACHE || [];
  const h = content.header || {};
  openAppModal('Edit Sales Order — ' + o.order_no, `
    <div class="form-grid">
      <div><label>Client</label>${clientPickerHTML('eso-client', clients, o.client_id)}</div>
      <div><label>From Lead (optional)</label><select id="eso-lead"><option value="">-</option>${wonLeads.map(l => `<option value="${l.id}" ${Number(o.lead_id) === l.id ? 'selected' : ''}>#${l.id} ${esc(l.client_name)}</option>`).join('')}</select></div>
      <div><label>Order Date</label><input id="eso-date" type="date" value="${o.order_date ? String(o.order_date).slice(0, 10) : ''}"></div>
      <div><label>Order Type</label><select id="eso-type"><option value="Standard" ${o.order_type !== 'Spares' ? 'selected' : ''}>Standard</option><option value="Spares" ${o.order_type === 'Spares' ? 'selected' : ''}>Spares</option></select></div>
      <div><label>Status</label><select id="eso-status">${SALES_ORDER_STATUSES.map(s => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    </div>
    <div><label>Description</label><textarea id="eso-desc" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(o.description || '')}</textarea></div>
    <div><label>Internal Notes <span class="muted">(printed as "Internal Notes" at the end of the generated Annexure, PDF and Word; a manually uploaded Annexure is not changed)</span></label><textarea id="eso-internal-notes" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(o.internal_notes || '')}</textarea></div>
    <div class="form-grid">
      <div><label>Order Value (₹) <span class="muted">(if this order has line items, this value is recomputed from them the next time any item is added, edited, or removed)</span></label>
        <input id="eso-value" type="number" value="${o.order_value ?? ''}" ${soItems.length ? 'readonly title="Computed from the line items below"' : ''}></div>
    </div>
    <details style="margin-top:10px;"><summary style="cursor:pointer;font-weight:600;">Offer Details (contact, drawing, application, scope)</summary>
      <p class="muted" style="margin:6px 0;">Edited here in place on the order. The confirmed offer is not changed and no new version is created.</p>
      <div class="form-grid">${ESO_HEADER_TEXT.map(([k, label]) => `<div><label>${esc(label)}</label><input id="eso-h-${k}" value="${esc(h[k] ?? '')}"></div>`).join('')}</div>
      <div><label>Inclusions</label><textarea id="eso-h-inclusions" rows="3" style="width:100%;">${esc(h.inclusions || '')}</textarea></div>
      <div><label>Exclusions</label><textarea id="eso-h-exclusions" rows="3" style="width:100%;">${esc(h.exclusions || '')}</textarea></div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:6px;">${ESO_HEADER_FLAGS.map(([k, label]) =>
        `<label style="display:flex;gap:6px;align-items:center;"><input type="checkbox" id="eso-h-${k}" ${h[k] === 0 || h[k] === false ? '' : 'checked'}> ${esc(label)}</label>`).join('')}</div>
    </details>
    ${soItems.length ? `<h4 style="margin-top:14px;">Line Items (${soItems.length})</h4>
    ${gridLineTableHTML('minmax(180px,2fr) 120px 84px 100px 100px 90px 84px 100px', ['Description', 'Qty', 'Unit', 'Unit Price (₹)', 'Discount (₹)', 'HSN', 'GST %', 'Value (₹)'], soItems, (it, i) => {
        const disp = it.quantity - it.dispatchable_qty;
        const lock = it.price_lock_reason ? ` disabled title="Locked: this line ${esc(it.price_lock_reason)}"` : '';
        return `<div><textarea id="eso-it-desc-${i}" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(it.description)}</textarea></div>
          <div><input id="eso-it-qty-${i}" type="number" min="${disp || 0}" step="any" value="${it.quantity}" oninput="esoRecalc()"${lock}>${soFloorNoteHTML(it)}${it.price_lock_reason ? `<div class="muted" style="font-size:11px;">🔒 Locked: this line ${esc(it.price_lock_reason)}</div>` : ''}</div>
          <div><input id="eso-it-unit-${i}" value="${esc(it.unit || 'Nos')}"></div>
          <div><input id="eso-it-up-${i}" type="number" min="0" step="any" value="${esoUnitPrice(it)}" oninput="esoRecalc()"${lock}></div>
          <div><input id="eso-it-disc-${i}" type="number" min="0" step="any" value="${it.discount_amount || 0}" oninput="esoRecalc()"${lock}></div>
          <div><input id="eso-it-hsn-${i}" value="${esc(it.hsn_code || '')}"></div>
          <div><input id="eso-it-gst-${i}" type="number" min="0" step="any" value="${it.gst_rate}" oninput="esoRecalc()"${lock}></div>
          <div id="eso-it-val-${i}">₹${fmt(it.value)}</div>`;
      })}
    <p id="eso-totals" style="text-align:right;margin:6px 0;"></p>
    <div><label>Edit reason <span class="muted">(required when quantity, unit price, discount or GST % changes)</span></label><input id="eso-reason" style="width:100%;"></div>
    <details style="margin-top:6px;"><summary style="cursor:pointer;font-weight:600;">Line Details (item code, section title, summary, remarks)</summary>
    ${gridLineTableHTML('minmax(150px,1.5fr) 110px minmax(130px,1fr) minmax(150px,1.5fr) minmax(130px,1fr)', ['Line', 'Item Code', 'Section Title', 'Summary', 'Remarks'], soItems, (it, i) =>
      `<div>${esc(it.description)}</div><div><input id="eso-it-code-${i}" value="${esc(it.item_code || '')}"></div><div><input id="eso-it-sec-${i}" value="${esc(it.section_title || '')}"></div>
       <div><textarea id="eso-it-sum-${i}" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(it.summary || '')}</textarea></div><div><input id="eso-it-rem-${i}" value="${esc(it.remarks || '')}"></div>`)}
    </details>` : ''}
    ${esoEditorHTML('tech', 'Technical Specifications', content.tech_specs || [])}
    ${esoEditorHTML('bo', 'Bought-out Items', content.bought_out || [])}
    ${esoEditorHTML('an', 'Annexure Grid', content.annexure_rows || [])}
    <h4 style="margin-top:14px;">Commercial Terms</h4>
    <div class="form-grid">
      <div><label>Promised Delivery Date</label><input id="eso-delivery" type="date" value="${o.promised_delivery_date || ''}"></div>
      <div><label>LD Rate (%)</label><input id="eso-ld-pct" type="number" step="0.01" value="${o.ld_percentage ?? ''}"></div>
      <div><label>LD Cap (%)</label><input id="eso-ld-cap" type="number" step="0.01" value="${o.ld_cap_percentage ?? ''}"></div>
    </div>
    <div><label>Trigger Conditions</label><textarea id="eso-ld-notes" rows="2" style="width:100%;">${esc(o.ld_trigger_notes || '')}</textarea></div>
    ${bgTermsFormFields('eso', o)}
    <div><label>Payment Terms</label><textarea id="eso-payment-terms" rows="2" style="width:100%;">${esc(o.payment_terms || '')}</textarea></div>
    <details style="margin-top:10px;"><summary style="cursor:pointer;font-weight:600;">Customer Approvals (GA Drawing &amp; Approval Email)</summary><div id="eso-appr-${id}" style="margin-top:8px;"></div></details>
    <div class="hig-savebar"><button type="button" class="btn" id="eso-save-btn-${id}" onclick="saveEditSalesOrder(${id})">Save Changes</button></div>
  `);
  document.querySelector('.app-modal-box').style.width = 'min(1100px,100%)'; // the 8-column line grid needs more than the default 560px
  esoRecalc();
  renderSoApprovalDocs(id, document.getElementById(`eso-appr-${id}`));
};
window.esoRecalc = () => {
  const items = window.__ESO_ITEMS || [];
  let taxable = 0, gst = 0;
  items.forEach((it, i) => {
    const v = Math.max(0, (Number(val(`eso-it-qty-${i}`)) || 0) * (Number(val(`eso-it-up-${i}`)) || 0) - (Number(val(`eso-it-disc-${i}`)) || 0));
    taxable += v; gst += v * (Number(val(`eso-it-gst-${i}`)) || 0) / 100;
    document.getElementById(`eso-it-val-${i}`).textContent = '₹' + fmt(v);
  });
  const t = document.getElementById('eso-totals');
  if (t) t.innerHTML = `Taxable <b>₹${fmt(taxable)}</b> &nbsp; GST <b>₹${fmt(gst)}</b> &nbsp; Total <b>₹${fmt(taxable + gst)}</b>`;
  const ov = document.getElementById('eso-value');
  if (ov && items.length) ov.value = taxable;
};
window.saveEditSalesOrder = async (id) => {
  try {
    const items = (window.__ESO_ITEMS || []).map((it, i) => ({ id: it.id, description: val(`eso-it-desc-${i}`), quantity: val(`eso-it-qty-${i}`),
      unit: val(`eso-it-unit-${i}`), unit_price: val(`eso-it-up-${i}`), discount_amount: val(`eso-it-disc-${i}`), hsn_code: val(`eso-it-hsn-${i}`), gst_rate: val(`eso-it-gst-${i}`),
      item_code: val(`eso-it-code-${i}`), section_title: val(`eso-it-sec-${i}`), summary: val(`eso-it-sum-${i}`), remarks: val(`eso-it-rem-${i}`) }));
    const header = {};
    ESO_HEADER_TEXT.forEach(([k]) => { header[k] = val(`eso-h-${k}`); });
    header.inclusions = val('eso-h-inclusions'); header.exclusions = val('eso-h-exclusions');
    ESO_HEADER_FLAGS.forEach(([k]) => { header[k] = document.getElementById(`eso-h-${k}`).checked ? 1 : 0; });
    await api('/sales/orders/' + id, { method: 'PUT', body: JSON.stringify({
      client_id: val('eso-client'), lead_id: val('eso-lead') || null, description: val('eso-desc'),
      order_date: val('eso-date') || null, order_value: val('eso-value'), status: val('eso-status'), order_type: val('eso-type'),
      promised_delivery_date: val('eso-delivery') || null, ld_percentage: val('eso-ld-pct') || null,
      ld_cap_percentage: val('eso-ld-cap') || null, ld_trigger_notes: val('eso-ld-notes') || null,
      payment_terms: val('eso-payment-terms') || null, internal_notes: val('eso-internal-notes'), items, edit_reason: items.length ? val('eso-reason') : '',
      content: { header, tech_specs: esoReadRows('tech'), bought_out: esoReadRows('bo'), annexure_rows: esoReadRows('an') },
      ...readBgTermsFields('eso'),
    })});
    confirmSavedThenClose('eso-save-btn-' + id, 'orders');
  } catch (e) { alert(e.message); }
};
window.emailAnnexureToHODs = async (id, btn) => {
  const o = (window.__SO_ORDERS_CACHE || []).find(x => x.id === id);
  if (!confirm(`Email the Annexure PDF for ${o ? o.order_no : 'this order'} to all active HODs?`)) return;
  btn.disabled = true;
  try {
    const r = await api(`/sales/orders/${id}/email-annexure`, { method: 'POST' });
    alert(`Annexure emailed to ${r.count} HOD${r.count === 1 ? '' : 's'}:\n` + r.recipients.join('\n'));
  } catch (e) { alert(e.message); }
  btn.disabled = false;
};
window.deleteOrderRow = async (id) => {
  if (!confirm('Permanently delete this sales order? Only allowed while nothing has been built on it yet. This cannot be undone.')) return;
  try {
    await api('/sales/orders/' + id, { method: 'DELETE' });
    navigate('orders');
  } catch (e) { alert(e.message); }
};
PAGES.orders = async (el) => {
  const orders = await api('/sales/orders');
  const wonLeads = (await api('/sales/leads')).filter(l => l.stage === 'Won');
  window.__SO_ORDERS_CACHE = orders;
  window.__SO_WON_LEADS_CACHE = wonLeads;
  const shown = soFiltered(orders, SO_VIEW.pendingOnly);
  SO_LINES = [];
  el.innerHTML = `
    <div class="panel">
      <h3>New Sales Order</h3>
      <div class="form-grid">
        <div><label>Client</label><select id="so-client"></select></div>
        <div><label>From Lead (optional)</label><select id="so-lead"><option value="">-</option>${wonLeads.map(l => `<option value="${l.id}">#${l.id} ${esc(l.client_name)}</option>`).join('')}</select></div>
        <div><label>Order Type</label><select id="so-type"><option value="Standard">Standard</option><option value="Spares">Spares</option></select></div>
        <div><label>Description</label><textarea id="so-desc" rows="1"></textarea></div>
        <div><label>Promised Delivery Date</label><input id="so-delivery" type="date"></div>
      </div>
      <div class="form-grid">
        <div><label>Customer PO Number <span class="muted">(optional)</span></label><input id="so-po-number"></div>
        <div><label>Customer PO Date</label><input id="so-po-date" type="date"></div>
        <div><label>Advance (%) <span class="muted">(used to default an Advance Proforma's amount)</span></label><input id="so-advance-pct" type="number" min="0" max="100" step="0.01"></div>
        <div><label>Payment Before Dispatch (%) <span class="muted">(used to default a Pre-Dispatch Proforma's amount)</span></label><input id="so-predispatch-pct" type="number" min="0" max="100" step="0.01"></div>
      </div>
      <div class="form-grid">
        <div style="grid-column:1/-1;"><label>Payment Terms <span class="muted">(reused on every Proforma/Invoice generated against this order)</span></label><textarea id="so-payment-terms" rows="2" placeholder="e.g. 30% advance, 60% before dispatch, 10% against performance"></textarea></div>
      </div>
      <h4>Line Items <span class="muted">(optional - leave empty and set Order Value manually for a simple order with no dispatch tracking)</span></h4>
      <div id="so-lines"></div>
      <button class="btn small outline" type="button" onclick="addSOLine()">+ Add Line Item</button>
      <div class="form-grid">
        ${canSoAmt() ? `<div><label>Order Value (₹) <span class="muted">(ignored once a line item is added - computed automatically instead)</span></label><input id="so-value" type="number"></div>` : ''}
      </div>
      <div class="panel hod-tools">
        <h4>LD Clause (optional)</h4>
        <div class="form-grid">
          <div><label>LD Rate (%)</label><input id="so-ld-pct" type="number" step="0.01"></div>
          <div><label>LD Cap (%)</label><input id="so-ld-cap" type="number" step="0.01"></div>
        </div>
        <div><label>Trigger Conditions</label><textarea id="so-ld-notes" rows="2" placeholder="e.g. 0.5% per week of delay, capped at 5% of order value"></textarea></div>
      </div>
      ${bgTermsFormFields('so')}
      <div class="hig-savebar"><button type="button" class="btn" onclick="addOrder()">Create Order</button></div>
    </div>
    <div class="hig-filters">
      <div><label>Order Type</label><select id="so-type-filter" onchange="applySOFilters()">${['All', 'Standard', 'Spares'].map(t => `<option ${t === SO_VIEW.type ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <label><input type="checkbox" id="so-pending-only" ${SO_VIEW.pendingOnly ? 'checked' : ''} onchange="applySOFilters()"> Pending Execution Only</label>
      <button class="btn small outline" type="button" onclick="reportOrders()">Generate Report (CSV)</button>
      <button class="btn small outline" type="button" onclick="exportPendingOrders()">Export Pending Orders (CSV)</button>
    </div>
    ${collapsiblePanel('orders-list', `<span id="so-count">Sales Orders (${shown.length})</span>`, `
      ${renderListSearch('orders', shown, ['order_no', 'client_name', 'group_name', 'status', 'description'], (rows) => {
        document.getElementById('so-table-wrap').innerHTML = customerGroupedHTML(rows, 'so', ORDER_LIST_COLUMNS, orderRowHTML);
        document.getElementById('so-count').textContent = 'Sales Orders (' + rows.length + ')';
      }, 'Search by order no, client, status...')}
      <div id="so-table-wrap">${customerGroupedHTML(shown, 'so', ORDER_LIST_COLUMNS, orderRowHTML)}</div>
      <p class="muted">Department-level target planning for a confirmed order now lives on the <a href="#" onclick="navigate('projects');return false;">Projects</a> tab, under that order's project.</p>
    `)}
    ${ME.role === 'Admin' ? soAdminCleanupPanelHTML() : ''}`;
  await loadSelectOptions(document.getElementById('so-client'), '/masters/clients', 'id', 'name', 'Select client');
  renderSOLines();
  // Arrived from a Service Request's SO chip: show just that order.
  if (window.__SO_FOCUS) {
    const no = window.__SO_FOCUS; window.__SO_FOCUS = null;
    const cp = document.getElementById('cp-orders-list');
    if (cp && cp.classList.contains('collapsed')) toggleCollapsiblePanel('orders-list');
    const box = cp && cp.querySelector('.list-search');
    if (box) { box.value = no; filterList('orders', no); }
  }
};
// ---- Order Type / Pending Execution filters and the CSV exports (2026-11-28) ----
// The first 7 export columns are the original report, in their original order and format: Excel macros read it, so only APPEND.
// order_type / pending_execution / pending_qty / pending_value come from GET /sales/orders (soPendingExecution -> soDispatchProgress on the
// server), so the screen, the filter and both exports share one definition. Pending Qty is blank for an open order with no line items.
const SO_EXPORT_COLUMNS = ['id', 'order_no', 'client_name', 'order_value', 'status', 'order_date', 'description'];
const SO_EXPORT_EXTRA = ['Order Status', 'Order Type', 'Pending Qty / Balance', 'Pending Value', 'Shipped Qty', 'Balance Qty', 'Shipped Value', 'Balance Value'];
const SO_OPEN_STATUSES = ['Confirmed', 'InProduction', 'PartiallyDispatched'];
let SO_VIEW = { type: 'All', pendingOnly: false };
function soFiltered(rows, pendingOnly) {
  return rows.filter(o => (SO_VIEW.type === 'All' || o.order_type === SO_VIEW.type) && (!pendingOnly || o.pending_execution));
}
window.applySOFilters = () => {
  SO_VIEW = { type: val('so-type-filter') || 'All', pendingOnly: !!document.getElementById('so-pending-only').checked };
  const st = LIST_SEARCH_STATE.orders, wrap = document.getElementById('so-table-wrap');
  if (!st || !wrap) return;
  st.allRows = soFiltered(window.__SO_ORDERS_CACHE || [], SO_VIEW.pendingOnly);
  const box = wrap.parentElement.querySelector('input.list-search');
  filterList('orders', box ? box.value : '');
};
function soExportRows(orders) {
  return orders.map(o => ({ ...o, 'Order Status': o.status, 'Order Type': o.order_type, 'Pending Qty / Balance': o.pending_qty, 'Pending Value': o.pending_value, 'Shipped Qty': soUnitsPlain(o.shipped_summary, 'shipped'), 'Balance Qty': soUnitsPlain(o.shipped_summary, 'balance'), 'Shipped Value': o.shipped_value_total, 'Balance Value': o.balance_value_total }));
}
// Generate Report = every order (the Order Type choice still applies); Export Pending Orders = only what is still to be executed.
window.reportOrders = async () => {
  const orders = soFiltered(await api('/sales/orders'), false);
  downloadCSV('sales_orders_report.csv', soExportRows(orders), [...SO_EXPORT_COLUMNS, ...SO_EXPORT_EXTRA]);
};
window.exportPendingOrders = async () => {
  const orders = soFiltered(await api('/sales/orders'), true);
  downloadCSV('sales_orders_pending_execution.csv', soExportRows(orders), [...SO_EXPORT_COLUMNS, ...SO_EXPORT_EXTRA]);
};

// ---- Admin Cleanup (2026-11-28): close legacy open orders / delete test orders. Collapsed by default, Admin only (the server enforces it). ----
let SO_CLEAN = { sel: new Set(), showAll: false };
function soCleanRows() {
  const all = window.__SO_ORDERS_CACHE || [];
  return SO_CLEAN.showAll ? all : all.filter(o => SO_OPEN_STATUSES.includes(o.status));
}
function soCleanRowHTML(o) {
  const open = SO_OPEN_STATUSES.includes(o.status);
  return `<tr>
    <td><label><input type="checkbox" data-id="${o.id}" ${open ? '' : 'disabled title="Only an open order can be closed"'} ${SO_CLEAN.sel.has(o.id) ? 'checked' : ''} onchange="toggleSOCleanSel(${o.id}, this.checked)"> ${esc(o.order_no)}</label></td>
    <td>${esc(o.client_name)}</td><td>${soAmt(o.order_value)}</td><td>${badge(o.status)}</td><td>${esc(o.order_type)}</td>
    <td>${o.pending_qty === null ? '-' : fmt(o.pending_qty)} / ${soAmt(o.pending_value)}</td>
    <td>${soDeliveryBadge(o.promised_delivery_date)}</td>
    <td>${actionButtonsCell(`${open ? `<button class="btn small outline" type="button" onclick="openCloseOrders([${o.id}])">Close&hellip;</button>` : ''}
      <button class="btn small red" type="button" onclick="openDeleteTestOrder(${o.id})">Delete Test Order</button>`)}</td></tr>`;
}
function soCleanTableHTML(rows) {
  // explicit .hig-rowcards: the checkbox would otherwise make higTagTables() treat this read-only list as an entry grid, whose half-width
  // cells cannot hold a "(overdue 39d)" delivery badge on a phone
  return '<div class="hig-rowcards">' + tableHTML(['Order No', 'Client', 'Value', 'Status', 'Type', 'Pending Qty / Value', 'Promised Delivery', ''], rows, soCleanRowHTML) + '</div>';
}
function soAdminCleanupPanelHTML() {
  SO_CLEAN = { sel: new Set(), showAll: false };
  const rows = soCleanRows();
  return collapsiblePanel('orders-admin-cleanup', 'Admin Cleanup &mdash; close legacy orders / delete test orders', `
    <p class="muted"><b>Close</b> marks open orders Completed or Dispatched (status only, nothing else is touched) so they leave Pending Execution, Overdue Items and Active Projects. <b>Delete Test Order</b> permanently removes an order that was only ever a test, and is refused once an FG dispatch or a live proforma / tax invoice exists. Both ask for a reason and are written to the order's History.</p>
    <div class="hig-filters">
      <label><input type="checkbox" id="so-clean-all" onchange="toggleSOCleanShowAll(this.checked)"> Show all statuses (default: open orders only)</label>
      <button class="btn small outline" type="button" onclick="selectAllSOClean()">Select all shown</button>
      <button class="btn small outline" type="button" onclick="clearSOCleanSel()">Clear</button>
      <button class="btn small" type="button" id="so-clean-close-btn" onclick="openCloseOrders()">Close selected (0)&hellip;</button>
    </div>
    ${renderListSearch('so-clean', rows, ['order_no', 'client_name', 'status', 'order_type', 'description'], (r) => {
      document.getElementById('so-clean-wrap').innerHTML = soCleanTableHTML(r);
    }, 'Search by order no, client, status...')}
    <div id="so-clean-wrap">${soCleanTableHTML(rows)}</div>`);
}
function soCleanRefreshCount() {
  const b = document.getElementById('so-clean-close-btn');
  if (b) b.innerHTML = `Close selected (${SO_CLEAN.sel.size})&hellip;`;
}
window.toggleSOCleanSel = (id, on) => { on ? SO_CLEAN.sel.add(id) : SO_CLEAN.sel.delete(id); soCleanRefreshCount(); };
window.toggleSOCleanShowAll = (on) => {
  SO_CLEAN.showAll = on;
  const st = LIST_SEARCH_STATE['so-clean'], wrap = document.getElementById('so-clean-wrap');
  if (!st || !wrap) return;
  st.allRows = soCleanRows();
  const box = wrap.parentElement.querySelector('input.list-search');
  filterList('so-clean', box ? box.value : '');
};
window.selectAllSOClean = () => {
  document.querySelectorAll('#so-clean-wrap input[type=checkbox]:not(:disabled)').forEach(c => { c.checked = true; SO_CLEAN.sel.add(Number(c.dataset.id)); });
  soCleanRefreshCount();
};
window.clearSOCleanSel = () => {
  SO_CLEAN.sel.clear();
  document.querySelectorAll('#so-clean-wrap input[type=checkbox]').forEach(c => { c.checked = false; });
  soCleanRefreshCount();
};
const soOrderById = (id) => (window.__SO_ORDERS_CACHE || []).find(o => o.id === id);
window.openCloseOrders = (ids) => {
  ids = (ids || [...SO_CLEAN.sel]).map(Number);
  if (!ids.length) { alert('Tick at least one open order first.'); return; }
  const rows = ids.map(soOrderById).filter(Boolean);
  const names = rows.slice(0, 8).map(o => esc(o.order_no)).join(', ') + (rows.length > 8 ? ` and ${rows.length - 8} more` : '');
  openAppModal(`Close ${rows.length} Sales Order${rows.length === 1 ? '' : 's'}`, `
    <p class="msg err" style="display:block;">This only changes the order's status. Job cards, the project and every document stay as they are, and the order leaves Pending Execution, Overdue Items and Active Projects.</p>
    <div class="disp-del-facts">
      <span class="muted">Orders</span><span>${names}</span>
      <span class="muted">Mark as</span><span><select id="co-status"><option value="Completed">Completed (Closed)</option><option value="Dispatched">Dispatched</option></select></span>
    </div>
    <label>Reason for the cleanup (required)</label>
    <textarea id="co-reason" rows="3" placeholder="e.g. Legacy order delivered before the ERP went live"></textarea>
    <div id="co-err" class="msg err" style="display:none;"></div>
    <div class="hig-savebar">
      <button class="btn" id="co-confirm" type="button" onclick="confirmCloseOrders([${ids.join(',')}])">Close ${rows.length === 1 ? 'Order' : 'Orders'}</button>
      <button class="btn outline" type="button" onclick="closeAppModal()">Cancel</button>
    </div>`);
};
window.confirmCloseOrders = async (ids) => {
  const err = document.getElementById('co-err'), btn = document.getElementById('co-confirm');
  err.style.display = 'none';
  const reason = val('co-reason').trim();
  if (!reason) { err.textContent = 'Enter the reason for the cleanup.'; err.style.display = 'block'; return; }
  btn.disabled = true;
  try {
    const r = await api('/sales/orders/bulk-close', { method: 'POST', body: JSON.stringify({ order_ids: ids, status: val('co-status'), reason }) });
    SO_CLEAN.sel.clear();
    openAppModal('Cleanup done', `
      <p><b>${r.closed.length}</b> order${r.closed.length === 1 ? '' : 's'} marked <b>${esc(r.status)}</b>${r.closed.length ? ': ' + r.closed.map(c => esc(c.order_no)).join(', ') : ''}.</p>
      ${r.skipped.length ? `<p class="muted">Skipped ${r.skipped.length}: ${r.skipped.map(k => esc((k.order_no || '#' + k.id) + ' (' + k.reason + ')')).join(', ')}.</p>` : ''}
      <div class="hig-savebar"><button class="btn" type="button" onclick="closeAppModal();navigate('orders')">Done</button></div>`);
  } catch (e) { err.textContent = e.message; err.style.display = 'block'; btn.disabled = false; }
};
window.openDeleteTestOrder = (id) => {
  const o = soOrderById(id);
  if (!o) return;
  openAppModal('Delete Test Order - ' + esc(o.order_no), `
    <p class="msg err" style="display:block;">This permanently deletes the order, its line items, its project and job cards and its confirmation / annexure records. It cannot be undone. It is refused once an FG dispatch or a live proforma / tax invoice exists &mdash; use Close instead.</p>
    <div class="disp-del-facts">
      <span class="muted">Order</span><span>${esc(o.order_no)}</span>
      <span class="muted">Client</span><span>${esc(o.client_name)}</span>
      <span class="muted">Status</span><span>${badge(o.status)}</span>
      <span class="muted">Value</span><span>${soAmt(o.order_value)}</span>
    </div>
    <label>Reason (required)</label>
    <textarea id="dt-reason" rows="3" placeholder="e.g. Test order created while training"></textarea>
    <div id="dt-err" class="msg err" style="display:none;"></div>
    <div class="hig-savebar">
      <button class="btn red" id="dt-confirm" type="button" onclick="confirmDeleteTestOrder(${id})">Delete Test Order</button>
      <button class="btn outline" type="button" onclick="closeAppModal()">Cancel</button>
    </div>`);
};
window.confirmDeleteTestOrder = async (id) => {
  const err = document.getElementById('dt-err'), btn = document.getElementById('dt-confirm');
  err.style.display = 'none';
  const reason = val('dt-reason').trim();
  if (!reason) { err.textContent = 'Enter the reason for deleting this test order.'; err.style.display = 'block'; return; }
  btn.disabled = true;
  try { await api(`/sales/orders/${id}/test-cleanup`, { method: 'DELETE', body: JSON.stringify({ reason }) }); closeAppModal(); navigate('orders'); }
  catch (e) { err.textContent = e.message; err.style.display = 'block'; btn.disabled = false; }
};
// format 'docx' (default, the stored engineering annexure) or 'pdf' (always
// rendered fresh from the order's current data - see lib/annexurePdf.js).
window.downloadAnnexure = async (ev, orderId, format) => {
  if (ev) ev.preventDefault();
  try {
    const url = format === 'pdf' ? `/api/sales/orders/${orderId}/annexure/pdf` : `/api/sales/orders/${orderId}/annexure`;
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Download failed'); }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    const filename = match ? match[1] : (format === 'pdf' ? 'annexure.pdf' : 'annexure.docx');
    const blob = await res.blob();
    if (format === 'pdf') { openOrDownloadBlob(blob, filename); return false; }
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = objUrl; a.download = filename; a.click();
    URL.revokeObjectURL(objUrl);
  } catch (e) { alert(e.message); }
  return false;
};
window.generateAnnexure = async (ev, orderId) => {
  ev.preventDefault();
  try {
    await api(`/sales/orders/${orderId}/regenerate-annexure`, { method: 'POST' });
    navigate('orders');
  } catch (e) { alert(e.message); }
  return false;
};

// ---- Order Confirmation letter + Annexure dual-approval ----
// Two independent review -> approve -> lock workflows over an already-
// confirmed sales order's customer/execution-facing documents - production
// (the sales order, project, job cards) already started the moment the
// offer was confirmed and is never held up by this; see routes/orderConfirmation.js.
function reviewStatusBlock(doc, approvePerm, onApprove, onReject) {
  const canApprove = has(approvePerm);
  return `<div style="margin:6px 0;">Status: ${badge(doc.status)}${doc.locked ? ' <span class="muted">(locked)</span>' : ''}</div>
    ${doc.status === 'Rejected' && doc.rejection_reason ? `<div class="msg err" style="display:block;">Rejected: ${esc(doc.rejection_reason)}</div>` : ''}
    ${doc.status === 'PendingApproval' && canApprove ? `
      <button class="btn small green" type="button" onclick="${onApprove}">Approve</button>
      <button class="btn small red" type="button" onclick="${onReject}">Reject</button>` : ''}`;
}
async function renderOrderConfirmationModal(orderId) {
  const [oc, ar] = await Promise.all([
    api(`/order-confirmation/order-confirmations/${orderId}`),
    api(`/order-confirmation/annexure-reviews/${orderId}`),
  ]);
  const body = `
    <h4>Order Confirmation Letter</h4>
    ${reviewStatusBlock(oc, 'order_confirmation.approve', `approveOrderConfirmation(${orderId})`, `rejectOrderConfirmation(${orderId})`)}
    <div class="form-grid">
      <div><label>Delivery Terms</label><textarea id="oc-delivery-${orderId}" rows="2" style="width:100%;" ${oc.locked ? 'disabled' : ''}>${esc(oc.delivery_terms)}</textarea></div>
      <div><label>Payment Terms</label><textarea id="oc-payment-${orderId}" rows="2" style="width:100%;" ${oc.locked ? 'disabled' : ''}>${esc(oc.payment_terms)}</textarea></div>
    </div>
    <label>Special Instructions</label>
    <textarea id="oc-notes-${orderId}" rows="2" style="width:100%;" ${oc.locked ? 'disabled' : ''}>${esc(oc.special_instructions)}</textarea>
    <div class="hig-actions" style="margin-top:6px;">
      ${!oc.locked ? `<button type="button" class="btn small" onclick="saveOrderConfirmation(${orderId})">Save</button>
      ${['Draft', 'Rejected'].includes(oc.status) ? `<button type="button" class="btn small outline" onclick="submitOrderConfirmation(${orderId})">Submit for Approval</button>` : ''}`
        : (oc.status === 'Approved' && ME.role === 'Admin' ? `<button type="button" class="btn small outline red" onclick="unlockOrderConfirmation(${orderId})">Unlock for Revision</button>` : '')}
      <a href="#" onclick="downloadOrderConfirmationPdf(${orderId});return false;">Download PDF</a>
    </div>

    <h4 style="margin-top:18px;border-top:1px solid var(--border);padding-top:12px;">Annexure</h4>
    ${reviewStatusBlock(ar, 'annexure.approve', `approveAnnexure(${orderId})`, `rejectAnnexure(${orderId})`)}
    ${ar.annexure_is_manual ? `<div class="msg" style="display:block;background:#fff3cd;border:1px solid #ffe08a;">A manually uploaded file is currently on file for this Annexure - it will NOT be overwritten by editing the order's Customer PO/line items, only by clicking "Regenerate Annexure" below or uploading another file.</div>` : ''}
    <label>Review Notes <span class="muted">(internal, not printed on the document)</span></label>
    <textarea id="ar-notes-${orderId}" rows="2" style="width:100%;" ${ar.locked ? 'disabled' : ''}>${esc(ar.review_notes)}</textarea>
    <label style="margin-top:8px;display:block;">Annexure Notes <span class="muted">(printed on the Annexure document itself)</span></label>
    <textarea id="ar-docnotes-${orderId}" rows="2" style="width:100%;" ${ar.locked ? 'disabled' : ''}>${esc(ar.notes)}</textarea>
    <div class="hig-actions" style="margin-top:6px;">
      ${!ar.locked ? `<button type="button" class="btn small" onclick="saveAnnexureNotes(${orderId})">Save Notes</button>
      <button type="button" class="btn small outline" onclick="regenerateAnnexureInModal(${orderId}, ${!!ar.annexure_is_manual})">Regenerate Annexure</button>
      <input type="file" id="ar-file-${orderId}" style="display:inline-block;width:auto;">
      <button type="button" class="btn small outline" onclick="uploadAnnexureFile(${orderId})">Upload Revised File</button>
      ${['Draft', 'Rejected'].includes(ar.status) ? `<button type="button" class="btn small outline" onclick="submitAnnexure(${orderId})">Submit for Approval</button>` : ''}`
        : (ar.status === 'Approved' && ME.role === 'Admin' ? `<button type="button" class="btn small outline red" onclick="unlockAnnexure(${orderId})">Unlock for Revision</button>` : '')}
      <a href="#" onclick="downloadAnnexure(event, ${orderId});return false;">Download Annexure</a>
      <a href="#" onclick="downloadAnnexure(event, ${orderId}, 'pdf');return false;">Download Annexure (PDF)</a>
    </div>
  `;
  openMiniModal('Order Confirmation & Annexure', body, true);
}
window.openOrderConfirmationModal = (orderId) => renderOrderConfirmationModal(orderId);
window.saveOrderConfirmation = async (orderId) => {
  try {
    await api(`/order-confirmation/order-confirmations/${orderId}`, { method: 'PUT', body: JSON.stringify({
      delivery_terms: val(`oc-delivery-${orderId}`), payment_terms: val(`oc-payment-${orderId}`), special_instructions: val(`oc-notes-${orderId}`),
    })});
    await renderOrderConfirmationModal(orderId);
  } catch (e) { alert(e.message); }
};
window.submitOrderConfirmation = async (orderId) => {
  try { await api(`/order-confirmation/order-confirmations/${orderId}/submit`, { method: 'POST' }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
window.approveOrderConfirmation = async (orderId) => {
  try { await api(`/order-confirmation/order-confirmations/${orderId}/approve`, { method: 'POST' }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
window.rejectOrderConfirmation = async (orderId) => {
  const reason = prompt('Reason for rejection (optional):');
  try { await api(`/order-confirmation/order-confirmations/${orderId}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
window.downloadOrderConfirmationPdf = (orderId) => downloadTemplateFile(`/order-confirmation/order-confirmations/${orderId}/pdf`, `Order-Confirmation-${orderId}.pdf`);
// Admin-only - the only way back to an editable state for an Order
// Confirmation letter already Approved/locked, since Reject only ever acts
// on PendingApproval. Mirrors unlockAnnexure() exactly.
window.unlockOrderConfirmation = async (orderId) => {
  const reason = prompt('Why does this approved Order Confirmation letter need to be unlocked for revision? (required)');
  if (reason === null) return;
  try { await api(`/order-confirmation/order-confirmations/${orderId}/unlock`, { method: 'POST', body: JSON.stringify({ reason }) }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
window.regenerateAnnexureInModal = async (orderId, isManual) => {
  if (isManual && !confirm('A manually uploaded file is currently on file - regenerating will replace it with a fresh copy built from the order\'s own live data. Continue?')) return;
  try {
    await api(`/sales/orders/${orderId}/regenerate-annexure`, { method: 'POST' });
    await renderOrderConfirmationModal(orderId);
  } catch (e) { alert(e.message); }
};
window.saveAnnexureNotes = async (orderId) => {
  try {
    await api(`/order-confirmation/annexure-reviews/${orderId}`, { method: 'PUT', body: JSON.stringify({
      review_notes: val(`ar-notes-${orderId}`), notes: val(`ar-docnotes-${orderId}`),
    })});
    await renderOrderConfirmationModal(orderId);
  } catch (e) { alert(e.message); }
};
window.uploadAnnexureFile = async (orderId) => {
  const fileInput = document.getElementById(`ar-file-${orderId}`);
  if (!fileInput.files[0]) { alert('Choose a file first.'); return; }
  const fd = new FormData();
  fd.append('file', fileInput.files[0]);
  try {
    await apiUpload(`/order-confirmation/annexure-reviews/${orderId}/upload`, fd, 'POST');
    await renderOrderConfirmationModal(orderId);
  } catch (e) { alert(e.message); }
};
window.submitAnnexure = async (orderId) => {
  try { await api(`/order-confirmation/annexure-reviews/${orderId}/submit`, { method: 'POST' }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
window.approveAnnexure = async (orderId) => {
  try { await api(`/order-confirmation/annexure-reviews/${orderId}/approve`, { method: 'POST' }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
window.rejectAnnexure = async (orderId) => {
  const reason = prompt('Reason for rejection (optional):');
  try { await api(`/order-confirmation/annexure-reviews/${orderId}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};
// Admin-only - the only way back to an editable state for an annexure
// already Approved/locked, since Reject only ever acts on PendingApproval.
window.unlockAnnexure = async (orderId) => {
  const reason = prompt('Why does this approved annexure need to be unlocked for revision? (required)');
  if (reason === null) return;
  try { await api(`/order-confirmation/annexure-reviews/${orderId}/unlock`, { method: 'POST', body: JSON.stringify({ reason }) }); await renderOrderConfirmationModal(orderId); }
  catch (e) { alert(e.message); }
};

// Bank Guarantee terms (Round 28) - shared between the New Sales Order form
// (prefix 'so', no existing data) and the per-order Commercial Terms editor
// (prefix `so-terms-${id}`, prefilled from the order row). Declares whether
// an Advance/Performance BG is owed on this order; the actual BG record it
// gets satisfied by is still created separately on the BG Dashboard and
// resolved at read time via bank_guarantees' order_type/order_id link.
// BG amounts on a Sales Order are SO money; the Offer's own BG terms ('ob-terms') are not masked.
const bgAmtHidden = (prefix) => prefix !== 'ob-terms' && !canSoAmt();
function bgTermsFormFields(prefix, o) {
  o = o || {};
  const hideAmt = bgAmtHidden(prefix);
  return `<div class="hod-tools" style="margin-top:10px;border-top:1px dashed var(--border);padding-top:10px;">
    <h4 style="margin-top:0;">Bank Guarantee Terms (optional)</h4>
    <div class="form-grid">
      <div><label><input id="${prefix}-abg-required" type="checkbox" ${o.abg_required ? 'checked' : ''}> Advance BG (ABG) required</label></div>
      <div><label>ABG %</label><input id="${prefix}-abg-pct" type="number" step="0.01" value="${o.abg_percentage ?? ''}"></div>
      ${hideAmt ? '' : `<div><label>ABG Amount (₹, if flat)</label><input id="${prefix}-abg-amt" type="number" value="${o.abg_amount ?? ''}"></div>`}
      <div><label>ABG Validity (days from issue)</label><input id="${prefix}-abg-days" type="number" value="${o.abg_validity_days ?? ''}"></div>
    </div>
    <div class="form-grid">
      <div><label><input id="${prefix}-pbg-required" type="checkbox" ${o.pbg_required ? 'checked' : ''}> Performance BG (PBG) required</label></div>
      <div><label>PBG %</label><input id="${prefix}-pbg-pct" type="number" step="0.01" value="${o.pbg_percentage ?? ''}"></div>
      ${hideAmt ? '' : `<div><label>PBG Amount (₹, if flat)</label><input id="${prefix}-pbg-amt" type="number" value="${o.pbg_amount ?? ''}"></div>`}
      <div><label>PBG Validity (days from issue)</label><input id="${prefix}-pbg-days" type="number" value="${o.pbg_validity_days ?? ''}"></div>
    </div>
    <div><label>BG Terms Notes</label><textarea id="${prefix}-bg-notes" rows="2">${esc(o.bg_terms_notes || '')}</textarea></div>
  </div>`;
}
function readBgTermsFields(prefix) {
  return {
    abg_required: document.getElementById(`${prefix}-abg-required`).checked,
    abg_percentage: val(`${prefix}-abg-pct`) || null,
    abg_amount: bgAmtHidden(prefix) ? null : val(`${prefix}-abg-amt`) || null,
    abg_validity_days: val(`${prefix}-abg-days`) || null,
    pbg_required: document.getElementById(`${prefix}-pbg-required`).checked,
    pbg_percentage: val(`${prefix}-pbg-pct`) || null,
    pbg_amount: bgAmtHidden(prefix) ? null : val(`${prefix}-pbg-amt`) || null,
    pbg_validity_days: val(`${prefix}-pbg-days`) || null,
    bg_terms_notes: val(`${prefix}-bg-notes`) || null,
  };
}
window.addOrder = async () => {
  const lines = SO_LINES.filter(l => l.description && l.description.trim());
  try {
    const r = await api('/sales/orders', { method: 'POST', body: JSON.stringify({
      client_id: val('so-client'), lead_id: val('so-lead') || null, order_value: canSoAmt() ? val('so-value') : undefined, description: val('so-desc'),
      po_number: val('so-po-number'), po_date: val('so-po-date') || null, order_type: val('so-type') || 'Standard',
      advance_percent: val('so-advance-pct') || 0, predispatch_percent: val('so-predispatch-pct') || 0,
      payment_terms: val('so-payment-terms') || null,
      lines,
    })});
    // Commercial terms aren't accepted by the create endpoint (kept
    // separate/optional, Round 16) - a second call sets them if the user
    // filled any of those fields in.
    const delivery = val('so-delivery'), ldPct = val('so-ld-pct'), ldCap = val('so-ld-cap'), ldNotes = val('so-ld-notes');
    const bgTerms = readBgTermsFields('so');
    const hasBgTerms = bgTerms.abg_required || bgTerms.pbg_required || bgTerms.abg_percentage || bgTerms.pbg_percentage || bgTerms.bg_terms_notes;
    if (delivery || ldPct || ldCap || ldNotes || hasBgTerms) {
      await api(`/sales/orders/${r.id}/commercial-terms`, { method: 'PATCH', body: JSON.stringify({
        promised_delivery_date: delivery || null, ld_percentage: ldPct || null, ld_cap_percentage: ldCap || null, ld_trigger_notes: ldNotes || null,
        ...bgTerms,
      })});
    }
    navigate('orders');
  } catch (e) { alert(e.message); }
};
function soTermsForm(o) {
  return `<div class="form-grid" style="margin-top:8px;">
    <div><label>Promised Delivery Date</label><input id="so-terms-delivery-${o.id}" type="date" value="${o.promised_delivery_date || ''}"></div>
    <div><label>LD Rate (%)</label><input id="so-terms-ldpct-${o.id}" type="number" step="0.01" value="${o.ld_percentage ?? ''}"></div>
    <div><label>LD Cap (%)</label><input id="so-terms-ldcap-${o.id}" type="number" step="0.01" value="${o.ld_cap_percentage ?? ''}"></div>
  </div>
  <div><label>Trigger Conditions</label><textarea id="so-terms-ldnotes-${o.id}" rows="2" style="width:100%;">${esc(o.ld_trigger_notes || '')}</textarea></div>
  ${bgTermsFormFields(`so-terms-${o.id}`, o)}
  <div><label>Payment Terms <span class="muted">(reused on every Proforma/Invoice generated against this order)</span></label><textarea id="so-terms-paymentterms-${o.id}" rows="2" style="width:100%;">${esc(o.payment_terms || '')}</textarea></div>
  <button class="btn small" type="button" onclick="saveSOTerms(${o.id})">Save Terms</button>`;
}
window.toggleSOTerms = (id) => {
  const row = document.getElementById(`so-terms-row-${id}`);
  row.style.display = row.style.display !== 'none' ? 'none' : '';
};
window.saveSOTerms = async (id) => {
  try {
    await api(`/sales/orders/${id}/commercial-terms`, { method: 'PATCH', body: JSON.stringify({
      promised_delivery_date: val(`so-terms-delivery-${id}`) || null,
      ld_percentage: val(`so-terms-ldpct-${id}`) || null,
      ld_cap_percentage: val(`so-terms-ldcap-${id}`) || null,
      ld_trigger_notes: val(`so-terms-ldnotes-${id}`) || null,
      payment_terms: val(`so-terms-paymentterms-${id}`) || null,
      ...readBgTermsFields(`so-terms-${id}`),
    })});
    navigate('orders');
  } catch (e) { alert(e.message); }
};

// ---- Customer PO capture + cross-check against the order's own terms ----
// PO_FIELD_MAP lets the exact same bgTermsFormFields/readBgTermsFields BG
// widget used for the order's own terms be reused for the PO's stated BG
// terms too, by mapping po_abg_* <-> abg_* on the way in/out rather than
// building a second near-identical form.
const PO_BG_FIELD_MAP = ['abg_required', 'abg_percentage', 'abg_amount', 'abg_validity_days', 'pbg_required', 'pbg_percentage', 'pbg_amount', 'pbg_validity_days'];
function poToBgShape(o) {
  const shaped = {};
  PO_BG_FIELD_MAP.forEach(k => { shaped[k] = o['po_' + k]; });
  return shaped;
}
function bgShapeToPoFields(fields) {
  const out = {};
  PO_BG_FIELD_MAP.forEach(k => { out['po_' + k] = fields[k]; });
  return out;
}
window.toggleSOPo = async (id) => {
  const row = document.getElementById(`so-po-row-${id}`);
  const opening = row.style.display === 'none';
  row.style.display = opening ? '' : 'none';
  if (opening) await renderSOPoBody(id);
};
async function renderSOPoBody(id) {
  const orders = await api('/sales/orders');
  const o = orders.find(x => x.id === id);
  const body = document.getElementById(`so-po-body-${id}`);
  const mismatches = o.po_mismatch_fields ? JSON.parse(o.po_mismatch_fields) : [];
  body.innerHTML = `
    <div class="form-grid">
      <div><label>Customer PO Status</label>
        <select id="so-po-status-${id}" onchange="document.getElementById('so-po-details-${id}').style.display = this.value === 'Received' ? '' : 'none'">
          <option value="Pending" ${o.po_status === 'Pending' ? 'selected' : ''}>Not yet decided</option>
          <option value="NotProvided" ${o.po_status === 'NotProvided' ? 'selected' : ''}>Not Provided - run on the order's own terms</option>
          <option value="Received" ${o.po_status === 'Received' ? 'selected' : ''}>Received</option>
        </select>
      </div>
    </div>
    <div id="so-po-details-${id}" style="display:${o.po_status === 'Received' ? '' : 'none'};">
      <div class="form-grid">
        <div><label>PO Number</label><input id="so-po-number-${id}" value="${esc(o.po_number)}"></div>
        <div><label>PO Date</label><input id="so-po-date-${id}" type="date" value="${o.po_date || ''}"></div>
        <div><label>PO Delivery Date</label><input id="so-po-delivery-${id}" type="date" value="${o.po_delivery_date || ''}"></div>
        <div><label>PO LD Rate (%)</label><input id="so-po-ldpct-${id}" type="number" step="0.01" value="${o.po_ld_percentage ?? ''}"></div>
        <div><label>PO LD Cap (%)</label><input id="so-po-ldcap-${id}" type="number" step="0.01" value="${o.po_ld_cap_percentage ?? ''}"></div>
      </div>
      ${bgTermsFormFields(`so-po-${id}`, poToBgShape(o))}
    </div>
    <button class="btn small" type="button" onclick="saveSOPo(${id})">Save Customer PO</button>
    <div id="so-po-err-${id}" class="msg err" style="display:none;margin-top:8px;"></div>
    ${o.po_terms_status === 'MismatchPending' || o.po_terms_status === 'MismatchAcknowledged' ? `
      <div class="msg ${o.po_terms_status === 'MismatchPending' ? 'err' : ''}" style="margin-top:10px;">
        <b>${o.po_terms_status === 'MismatchPending' ? 'Terms mismatch - not-yet-started stages are blocked until this is resolved:' : 'Mismatch acknowledged:'}</b>
        <ul style="margin:6px 0 0 18px;">${mismatches.map(m => `<li>${esc(m)}</li>`).join('')}</ul>
        ${o.po_terms_status === 'MismatchAcknowledged' ? `<p class="muted" style="margin:6px 0 0;">${esc(o.po_terms_resolution_notes)}</p>` : `
        <div style="margin-top:8px;">
          <button class="btn small" type="button" onclick="acceptPoTerms(${id})">Accept PO's Terms</button>
          <button class="btn small outline" type="button" onclick="acknowledgePoMismatch(${id})">Acknowledge &amp; Override</button>
        </div>`}
      </div>` : ''}
    <div id="so-po-attachments-${id}" style="margin-top:10px;"></div>
    <details style="margin-top:12px;"><summary style="cursor:pointer;font-weight:600;">Customer Approvals (GA Drawing &amp; Approval Email)</summary><div id="so-appr-${id}" style="margin-top:8px;"></div></details>`;
  renderAttachmentsWidget('sales_order', id, document.getElementById(`so-po-attachments-${id}`), ['CustomerPO', 'Other']);
  renderSoApprovalDocs(id, document.getElementById(`so-appr-${id}`));
}
window.saveSOPo = async (id) => {
  const errEl = document.getElementById(`so-po-err-${id}`);
  errEl.style.display = 'none';
  const status = val(`so-po-status-${id}`);
  try {
    if (status === 'Received') {
      await api(`/sales/orders/${id}/po`, { method: 'PUT', body: JSON.stringify({
        po_status: 'Received', po_number: val(`so-po-number-${id}`), po_date: val(`so-po-date-${id}`) || null,
        po_delivery_date: val(`so-po-delivery-${id}`) || null, po_ld_percentage: val(`so-po-ldpct-${id}`) || null,
        po_ld_cap_percentage: val(`so-po-ldcap-${id}`) || null,
        ...bgShapeToPoFields(readBgTermsFields(`so-po-${id}`)),
      })});
    } else if (status === 'NotProvided') {
      await api(`/sales/orders/${id}/po`, { method: 'PUT', body: JSON.stringify({ po_status: 'NotProvided' }) });
    } else {
      errEl.textContent = 'Pick "Not Provided" or "Received" to save.'; errEl.style.display = 'block'; return;
    }
    await renderSOPoBody(id);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
window.acceptPoTerms = async (id) => {
  if (!confirm("Overwrite this order's own commercial terms with the customer PO's terms?")) return;
  try { await api(`/sales/orders/${id}/po/accept-po-terms`, { method: 'POST' }); navigate('orders'); }
  catch (e) { alert(e.message); }
};
window.acknowledgePoMismatch = async (id) => {
  const reason = prompt('Reason for accepting this mismatch as-is (kept in the audit trail):');
  if (reason === null) return;
  if (!reason.trim()) { alert('Enter a reason.'); return; }
  try {
    await api(`/sales/orders/${id}/po/acknowledge-mismatch`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
    await renderSOPoBody(id);
  } catch (e) { alert(e.message); }
};

// ---- Offers / Quotations ----
async function apiUpload(path, formData, method) {
  const headers = {};
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
  const res = await fetch('/api' + path, { method: method || 'POST', headers, body: formData });
  let data; try { data = await res.json(); } catch (e) { data = {}; }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// ---- Generic attachments widget (Round 3 fix): reused by any page that
// needs "attach a file to this record" without a bespoke per-feature table.
// `documentTypes` is optional - when given (e.g. Foreign Payments'
// Payment Advice/Bill of Entry/... categories), a category dropdown shows
// next to the file picker and is sent as document_type on upload; every
// other caller omits it and behaves exactly as before.
// Customer-approved GA drawing (one live file, a new upload replaces it; printed in the Annexure PDF) + approval email / sign-off
// files (several). Needs sales_order.manage server-side; the buttons are simply refused for anyone without it.
const SO_APPROVAL_SLOTS = [
  ['approved_ga_drawing', 'Approved GA Drawing', '.pdf,image/*', 'PDF or image. One live file - attaching another replaces it. Printed in the Annexure PDF.'],
  ['ga_approval_email', 'Approval Email / Sign-off', '.pdf,.eml,.msg,image/*', 'The customer\'s approval mail or sign-off (.eml, .msg, PDF or screenshot). Kept on the order only.'],
];
async function renderSoApprovalDocs(orderId, container) {
  if (!container) return;
  const list = await api(`/attachments/sales_order/${orderId}`);
  container.innerHTML = SO_APPROVAL_SLOTS.map(([tag, label, accept, hint]) => {
    const rows = list.filter(a => a.document_type === tag);
    return `<div style="margin-bottom:12px;" data-appr="${tag}">
      <div style="font-weight:600;font-size:13px;">${label} <span class="muted" style="font-weight:400;">${esc(hint)}</span></div>
      ${rows.length ? rows.map(a => `<div style="display:flex;gap:8px;align-items:center;font-size:13px;margin:2px 0;">
        <a href="${esc(a.file_path)}" target="_blank">${esc(a.original_name || a.file_path)}</a>
        <span class="muted">${esc(fmtDMY(a.uploaded_at))} ${a.uploaded_by_name ? '(' + esc(a.uploaded_by_name) + ')' : ''}</span>
        <button class="btn small outline" type="button" data-appr-remove="${a.id}">Remove</button></div>`).join('') : '<div class="muted" style="font-size:13px;">Nothing attached yet.</div>'}
      <div style="margin-top:4px;display:flex;gap:8px;align-items:center;"><input type="file" accept="${accept}" data-appr-file>
        <button class="btn small" type="button" data-appr-upload>${tag === 'approved_ga_drawing' && rows.length ? 'Replace' : 'Attach File'}</button></div></div>`;
  }).join('');
  const again = () => renderSoApprovalDocs(orderId, container);
  container.querySelectorAll('[data-appr-remove]').forEach(b => { b.onclick = async () => {
    if (!confirm('Remove this file?')) return;
    try { await api('/attachments/' + b.getAttribute('data-appr-remove'), { method: 'DELETE' }); again(); } catch (e) { alert(e.message); }
  }; });
  container.querySelectorAll('[data-appr]').forEach(box => {
    box.querySelector('[data-appr-upload]').onclick = async () => {
      const f = box.querySelector('[data-appr-file]').files[0];
      if (!f) return alert('Choose a file first.');
      const fd = new FormData(); fd.append('file', f); fd.append('document_type', box.getAttribute('data-appr'));
      try { await apiUpload(`/attachments/sales_order/${orderId}`, fd); again(); } catch (e) { alert(e.message); }
    };
  });
}
async function renderAttachmentsWidget(entityType, entityId, container, documentTypes) {
  if (!entityId) { container.innerHTML = ''; return; }
  // the Customer Approvals block (renderSoApprovalDocs) owns the approved-drawing / approval-email files
  const list = (await api(`/attachments/${entityType}/${entityId}`)).filter(a => !(entityType === 'sales_order' && SO_APPROVAL_SLOTS.some(sl => sl[0] === a.document_type)));
  container.innerHTML = `
    <div class="attachments-widget" style="margin-top:8px;">
      <div style="font-weight:600;font-size:13px;margin-bottom:4px;">Attachments</div>
      ${list.length ? list.map(a => `
        <div style="display:flex;align-items:center;gap:8px;font-size:13px;margin-bottom:2px;">
          <a href="${esc(a.file_path)}" target="_blank">${esc(a.original_name || a.file_path)}</a>
          ${a.document_type ? `<span class="badge Draft">${esc(a.document_type)}</span>` : ''}
          <span class="muted">(${esc(a.uploaded_by_name)||'-'})</span>
          <button class="btn small outline" type="button" data-att-remove="${a.id}">Remove</button>
        </div>`).join('') : '<div class="muted" style="font-size:13px;">No attachments yet.</div>'}
      <div style="margin-top:6px;display:flex;gap:8px;align-items:center;">
        ${documentTypes ? `<select data-att-doctype><option value="">Category (optional)</option>${documentTypes.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select>` : ''}
        <input type="file" data-att-file>
        <button class="btn small" type="button" data-att-upload>Attach File</button>
      </div>
    </div>`;
  container.querySelectorAll('[data-att-remove]').forEach(btn => {
    btn.onclick = async () => { await api('/attachments/' + btn.getAttribute('data-att-remove'), { method: 'DELETE' }); renderAttachmentsWidget(entityType, entityId, container, documentTypes); };
  });
  const uploadBtn = container.querySelector('[data-att-upload]');
  const fileInput = container.querySelector('[data-att-file]');
  const docTypeSelect = container.querySelector('[data-att-doctype]');
  uploadBtn.onclick = async () => {
    if (!fileInput.files.length) { alert('Choose a file first.'); return; }
    const fd = new FormData();
    fd.append('file', fileInput.files[0]);
    if (docTypeSelect && docTypeSelect.value) fd.append('document_type', docTypeSelect.value);
    try {
      await apiUpload(`/attachments/${entityType}/${entityId}`, fd);
      renderAttachmentsWidget(entityType, entityId, container, documentTypes);
    } catch (e) { alert(e.message); }
  };
}

let CURRENT_OFFER_ID = null;
let CURRENT_OFFER_TAB = 'scope';
let CURRENT_OFFER = null; // the offer header last fetched for the open builder - used to decide whether an edit will fork a new version
let OFFER_TERM_LIBRARY = []; // active offer_clause_library rows, category 'term' - refreshed each time renderOfferBuilder runs
let OFFER_TEXT_LIBRARY = { inclusion: [], exclusion: [], utilities: [], instrument_air: [] };
let OFFER_REQUIRE_LIBRARY_CLAUSES = false; // governance.require_library_clauses, as of the last renderOfferBuilder

// Any offer edit past Draft forks a new version server-side rather than
// overwriting a version that may already be with the customer (see
// lib/offerVersioning.js) - this asks up front so it isn't a silent
// surprise, and optionally captures why, which shows up in Version History.
// Returns null if the user cancels, else a (possibly empty) reason string.
function confirmOfferRevision(offer) {
  if (!offer || offer.status === 'Draft') return '';
  return prompt(
    `This offer has already been ${offer.status}. Saving this change will create a new version (v${offer.version + 1}) rather than overwrite the version already sent.\n\nOptionally, describe why you're revising it (shown in Version History):`,
    ''
  );
}
// After any content mutation that might have forked a new version, land the
// builder on whichever offer id is now current and refresh what's on screen.
async function afterOfferMutation(result, msg) {
  if (!document.getElementById('offer-builder-panel')) return; // closed or logged out while saving
  if (result && result.newVersion) {
    await loadOfferBuilder(result.offerId);
    offerBuilderMsg((msg || 'Saved') + ' as a new version.');
  } else {
    if (result && result.offerId) CURRENT_OFFER_ID = result.offerId;
    const data = await api('/offers/' + CURRENT_OFFER_ID);
    CURRENT_OFFER = data.offer;
    refreshOfferTabLabels(data.offer);
    await renderOfferTab(data);
    if (msg) offerBuilderMsg(msg);
  }
}
// Tab labels show "(excluded)" for a section whose "Include in generated PDF"
// flag is off - keeps that in sync after an in-place save (saveKvTab/
// saveTextTab) without re-rendering the whole header and losing tab focus.
function refreshOfferTabLabels(o) {
  const labels = {
    tech: 'Technical Specification' + (o.show_tech_specs === 0 ? ' (excluded)' : ''),
    boughtout: 'Make of Bought Out Items' + (o.show_bought_out === 0 ? ' (excluded)' : ''),
    text: 'Inclusions / Exclusions / Utilities' + (o.show_inclusions_exclusions === 0 ? ' (excluded)' : ''),
  };
  const tabsBar = document.querySelector('#offer-builder-panel .tabs');
  if (!tabsBar) return;
  Object.entries(labels).forEach(([id, label]) => {
    const tabEl = tabsBar.querySelector(`.tab[data-tab-id="${id}"]`);
    if (tabEl) tabEl.textContent = label;
  });
}

PAGES.offers = async (el) => {
  const [offers, clients, leads] = await Promise.all([api('/offers'), api('/masters/clients'), api('/sales/leads')]);
  window.__OFFERS_CACHE = offers;
  window.__OFFERS_CLIENTS = clients;
  window.__OFFERS_LEADS = leads;
  el.innerHTML = `
    <button type="button" class="btn small" onclick="openNewOfferModal()">New Offer</button>
    <button type="button" class="btn small outline" onclick="reportOffers()">Generate Report (CSV)</button>
    ${collapsiblePanel('offers-list', `<span id="of-count">All Offers (${offers.length})</span>`, `
      ${renderListSearch('offers', offers, ['offer_no', 'client_name', 'group_name', 'subject', 'status', 'lead_enquiry_details'], (rows) => {
        document.getElementById('of-table-wrap').innerHTML = customerGroupedHTML(rows, 'of', OFFER_LIST_COLUMNS, offerRowHTML, OFFER_SORT_OPTS);
        document.getElementById('of-count').textContent = 'All Offers (' + rows.length + ')';
      }, 'Search by offer no, client, subject, status...')}
      <div id="of-table-wrap">${customerGroupedHTML(offers, 'of', OFFER_LIST_COLUMNS, offerRowHTML, OFFER_SORT_OPTS)}</div>
    `)}
    <div class="panel" id="offer-copy-panel" style="display:none;">
      <h3>Copy Offer to Another Customer</h3>
      <p class="muted">Copying <b id="ocp-source-label"></b> — creates a brand-new Draft offer (its own offer number, starting at version 1, no link back to the original) with all of this offer's content: scope items, pictures, specifications, terms, everything. The original offer is never changed.</p>
      <div class="form-grid">
        <div><label>Customer</label>${clientPickerHTML('ocp-client', clients, '')}</div>
        <div><label>Linked Enquiry / RFQ (optional)</label><select id="ocp-lead">
          <option value="">-- None --</option>
          ${leads.map(l => `<option value="${l.id}">${esc(l.client_name)} - ${esc(l.product_interest || l.enquiry_details || ('Lead #' + l.id))}</option>`).join('')}
        </select></div>
        <div><label>Contact Person</label><input id="ocp-contact"></div>
        <div><label>Contact Phone</label><input id="ocp-phone"></div>
        <div><label>Contact Email</label><input id="ocp-email"></div>
      </div>
      <div class="hig-savebar">
      <button type="button" class="btn" onclick="submitCopyOffer()">Create Copy</button>
      <button class="btn outline" type="button" onclick="document.getElementById('offer-copy-panel').style.display='none'">Cancel</button>
      </div>
      <div id="ocp-err" class="msg err" style="display:none;"></div>
    </div>
  `;
};
// Client picked/switched on New Offer (2026-10-14) - always overwrites
// Contact Person/Phone/Email from that client's own saved record, per the
// owner's explicit "always overwrite" answer - picking a client is expected
// to load their current default contact, not merge with whatever was typed
// for a previously-selected client.
window.prefillOfferContactFromClient = () => {
  const id = Number(val('nf-client'));
  const c = (window.__OFFERS_CLIENTS || []).find(x => x.id === id);
  if (!c) return;
  document.getElementById('nf-contact').value = c.contact_person || '';
  document.getElementById('nf-phone').value = c.phone || '';
  document.getElementById('nf-email').value = c.email || '';
};
// Column labels + single-row renderer split out of what used to be one
// tableHTML()-calling renderOfferRows(rows) (2026-10-14) - see the identical
// ORDER_LIST_COLUMNS/orderRowHTML split above and customerGroupedHTML()'s
// own comment for why (one shared <table> per list instead of one per
// Customer Group rollup, so column widths line up across every group).
const OFFER_LIST_COLUMNS = ['Offer No', 'Client', 'Enquiry/RFQ', 'Subject', 'Owner', 'Date', 'Status', ''];
// Click-to-sort column headers on the All Offers list (2026-10-27) - every
// column sortable except the trailing Action column (field: null there).
const OFFER_SORT_OPTS = { containerId: 'of-table-wrap', sortKey: 'of-sort', fields: ['offer_no', 'client_name', 'lead_enquiry_details', 'subject', 'owner_name', 'offer_date', 'status', null] };
function offerRowHTML(o) {
  return `<tr><td>${esc(o.offer_no)}</td><td>${esc(o.client_name)}</td><td>${esc(o.lead_enquiry_details) || '-'}</td><td>${esc(o.subject)}</td><td>${esc(o.owner_name) || '-'}</td><td>${fmtDMY(o.offer_date)}</td><td>${badge(o.status)}</td>
    <td>${actionButtonsCell(`
      <button type="button" class="btn small outline" onclick="openOfferBuilder(${o.id})">Open</button>
      <button type="button" class="btn small outline" onclick="toggleOfferScope(${o.id})">Terms &amp; Scope</button>
      <button type="button" class="btn small outline" onclick="openSendOfferEmail(${o.id})">Send Email</button>
      <button type="button" class="btn small outline" onclick="openCopyOfferPanel(${o.id})">Copy to...</button>
      ${driveLinkHTML(o.workdrive_folder_url)}
      ${ME.role === 'Admin' && !o.locked ? `<button type="button" class="btn small outline" onclick="openTransferOfferOwner(${o.id})">Transfer Owner</button>` : ''}
      ${ME.role === 'Admin' && !o.locked ? `<button type="button" class="btn small red" onclick="deleteOfferRow(${o.id})">Delete</button>` : ''}
    `)}</td></tr>
    <tr id="of-scope-row-${o.id}" style="display:none;"><td colspan="8"><h4 style="margin:0 0 6px;">Terms &amp; Conditions &middot; Inclusions / Exclusions / Utilities</h4><div id="of-scope-body-${o.id}"></div></td></tr>`;
}
// `labelOverride`, when given, skips the __OFFERS_CACHE lookup entirely -
// used by "Create Offer from Template" (useTemplate() below), since a
// Standard Template is deliberately excluded from GET /offers (and so
// never appears in that cache) and has no client_name to show anyway.
window.openCopyOfferPanel = (id, labelOverride) => {
  let label = labelOverride;
  if (!label) {
    const o = (window.__OFFERS_CACHE || []).find(x => x.id === id);
    if (!o) return;
    label = `${o.offer_no} (${o.client_name})`;
  }
  window.__COPY_SOURCE_OFFER_ID = id;
  document.getElementById('ocp-source-label').textContent = label;
  resetSearchPicker('ocp-client');
  document.getElementById('ocp-lead').value = '';
  document.getElementById('ocp-contact').value = '';
  document.getElementById('ocp-phone').value = '';
  document.getElementById('ocp-email').value = '';
  document.getElementById('ocp-err').style.display = 'none';
  const panel = document.getElementById('offer-copy-panel');
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth' });
};
window.submitCopyOffer = async () => {
  const errEl = document.getElementById('ocp-err');
  errEl.style.display = 'none';
  const clientId = val('ocp-client');
  if (!clientId) { errEl.textContent = 'Pick a customer to copy this offer to.'; errEl.style.display = 'block'; return; }
  try {
    const r = await api(`/offers/${window.__COPY_SOURCE_OFFER_ID}/copy`, { method: 'POST', body: JSON.stringify({
      client_id: clientId, lead_id: val('ocp-lead') || null,
      contact_person: val('ocp-contact'), contact_phone: val('ocp-phone'), contact_email: val('ocp-email'),
    })});
    document.getElementById('offer-copy-panel').style.display = 'none';
    await openOfferBuilder(r.id);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// "Create Offer from Template" (Offer Field Options page) - reuses the
// existing Copy-to-another-customer flow unchanged (routes/offers.js's
// POST /:id/copy never reads the source's client_id, only writes the new
// one from the request body, so copying FROM a client-less template works
// exactly like copying from any other offer) - it just lives on the main
// Offers page's DOM, so this navigates there first.
window.useTemplate = async (id, subject) => {
  await navigate('offers');
  openCopyOfferPanel(id, 'Standard Template: ' + subject);
};
window.deleteOfferTemplate = async (id) => {
  if (!confirm('Permanently delete this Standard Template? This cannot be undone.')) return;
  try {
    await api('/offers/' + id, { method: 'DELETE' });
    if (id === CURRENT_OFFER_ID) discardOfferBuilder();
    navigate('offer-options');
  } catch (e) { alert(e.message); }
};
window.createOfferTemplate = async () => {
  const errEl = document.getElementById('ot-err');
  errEl.style.display = 'none';
  const subject = val('ot-subject').trim();
  if (!subject) { errEl.textContent = 'Give the template a name.'; errEl.style.display = 'block'; return; }
  try {
    const r = await api('/offers', { method: 'POST', body: JSON.stringify({ is_template: true, subject }) });
    await openOfferBuilder(r.id);
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; }
};
// "Save as Template" (Admin-only, Offer Builder page) - spins off a new
// Standard Template from this real offer's full content (scope/specs/terms/
// pictures) without touching this offer at all, skipping the hand-rebuild
// createOfferTemplate() above requires for a template that closely matches
// one already on file. routes/offers.js's POST /:id/save-as-template clears
// every customer-identifying field server-side; this just asks for the new
// template's name (defaulting to this offer's own subject) before calling it.
window.saveOfferAsTemplate = async () => {
  const subject = prompt('Name for the new template:', CURRENT_OFFER ? CURRENT_OFFER.subject || '' : '');
  if (subject === null) return;
  const trimmed = subject.trim();
  if (!trimmed) { alert('Give the template a name.'); return; }
  try {
    const r = await api('/offers/' + CURRENT_OFFER_ID + '/save-as-template', { method: 'POST', body: JSON.stringify({ subject: trimmed }) });
    await openOfferBuilder(r.id);
  } catch (e) { alert(e.message); }
};
// Admin: move an offer family (every revision) to another user. `id` may be any revision; the builder passes CURRENT_OFFER_ID.
window.openTransferOfferOwner = async (id) => {
  let offer, users;
  try {
    [offer, users] = await Promise.all([api('/offers/' + id).then(r => r.offer), api('/masters/users')]);
  } catch (e) { alert(e.message); return; }
  const leadOwned = offer.lead_id && offer.lead_owner_id === offer.owner_id;
  openAppModal('Transfer Offer Owner', `
    <p>Offer <b>${esc(offer.offer_no)}</b> &mdash; current owner: <b>${esc(offer.owner_name) || 'none'}</b>. Every revision moves to the new owner.</p>
    <label>New owner</label>
    <select id="tfo-user"><option value="">Select user...</option>${users.filter(u => u.is_active && u.id !== offer.owner_id).map(u => `<option value="${u.id}">${esc(u.full_name)}</option>`).join('')}</select>
    <label>Reason (required)</label><textarea id="tfo-reason" rows="2"></textarea>
    ${offer.lead_id ? `<label><input type="checkbox" id="tfo-lead" ${leadOwned ? 'checked' : ''}> Also reassign the linked lead</label>` : ''}
    <div id="tfo-err" class="msg err" style="display:none;"></div>
    <button type="button" class="btn" onclick="submitTransferOfferOwner(${offer.id})">Transfer</button>`);
};
window.submitTransferOfferOwner = async (id) => {
  const err = document.getElementById('tfo-err');
  err.style.display = 'none';
  const lead = document.getElementById('tfo-lead');
  try {
    await api(`/offers/${id}/transfer-owner`, { method: 'POST', body: JSON.stringify({
      new_owner_id: val('tfo-user'), reason: val('tfo-reason'), reassign_lead: !!(lead && lead.checked) }) });
    closeAppModal();
    if (CURRENT_OFFER_ID) await loadOfferBuilder(CURRENT_OFFER_ID);
    if (document.getElementById('of-table-wrap')) navigate('offers');
  } catch (e) { err.textContent = e.message; err.style.display = 'block'; }
};
window.deleteOfferRow = async (id) => {
  if (!confirm('Permanently delete this offer? This cannot be undone.')) return;
  try {
    await api('/offers/' + id, { method: 'DELETE' });
    if (id === CURRENT_OFFER_ID) discardOfferBuilder();
    navigate('offers');
  } catch (e) { alert(e.message); }
};
window.reportOffers = async () => {
  const offers = await api('/offers');
  downloadCSV('offers_report.csv', offers, ['id', 'offer_no', 'client_name', 'subject', 'offer_date', 'status', 'sales_order_id']);
};
// New Offer: its own full-screen overlay, not openAppModal(), so another popup opened while it is
// minimized cannot replace the draft. Only X (or a successful Save) closes it.
const NEW_OFFER_FIELDS = ['nf-client', 'nf-lead', 'nf-contact', 'nf-phone', 'nf-email', 'nf-subject'];
const newClientDirty = () => [...document.querySelectorAll('#nc-panel :is(input:not([type=checkbox]), select, textarea)')].some(f => f.value.trim());
const newOfferDirty = () => !!document.getElementById('new-offer-overlay') && (NEW_OFFER_FIELDS.some(id => val(id).trim()) || newClientDirty());
function newOfferLeadOptions(leads) {
  return '<option value="">-- None --</option>' +
    leads.map(l => `<option value="${l.id}">${esc(l.client_name)} - ${esc(l.product_interest || l.enquiry_details || ('Lead #' + l.id))}</option>`).join('');
}
// Full-screen overlays (Offers here, Purchase Requests in purchase.js) can all be docked; only one is ever expanded.
const OFFER_OVERLAYS = ['new-offer', 'offer-builder', 'new-pr', 'pr-edit'];
function showOfferOverlay(name, show) {
  let expanded = false;
  OFFER_OVERLAYS.forEach(n => {
    const overlay = document.getElementById(n + '-overlay');
    if (!overlay) return;
    const on = n === name ? show : !show && !overlay.hidden;
    overlay.hidden = !on;
    document.getElementById(n + '-dock').hidden = on;
    expanded = expanded || on;
  });
  document.getElementById('app').inert = expanded; // keeps keyboard focus inside the overlay
}
function mountOfferOverlay(name, overlay, dockHTML, mod = 'sales') {
  overlay.id = name + '-overlay';
  overlay.className = `full-overlay hig-mod-scope mod-${mod}`;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', name + '-title');
  const dock = document.createElement('div');
  dock.id = name + '-dock';
  dock.className = 'offer-dock';
  dock.innerHTML = dockHTML;
  let docks = document.getElementById('offer-docks');
  if (!docks) {
    docks = document.createElement('div'); docks.id = 'offer-docks'; document.body.append(docks);
    // scroll room under every page, as tall as the stack of docks actually is, so it never hides the last rows
    new ResizeObserver(() => document.body.style.setProperty('--dock-room', docks.offsetHeight ? `${docks.offsetHeight + parseFloat(getComputedStyle(docks).bottom) + 24}px` : '0px')).observe(docks);
  }
  docks.append(dock);
  document.body.append(overlay);
}
function unmountOfferOverlay(name) {
  const overlay = document.getElementById(name + '-overlay');
  if (!overlay) return;
  overlay.remove();
  document.getElementById(name + '-dock').remove();
  document.getElementById('app').inert = OFFER_OVERLAYS.some(n => { const o = document.getElementById(n + '-overlay'); return o && !o.hidden; });
}
const showNewOffer = (show) => showOfferOverlay('new-offer', show);
window.openNewOfferModal = () => {
  if (document.getElementById('new-offer-overlay')) return restoreNewOffer();
  const clients = window.__OFFERS_CLIENTS || [];
  const overlay = document.createElement('div');
  overlay.innerHTML = `
    <div class="no-bar no-head"><h3 id="new-offer-title">New Offer</h3>
      <button type="button" class="btn small outline" id="no-min" onclick="minimizeNewOffer()">Minimize</button>
      <button type="button" class="btn small outline" id="no-close" aria-label="Close" onclick="closeNewOffer()">&times;</button>
    </div>
    <div class="no-body"><div class="no-col">
      <div class="form-grid">
        <div><label>Client</label><div class="no-client">${clientPickerHTML('nf-client', clients, '', null, 'onchange="prefillOfferContactFromClient()"')}
          ${has('lead.manage', 'sales_order.manage') ? '<button type="button" class="btn small outline" id="nc-open" onclick="openNewClientPanel()">+ New Client</button>' : ''}</div></div>
        <div><label>Linked Enquiry / RFQ (optional)</label><select id="nf-lead">${newOfferLeadOptions(window.__OFFERS_LEADS || [])}</select></div>
        <div><label>Contact Person</label><input id="nf-contact"></div>
        <div><label>Contact Phone</label><input id="nf-phone"></div>
        <div><label>Contact Email</label><input id="nf-email"></div>
        <div><label>Subject / Machine</label><input id="nf-subject" placeholder="e.g. Electronic Weighing and Bagging System"></div>
      </div>
      <div id="no-noclients" class="msg err" ${clients.length ? 'hidden' : ''}>Add a client first (Sales &amp; Marketing &rarr; Clients).</div>
      <div id="nc-panel" class="panel" hidden></div>
      <div id="no-err" class="msg err" role="alert" hidden></div>
    </div></div>
    <div class="no-bar no-foot"><div class="no-col"><button type="button" class="btn" id="no-save" onclick="createOffer()">Save</button></div></div>`;
  mountOfferOverlay('new-offer', overlay, `<span>Draft: New Offer</span>
    <button type="button" class="btn small" onclick="restoreNewOffer()">Restore</button>
    <button type="button" class="btn small outline" aria-label="Discard draft" onclick="closeNewOffer()">&times;</button>`);
  showNewOffer(true);
  document.getElementById('nf-client-search').focus();
};
window.minimizeNewOffer = () => showNewOffer(false);
// Reloads both lists so a client / enquiry added while minimized is pickable; selections are kept.
window.restoreNewOffer = () => { showNewOffer(true); return refreshNewOfferLists(); };
async function refreshNewOfferLists() {
  try {
    const [clients, leads] = await Promise.all([api('/masters/clients'), api('/sales/leads')]);
    const leadSel = document.getElementById('nf-lead');
    if (!leadSel) return; // closed or logged out while loading
    window.__OFFERS_CLIENTS = clients;
    window.__OFFERS_LEADS = leads;
    SEARCH_PICKER_STATE['nf-client'].records = clients;
    resetSearchPicker('nf-client');
    const lead = leadSel.value;
    leadSel.innerHTML = newOfferLeadOptions(leads);
    leadSel.value = leads.some(l => String(l.id) === lead) ? lead : '';
    document.getElementById('no-noclients').hidden = !!clients.length;
  } catch (e) { /* the lists already in the draft stay usable */ }
}

// ---- "+ New Client" inside the New Offer draft: an inline panel, so a stray click cannot lose it ----
function newClientAddressHTML(p) {
  return `<div class="form-grid">
    <div><label>Label</label><input id="${p}-label" placeholder="e.g. Head Office, Plant 2"></div>
    <div><label>GSTIN</label><input id="${p}-gstin"></div>
    <div><label>Address Line 1</label><input id="${p}-line1"></div>
    <div><label>Address Line 2</label><input id="${p}-line2"></div>
    <div><label>City</label><input id="${p}-city"></div>
    <div><label>State</label>${statePickerHTML(p + '-state', '')}</div>
    <div><label>State Code</label><input id="${p}-state-code" placeholder="e.g. 06"></div>
    <div><label>Pincode</label><input id="${p}-pincode"></div>
  </div>`;
}
const readNewClientAddress = (p) => ({
  label: val(p + '-label'), gstin: val(p + '-gstin'), line1: val(p + '-line1'), line2: val(p + '-line2'),
  city: val(p + '-city'), state: val(p + '-state'), state_code: val(p + '-state-code'), pincode: val(p + '-pincode'),
});
window.openNewClientPanel = async () => {
  const panel = document.getElementById('nc-panel');
  if (!panel.hidden) return panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  panel.hidden = false;
  document.getElementById('no-save').disabled = true; // finish or cancel the client first
  window.__CLIENT_GROUPS = await api('/masters/client-groups').catch(() => []);
  if (!panel.isConnected) return;
  panel.innerHTML = `
    <h3>New Client</h3>
    <div class="form-grid">
      <div><label>Name (required)</label><input id="nc-name"></div>
      <div><label>Contact Person</label><input id="nc-contact"></div>
      <div><label>Phone</label><input id="nc-phone"></div>
      <div><label>Email</label><input id="nc-email"></div>
      <div><label>GSTIN</label><input id="nc-gstin"></div>
      <div><label>Source</label><input id="nc-source" placeholder="Referral / Website / Exhibition"></div>
      <div><label>Customer Group <span class="muted">(optional)</span></label><select id="nc-group">${clientGroupOptionsHTML('')}</select></div>
    </div>
    <label>Address <span class="muted">(printed on offers; left blank, it is filled from Bill To)</span></label>
    <textarea id="nc-address" rows="2" style="width:100%;"></textarea>
    <h4>Bill To <span class="muted">(optional)</span></h4>
    ${newClientAddressHTML('nc-bill')}
    <h4>Ship To <span class="muted">(optional)</span></h4>
    <label><input type="checkbox" id="nc-same" onchange="document.getElementById('nc-ship').hidden = this.checked"> Same as Bill To</label>
    <div id="nc-ship">${newClientAddressHTML('nc-ship')}</div>
    <div id="nc-err" class="msg err" role="alert" hidden></div>
    <div class="no-actions">
      <button type="button" class="btn" id="nc-save" onclick="saveNewClient()">Save Client</button>
      <button type="button" class="btn outline" id="nc-cancel" onclick="cancelNewClient()">Cancel</button>
    </div>`;
  document.getElementById('nc-name').focus();
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
};
function closeNewClientPanel() {
  const panel = document.getElementById('nc-panel');
  panel.hidden = true;
  panel.innerHTML = '';
  document.getElementById('no-save').disabled = false;
}
window.cancelNewClient = () => {
  if (newClientDirty() && !confirm('Discard this new client? What you have entered for it will be lost.')) return;
  closeNewClientPanel();
};
window.saveNewClient = async () => {
  const errEl = document.getElementById('nc-err');
  const fail = (msg) => { errEl.textContent = msg; errEl.hidden = false; errEl.scrollIntoView({ block: 'nearest' }); };
  errEl.hidden = true;
  const same = document.getElementById('nc-same').checked;
  const payload = {
    name: val('nc-name').trim(), contact_person: val('nc-contact'), phone: val('nc-phone'), email: val('nc-email'),
    gstin: val('nc-gstin').trim(), source: val('nc-source'), group_id: val('nc-group') || null, address: val('nc-address'),
    billing: readNewClientAddress('nc-bill'),
  };
  payload.shipping = same ? payload.billing : readNewClientAddress('nc-ship');
  if (!payload.name) return fail('Client name is required.');
  if (same && !payload.billing.line1.trim()) return fail('Fill Bill To (Address Line 1) first, or untick "Same as Bill To".');
  const buttons = ['nc-save', 'nc-cancel', 'no-close'].map(id => document.getElementById(id));
  const busy = (on) => buttons.forEach(b => { b.disabled = on; });
  busy(true);
  let r;
  try {
    const existing = await api('/masters/clients');
    if (existing.some(c => (c.name || '').trim().toLowerCase() === payload.name.toLowerCase()) &&
        !confirm(`A client named "${payload.name}" already exists. Create another one anyway?`)) return busy(false);
    r = await api('/masters/clients', { method: 'POST', body: JSON.stringify(payload) });
  } catch (e) { busy(false); return fail(e.message); }
  if (!errEl.isConnected) return; // logged out while saving
  busy(false);
  closeNewClientPanel();
  // listed locally first, so it is selectable even if the reload below fails
  window.__OFFERS_CLIENTS = [...(window.__OFFERS_CLIENTS || []), { ...payload, id: r.id }];
  SEARCH_PICKER_STATE['nf-client'].records = window.__OFFERS_CLIENTS;
  resetSearchPicker('nf-client');
  await refreshNewOfferLists();
  if (!document.getElementById('nf-client')) return;
  document.getElementById('nf-client').value = String(r.id);
  document.getElementById('nf-lead').value = ''; // another client's enquiry must not stay linked
  document.getElementById('no-noclients').hidden = true;
  prefillOfferContactFromClient();
};
window.discardNewOfferDraft = () => unmountOfferOverlay('new-offer');
window.closeNewOffer = () => {
  if (newOfferDirty() && !confirm('Discard this New Offer draft? What you have entered will be lost.')) return;
  discardNewOfferDraft();
};
window.addEventListener('beforeunload', (e) => { if (newOfferDirty() || offerDirtyAreas().length) { e.preventDefault(); e.returnValue = ''; } });
window.createOffer = async () => {
  const errEl = document.getElementById('no-err');
  const fail = (msg) => { errEl.textContent = msg; errEl.hidden = false; errEl.scrollIntoView({ block: 'nearest' }); };
  errEl.hidden = true;
  if (!val('nf-client')) return fail('Pick a client.');
  const buttons = ['no-save', 'no-min', 'no-close'].map(id => document.getElementById(id));
  const busy = (on) => buttons.forEach(b => { b.disabled = on; });
  busy(true);
  let r;
  try {
    r = await api('/offers', { method: 'POST', body: JSON.stringify({
      client_id: val('nf-client'), lead_id: val('nf-lead') || null, contact_person: val('nf-contact'), contact_phone: val('nf-phone'), contact_email: val('nf-email'), subject: val('nf-subject')
    })});
  } catch (e) { busy(false); return fail(e.message); }
  discardNewOfferDraft();
  await navigate('offers');
  try { await openOfferBuilder(r.id); } catch (e) { alert(e.message); }
};

// ---- Offer Builder: full-screen overlay with Minimize / Restore; only X closes it ----
// Unsaved input is "what differs from the last render", tracked for three areas that save separately.
const OFFER_AREA_LABELS = { header: 'the offer header', notes: 'Scope Notes', tab: 'this tab' };
let OFFER_CLEAN = {};
function offerAreaState(area) {
  const panel = document.getElementById('offer-builder-panel');
  const root = panel && panel.querySelector(area === 'header' ? ':scope > .form-grid' : '#offer-tab-content');
  if (!root) return '';
  let fields = [...root.querySelectorAll('input, select, textarea')];
  if (area === 'notes') fields = fields.filter(f => f.id === 'it-scope-notes');
  // library pickers only choose what a button then inserts, so a bare choice is not unsaved work
  if (area === 'tab') fields = fields.filter(f => f.id !== 'it-scope-notes' && f.id !== 'eqref-select' && !f.id.endsWith('lib-pick') && !f.matches('[data-att-doctype]'));
  return JSON.stringify(fields.map(f => f.type === 'checkbox' ? f.checked : f.type === 'file' ? f.files.length : f.value));
}
const markOfferClean = (...areas) => areas.forEach(a => { OFFER_CLEAN[a] = offerAreaState(a); });
const offerDirtyAreas = () => Object.keys(OFFER_CLEAN).filter(a => offerAreaState(a) !== OFFER_CLEAN[a]);
// Asks before a re-render drops typing the action does not save. The header is only re-rendered by a full reload (e.g. a new version).
function offerKeepOk(saved = [], reloadsAll = !!CURRENT_OFFER && CURRENT_OFFER.status !== 'Draft') {
  const lost = offerDirtyAreas().filter(a => !saved.includes(a) && (reloadsAll || a !== 'header'));
  return !lost.length || confirm(`Unsaved changes in ${lost.map(a => OFFER_AREA_LABELS[a]).join(' and ')} will be lost. Continue?`);
}
function offerBuilderMsg(text) {
  const host = document.getElementById('offer-builder-msg');
  if (host) showMsg(host, text, true);
}
async function loadOfferBuilder(id) {
  if (!document.getElementById('offer-builder-overlay')) {
    const overlay = document.createElement('div');
    overlay.innerHTML = `
      <div class="no-bar no-head"><h3 id="offer-builder-title">Offer</h3>
        <button type="button" class="btn small outline" onclick="minimizeOfferBuilder()">Minimize</button>
        <button type="button" class="btn small outline" aria-label="Close" onclick="closeOfferBuilder()">&times;</button>
      </div>
      <div id="offer-builder-msg"></div>
      <div class="no-body"><div class="no-col" id="offer-builder-panel"></div></div>`;
    mountOfferOverlay('offer-builder', overlay, `<span id="offer-builder-dock-label">Offer</span>
      <button type="button" class="btn small" onclick="restoreOfferBuilder()">Restore</button>
      <button type="button" class="btn small outline" aria-label="Close offer" onclick="closeOfferBuilder()">&times;</button>`);
  }
  const panel = document.getElementById('offer-builder-panel');
  if (id !== CURRENT_OFFER_ID || !panel.firstElementChild) {
    panel.innerHTML = '<div class="empty">Loading...</div>';
    document.getElementById('offer-builder-title').textContent = document.getElementById('offer-builder-dock-label').textContent = 'Offer';
  }
  CURRENT_OFFER_ID = id;
  OFFER_FLAG_OVERRIDES = {};
  OFFER_CLEAN = {};
  try { await renderOfferBuilder(panel); }
  catch (e) { if (panel.isConnected) panel.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
}
// Every "open this offer" action comes through here: list Open, version View, New Offer save, copy, templates.
window.openOfferBuilder = async (id) => {
  if (document.getElementById('offer-builder-overlay')) {
    const dirty = offerDirtyAreas().length;
    if (id === CURRENT_OFFER_ID && dirty) return restoreOfferBuilder(); // as it was left
    if (dirty && !confirm('The open offer has unsaved changes. Discard them and open the other offer?')) return;
    OFFER_CLEAN = {};
  }
  const loading = loadOfferBuilder(id);
  restoreOfferBuilder();
  await loading;
};
window.minimizeOfferBuilder = () => showOfferOverlay('offer-builder', false);
window.restoreOfferBuilder = () => showOfferOverlay('offer-builder', true);
window.discardOfferBuilder = () => {
  unmountOfferOverlay('offer-builder');
  OFFER_CLEAN = {};
  CURRENT_OFFER_ID = null;
};
window.closeOfferBuilder = () => {
  if (offerDirtyAreas().length && !confirm('Close this offer? Unsaved changes will be lost.')) return;
  discardOfferBuilder();
  if (CURRENT_PAGE === 'offers' || CURRENT_PAGE === 'offer-options') navigate(CURRENT_PAGE);
};

function offerFieldSelect(id, options, current) {
  const opts = options.map(o => o.value);
  if (current && !opts.includes(current)) opts.unshift(current); // keep a retired/pre-migration value selectable
  return `<select id="${id}"><option value="">-- Select --</option>${opts.map(v => `<option value="${esc(v)}" ${v===current?'selected':''}>${esc(v)}</option>`).join('')}</select>`;
}
async function renderOfferBuilder(panel) {
  const [data, versions, applicationOpts, typeOpts, materialOpts, termClauses, inclusionClauses, exclusionClauses, utilitiesClauses, airClauses, governance] = await Promise.all([
    api('/offers/' + CURRENT_OFFER_ID),
    api('/offers/' + CURRENT_OFFER_ID + '/versions'),
    api('/offers/field-options/application'),
    api('/offers/field-options/type_of_system'),
    api('/offers/field-options/material_of_construction'),
    api('/offers/clause-library/term'),
    api('/offers/clause-library/inclusion'),
    api('/offers/clause-library/exclusion'),
    api('/offers/clause-library/utilities'),
    api('/offers/clause-library/instrument_air'),
    api('/offers/governance').catch(() => ({ require_library_clauses: false })), // non-Admin can't read this - assume the lenient default
  ]);
  // Cached for renderOfferTab()'s terms/text sub-renderers (re-run on tab
  // switch without a refetch - the clause library rarely changes mid-edit).
  OFFER_TERM_LIBRARY = termClauses;
  OFFER_TEXT_LIBRARY = { inclusion: inclusionClauses, exclusion: exclusionClauses, utilities: utilitiesClauses, instrument_air: airClauses };
  OFFER_REQUIRE_LIBRARY_CLAUSES = !!governance.require_library_clauses;
  const o = data.offer;
  CURRENT_OFFER = o;
  const tabs = [
    ['scope', 'Scope of Supply & Pictures'],
    ['tech', 'Technical Specification' + (o.show_tech_specs === 0 ? ' (excluded)' : '')],
    ['boughtout', 'Make of Bought Out Items' + (o.show_bought_out === 0 ? ' (excluded)' : '')],
    ['terms', 'Terms & Conditions'],
    ['text', 'Inclusions / Exclusions / Utilities' + (o.show_inclusions_exclusions === 0 ? ' (excluded)' : '')],
    ['commercial', 'Commercial Terms'],
    // Spares offers print no equipment pages and the picker below lists the Machine library only
    ...(o.offer_format === 'Spares' ? [] : [['equipment-ref', 'Reference Equipment']]),
    ['attachments', 'Attachments (GA Drawing / CAD)'],
    ['annexure', 'Annexure' + (data.annexures && data.annexures.length ? ` (${data.annexures.length})` : '')],
  ];
  if (!panel.isConnected) return; // closed or logged out while loading
  document.getElementById('offer-builder-title').innerHTML = `${o.is_template ? 'Standard Template' : 'Offer Builder'} &mdash; ${esc(o.offer_no)} v${o.version} <span class="badge ${esc(o.status)}">${esc(o.status)}</span>${o.locked ? ' <span class="badge red">Locked</span>' : ''}${o.is_template ? ' <span class="badge">TEMPLATE</span>' : ''}`;
  document.getElementById('offer-builder-dock-label').textContent = `${o.is_template ? 'Template' : 'Offer'} ${o.offer_no} v${o.version} (${o.status})`;
  panel.innerHTML = `
    ${driveLinkHTML(data.client && data.client.workdrive_folder_url)}
    ${o.is_template ? `<p class="muted" style="margin-top:-6px;">A Standard Template - not tied to any customer and never sent/confirmed. Build out its scope, specs, terms and pictures here; Sales uses "Create Offer from Template" on the Offer Field Options page to start a real customer offer from it.</p>` : ''}
    ${ME.role === 'Admin' && !o.is_template && !o.locked ? `<p class="muted">Owner: <b>${esc(o.owner_name) || '-'}</b> <button type="button" class="btn small outline" onclick="openTransferOfferOwner(CURRENT_OFFER_ID)">Transfer Owner</button></p>` : ''}
    ${o.locked ? `<div class="msg err" style="margin-bottom:10px;">
      This offer was converted to a Sales Order and is locked against further edits.${o.locked_reason ? ' ' + esc(o.locked_reason) + '.' : ''}
      ${ME.role === 'Admin' ? '<button type="button" class="btn small outline" style="margin-left:10px;" onclick="unlockOffer()">Unlock (Admin)</button>' : ' Ask an Admin to unlock it if this offer genuinely needs a further revision.'}
    </div>` : ''}
    ${versions.length > 1 ? `<div class="panel" style="background:#f6f7f9;">
      <b>Version History</b>
      ${tableHTML(['Version', 'Status', 'Date', 'Revision Reason', ''], versions, v => `
        <tr${v.id === o.id ? ' style="font-weight:600;"' : ''}><td>v${v.version}</td><td>${badge(v.status)}</td><td>${fmtDMY(v.offer_date)}</td>
        <td class="muted">${esc(v.revision_reason) || '-'}</td>
        <td>${actionButtonsCell(`${v.id !== o.id ? `<button type="button" class="btn small outline" onclick="openOfferBuilder(${v.id})">View</button>` : '<span class="muted">Current</span>'}
          <a class="btn small outline" href="#" onclick="downloadOfferVersionPdf(${v.id});return false;">PDF</a>`)}</td></tr>`)}
    </div>` : ''}
    <div class="form-grid">
      <div><label>${o.is_template ? 'Template Name' : 'Subject / Machine'}</label><input id="ob-subject" value="${esc(o.subject)}"></div>
      ${o.is_template ? '' : `
      <div><label>Contact Person</label><input id="ob-contact" value="${esc(o.contact_person)}"></div>
      <div><label>Contact Phone</label><input id="ob-phone" value="${esc(o.contact_phone)}"></div>
      <div><label>Contact Email</label><input id="ob-email" value="${esc(o.contact_email)}"></div>
      <div><label>Reference (Email/RFQ)</label><input id="ob-ref" value="${esc(o.customer_reference)}" placeholder="Customer's email / RFQ no"></div>`}
      <div><label>Drawing No</label><input id="ob-drawing" value="${esc(o.drawing_no)}"></div>
      <div><label>Application</label>${offerFieldSelect('ob-application', applicationOpts, o.application)}</div>
      <div><label>Type Of System</label>${offerFieldSelect('ob-type', typeOpts, o.type_of_system)}</div>
      <div><label>Material Of Construction</label>${offerFieldSelect('ob-material', materialOpts, o.material_of_construction)}</div>
      <div><label>Offer Format</label><select id="ob-format" onchange="offerFormatChanged()">
        <option value="Standard" ${o.offer_format !== 'Spares' ? 'selected' : ''}>Standard (full offer)</option>
        <option value="Spares" ${o.offer_format === 'Spares' ? 'selected' : ''}>Spares / Quick Quote (no cover page, company profile, project data sheet or equipment photos)</option>
      </select></div>
    </div>
    <div class="tabs">${tabs.map(([id, label]) => `<div class="tab ${CURRENT_OFFER_TAB === id ? 'active' : ''}" data-tab-id="${id}" onclick="switchOfferTab('${id}')">${label}</div>`).join('')}</div>
    <div id="offer-tab-content"></div>
    <div class="hig-actions" style="margin-top:14px;border-top:1px solid var(--border);padding-top:12px;">
      <button type="button" class="btn" onclick="saveOfferHeader()">Save Header</button>
      ${!o.is_template && o.status === 'Draft' ? `<button type="button" class="btn outline" onclick="markOfferSent()">Mark as Sent</button>` : ''}
      <button type="button" class="btn outline" onclick="downloadOfferPdf()">Download PDF</button>
      ${o.is_template ? '' : `<button type="button" class="btn outline" onclick="openSendOfferEmail(${o.id})">Send Email</button>`}
      ${!o.is_template && o.status !== 'Won' ? `<button type="button" class="btn outline" onclick="downloadOfferAnnexurePreview()">Preview Annexure (PDF)</button>` : ''}
      ${o.is_template ? '' : (o.status !== 'Won' ? `<button type="button" class="btn green" onclick="confirmOffer()">Confirm Order &rarr; Create Sales Order &amp; Queue for Execution</button>` : `<span class="muted">Confirmed as Sales Order #${o.sales_order_id}</span>`)}
      ${!o.is_template && ME.role === 'Admin' ? `<button type="button" class="btn outline" onclick="saveOfferAsTemplate()">Save as Template</button>` : ''}
    </div>
  `;
  markOfferClean('header');
  await renderOfferTab(data);
}
// The three "Include in generated PDF" checkboxes each live inside their own
// offer-builder tab now, so at most one is mounted in the DOM at a time -
// falls back to the last-saved server value for whichever tab isn't active.
// Unsaved show_* flag changes made by the Spares hook (offerFormatChanged) -
// the checkboxes live inside tabs that aren't mounted, so the pending values
// are held here until Save Header persists them (cleared in openOfferBuilder).
let OFFER_FLAG_OVERRIDES = {};
const OFFER_FLAG_FIELDS = { 'ob-show-tech': 'show_tech_specs', 'ob-show-boughtout': 'show_bought_out', 'ob-show-inclexcl': 'show_inclusions_exclusions' };
function offerShowFlag(id, currentValue) {
  const el = document.getElementById(id);
  if (el) return el.checked ? 1 : 0;
  return id in OFFER_FLAG_OVERRIDES ? OFFER_FLAG_OVERRIDES[id] : currentValue;
}
window.saveOfferHeader = async () => {
  try {
    const data = await api('/offers/' + CURRENT_OFFER_ID);
    if (!offerKeepOk(['header'])) return;
    const reason = confirmOfferRevision(data.offer);
    if (reason === null) return;
    // Contact fields don't exist in the builder for a Standard Template
    // (see renderOfferBuilder) - guard rather than val()'s unconditional
    // getElementById().value, which would throw on a missing element.
    const r = await api('/offers/' + CURRENT_OFFER_ID, { method: 'PUT', body: JSON.stringify({
      subject: val('ob-subject'),
      contact_person: document.getElementById('ob-contact') ? val('ob-contact') : null,
      contact_phone: document.getElementById('ob-phone') ? val('ob-phone') : null,
      contact_email: document.getElementById('ob-email') ? val('ob-email') : null,
      drawing_no: val('ob-drawing'), application: val('ob-application'), type_of_system: val('ob-type'), material_of_construction: val('ob-material'),
      inclusions: data.offer.inclusions, exclusions: data.offer.exclusions, utilities_requirement: data.offer.utilities_requirement,
      instrument_air_supply: data.offer.instrument_air_supply, status: data.offer.status, revision_reason: reason || null,
      show_tech_specs: offerShowFlag('ob-show-tech', data.offer.show_tech_specs),
      show_bought_out: offerShowFlag('ob-show-boughtout', data.offer.show_bought_out),
      show_inclusions_exclusions: offerShowFlag('ob-show-inclexcl', data.offer.show_inclusions_exclusions),
      offer_format: val('ob-format'),
      customer_reference: document.getElementById('ob-ref') ? val('ob-ref') : undefined,
    })});
    markOfferClean('header');
    await afterOfferMutation({ newVersion: r.newVersion, offerId: r.id }, 'Header saved');
  } catch (e) { alert(e.message); }
};
window.downloadOfferVersionPdf = async (offerId) => {
  try {
    const res = await fetch('/api/offers/' + offerId + '/pdf', { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'PDF generation failed'); }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    const blob = await res.blob();
    openOrDownloadBlob(blob, match ? match[1] : 'offer-v' + offerId + '.pdf');
  } catch (e) { alert(e.message); }
};
// Send Email modal (offer_send workflow): To / CC / BCC / Subject / Message pre-filled from the Admin-editable template.
window.openSendOfferEmail = async (id) => {
  try {
    const d = await api(`/offers/${id}/email-draft`);
    openAppModal('Send Offer by Email', `
      ${d.status === 'Draft' ? `<div class="msg err" style="margin-bottom:8px;">This offer is still a Draft. Check it before sending it to the client.</div>` : ''}
      ${d.last_emailed ? `<div class="muted" style="margin-bottom:8px;">Last emailed ${esc(fmtDMY(d.last_emailed.sent_at))} by ${esc(d.last_emailed.sent_by || '-')}</div>` : ''}
      <label>To (comma-separated)</label><input id="oe-to" type="text" style="width:100%;" value="${esc(d.to)}">
      <label>CC</label><input id="oe-cc" type="text" style="width:100%;">
      <label>BCC</label><input id="oe-bcc" type="text" style="width:100%;">
      <label>Subject</label><input id="oe-subject" type="text" style="width:100%;" value="${esc(d.subject)}">
      <label>Message</label><textarea id="oe-body" rows="9" style="width:100%;">${esc(d.body)}</textarea>
      <label style="display:flex;gap:6px;align-items:center;margin-top:6px;"><input id="oe-attach" type="checkbox" checked style="width:auto;"> Attach <b>${esc(d.pdf_name)}</b></label>
      <div id="oe-err" class="msg err" style="display:none;margin-top:8px;"></div>
      <div style="margin-top:10px;display:flex;gap:8px;">
        <button id="oe-send" class="btn" type="button" onclick="sendOfferEmail(${id})">Send</button>
        <button class="btn outline" type="button" onclick="closeAppModal()">Cancel</button>
      </div>`);
  } catch (e) { alert(e.message); }
};
window.sendOfferEmail = async (id) => {
  const btn = document.getElementById('oe-send'), err = document.getElementById('oe-err');
  const v = (k) => document.getElementById(k).value;
  btn.disabled = true; btn.textContent = 'Generating PDF & sending...'; err.style.display = 'none';
  try {
    await api(`/offers/${id}/send-email`, { method: 'POST', body: JSON.stringify({ to: v('oe-to'), cc: v('oe-cc'), bcc: v('oe-bcc'), subject: v('oe-subject'), body: v('oe-body'), attach_pdf: document.getElementById('oe-attach').checked }) });
    closeAppModal();
    alert('Email sent.');
  } catch (e) { err.textContent = e.message; err.style.display = ''; btn.disabled = false; btn.textContent = 'Send'; }
};
window.downloadOfferPdf = async () => {
  try {
    const res = await fetch('/api/offers/' + CURRENT_OFFER_ID + '/pdf', { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'PDF generation failed'); }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    const blob = await res.blob();
    openOrDownloadBlob(blob, match ? match[1] : 'offer.pdf');
  } catch (e) { alert(e.message); }
};
// Preview of the Sales Order Annexure document before this Offer has been
// confirmed into a real order - rendered fresh server-side from the Offer's
// own scope-of-supply/tech-specs/bought-out data, never stored (there's no
// Sales Order yet to attach a stored file to).
window.downloadOfferAnnexurePreview = async () => {
  try {
    const res = await fetch('/api/offers/' + CURRENT_OFFER_ID + '/annexure/preview-pdf', { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Annexure preview generation failed'); }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^"]+)"?/);
    const blob = await res.blob();
    openOrDownloadBlob(blob, match ? match[1] : 'annexure-preview.pdf');
  } catch (e) { alert(e.message); }
};
window.confirmOffer = async () => {
  if (!offerKeepOk([], true)) return;
  if (!confirm('Confirm this offer as a won order? This creates a Sales Order and queues the project for execution across all departments.')) return;
  try {
    const r = await api(`/offers/${CURRENT_OFFER_ID}/confirm`, { method: 'POST' });
    alert(`Sales Order ${r.orderNo} created. Project ${r.projCode} queued for execution across all departments.`);
    discardOfferBuilder();
    navigate('projects');
  } catch (e) {
    // Missing billing details (routes/offers.js) - open the fix-it-here
    // popup instead of just telling the user to go find Clients -> Edit
    // themselves (2026-10-15).
    if (e.data && e.data.missing_billing && e.data.client) openMissingBillingModal(e.data.client);
    else alert(e.message);
  }
};
window.markOfferSent = async () => {
  if (!offerKeepOk([], true)) return;
  if (!confirm('Mark this offer as Sent to the customer? This also updates the Offer Date to today.')) return;
  try {
    await api(`/offers/${CURRENT_OFFER_ID}/mark-sent`, { method: 'POST' });
    await loadOfferBuilder(CURRENT_OFFER_ID);
  } catch (e) { alert(e.message); }
};
window.unlockOffer = async () => {
  if (!offerKeepOk([], true)) return;
  const reason = prompt('Reason for unlocking this offer (kept in the audit trail):');
  if (reason === null) return;
  if (!reason.trim()) { alert('Enter a reason.'); return; }
  try {
    await api(`/offers/${CURRENT_OFFER_ID}/unlock`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
    await loadOfferBuilder(CURRENT_OFFER_ID);
  } catch (e) { alert(e.message); }
};

window.switchOfferTab = async (tab, discarding = []) => {
  if (!offerKeepOk(discarding, false)) return;
  CURRENT_OFFER_TAB = tab;
  const data = await api('/offers/' + CURRENT_OFFER_ID);
  CURRENT_OFFER = data.offer;
  const tabsBar = document.querySelector('#offer-builder-panel .tabs');
  if (tabsBar) tabsBar.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tabId === tab));
  await renderOfferTab(data);
};
// Picking a new Offer Format should change what the Scope tab shows (Unit/
// Discount fields, Spares-vs-Standard table) immediately, not only after a
// server round-trip via Save Header (2026-10-16) - re-fetches the offer's
// own data (items etc. haven't changed) and re-renders the active tab.
window.offerFormatChanged = async () => {
  if (!CURRENT_OFFER_ID) return;
  if (!offerKeepOk([], false)) { const f = document.getElementById('ob-format'); f.value = f.value === 'Spares' ? 'Standard' : 'Spares'; return; }
  // Choosing Spares un-selects the full-offer sections (tech specs, bought-out
  // makes, inclusions/exclusions) - held as pending overrides, still freely
  // re-tickable on their own tabs before Save Header.
  if (val('ob-format') === 'Spares') {
    Object.keys(OFFER_FLAG_FIELDS).forEach(id => { OFFER_FLAG_OVERRIDES[id] = 0; });
  }
  const data = await api('/offers/' + CURRENT_OFFER_ID);
  await renderOfferTab(data);
};

// Draws the active tab, then records it as the clean state.
async function renderOfferTab(data) {
  await drawOfferTab(data);
  markOfferClean('tab', 'notes');
}
function drawOfferTab(data) {
  const el = document.getElementById('offer-tab-content');
  // The Scope tab's layout depends on offer_format - always read it live off
  // the Offer Format dropdown rather than data.offer's last-saved value, so
  // an unsaved format change (and a tab switch away and back before saving)
  // both render correctly without requiring Save Header first.
  const fmtEl = document.getElementById('ob-format');
  if (fmtEl) data = Object.assign({}, data, { offer: Object.assign({}, data.offer, { offer_format: fmtEl.value }) });
  // Apply pending Spares-hook flag overrides; a checkbox still mounted from the
  // previous render carries any manual re-tick, so capture that first.
  Object.keys(OFFER_FLAG_OVERRIDES).forEach(id => { const c = document.getElementById(id); if (c) OFFER_FLAG_OVERRIDES[id] = c.checked ? 1 : 0; });
  if (Object.keys(OFFER_FLAG_OVERRIDES).length) {
    const patch = {};
    Object.entries(OFFER_FLAG_OVERRIDES).forEach(([id, v]) => { patch[OFFER_FLAG_FIELDS[id]] = v; });
    data = Object.assign({}, data, { offer: Object.assign({}, data.offer, patch) });
  }
  if (CURRENT_OFFER_TAB === 'scope') return renderScopeTab(el, data);
  if (CURRENT_OFFER_TAB === 'tech') return renderKvTab(el, data.techSpecs, 'spec_key', 'spec_value', 'tech-specs', 'Specification', 'Value', undefined, data.offer.show_tech_specs === 0, { id: 'ob-show-tech', field: 'show_tech_specs', label: 'Technical Specifications', checked: data.offer.show_tech_specs !== 0 });
  if (CURRENT_OFFER_TAB === 'boughtout') return renderKvTab(el, data.boughtOut, 'component', 'make', 'bought-out', 'Component', 'Make', undefined, data.offer.show_bought_out === 0, { id: 'ob-show-boughtout', field: 'show_bought_out', label: 'Make of Bought-Out Items', checked: data.offer.show_bought_out !== 0 });
  if (CURRENT_OFFER_TAB === 'terms') return renderKvTab(el, data.terms, 'term_key', 'term_value', 'terms', 'Term', 'Value', OFFER_TERM_LIBRARY);
  if (CURRENT_OFFER_TAB === 'text') return renderTextTab(el, data.offer, data.offer.show_inclusions_exclusions === 0);
  if (CURRENT_OFFER_TAB === 'commercial') return renderOfferCommercialTab(el, data.offer);
  if (CURRENT_OFFER_TAB === 'equipment-ref') return renderEquipmentReferenceTab(el, data);
  if (CURRENT_OFFER_TAB === 'attachments') return renderAttachmentsWidget('offer', data.offer.id, el, ['GADrawing', 'CADFile', 'Other']);
  if (CURRENT_OFFER_TAB === 'annexure') return renderOfferAnnexureTab(el, data);
}

// ---- Annexure tab: paste straight from Excel (TSV on the clipboard) ----
let OFFER_ANNEXURE_ROWS = [];
function renderOfferAnnexureTab(el, data) {
  OFFER_ANNEXURE_ROWS = (data.annexures || []).map(a => ({
    item_code: a.item_code || '', hsn_code: a.hsn_code || '', description: a.description || '',
    qty: a.qty || '', unit: a.unit || '', rate: a.rate || '', remarks: a.remarks || '',
  }));
  el.innerHTML = `
    <p class="muted">Printed as the last page of the offer PDF (only when it has rows). Copy cells in Excel and paste (Ctrl+V) into the box below, or upload the file itself - columns: <b>S.No</b> (optional), <b>Item Code</b>, <b>HSN Code</b>, <b>Description</b>, <b>Qty</b>, <b>Uom</b>, <b>Rate</b>, <b>Amount</b> (recomputed as Qty &times; Rate, not stored from the file), <b>Remarks</b>. A header row is detected automatically; rows are appended and stay editable either way.</p>
    <textarea id="an-paste" rows="3" placeholder="Click here, then press Ctrl+V to paste from Excel" style="width:100%;padding:8px;border:2px dashed var(--border);border-radius:6px;font-family:inherit;" onpaste="pasteOfferAnnexure(event)"></textarea>
    <div style="margin-top:8px;">
      <label>Or upload an Annexure file (.xlsx/.csv) to read its rows in:</label>
      <input id="an-upload-file" type="file" accept=".xlsx,.xls,.csv" onchange="uploadOfferAnnexure(this)">
    </div>
    <div id="an-rows" style="margin-top:10px;"></div>
    <div class="hig-savebar">
      <button class="btn small outline" type="button" onclick="addOfferAnnexureRow()">+ Add Row</button>
      <button class="btn small outline" type="button" onclick="clearOfferAnnexure()">Clear All</button>
      <button class="btn" type="button" onclick="saveOfferAnnexure()">Save Annexure</button>
    </div>`;
  renderOfferAnnexureRows();
}
function renderOfferAnnexureRows() {
  const wrap = document.getElementById('an-rows');
  if (!wrap) return;
  const inp = (i, k, w) => `<input value="${esc(OFFER_ANNEXURE_ROWS[i][k])}" oninput="OFFER_ANNEXURE_ROWS[${i}].${k}=this.value;renderOfferAnnexureAmount(${i})" style="width:${w};padding:5px;border:1px solid var(--border);border-radius:4px;">`;
  const amount = (r) => { const a = (Number(r.qty) || 0) * (Number(r.rate) || 0); return a ? fmt(a) : ''; };
  wrap.innerHTML = `<table><thead><tr><th>S.No</th><th>Item Code</th><th>HSN Code</th><th>Description</th><th>Qty</th><th>Uom</th><th>Rate</th><th>Amount</th><th>Remarks</th><th></th></tr></thead><tbody>
    ${OFFER_ANNEXURE_ROWS.map((r, i) => `<tr><td>${i + 1}</td><td>${inp(i, 'item_code', '90px')}</td><td>${inp(i, 'hsn_code', '80px')}</td><td style="min-width:220px;">${inp(i, 'description', '100%')}</td><td>${inp(i, 'qty', '60px')}</td><td>${inp(i, 'unit', '60px')}</td><td>${inp(i, 'rate', '80px')}</td><td id="an-amt-${i}" class="muted" style="text-align:right;padding-right:6px;">${amount(r)}</td><td style="min-width:140px;">${inp(i, 'remarks', '100%')}</td>
      <td><button class="btn small red" type="button" onclick="removeOfferAnnexureRow(${i})">Delete</button></td></tr>`).join('') || '<tr><td colspan="10" class="empty">No annexure rows yet.</td></tr>'}
  </tbody></table>`;
}
// Amount is always Qty x Rate (locked 2026-10-29 answer) - recomputed live
// on every keystroke in either field rather than being its own editable
// input; the server recomputes and stores it the same way on Save, so this
// is purely a live preview.
window.renderOfferAnnexureAmount = (i) => {
  const cell = document.getElementById(`an-amt-${i}`);
  if (!cell) return;
  const r = OFFER_ANNEXURE_ROWS[i];
  const a = (Number(r.qty) || 0) * (Number(r.rate) || 0);
  cell.textContent = a ? fmt(a) : '';
};
// Parses an Excel/TSV clipboard dump into annexure rows. With a header row
// (any cell reading Description) every recognized column is mapped by name
// (any subset/order); otherwise falls back by column count to the real-
// world 9-column template (S.No/Item Code/HSN Code/Description/Qty/Uom/
// Rate/Amount/Remarks, confirmed 2026-10-29 against the owner's own sample
// file - PR #229's original format) for 8+ columns, or the older 5-column
// shape (S.No/Description/Qty/Unit/Remarks) for fewer. Mirrors
// routes/offers.js's parseAnnexureGrid() (the upload path) exactly.
function parseAnnexureTsv(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter(l => l.trim() !== '');
  if (!lines.length) return [];
  let grid = lines.map(l => l.split('\t').map(c => c.trim()));
  let map = null;
  const hdr = grid[0].map(c => c.toLowerCase());
  if (hdr.some(c => c.startsWith('desc'))) {
    map = {
      itemCode: hdr.findIndex(c => c.includes('item code') || c.includes('item_code')),
      hsnCode: hdr.findIndex(c => c.includes('hsn')),
      description: hdr.findIndex(c => c.startsWith('desc')),
      qty: hdr.findIndex(c => c === 'qty' || c.startsWith('quant')),
      unit: hdr.findIndex(c => c === 'unit' || c === 'uom'),
      rate: hdr.findIndex(c => c.startsWith('rate')),
      remarks: hdr.findIndex(c => c.startsWith('remark')),
    };
    grid = grid.slice(1);
  } else if (grid[0].length >= 8) {
    map = { itemCode: 1, hsnCode: 2, description: 3, qty: 4, unit: 5, rate: 6, remarks: 8 };
  } else {
    const off = grid[0].length >= 5 ? 1 : 0;
    map = { description: off, qty: off + 1, unit: off + 2, remarks: off + 3 };
  }
  const at = (row, i) => (i !== undefined && i >= 0 && i < row.length ? row[i] : '');
  return grid.map(r => ({
    item_code: at(r, map.itemCode), hsn_code: at(r, map.hsnCode), description: at(r, map.description),
    qty: at(r, map.qty), unit: at(r, map.unit), rate: at(r, map.rate), remarks: at(r, map.remarks),
  })).filter(r => r.description || r.qty || r.unit || r.remarks || r.item_code || r.hsn_code || r.rate);
}
// Upload-and-parse an Excel/CSV Annexure file (2026-10-27) - server-side
// parsing (same column-detection rules as the paste box, routes/offers.js's
// parseAnnexureGrid()) since this app has no client-side XLSX library;
// returned rows are appended into the same editable grid a paste produces,
// nothing is saved until Save Annexure is clicked.
window.uploadOfferAnnexure = async (inputEl) => {
  const file = inputEl.files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await apiUpload(`/offers/${CURRENT_OFFER_ID}/annexures/parse-upload`, fd, 'POST');
    OFFER_ANNEXURE_ROWS = OFFER_ANNEXURE_ROWS.concat(r.rows);
    renderOfferAnnexureRows();
  } catch (e) { alert(e.message); }
  inputEl.value = '';
};
window.pasteOfferAnnexure = (ev) => {
  const text = (ev.clipboardData || window.clipboardData).getData('text');
  ev.preventDefault();
  const rows = parseAnnexureTsv(text);
  if (!rows.length) { alert('Nothing to paste - copy a range of cells in Excel first.'); return; }
  OFFER_ANNEXURE_ROWS = OFFER_ANNEXURE_ROWS.concat(rows);
  renderOfferAnnexureRows();
};
window.addOfferAnnexureRow = () => { OFFER_ANNEXURE_ROWS.push({ item_code: '', hsn_code: '', description: '', qty: '', unit: '', rate: '', remarks: '' }); renderOfferAnnexureRows(); };
window.removeOfferAnnexureRow = (i) => { OFFER_ANNEXURE_ROWS.splice(i, 1); renderOfferAnnexureRows(); };
window.clearOfferAnnexure = () => { if (OFFER_ANNEXURE_ROWS.length && !confirm('Clear all annexure rows? (Not saved until you press Save Annexure.)')) return; OFFER_ANNEXURE_ROWS = []; renderOfferAnnexureRows(); };
window.saveOfferAnnexure = async () => {
  try {
    if (!offerKeepOk(['tab'])) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/annexures`, { method: 'PUT', body: JSON.stringify({ rows: OFFER_ANNEXURE_ROWS, revision_reason: reason || null }) });
    await afterOfferMutation(r, 'Annexure saved');
  } catch (e) { alert(e.message); }
};

// Delivery/LD/BG terms on the offer itself - what we're proposing to commit
// to, reusing the exact fields/UI already used for a Sales Order's own
// commercial terms (bgTermsFormFields/readBgTermsFields). Copied into the
// Sales Order as its starting terms once the offer is confirmed; an order
// whose customer never sends a formal PO keeps running on these.
function renderOfferCommercialTab(el, o) {
  el.innerHTML = `
    <p class="muted">What we're proposing to commit to on delivery/LD/BG - carried over to the Sales Order as its starting terms once this offer is confirmed. Optional; fill in whatever is already agreed.</p>
    <div class="form-grid">
      <div><label>Promised Delivery Date</label><input id="ob-terms-delivery" type="date" value="${o.promised_delivery_date || ''}"></div>
      <div><label>LD Rate (%)</label><input id="ob-terms-ldpct" type="number" step="0.01" value="${o.ld_percentage ?? ''}"></div>
      <div><label>LD Cap (%)</label><input id="ob-terms-ldcap" type="number" step="0.01" value="${o.ld_cap_percentage ?? ''}"></div>
    </div>
    <div><label>Trigger Conditions</label><textarea id="ob-terms-ldnotes" rows="2" style="width:100%;">${esc(o.ld_trigger_notes || '')}</textarea></div>
    ${bgTermsFormFields('ob-terms', o)}
    <button class="btn small" type="button" onclick="saveOfferCommercialTerms()">Save Commercial Terms</button>
    <div id="ob-terms-err" class="msg err" style="display:none;margin-top:8px;"></div>`;
}
window.saveOfferCommercialTerms = async () => {
  const errEl = document.getElementById('ob-terms-err');
  errEl.style.display = 'none';
  try {
    await api(`/offers/${CURRENT_OFFER_ID}/commercial-terms`, { method: 'PATCH', body: JSON.stringify({
      promised_delivery_date: val('ob-terms-delivery') || null,
      ld_percentage: val('ob-terms-ldpct') || null,
      ld_cap_percentage: val('ob-terms-ldcap') || null,
      ld_trigger_notes: val('ob-terms-ldnotes') || null,
      ...readBgTermsFields('ob-terms'),
    })});
  } catch (e) { errEl.textContent = e.message; errEl.style.display = 'block'; return; }
  const data = await api('/offers/' + CURRENT_OFFER_ID);
  await renderOfferTab(data);
};

// Plain Unit dropdown over the Admin-managed 'unit' Offer Field Options; keeps a
// retired/legacy value selectable so editing an old line doesn't silently change it.
function offerUnitSelectHTML(id, options, current) {
  const vals = options.map(o => o.value);
  if (current && !vals.includes(current)) vals.unshift(current);
  return `<select id="${id}">${vals.map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
}
async function renderScopeTab(el, data) {
  // The form below always renders in "Add" mode; a leftover edit id (line deleted, offer re-opened, tab switched) made Add Line PUT a stale item and fail with "Not found".
  EDITING_OFFER_ITEM_ID = null;
  const items = data.items;
  const equipmentRefs = data.equipmentReferences || [];
  // Machine Library (Standard offers) vs. Spares Library (Spares offers,
  // 2026-11-01) - the two are never mixed, so only the one the offer's
  // own format actually needs is fetched.
  const isSparesFormat = data.offer.offer_format === 'Spares';
  const sectionTitles = isSparesFormat ? await api('/offers/spares-library').catch(() => []) : await api('/offers/section-titles').catch(() => []);
  window.__SECTION_TITLES = sectionTitles;
  window.__IS_SPARES_OFFER = isSparesFormat;
  // Admin-managed Unit list (Offer Field Options) - Spares lines only.
  const unitOpts = isSparesFormat ? await api('/offers/field-options/unit').catch(() => []) : [];
  const machineTypeOpts = isSparesFormat ? await api('/offers/field-options/spares_machine_type').catch(() => []) : [];
  // Unit of Measurement + flat Discount Amount per line (2026-10-15) -
  // Spares-format offers only, matching the owner's locked scope (a full
  // machinery offer's Scope Of Supply stays exactly as it was). Spares mode
  // also drops the Item Code column here, per the owner's own call that it's
  // redundant with Description once the line is this simple.
  const isSpares = data.offer.offer_format === 'Spares';
  const grandTotal = items.reduce((a, b) => a + Number(b.total_price || 0), 0);
  // Discount/Picture columns only appear at all when at least one line
  // actually has that data (2026-10-15 follow-up) - a column nobody filled
  // in for any line is dead weight on the table, not just a blank cell.
  const hasDiscount = items.some(it => Number(it.discount_amount) > 0);
  const hasPicture = items.some(it => it.image_path);
  // Remarks: same column-level gating as Discount - shown only once some line has one.
  const hasRemarks = items.some(it => it.remarks && String(it.remarks).trim());
  const colsBeforeTaxable = 6 + (hasDiscount ? 1 : 0);
  const totalCols = colsBeforeTaxable + 1 + (hasRemarks ? 1 : 0) + (hasPicture ? 1 : 0) + 1;
  const listTable = isSpares ? `
    <table><thead><tr><th>S.No</th><th>Machine Type</th><th>Description</th><th>Qty</th><th>Unit</th><th>Rate</th>${hasDiscount ? '<th>Discount (₹)</th>' : ''}<th>Taxable</th>${hasRemarks ? '<th>Remarks</th>' : ''}${hasPicture ? '<th>Picture</th>' : ''}<th></th></tr></thead>
    <tbody>${items.map((it, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(it.machine_type) || '-'}</td>
        <td style="white-space:pre-wrap;max-width:260px;">${esc(it.description)}</td>
        <td>${it.qty}</td><td>${esc(it.unit || 'Nos')}</td><td>₹${fmt(it.unit_price)}</td>${hasDiscount ? `<td>${it.discount_amount ? '₹' + fmt(it.discount_amount) : ''}</td>` : ''}<td>₹${fmt(it.total_price)}</td>
        ${hasRemarks ? `<td style="white-space:pre-wrap;max-width:160px;">${esc(it.remarks)}</td>` : ''}
        ${hasPicture ? `<td>${it.image_path ? `<img src="${it.image_path}" style="max-width:60px;max-height:60px;">` : ''}</td>` : ''}
        <td>${actionButtonsCell(`
          <button type="button" class="btn small outline" onclick="moveOfferItem(${it.id},'up')" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn small outline" onclick="moveOfferItem(${it.id},'down')" ${i === items.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn small" onclick="editOfferItem(${it.id})">Edit</button>
          <button type="button" class="btn small red" onclick="deleteOfferItem(${it.id})">Delete</button>
        `)}</td>
      </tr>`).join('') || `<tr><td colspan="${totalCols}" class="empty">No items yet.</td></tr>`}
    <tr><td colspan="${colsBeforeTaxable}" class="right"><b>Grand Total</b></td><td colspan="${totalCols - colsBeforeTaxable}"><b>₹${fmt(grandTotal)}</b></td></tr>
    </tbody></table>` : `
    <table><thead><tr><th>Item</th><th>Section</th><th>Description</th><th>Picture</th><th>Qty</th><th>Unit Price</th><th>Total</th><th></th></tr></thead>
    <tbody>${items.map((it, i) => `
      <tr>
        <td>${esc(it.item_code)}</td>
        <td>${esc(it.section_title)}</td>
        <td style="white-space:pre-wrap;max-width:220px;">${esc(it.description)}</td>
        <td>${it.image_path ? `<img src="${it.image_path}" style="max-width:60px;max-height:60px;">` : '-'}</td>
        <td>${it.qty}</td><td>₹${fmt(it.unit_price)}</td><td>₹${fmt(it.total_price)}</td>
        <td>${actionButtonsCell(`
          <button type="button" class="btn small outline" onclick="moveOfferItem(${it.id},'up')" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn small outline" onclick="moveOfferItem(${it.id},'down')" ${i === items.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn small" onclick="editOfferItem(${it.id})">Edit</button>
          <button type="button" class="btn small red" onclick="deleteOfferItem(${it.id})">Delete</button>
        `)}</td>
      </tr>`).join('') || '<tr><td colspan="8" class="empty">No items yet.</td></tr>'}
    <tr><td colspan="6" class="right"><b>Grand Total</b></td><td colspan="2"><b>₹${fmt(grandTotal)}</b></td></tr>
    </tbody></table>`;
  el.innerHTML = `
    ${listTable}
    <div style="margin:10px 0;"><label>Notes <span class="muted">(printed on the customer-facing Offer PDF, right after the Scope of Supply table; leave blank to omit)</span></label>
      <textarea id="it-scope-notes" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(data.offer.scope_notes || '')}</textarea>
      <div style="margin-top:6px;"><button type="button" class="btn small" onclick="saveOfferScopeNotes()">Save Notes</button></div></div>
    <h4 id="it-form-title">Add Machinery / Scope Line</h4>
    <div class="form-grid">
      <div><label>Item Code</label><input id="it-code" placeholder="A / B / C"></div>
      <div><label>${isSpares ? 'Spares Library' : 'Section Title (from library)'}</label><select id="it-section-select" onchange="applySectionTitleTemplate()"><option value="">- type a new one below -</option>${sectionTitles.map(s => `<option value="${s.id}">${esc(s.title)}</option>`).join('')}</select></div>
      <div><label>Or type a new Section Title</label><input id="it-section" placeholder="e.g. Electronic Net Weighing And Bagging System" ${isSparesFormat ? 'oninput="offerSpareSimilarCheck()"' : ''}></div>
      <div><label>Qty</label><input id="it-qty" type="number" value="1"></div>
      <div><label>Unit Price (₹)</label><input id="it-price" type="number" value="0"></div>
      ${isSpares ? `<div><label>Machine Type</label>${offerFieldSelect('it-mtype', machineTypeOpts, '').replace('-- Select --', 'Select Machine Type...')}</div>
      <div><label>Unit</label>${unitOpts.length ? offerUnitSelectHTML('it-unit', unitOpts, 'Nos') : unitPickerHTML('it-unit', 'Nos', null)}</div>
      <div><label>Discount Amount (₹)</label><input id="it-discount" type="number" value="0"></div>
      <div><label>Remarks <span class="muted">(printed only if filled)</span></label><input id="it-remarks" maxlength="300"></div>` : ''}
      <div><label>Picture (optional, overrides the library picture)</label><input id="it-image" type="file" accept="image/*"></div>
    </div>
    <div id="it-similar"></div>
    <div id="it-image-preview" style="margin:6px 0;"></div>
    <label>Description</label>
    <textarea id="it-desc" rows="3" style="width:90%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea>
    <label>Equipment Description Summary <span class="muted">(shown next to the picture on the PDF's Equipment Description page - optional)</span></label>
    <textarea id="it-summary" rows="3" style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;"></textarea>
    <div class="hig-savebar">
      <button type="button" class="btn" id="it-submit-btn" onclick="addOfferItem()">Add Line</button>
      <button type="button" class="btn outline" id="it-cancel-btn" onclick="cancelEditOfferItem()" style="display:none;">Cancel</button>
    </div>
  `;
}
async function renderEquipmentReferenceTab(el, data) {
  const equipmentRefs = data.equipmentReferences || [];
  const sectionTitles = await api('/offers/section-titles').catch(() => []);
  window.__SECTION_TITLES = sectionTitles;
  el.innerHTML = `
    <p class="muted">Shows a library item's picture and summary on the PDF's Equipment Description page for the customer's reference - not priced, not part of Scope of Supply. Use this for a related product the customer would recognize even though it isn't being quoted here.</p>
    <table><thead><tr><th>Picture</th><th>Title</th><th>Summary</th><th></th></tr></thead>
    <tbody>${equipmentRefs.map((r, i) => `
      <tr>
        <td>${r.image_path ? `<img src="${r.image_path}" style="max-width:60px;max-height:60px;">` : '-'}</td>
        <td>${esc(r.title)}</td>
        <td style="white-space:pre-wrap;max-width:260px;">${esc(r.summary)||'-'}</td>
        <td>${actionButtonsCell(`
          <button type="button" class="btn small outline" onclick="moveEquipmentReference(${r.id},'up')" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn small outline" onclick="moveEquipmentReference(${r.id},'down')" ${i === equipmentRefs.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn small red" onclick="deleteEquipmentReference(${r.id})">Remove</button>
        `)}</td>
      </tr>`).join('') || '<tr><td colspan="4" class="empty">No reference equipment added.</td></tr>'}
    </tbody></table>
    <div class="form-grid" style="margin-top:8px;">
      <div><label>Add from library</label><select id="eqref-select"><option value="">- Select a library entry -</option>${sectionTitles.map(s => `<option value="${s.id}">${esc(s.title)}</option>`).join('')}</select></div>
    </div>
    <button class="btn small outline" type="button" onclick="addEquipmentReference()">Add Reference</button>
  `;
}
window.saveOfferScopeNotes = async () => {
  try {
    if (!offerKeepOk(['notes'])) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/scope-notes`, { method: 'PUT', body: JSON.stringify({ scope_notes: val('it-scope-notes'), revision_reason: reason || null }) });
    await afterOfferMutation(r, 'Notes saved');
  } catch (e) { alert(e.message); }
};
window.addEquipmentReference = async () => {
  const id = val('eqref-select');
  if (!id) return;
  try {
    if (!offerKeepOk()) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/equipment-references`, { method: 'POST', body: JSON.stringify({ section_title_library_id: id, revision_reason: reason || null }) });
    await afterOfferMutation(r);
  } catch (e) { alert(e.message); }
};
window.moveEquipmentReference = async (refId, direction) => {
  try {
    if (!offerKeepOk()) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/equipment-references/${refId}/move`, { method: 'POST', body: JSON.stringify({ direction, revision_reason: reason || null }) });
    await afterOfferMutation(r);
  } catch (e) { alert(e.message); }
};
window.deleteEquipmentReference = async (refId) => {
  if (!confirm('Remove this reference equipment entry?')) return;
  try {
    if (!offerKeepOk()) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/equipment-references/${refId}`, { method: 'DELETE', body: JSON.stringify({ revision_reason: reason || null }) });
    await afterOfferMutation(r);
  } catch (e) { alert(e.message); }
};
// Spares offers: a title typed instead of picked is checked against the library and the review queue; warning only,
// and a library match can be picked in one click so the line links to the existing spare instead of queuing a duplicate.
window.offerSpareSimilarCheck = () => dupCheckLater('offer-spare', async () => {
  const box = document.getElementById('it-similar');
  if (!box) return;
  const title = val('it-section').trim();
  if (!title || val('it-section-select')) { box.innerHTML = ''; return; }
  const r = await api('/offers/spares-library/check', { method: 'POST', body: JSON.stringify({ title, part_code: val('it-code') }) });
  box.innerHTML = similarBannerHTML([...r.exact, ...r.near], 'spare', x => x.source === 'library'
    ? `<button type="button" class="btn small outline" onclick="useSimilarSpare(${x.id})">Use this one</button>` : '');
});
window.useSimilarSpare = (id) => {
  const sel = document.getElementById('it-section-select');
  if (!sel || ![...sel.options].some(o => String(o.value) === String(id))) { alert('That spare is not in the list - reload the offer.'); return; }
  sel.value = id;
  applySectionTitleTemplate();
  document.getElementById('it-similar').innerHTML = '';
};
window.applySectionTitleTemplate = () => {
  const id = val('it-section-select');
  const preview = document.getElementById('it-image-preview');
  if (!id) { preview.innerHTML = ''; return; }
  const lib = (window.__SECTION_TITLES || []).find(s => s.id === Number(id));
  if (!lib) return;
  document.getElementById('it-section').value = lib.title;
  document.getElementById('it-desc').value = lib.description || '';
  document.getElementById('it-summary').value = lib.summary || '';
  setOfferMachineType(lib.machine_type);
  // Spares Library entries also carry a default rate/unit - pre-fill those
  // too (Machine Library entries have neither, so this is a no-op there).
  if (window.__IS_SPARES_OFFER) {
    if (lib.rate != null && document.getElementById('it-price')) document.getElementById('it-price').value = lib.rate;
    const unitSel = document.getElementById('it-unit');
    if (lib.unit && unitSel) {
      const opt = Array.from(unitSel.options).find(o => o.value === lib.unit);
      if (opt) { unitSel.value = lib.unit; window.toggleUnitOther && window.toggleUnitOther('it-unit'); }
      else if (document.getElementById('it-unit-other')) {
        unitSel.value = 'Other';
        document.getElementById('it-unit-other').value = lib.unit;
        window.toggleUnitOther('it-unit');
      }
    }
  }
  preview.innerHTML = lib.image_path ? `<img src="${esc(lib.image_path)}" style="max-height:80px;max-width:140px;"> <span class="muted">Library picture - will be used unless you upload your own above.</span>` : '';
};
// Keeps a retired/legacy value selectable (same rule as offerFieldSelect); blank library value leaves the pick alone.
function setOfferMachineType(v) {
  const sel = document.getElementById('it-mtype');
  if (!sel || !v) return;
  if (![...sel.options].some(o => o.value === v)) sel.add(new Option(v, v));
  sel.value = v;
}
let EDITING_OFFER_ITEM_ID = null;
window.editOfferItem = async (itemId) => {
  if (offerDirtyAreas().includes('tab') && !confirm('Unsaved changes in the scope line form will be lost. Continue?')) return;
  const data = await api('/offers/' + CURRENT_OFFER_ID);
  const it = data.items.find(x => x.id === itemId);
  if (!it) return;
  EDITING_OFFER_ITEM_ID = itemId;
  document.getElementById('it-code').value = it.item_code || '';
  document.getElementById('it-section').value = it.section_title || '';
  // keep the line's Spares Library pick, or saving the edit would unlink it
  if (window.__IS_SPARES_OFFER) document.getElementById('it-section-select').value = it.spares_library_id || '';
  document.getElementById('it-desc').value = it.description || '';
  document.getElementById('it-summary').value = it.summary || '';
  document.getElementById('it-qty').value = it.qty;
  document.getElementById('it-price').value = it.unit_price;
  // Unit/Discount Amount only exist on the form in Spares mode (see
  // renderScopeTab) - the unit picker's <select>/Other-input pair has to be
  // populated after the fact here since it's a static, already-rendered
  // picker, not rebuilt per edit (same reasoning as every other "fill an
  // existing form" editXxx function in this file).
  const unitSel = document.getElementById('it-unit');
  if (unitSel && !document.getElementById('it-unit-other')) {
    // Managed-list <select> (no Other... box) - add a legacy value if needed.
    if (it.unit && ![...unitSel.options].some(o => o.value === it.unit)) unitSel.add(new Option(it.unit, it.unit));
    unitSel.value = it.unit || 'Nos';
  } else if (unitSel) {
    const isPreset = PO_UNIT_PRESETS.includes(it.unit);
    unitSel.value = isPreset ? (it.unit || 'Nos') : 'Other';
    toggleUnitOther('it-unit');
    if (!isPreset) document.getElementById('it-unit-other').value = it.unit || '';
  }
  if (document.getElementById('it-mtype')) { document.getElementById('it-mtype').value = ''; setOfferMachineType(it.machine_type); }
  const discountEl = document.getElementById('it-discount');
  if (discountEl) discountEl.value = it.discount_amount || 0;
  const remarksEl = document.getElementById('it-remarks');
  if (remarksEl) remarksEl.value = it.remarks || '';
  document.getElementById('it-form-title').textContent = 'Edit Machinery / Scope Line';
  document.getElementById('it-submit-btn').textContent = 'Update Line';
  document.getElementById('it-cancel-btn').style.display = '';
  markOfferClean('tab');
  document.getElementById('it-form-title').scrollIntoView({ behavior: 'smooth', block: 'center' });
};
window.cancelEditOfferItem = () => {
  EDITING_OFFER_ITEM_ID = null;
  switchOfferTab('scope', ['tab']);
};
window.addOfferItem = async () => {
  try {
    if (!offerKeepOk(['tab'])) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const fd = new FormData();
    fd.append('item_code', val('it-code'));
    fd.append('section_title', val('it-section'));
    fd.append('description', val('it-desc'));
    fd.append('summary', val('it-summary'));
    fd.append('qty', val('it-qty'));
    fd.append('unit_price', val('it-price'));
    if (document.getElementById('it-unit')) fd.append('unit', unitPickerValue('it-unit'));
    if (document.getElementById('it-mtype')) fd.append('machine_type', val('it-mtype'));
    if (document.getElementById('it-discount')) fd.append('discount_amount', val('it-discount'));
    if (document.getElementById('it-remarks')) fd.append('remarks', val('it-remarks'));
    fd.append('revision_reason', reason || '');
    if (val('it-section-select')) fd.append(window.__IS_SPARES_OFFER ? 'spares_library_id' : 'section_title_id', val('it-section-select'));
    const fileInput = document.getElementById('it-image');
    if (fileInput.files[0]) fd.append('image', fileInput.files[0]);
    let r;
    if (EDITING_OFFER_ITEM_ID) {
      r = await apiUpload(`/offers/${CURRENT_OFFER_ID}/items/${EDITING_OFFER_ITEM_ID}`, fd, 'PUT');
      EDITING_OFFER_ITEM_ID = null;
    } else {
      r = await apiUpload(`/offers/${CURRENT_OFFER_ID}/items`, fd, 'POST');
    }
    await afterOfferMutation(r);
  } catch (e) { alert(e.message); }
};
window.moveOfferItem = async (itemId, direction) => {
  try {
    if (!offerKeepOk()) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/items/${itemId}/move`, { method: 'POST', body: JSON.stringify({ direction, revision_reason: reason || null }) });
    await afterOfferMutation(r);
  } catch (e) { alert(e.message); }
};
window.deleteOfferItem = async (itemId) => {
  try {
    if (!offerKeepOk()) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const r = await api(`/offers/${CURRENT_OFFER_ID}/items/${itemId}`, { method: 'DELETE', body: JSON.stringify({ revision_reason: reason || null }) });
    await afterOfferMutation(r);
  } catch (e) { alert(e.message); }
};

function renderKvTab(el, rows, keyField, valField, endpoint, keyLabel, valLabel, library, disabled, flag) {
  // `library` (offer_clause_library rows, category 'term') is only passed
  // for the Terms & Conditions tab - tech-specs/bought-out have no library
  // and keep the plain "+ Add Row" behavior. When Offer Governance's
  // "require library clauses" is on and this user isn't Admin, the free-
  // text "+ Add Row" is hidden so a NEW row can only come from the library;
  // rows already on the offer stay fully editable/removable either way.
  const hasLibrary = library !== undefined;
  const strict = hasLibrary && OFFER_REQUIRE_LIBRARY_CLAUSES && ME.role !== 'Admin';
  // `flag` ({id, field, label, checked}) is only passed for tabs that have a
  // matching "Include in generated PDF" toggle (tech-specs/bought-out) - the
  // Terms tab has none. `disabled` mirrors the flag's last-saved server value.
  el.innerHTML = `
    ${flag ? `<label style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding:8px 10px;background:#f5f5f5;border-radius:6px;font-weight:600;">
      <input id="${flag.id}" type="checkbox" ${flag.checked ? 'checked' : ''}> Include ${esc(flag.label)} in generated PDF
    </label>` : ''}
    ${disabled ? `<div style="background:#f5f5f5;border-radius:6px;padding:10px;margin-bottom:10px;font-style:italic;color:var(--muted);">This section is currently excluded from the generated PDF. You can still add and edit rows here - tick the box above and click Save to include it.</div>` : ''}
    <table><thead><tr><th>${keyLabel}</th><th>${valLabel}</th><th></th></tr></thead>
    <tbody id="kv-rows">${rows.map((r, i) => `
      <tr data-i="${i}">
        <td><input class="kv-key" value="${esc(r[keyField])}" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;"></td>
        <td><textarea class="kv-val" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;white-space:pre-wrap;resize:vertical;">${esc(r[valField])}</textarea></td>
        <td><button type="button" class="btn small red" onclick="this.closest('tr').remove()">Remove</button></td>
      </tr>`).join('')}</tbody></table>
    ${hasLibrary ? `<div style="margin:8px 0;display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
      <select id="kv-lib-pick" style="border:1px solid var(--border);border-radius:4px;padding:5px;">
        <option value="">${library.length ? 'Pick a clause from the library...' : 'No library clauses defined yet'}</option>
        ${library.map(c => `<option value="${c.id}">${esc(c.label)}</option>`).join('')}
      </select>
      <button type="button" class="btn small outline" onclick="addKvRowFromLibrary()">+ Add From Library</button>
    </div>` : '' }
    <div class="hig-savebar">
    ${!strict ? `<button type="button" class="btn small outline" onclick="addKvRow()">+ Add Row</button>` : ''}
    <button type="button" class="btn" onclick="saveKvTab('${endpoint}', '${keyField}', '${valField}'${flag ? `, '${flag.field}', '${flag.id}'` : ''})">Save</button>
    </div>
  `;
  if (hasLibrary) el.dataset.library = JSON.stringify(library);
}
window.addKvRow = () => {
  const tbody = document.getElementById('kv-rows');
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input class="kv-key" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;"></td>
    <td><textarea class="kv-val" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;white-space:pre-wrap;resize:vertical;"></textarea></td>
    <td><button type="button" class="btn small red" onclick="this.closest('tr').remove()">Remove</button></td>`;
  tbody.appendChild(tr);
};
window.addKvRowFromLibrary = () => {
  const select = document.getElementById('kv-lib-pick');
  const id = select.value;
  if (!id) return;
  const library = JSON.parse(document.getElementById('offer-tab-content').dataset.library || '[]');
  const picked = library.find(c => String(c.id) === id);
  if (!picked) return;
  const tbody = document.getElementById('kv-rows');
  const tr = document.createElement('tr');
  tr.innerHTML = `<td><input class="kv-key" value="${esc(picked.label)}" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;"></td>
    <td><textarea class="kv-val" rows="2" style="width:100%;border:1px solid var(--border);border-radius:4px;padding:5px;white-space:pre-wrap;resize:vertical;">${esc(picked.body)}</textarea></td>
    <td><button type="button" class="btn small red" onclick="this.closest('tr').remove()">Remove</button></td>`;
  tbody.appendChild(tr);
  select.value = '';
};
window.saveKvTab = async (endpoint, keyField, valField, flagField, flagCheckboxId) => {
  const rows = Array.from(document.querySelectorAll('#kv-rows tr')).map(tr => ({
    [keyField]: tr.querySelector('.kv-key').value,
    [valField]: tr.querySelector('.kv-val').value
  })).filter(r => r[keyField]);
  try {
    if (!offerKeepOk(['tab'])) return;
    const reason = confirmOfferRevision(CURRENT_OFFER);
    if (reason === null) return;
    const body = { rows, revision_reason: reason || null };
    if (flagField) {
      const cb = document.getElementById(flagCheckboxId);
      if (cb) body[flagField] = cb.checked ? 1 : 0;
    }
    const r = await api(`/offers/${CURRENT_OFFER_ID}/${endpoint}`, { method: 'PUT', body: JSON.stringify(body) });
    if (flagCheckboxId) delete OFFER_FLAG_OVERRIDES[flagCheckboxId]; // saved: the server value is authoritative again, not a stale pending override
    await afterOfferMutation(r, 'Saved');
  } catch (e) { alert(e.message); }
};

// One (textareaId, clause-library category) pair per free-text field, in
// display order - reused by renderTextTab() to draw the "insert from
// library" picker under each field without repeating it four times.
const OFFER_TEXT_FIELDS = [
  ['txt-inclusions', 'inclusion', 'Inclusions'],
  ['txt-exclusions', 'exclusion', 'Exclusions (one per line)'],
  ['txt-utilities', 'utilities', 'Utilities Requirement'],
  ['txt-air', 'instrument_air', 'Instrument Air Supply'],
];
function textLibraryPicker(textareaId, category) {
  const clauses = OFFER_TEXT_LIBRARY[category] || [];
  if (!clauses.length) return '';
  return `<div style="margin:4px 0 10px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
    <select id="${textareaId}-lib-pick" style="border:1px solid var(--border);border-radius:4px;padding:4px;font-size:12px;">
      <option value="">Insert a library clause...</option>
      ${clauses.map(c => `<option value="${c.id}">${esc(c.label)}</option>`).join('')}
    </select>
    <button type="button" class="btn small outline" onclick="insertTextLibraryClause('${textareaId}', '${category}')">Insert</button>
  </div>`;
}
window.insertTextLibraryClause = (textareaId, category) => {
  const select = document.getElementById(`${textareaId}-lib-pick`);
  const id = select.value;
  if (!id) return;
  const picked = (OFFER_TEXT_LIBRARY[category] || []).find(c => String(c.id) === id);
  if (!picked) return;
  const ta = document.getElementById(textareaId);
  ta.value = ta.value ? (ta.value.replace(/\n+$/, '') + '\n' + picked.body) : picked.body;
  select.value = '';
};
function renderTextTab(el, offer, disabled) {
  const fieldMap = { 'txt-inclusions': 'inclusions', 'txt-exclusions': 'exclusions', 'txt-utilities': 'utilities_requirement', 'txt-air': 'instrument_air_supply' };
  const rowsAttr = { 'txt-inclusions': 3, 'txt-exclusions': 6, 'txt-utilities': 2, 'txt-air': 3 };
  // `disabled` mirrors renderKvTab's - the checkbox below is off, so this
  // whole tab is excluded from the offer.
  el.innerHTML = `
    <label style="display:flex;align-items:center;gap:8px;margin-bottom:10px;padding:8px 10px;background:#f5f5f5;border-radius:6px;font-weight:600;">
      <input id="ob-show-inclexcl" type="checkbox" ${offer.show_inclusions_exclusions !== 0 ? 'checked' : ''}> Include Inclusions / Exclusions / Utilities in generated PDF
    </label>
    ${disabled ? `<div style="background:#f5f5f5;border-radius:6px;padding:10px;margin-bottom:10px;font-style:italic;color:var(--muted);">This section is excluded from the offer - check the box above and click Save to re-enable it.</div>` : ''}` +
    OFFER_TEXT_FIELDS.map(([textareaId, category, label]) => `
    <label style="margin-top:10px;display:block;">${label}</label>
    <textarea id="${textareaId}" rows="${rowsAttr[textareaId]}" ${disabled ? 'disabled' : ''} style="width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:5px;font-family:inherit;font-size:13px;">${esc(offer[fieldMap[textareaId]])}</textarea>
    ${disabled ? '' : textLibraryPicker(textareaId, category)}
  `).join('') + `<div class="hig-savebar"><button type="button" class="btn" onclick="saveTextTab()">Save</button></div>`;
}
window.saveTextTab = async () => {
  try {
    const data = await api('/offers/' + CURRENT_OFFER_ID);
    if (!offerKeepOk(['tab'])) return;
    const reason = confirmOfferRevision(data.offer);
    if (reason === null) return;
    const r = await api('/offers/' + CURRENT_OFFER_ID, { method: 'PUT', body: JSON.stringify({
      subject: data.offer.subject, contact_person: data.offer.contact_person, contact_phone: data.offer.contact_phone, contact_email: data.offer.contact_email,
      drawing_no: data.offer.drawing_no, application: data.offer.application, type_of_system: data.offer.type_of_system, material_of_construction: data.offer.material_of_construction,
      inclusions: val('txt-inclusions'), exclusions: val('txt-exclusions'), utilities_requirement: val('txt-utilities'), instrument_air_supply: val('txt-air'),
      status: data.offer.status, revision_reason: reason || null,
      show_tech_specs: data.offer.show_tech_specs,
      show_bought_out: data.offer.show_bought_out,
      show_inclusions_exclusions: offerShowFlag('ob-show-inclexcl', data.offer.show_inclusions_exclusions),
    })});
    await afterOfferMutation({ newVersion: r.newVersion, offerId: r.id }, 'Saved');
  } catch (e) { alert(e.message); }
};

// ---- Sales Analytics ----
PAGES['sales-analytics'] = async (el) => {
  const d = await api('/sales/analytics');
  el.innerHTML = `
    <div class="panel">
      <h3>Conversion Funnel</h3>
      ${tableHTML(['Stage', 'Count', 'Value', 'Conversion from previous'], d.funnel, f => `
        <tr><td>${esc(f.stage)}</td><td>${f.count}</td><td>₹${fmt(f.value)}</td><td>${f.conversion_pct === null ? '-' : f.conversion_pct + '%'}</td></tr>`)}
      ${breakdownBars(Object.fromEntries(d.funnel.map(f => [f.stage, f.count])))}
    </div>
    <div class="cards">
      ${statCard('sa_winrate', d.winRate === null ? '-' : d.winRate + '%', 'Win Rate')}
      ${statCard('sa_cycle', d.avgCycleDays === null ? '-' : d.avgCycleDays, 'Avg Sales Cycle (days)')}
    </div>
    <div class="panel">
      <h3>Lost Reasons</h3>
      ${Object.keys(d.lostReasons).length ? breakdownBars(d.lostReasons) : '<div class="empty">No lost leads yet.</div>'}
    </div>
    <div class="panel">
      <h3>Sales-Rep-wise Performance</h3>
      ${tableHTML(['Rep', 'Leads Owned', 'Won Count', 'Won Value'], d.repPerf, r => `
        <tr><td>${esc(r.owner_name)}</td><td>${r.leads_owned}</td><td>${r.won_count || 0}</td><td>₹${fmt(r.won_value || 0)}</td></tr>`)}
    </div>
    <div class="panel">
      <h3>Target vs Achievement</h3>
      ${tableHTML(['Period', 'Owner', 'Target', 'Achieved', 'Achievement %'], d.targetVsAchievement, t => `
        <tr><td>${esc(t.period)}</td><td>${esc(t.owner_name) || 'Company-wide'}</td><td>₹${fmt(t.target_value)}</td><td>₹${fmt(t.achieved_value)}</td><td>${t.achievement_pct === null ? '-' : t.achievement_pct + '%'}</td></tr>`)}
      <p class="muted" style="margin-top:8px;">Set targets on the <a href="#" onclick="navigate('sales-targets');return false;">Sales Targets</a> page.</p>
    </div>`;
};

// ---- Spares Price Comparison (2026-11-01) ----
// Finance's "what did we quote vs. what did they actually order" review
// before quoting a new spares RFQ - a per-customer lookup plus a QoQ/YoY
// rollup across every customer. See lib/sparesComparison.js for the rules
// (net rates; `approximate` = not linked to a Spares Library entry).
let SPARES_TREND_PERIOD = 'quarter';
function sparesApproxNote(row) {
  return row.approximate ? ' <span class="muted" title="Not linked to a Spares Library entry - matched by exact name and description.">(approx.)</span>' : '';
}
function sparesSourceBadge(row) {
  return row.source === 'annexure'
    ? ' <span class="badge" style="background:#e8f1f8;color:#2f5f8a;" title="Priced on this offer\'s Annexure tab (pasted/uploaded price list), not Scope of Supply.">Annexure</span>'
    : ' <span class="badge" style="background:#f1e6da;color:#8a5a2f;" title="Priced on this offer\'s Scope of Supply tab.">Scope of Supply</span>';
}
function sparesNameCell(r) {
  const details = [r.description, r.make && 'Make ' + r.make, r.part_code && 'Part ' + r.part_code, r.hsn_code && 'HSN ' + r.hsn_code].filter(Boolean);
  return `<td><b>${esc(r.spare)}</b>${sparesApproxNote(r)}${details.length ? `<div class="muted">${esc(details.join(' · '))}</div>` : ''}</td>`;
}
// Net rate x qty, with list price and line discount underneath when there was one.
function sparesRateCell(rate, qty, list, discount) {
  if (rate === null) return '<td>-</td>';
  return `<td>₹${fmt(rate)} <span class="muted">x ${esc(qty)}</span>${discount ? `<div class="muted">list ₹${fmt(list)}, disc ₹${fmt(discount)}</div>` : ''}</td>`;
}
function renderSparesTable(rows, withCustomer) {
  const heads = ['Spare', 'Source', 'Unit', 'Last Quoted (net)', 'Quoted On', 'Last Ordered (net)', 'Ordered On', 'Quotes', 'Orders'];
  return tableHTML(withCustomer ? ['Customer', ...heads] : heads, rows, r => `
    <tr>
      ${withCustomer ? `<td>${esc(r.client_name)}</td>` : ''}
      ${sparesNameCell(r)}
      <td>${sparesSourceBadge(r)}</td>
      <td>${esc(r.unit)}</td>
      ${sparesRateCell(r.last_quoted_rate, r.last_quoted_qty, r.last_quoted_list_price, r.last_quoted_discount)}
      <td>${r.last_quoted_date ? fmtDMY(r.last_quoted_date) : '-'}${r.last_quoted_status === 'Draft' ? ' <span class="muted" title="The latest version of this offer has not been marked Sent.">(Draft)</span>' : ''}</td>
      ${sparesRateCell(r.last_ordered_rate, r.last_ordered_qty, r.last_ordered_list_price, r.last_ordered_discount)}
      <td>${r.last_ordered_date ? fmtDMY(r.last_ordered_date) : '-'}</td>
      <td>${r.quote_count}</td>
      <td>${r.order_count}</td>
    </tr>`);
}
const SPARES_RATE_NOTE = '<p class="muted">Rates are per unit after discount, excluding GST. Each offer counts once (latest version, including drafts); cancelled orders are left out.</p>';
window.loadSparesAudit = async () => {
  const wrap = document.getElementById('spc-audit-wrap');
  wrap.innerHTML = '<p class="muted">Checking...</p>';
  try {
    const { links, annexure } = await api('/offers/spares-comparison/audit');
    const ref = (r) => `<td>${esc(r.offer_no)} v${esc(r.version)} <span class="muted">${esc(r.status)}</span></td><td>${esc(r.client_name || '-')}</td>`;
    wrap.innerHTML = `
      <h4>Spares Library link missing (${links.length})</h4>
      ${links.length ? tableHTML(['Offer', 'Customer', 'Line', 'Library entry', 'Evidence'], links, r => `<tr>${ref(r)}<td>${esc(r.spare)}</td><td>${esc(r.library_title)}</td><td>${esc(r.evidence)}</td></tr>`) : '<p class="empty">None found.</p>'}
      <h4>Annexure columns lost on revision (${annexure.length})</h4>
      ${annexure.length ? tableHTML(['Offer', 'Customer', 'Line', 'Earlier version had', 'Item Code', 'HSN', 'Rate'], annexure, r => `<tr>${ref(r)}<td>${esc(r.description)}</td><td>v${esc(r.from_version)}</td><td>${esc(r.item_code || '-')}</td><td>${esc(r.hsn_code || '-')}</td><td>${r.rate ? '₹' + fmt(r.rate) : '-'}</td></tr>`) : '<p class="empty">None found.</p>'}`;
  } catch (e) { wrap.innerHTML = `<p class="msg err">${esc(e.message)}</p>`; }
};
window.searchSparesByName = async () => {
  const q = val('spc-search-q').trim();
  const wrap = document.getElementById('spc-search-wrap');
  if (!q) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = '<p class="muted">Searching...</p>';
  try {
    const rows = await api('/offers/spares-comparison/search?q=' + encodeURIComponent(q));
    wrap.innerHTML = rows.length ? SPARES_RATE_NOTE + renderSparesTable(rows, true) : '<p class="empty">No matching spare found in any customer\'s quote history.</p>';
  } catch (e) { wrap.innerHTML = `<p class="msg err">${esc(e.message)}</p>`; }
};
let SPARES_SEARCH_TIMER = null;
window.debouncedSearchSpares = () => {
  if (SPARES_SEARCH_TIMER) clearTimeout(SPARES_SEARCH_TIMER);
  SPARES_SEARCH_TIMER = setTimeout(window.searchSparesByName, 350);
};
window.loadSparesPerCustomer = async () => {
  const clientId = val('spc-client');
  const wrap = document.getElementById('spc-customer-wrap');
  if (!clientId) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = '<p class="muted">Loading...</p>';
  try {
    const rows = await api('/offers/spares-comparison/customer/' + clientId);
    wrap.innerHTML = rows.length ? SPARES_RATE_NOTE + renderSparesTable(rows, false) : '<p class="empty">No spares quote history for this customer yet.</p>';
  } catch (e) { wrap.innerHTML = `<p class="msg err">${esc(e.message)}</p>`; }
};
function groupSparesTrendByPeriod(rows) {
  const byPeriod = new Map();
  rows.forEach(r => {
    if (!byPeriod.has(r.period)) byPeriod.set(r.period, []);
    byPeriod.get(r.period).push(r);
  });
  return Array.from(byPeriod.entries());
}
async function loadSparesTrend() {
  const wrap = document.getElementById('spc-trend-wrap');
  wrap.innerHTML = '<p class="muted">Loading...</p>';
  try {
    const rows = await api('/offers/spares-comparison/trend?period=' + SPARES_TREND_PERIOD);
    if (!rows.length) { wrap.innerHTML = '<p class="empty">No spares quote history yet.</p>'; return; }
    const groups = groupSparesTrendByPeriod(rows);
    wrap.innerHTML = groups.map(([period, periodRows], i) => collapsiblePanel(`spc-trend-period-${i}`, `${esc(period)} (${periodRows.length} spare${periodRows.length === 1 ? '' : 's'})`, `
      ${tableHTML(['Spare', 'Avg Quoted Rate', 'Avg Ordered Rate', 'Quotes', 'Orders'], periodRows, r => `
        <tr>
          ${sparesNameCell(r)}
          <td>${r.avg_quoted_rate !== null ? '₹' + fmt(r.avg_quoted_rate) : '-'}</td>
          <td>${r.avg_ordered_rate !== null ? '₹' + fmt(r.avg_ordered_rate) : '-'}</td>
          <td>${r.quote_count}</td>
          <td>${r.order_count}</td>
        </tr>`)}
    `)).join('');
  } catch (e) { wrap.innerHTML = `<p class="msg err">${esc(e.message)}</p>`; }
}
window.switchSparesTrendPeriod = (period) => {
  SPARES_TREND_PERIOD = period;
  document.getElementById('spc-trend-quarter-btn').className = 'btn small' + (period === 'quarter' ? '' : ' outline');
  document.getElementById('spc-trend-year-btn').className = 'btn small' + (period === 'year' ? '' : ' outline');
  loadSparesTrend();
};
PAGES['spares-comparison'] = async (el) => {
  const clients = await api('/masters/clients').catch(() => []);
  el.innerHTML = `
    <div class="panel">
      <h3>Search by Spare Part</h3>
      <p class="muted">Type a spare's name or part code to see every customer it's been quoted or ordered against. Searches name, description, make, part code and HSN.</p>
      <div class="form-grid">
        <div><label>Spare Name</label><input id="spc-search-q" placeholder="e.g. Bearing 6205" oninput="debouncedSearchSpares()"></div>
      </div>
      <div id="spc-search-wrap" style="margin-top:10px;"></div>
    </div>
    <div class="panel">
      <h3>Per-Customer: Quoted vs. Ordered</h3>
      <p class="muted">Pick a customer to see, for every spare they've ever been quoted, the last quoted rate against the last rate they actually ordered at.</p>
      <div class="form-grid">
        <div><label>Customer</label>${clientPickerHTML('spc-client', clients, '', 'Select a customer', 'onchange="loadSparesPerCustomer()"')}</div>
      </div>
      <div id="spc-customer-wrap" style="margin-top:10px;"></div>
    </div>
    <div class="panel">
      ${collapsiblePanel('spc-trend', 'QoQ / YoY Trend (all customers)', `
        <p class="muted">Average quoted vs. average ordered net rate (excluding GST) per spare, across every customer, bucketed by period.</p>
        <button type="button" class="btn small" id="spc-trend-quarter-btn" onclick="switchSparesTrendPeriod('quarter')">By Quarter</button>
        <button type="button" class="btn small outline" id="spc-trend-year-btn" onclick="switchSparesTrendPeriod('year')">By Year</button>
        <div id="spc-trend-wrap" style="margin-top:10px;"></div>
      `)}
    </div>
    ${ME.role === 'Admin' ? `<div class="panel">
      ${collapsiblePanel('spc-audit', 'Data check: lost library links and Annexure prices', `
        <p class="muted">Lists lines that may have lost data through earlier edits or revisions. Nothing is changed.</p>
        <button type="button" class="btn small" onclick="loadSparesAudit()">Run check</button>
        <div id="spc-audit-wrap" style="margin-top:10px;"></div>
      `)}
    </div>` : ''}
  `;
  loadSparesTrend();
};

// ---- Sales Targets (admin) ----
PAGES['sales-targets'] = async (el) => {
  const targets = await api('/sales/targets');
  const users = await api('/masters/users').catch(() => []);
  el.innerHTML = `
    <div class="panel">
      <h3>Set Target</h3>
      <div class="form-grid">
        <div><label>Period (YYYY-MM)</label><input id="st-period" type="month"></div>
        <div><label>Owner (leave blank for company-wide)</label>
          <select id="st-owner"><option value="">Company-wide</option>${users.map(u => `<option value="${u.id}">${esc(u.full_name)}</option>`).join('')}</select>
        </div>
        <div><label>Target Value (₹)</label><input id="st-value" type="number"></div>
      </div>
      <button type="button" class="btn" onclick="addSalesTarget()">Save Target</button>
    </div>
    ${collapsiblePanel('sales-targets-list', `All Targets (${targets.length})`, `
      ${tableHTML(['Period', 'Owner', 'Target Value', ''], targets, t => `
        <tr><td>${esc(t.period)}</td><td>${esc(t.owner_name) || 'Company-wide'}</td><td>₹${fmt(t.target_value)}</td>
        <td>${actionButtonsCell(`<button type="button" class="btn small red" onclick="deleteSalesTarget(${t.id})">Delete</button>`)}</td></tr>`)}
    `)}`;
};
window.addSalesTarget = async () => {
  try {
    await api('/sales/targets', { method: 'POST', body: JSON.stringify({
      period: val('st-period'), owner_id: val('st-owner') || null, target_value: val('st-value')
    })});
    navigate('sales-targets');
  } catch (e) { alert(e.message); }
};
window.deleteSalesTarget = async (id) => {
  if (!confirm('Delete this target?')) return;
  await api('/sales/targets/' + id, { method: 'DELETE' });
  navigate('sales-targets');
};
