// OTP delivery for the public feedback page over WhatsApp or SMS. Provider details: Company Settings (messaging).
const { getMessagingSettings, getCompanySettings } = require('./settings');

// Indian 10-digit mobiles become +91...; anything else must be typed in international (+) form.
function normaliseMobile(raw) {
  const s = String(raw || '').replace(/[\s()-]/g, '');
  if (/^[6-9]\d{9}$/.test(s)) return '+91' + s;
  if (s.startsWith('+91')) return /^\+91[6-9]\d{9}$/.test(s) ? s : null;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

const NEEDS = { msg91: ['msg91_api_key', 'msg91_template_id'], fast2sms: ['fast2sms_api_key'], meta: ['meta_token', 'meta_phone_id', 'meta_template'], http: ['secret_url'] };
const ready = (c) => !!(c && NEEDS[c.provider] && NEEDS[c.provider].every((k) => c[k]));
// Configured channels, preferred one first; the other is the fallback when a send fails.
function channels(cfg = getMessagingSettings()) {
  const order = cfg.primary === 'sms' ? ['sms', 'whatsapp'] : ['whatsapp', 'sms'];
  return order.filter((k) => ready(cfg[k]));
}
// Shows the OTP on screen. Needs an explicit opt-in: the live server does not set NODE_ENV.
const testMode = () => process.env.OTP_TEST_MODE === '1' && process.env.NODE_ENV !== 'production' && !channels().length;

async function post(url, headers, body) {
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { /* not every gateway answers JSON */ }
  // MSG91 and Fast2SMS report failures inside a 200.
  if (!res.ok || (json && (json.type === 'error' || json.return === false))) throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const PROVIDERS = {
  msg91: (c, to, otp) => post(`https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(c.msg91_template_id)}&mobile=${to.slice(1)}&otp=${otp}`,
    { ...JSON_HEADERS, authkey: c.msg91_api_key }, '{}'),
  fast2sms: (c, to, otp) => {
    if (!to.startsWith('+91')) throw new Error('Fast2SMS sends to Indian numbers only');
    return post('https://www.fast2sms.com/dev/bulkV2', { ...JSON_HEADERS, authorization: c.fast2sms_api_key },
      JSON.stringify({ route: 'otp', variables_values: otp, numbers: to.slice(3) }));
  },
  // Meta "authentication" template: the code goes in the body and in the copy-code button.
  meta: (c, to, otp) => post(`https://graph.facebook.com/v21.0/${encodeURIComponent(c.meta_phone_id)}/messages`,
    { ...JSON_HEADERS, Authorization: 'Bearer ' + c.meta_token },
    JSON.stringify({ messaging_product: 'whatsapp', to: to.slice(1), type: 'template', template: { name: c.meta_template, language: { code: c.meta_language || 'en' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: otp }] }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: otp }] }] } })),
  http: (c, to, otp, message) => {
    const values = { mobile: to.slice(1), otp, message };
    const fill = (text, encode) => String(text).replace(/\{\{(mobile|otp|message)\}\}/g, (m, k) => encode(values[k]));
    const body = c.http_body || '{"mobile":"{{mobile}}","message":"{{message}}"}';
    const json = body.trim().startsWith('{');
    const headers = { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' };
    const at = String(c.secret_header || '').indexOf(':');
    if (at > 0) headers[c.secret_header.slice(0, at).trim()] = c.secret_header.slice(at + 1).trim();
    return post(fill(c.secret_url, encodeURIComponent), headers, fill(body, json ? (v) => JSON.stringify(v).slice(1, -1) : encodeURIComponent));
  },
};

async function deliverOtp(mobile, otp) {
  const cfg = getMessagingSettings(), company = getCompanySettings() || {};
  const message = `${otp} is your OTP for ${company.trade_name || company.legal_name || 'service'} feedback. Valid for 5 minutes.`;
  for (const channel of channels(cfg)) {
    try { await PROVIDERS[cfg[channel].provider](cfg[channel], mobile, otp, message); return channel; }
    catch (e) { console.error(`[otp] ${channel} send failed: ${e.message}`); }
  }
  throw new Error('No channel could send the OTP');
}

const badge = (channel) => `Verified via ${{ whatsapp: 'WhatsApp', sms: 'SMS', test: 'test-mode' }[channel] || ''} OTP`;

module.exports = { normaliseMobile, channels, testMode, deliverOtp, badge };
