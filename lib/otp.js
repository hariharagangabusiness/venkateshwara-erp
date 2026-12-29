// OTP delivery by SMS for the public feedback page. Provider details: Company Settings (messaging).
const { getMessagingSettings, getCompanySettings } = require('./settings');

// Indian 10-digit mobiles become +91...; anything else must be typed in international (+) form.
function normaliseMobile(raw) {
  const s = String(raw || '').replace(/[\s()-]/g, '');
  if (/^[6-9]\d{9}$/.test(s)) return '+91' + s;
  if (s.startsWith('+91')) return /^\+91[6-9]\d{9}$/.test(s) ? s : null;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

const NEEDS = { msg91: ['msg91_api_key', 'msg91_template_id'], fast2sms: ['fast2sms_api_key'], http: ['secret_url'] };
const smsReady = (cfg = getMessagingSettings()) => !!(NEEDS[cfg.provider] && NEEDS[cfg.provider].every((k) => cfg[k]));
// Shows the OTP on screen. Needs an explicit opt-in: the live server does not set NODE_ENV.
const testMode = () => process.env.OTP_TEST_MODE === '1' && process.env.NODE_ENV !== 'production' && !smsReady();

// reason = the gateway's own words (safe to show); response = its whole reply (Admin test only).
const fail = (reason, response) => Object.assign(new Error(reason), { reason, response });

async function post(url, headers, body) {
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { /* not every gateway answers JSON */ }
  // MSG91 and Fast2SMS report failures inside a 200.
  const response = `HTTP ${res.status} ${text.slice(0, 500)}`;
  if (!res.ok || (json && (json.type === 'error' || json.return === false))) {
    throw fail([].concat((json && json.message) || `HTTP ${res.status}`).join(' ').slice(0, 200), response);
  }
  return response;
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };

const PROVIDERS = {
  msg91: (c, to, otp) => post(`https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(c.msg91_template_id)}&mobile=${to.slice(1)}&otp=${otp}`,
    { ...JSON_HEADERS, authkey: c.msg91_api_key }, '{}'),
  fast2sms: (c, to, otp) => {
    if (!to.startsWith('+91')) throw fail('Fast2SMS sends to Indian numbers only');
    // With a DLT sender + message ID: the DLT route. Without: Quick SMS, which needs no DLT registration.
    const route = c.fast2sms_sender_id && c.fast2sms_dlt_id
      ? { route: 'dlt', sender_id: c.fast2sms_sender_id, message: c.fast2sms_dlt_id, variables_values: otp }
      : { route: 'q', message: `Your Venkateshwara Engineers service feedback OTP is ${otp}. Valid for 5 minutes.` };
    return post('https://www.fast2sms.com/dev/bulkV2', { ...JSON_HEADERS, authorization: c.fast2sms_api_key },
      JSON.stringify({ ...route, numbers: to.slice(3) }));
  },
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
  return PROVIDERS[cfg.provider](cfg, mobile, otp, message);
}

const badge = (channel) => `Verified via ${channel === 'test' ? 'test-mode' : 'SMS'} OTP`;

module.exports = { normaliseMobile, smsReady, testMode, deliverOtp, badge };
