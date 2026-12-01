const fs = require('fs');
const os = require('os');
const path = require('path');
const { imageSize } = require('image-size');
const { getBrowser } = require('./browserPath');
const { WATERMARK_STYLE, watermarkHtml, PDF_PAGINATION_CSS } = require('./pdfBranding');
const { resolveUploadPath } = require('./paths');
const { getCompanySettings, getOfferPdfTemplate, DEFAULT_OFFER_DESIGN_TOKENS, getOfferPdfLayout } = require('./settings');
const { formatDate } = require('./dateFormat');
const { showBoughtOutSection } = require('./offerSections');
const { bankDetailsText } = require('./proformaInvoicePdf');
const { esc, fmt } = require('./pdfHtml');
const QRCode = require('qrcode');

// Single source of truth for the page's physical margins, so the header/
// footer templates (rendered by Puppeteer in a separate frame spanning the
// full page width, unaffected by page.pdf()'s own margin option) can add
// the matching inline inset to visually line up with the body content
// instead of each hardcoding the same number independently.
const PAGE_MARGIN_MM = { top: 35, bottom: 32, side: 20 };

function nl2br(s) { return esc(s).replace(/\n/g, '<br>'); }

// Replaces {{token.name}} placeholders (see generateOfferPdf()'s
// mergeTokenMap) inside a piece designed in the Offer PDF Layout Designer -
// the only place free-form {{...}} text can come from is that Admin-only
// canvas, so this runs unconditionally rather than behind an opt-in flag.
// An unrecognized token (a typo, or a field this version doesn't support
// yet) is left as literal {{...}} text rather than silently vanishing, so
// the mistake is obvious in the rendered PDF instead of hidden.
function substituteTokens(html, tokenMap) {
  return String(html || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => {
    const v = tokenMap ? tokenMap[key] : undefined;
    return (v !== undefined && v !== null) ? esc(String(v)) : m;
  });
}

// Repeat-block expansion for a custom Word-sourced body template (see
// bodyHtml()'s custom_body_active branch) - the one thing a flat {{token}}
// substitution can't do on its own, since the scope-of-supply table has a
// variable number of rows. `{{#offer_items}}...{{/offer_items}}` repeats
// its inner content once per row in data.offer_items, with `{{item.field}}`
// resolved against that row. Runs before substituteTokens() so a
// {{client.name}}-style token elsewhere in the template is untouched by
// this pass - the [\w.]+ token regex above never matches the '#'/'/' block
// markers, so the two passes can't interfere with each other either way.
function expandRepeatBlocks(html, data) {
  return String(html || '').replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (m, key, inner) => {
    const rows = data && Array.isArray(data[key]) ? data[key] : [];
    return rows.map(row => inner.replace(/\{\{\s*item\.(\w+)\s*\}\}/g, (mm, field) => {
      const v = row[field];
      return (v !== undefined && v !== null) ? esc(String(v)) : '';
    })).join('');
  });
}

const COMPANY_ADDRESS_LINES = [
  `222, TYPE &lsquo;D&rsquo;, 221, TYPE &lsquo;D&rsquo;,215, TYPE &lsquo;B&rsquo;, PHASE B: 123 &amp; 124 HSIIDC; SECTOR-59`,
  `FARIDABAD &ndash; 121004, HARYANA. GST NO.06AYKPS4742F1Z7`,
  `PH :09810304413; Email &ndash; anand1917@venkateshwaraengineers.com`,
  `<a href="https://venkateshwaraengineers.com">https://venkateshwaraengineers.com</a>`,
];

// The reference letterhead's page 1 is a static brand/product photo cover -
// identical on every offer, no per-quote data - so its images are loaded
// once at module load rather than per-render. Read as base64 data URIs for
// the same reason as pdfBranding.js's logo: Puppeteer's page.setContent()
// has no base URL to resolve a relative path against.
const COVER_IMAGE_DIR = path.join(__dirname, '..', 'assets', 'offer-cover');
function coverImageDataUri(filename) {
  const abs = path.join(COVER_IMAGE_DIR, filename);
  const ext = path.extname(filename).slice(1).toLowerCase();
  const mime = ext === 'jpg' ? 'jpeg' : ext;
  return `data:image/${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
}
const COVER_IMAGES = {
  industries: coverImageDataUri('industries-strip.jpg'),
  fertilizerLine: coverImageDataUri('fertilizer-packing-line.jpg'),
  factorySite: coverImageDataUri('factory-site.jpg'),
  logo: coverImageDataUri('logo.png'),
  bagStation: coverImageDataUri('bag-station.jpg'),
  conveyorSingle: coverImageDataUri('conveyor-single.jpg'),
  conveyorMulti: coverImageDataUri('conveyor-multi.jpg'),
  // Row of 6 product swatches (granules/crystals/grain/pellets/powders) -
  // extracted directly from the company's reference cover-page document
  // (Standar_Cover_Page.doc) as a single pre-composited strip, same as how
  // that source document itself supplies it - see coverPage() below.
  productSwatches: coverImageDataUri('product-swatches.jpg'),
};

// Converts an admin-uploaded override image (a relative /uploads/... path)
// to a base64 data URI, same reasoning as coverImageDataUri above - read at
// render time (not module load) since these can change, and swallow a
// missing/unreadable file rather than crashing the PDF generation.
function overrideImageDataUri(relPath) {
  if (!relPath) return null;
  try {
    const abs = resolveUploadPath(relPath);
    const ext = path.extname(relPath).slice(1).toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return `data:image/${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
  } catch (e) {
    return null;
  }
}

// Page 1 of the reference letterhead: a static brand/product photo cover,
// identical on every offer (no per-quote data) - see assets/offer-cover/,
// sourced directly from the company's own reference cover-page document
// (Standar_Cover_Page.doc, whose row order/grouping this now matches
// exactly: industries strip; fertilizer-line banner; factory/logo/bag-
// station as one 3-across row; the two conveyor photos as a 2-across row;
// the 6 product swatches as a closing strip).
//
// Every row is full-bleed across the same content width, matching the
// reference document, so rows share a common left/right edge instead of
// some being narrow-and-centered while others span edge to edge (the
// second half of the "pictures are all over the place" bug - the first
// half, dead-air gaps inside a row, was images centered inside an
// oversized 50%-wide table cell instead of sizing to their own content).
// Single-image rows (industries strip, fertilizer-line banner, product
// swatches) are `width:100%; height:auto`, filling the row exactly like
// the reference. Multi-image rows (factory/logo/bag-station;
// conveyorSingle/conveyorMulti) use flexbox (justify-content:space-between)
// with each <img> capped by its own max-height/max-width, since those
// need to stay individually legible rather than stretch edge to edge.
// Every row's height is either fixed by width-fill or capped
// independently, and the sum stays well inside one A4 page's usable
// height, so a page-break is still only ever needed at the end of this
// section, not partway through it.
//
// `template` is the optional admin-uploaded override (lib/settings.js's
// getOfferPdfTemplate()). Precedence when more than one piece is both
// supplied and switched on: a cover designed in the Offer PDF Layout
// Designer (lib/settings.js's getOfferPdfLayout(), the newer visual builder)
// > uploaded image cover > the hand-tuned default collage below - each
// falls through to the next if its own content can't be read/is inactive,
// so a bad upload never blanks the cover page outright.
async function coverPage(template, tokens) {
  const layout = tokens && tokens.pdfLayout;
  if (layout && layout.cover && layout.cover.active && layout.cover.html) {
    const html = substituteTokens(layout.cover.html, tokens.mergeTokenMap);
    return `
    <div class="cover-page"><style>${layout.cover.css || ''}</style>${html}</div>
    <div class="page-break"></div>`;
  }
  if (template && template.cover_active && template.cover_image_path) {
    const uri = overrideImageDataUri(template.cover_image_path);
    if (uri) {
      return `
      <div class="cover-page" style="text-align:center;"><img src="${uri}" style="max-width:100%;max-height:100%;"></div>
      <div class="page-break"></div>`;
    }
  }
  return `
  <div class="cover-page">
    <div style="margin-bottom:12px;"><img src="${COVER_IMAGES.industries}" style="width:100%;height:auto;display:block;"></div>
    <div style="margin-bottom:12px;"><img src="${COVER_IMAGES.fertilizerLine}" style="width:100%;height:auto;display:block;"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <img src="${COVER_IMAGES.factorySite}" style="max-height:120px;max-width:32%;">
      <img src="${COVER_IMAGES.logo}" style="max-height:120px;max-width:32%;">
      <img src="${COVER_IMAGES.bagStation}" style="max-height:120px;max-width:32%;">
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
      <img src="${COVER_IMAGES.conveyorSingle}" style="max-height:110px;max-width:48%;">
      <img src="${COVER_IMAGES.conveyorMulti}" style="max-height:110px;max-width:48%;">
    </div>
    <div><img src="${COVER_IMAGES.productSwatches}" style="width:100%;height:auto;display:block;"></div>
  </div>
  <div class="page-break"></div>`;
}

// Header/footer match the Venkateshwara Engineers letterhead exactly - sizes
// and colors below are taken directly from the reference letterhead's own
// header1.xml/footer1.xml (title: 26pt/#0000FF; subtitle: default 10pt body
// size/#808080; rule: ~2.24pt), not eyeballed, converting pt to CSS px at
// 96dpi (1pt = 1.333px) since Puppeteer's header/footer templates render at
// that same scale as page content.
//
// Precedence when more than one piece is supplied and switched on: a header
// designed in the Offer PDF Layout Designer > an uploaded image > the
// hand-tuned default below, driven by lib/settings.js's
// DEFAULT_OFFER_DESIGN_TOKENS (a fixed constant, not admin-editable) - every
// value matches what used to be hardcoded here exactly, so this renders
// byte-for-byte the same as the original letterhead.
function headerTemplate(template, tokens) {
  const t = tokens || {};
  const layout = t.pdfLayout;
  let core;
  if (layout && layout.header && layout.header.active && layout.header.html) {
    // Puppeteer's header/footer template context is its own tiny mini-
    // document - it does NOT inherit baseCss(tokens) the way the main body
    // does, and its unset default font-size renders at a barely-visible
    // couple of pixels. This wrapper gives designed content a sane default
    // to start from; anything the designer explicitly styled still wins.
    core = `<style>${layout.header.css || ''}</style><div style="font-size:10px;font-family:Arial,sans-serif;">${substituteTokens(layout.header.html, t.mergeTokenMap)}</div>`;
  } else {
    const overrideUri = template && template.header_active && template.header_image_path && overrideImageDataUri(template.header_image_path);
    if (overrideUri) {
      core = `<div style="width:100%;margin:0 ${PAGE_MARGIN_MM.side}mm;"><img src="${overrideUri}" style="width:100%;display:block;"></div>`;
    } else {
      core = `<div style="width:100%;font-size:9px;margin:0 ${PAGE_MARGIN_MM.side}mm;font-family:'Times New Roman',Georgia,serif;-webkit-print-color-adjust:exact;">
    <div style="color:${t.header_title_color};font-size:${t.header_title_size_px}px;letter-spacing:0.5px;text-align:center;margin:0;line-height:1.2;">VENKATESHWARA ENGINEERS</div>
    <div style="color:${t.header_subtitle_color};text-align:center;font-size:${t.header_subtitle_size_px}px;font-weight:bold;letter-spacing:0.5px;margin:2px 0 6px;font-family:'Times New Roman',serif;">MANUFACTURERS OF MATERIAL HANDLING EQUIPMENTS</div>
    <div style="border-top:3px solid #000;"></div>
  </div>`;
    }
  }
  return core;
}

// Puppeteer's page.pdf() header/footer templates recognize a small set of
// special classes it fills in itself at render time - pageNumber/totalPages
// among them - so "Page X of Y" needs no manual per-page bookkeeping. This
// (and the optional legal-notice line) is appended once, after whichever
// footer branch below was chosen, rather than duplicated into all three -
// so a page-numbered image or rich-text footer works the same way as the
// default one. tokens.show_page_numbers is the single, instant on/off
// switch for the whole running-footer addendum.
function footerAddendum(t) {
  if (!t.show_page_numbers && !t.legal_notice_text) return '';
  return `<div style="width:100%;margin:2px ${PAGE_MARGIN_MM.side}mm 0;font-size:8px;color:#666;font-family:Arial,sans-serif;display:flex;justify-content:space-between;">
    <span>${t.legal_notice_text ? esc(t.legal_notice_text) : ''}</span>
    ${t.show_page_numbers ? `<span style="white-space:nowrap;flex-shrink:0;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>` : '<span></span>'}
  </div>`;
}

function footerTemplate(template, tokens) {
  const t = tokens || {};
  const layout = t.pdfLayout;
  let core;
  if (layout && layout.footer && layout.footer.active && layout.footer.html) {
    // Same tiny-default-font caveat as headerTemplate()'s equivalent branch.
    core = `<style>${layout.footer.css || ''}</style><div style="font-size:10px;font-family:Arial,sans-serif;">${substituteTokens(layout.footer.html, t.mergeTokenMap)}</div>`;
  } else {
    const overrideUri = template && template.footer_active && template.footer_image_path && overrideImageDataUri(template.footer_image_path);
    if (overrideUri) {
      core = `<div style="width:100%;margin:0 ${PAGE_MARGIN_MM.side}mm;"><img src="${overrideUri}" style="width:100%;display:block;"></div>`;
    } else {
      core = `<div style="width:100%;font-size:${t.footer_font_size_px}px;margin:0 ${PAGE_MARGIN_MM.side}mm;text-align:center;font-family:'Times New Roman',serif;color:${t.footer_color};-webkit-print-color-adjust:exact;">
        <div style="border-top:3px solid #000;margin-bottom:4px;"></div>
        <!-- white-space:nowrap - confirmed via a canvas measureText probe that
             each line comfortably fits the footer's actual width (a few
             hundred px against ~680-790px available), yet without this the
             Chromium print pipeline still wraps every line into two and
             renders each half centered independently, producing the jagged,
             off-center look this was reported for. Same class of
             print-template-only quirk as the header/footer CSS-inheritance
             note above - confirmed by direct render, not by spec. -->
        <div style="font-weight:bold;line-height:1.4;white-space:nowrap;">${COMPANY_ADDRESS_LINES.join('<br>')}</div>
      </div>`;
    }
  }
  return core + footerAddendum(t);
}

// Built from lib/settings.js's DEFAULT_OFFER_DESIGN_TOKENS (a fixed
// constant, not admin-editable) - every value below matches what used to be
// hardcoded here exactly, so this renders byte-for-byte the same letterhead.
function baseCss(tokens) {
  const t = tokens || {};
  return `
  * { box-sizing: border-box; }
  /* Body copy is 10pt Calibri in the reference document (word/styles.xml's
     Normal style, sz=20 half-points) with no distinct size for section
     headings - "Company Profile" etc. are bold+underlined at the SAME size
     as body text, not enlarged, and never colored (always plain black).
     Sizes/colors below are lib/settings.js design tokens, not literals. */
  body { font-family: ${t.body_font_family}; font-size: ${t.body_font_size_px}px; line-height: ${t.body_line_height}; color: ${t.body_color}; margin: 0; }
  p { margin: 0 0 12px; }
  h2.section-title, h3.sub-title { font-size: ${t.body_font_size_px}px; font-weight: bold; text-decoration: underline; color: ${t.heading_color}; margin: 0 0 10px; }
  h3.sub-title { margin: 16px 0 8px; }
  /* "Project Data Sheet" is the one heading styled differently in the
     reference - centered, light-gray highlight, not bold/underlined. */
  .highlight-title { text-align: center; margin: 0 0 10px; }
  .highlight-title span { background: #d3d3d3; padding: 1px 6px; }
  /* border-collapse:collapse stops Chromium repeating <thead> across a page
     break when printing, so cell borders are drawn with box-shadow instead
     of border - same look, doesn't trigger the bug.
     table-layout:auto (not fixed) lets a column grow past its <colgroup>
     percentage when its content genuinely needs more room (e.g. a long
     description next to a short Qty/Rate column) - the percentages still
     apply as the starting proportions, they just aren't a hard cap anymore. */
  table { width: 100%; border-collapse: separate; border-spacing: 0; margin-bottom: 12px; table-layout: auto; }
  thead { display: table-header-group; }
  ${PDF_PAGINATION_CSS}
  th, td { box-shadow: inset 0 0 0 1px #333; padding: 4px 6px; font-size: 12px; text-align: left; vertical-align: top; word-wrap: break-word; overflow-wrap: break-word; }
  th { background: #c5d9f1; font-weight: bold; }
  .section-header { background: #d9ead3; font-weight: bold; }
  .page-break { page-break-before: always; }
  .box { border: 1px solid #333; padding: 7px 9px; margin-bottom: 10px; font-size: 12.5px; page-break-inside: avoid; break-inside: avoid; }
  .right { text-align: right; }
  .center { text-align: center; }
  /* Dash bullets ("-"), matching the reference's actual list style (Word
     numbering.xml lvlText="-") instead of a browser default disc. Two
     indent depths appear in the reference: most lists hang the marker ~6.35mm
     before ~12.7mm of text indent (the default here); the very first list on
     the Company Profile page (industries served) uses a deeper ~6.6mm/~25.7mm
     pair - see .deep-indent. Values converted from the source .doc's twips
     (1440/inch) to CSS px at 96dpi.
     .indent-block matches a bulleted heading's own text indent for a
     continuation paragraph that's part of the same list item but isn't
     itself bulleted (e.g. the description under "Electronic Weighing and
     Bagging Machines..."), exactly as the reference does it. */
  ul, ol { list-style: none; margin: 4px 0 10px; padding: 0; }
  li { position: relative; padding-left: 48px; margin-bottom: 3px; }
  li::before { content: '-'; position: absolute; left: 24px; }
  ul.deep-indent li { padding-left: 97px; }
  ul.deep-indent li::before { left: 72px; }
  .indent-block { padding-left: 48px; margin: 0 0 8px; }
  ${WATERMARK_STYLE}
`;
}

// ---- Fixed company profile pages (identical on every offer - taken from
// the standard Venkateshwara Engineers offer template, pages 3-5) ----
function companyProfilePages() {
  return `
  <div class="page-break"></div>
  <h2 class="section-title">Company Profile</h2>
  <p>We are one of the leading manufacturers, supplier of Electronic Weighing &amp; Bagging Machines, Batching Systems, Bag Closing Machines and Bag Handling Conveyors (Bag Transfer/Loading/Stacking) etc for Following Industries:</p>
  <ul class="deep-indent">
    <li>Fertilizer</li>
    <li>Argo Industry (Rice/Wheat/Paddy/Pulses/Guar Gum)</li>
    <li>Poultry/Animal Feed/Solvents</li>
    <li>Sugar</li>
    <li>Grouts/Building Material</li>
    <li>Petro Chemicals</li>
  </ul>
  <p>Our wide Product portfolio includes solutions such as bagging scales and feeders, bagging machines, case packing machines, robotic and conventional palletizers, stretch wrappers, stretch hooders, conveyors, etc. Moreover, we also offer bulk processing solutions, mixing lines, harrows, vacuum harvesters, etc.</p>
  <p>Innovation is also a major focus for the company. In the last 19 years, the company has developed and acquired several state-of-the-art technologies that are still in the lead today. With much more to come, our prime objective is to continue to meet your needs in the most creative way.</p>
  <h3 class="sub-title">Our Commitment</h3>
  <p>We are committed to creating sustainable solutions that help improve the efficiency of manufacturing facilities. We provide the most valuable lifecycle services in the industry and focusing on critical areas such as 24/7 technical support, spare parts, field service, training, system assessments, and optimization.</p>
  <h3 class="sub-title">Safety as a value</h3>
  <p>We believes that our team members are the most valuable resource on which we can rely. Accordingly, we have taken a series of measures that support daily work towards eliminating the risk of accidents on its production sites. These measures include lockout procedures, workplace inspections, first aid training, mandatory protective equipment, restricted plant access, and emergency plans.</p>
  <h3 class="sub-title">A constant concern</h3>
  <p>The equipment manufactured by us is extremely safe. At all stages of product development, the safety of team members, customers, and all people who have access to the equipment remains our primary concern: at the design stage (reducing the risk of hazards), during equipment commissioning, and throughout the entire service life of the equipment (rigorous maintenance and service). We are compliant with the strictest international regulations and the desire to eliminate industrial accidents has earned the trust of both customers and their communities.</p>

  <div class="page-break"></div>
  <h3 class="sub-title" style="margin-top:0;">Innovation</h3>
  <p>Since the beginning, the experienced and dynamic team of engineers has diligently used the "art of listening" as one of the most powerful tools in developing its technologies to the fullest. Listening to the customers and asking questions has provided us with the end results of what needed to be accomplished to conquer various targeted markets within its three business segments (flexible packaging; rigid packaging; bulk processing and field equipment).</p>
  <p>Our Innovation, Research, and Development (IR&amp;D) programs contribute to developing brand new technologies and new product options or features and to performing continuous improvement on the existing product lines. These programs provide us with the opportunity to "think outside the box" and launch many more innovative products in the marketplace. Most IR&amp;D projects are carried out through a partnership with a customer, thus allowing for the installation of modern technologies inside a real production environment. This facilitates all the steps towards the maturity of the new equipment and its worldwide marketing.</p>
  <p>Every year, we reinvest a reasonable amount of effort and money in Innovation, Research and Development (IR&amp;D). This has allowed us to design new products and achieve many technological advances. In the last few years, the company's efforts have been focused on developing innovative, eco-friendly technologies.</p>
  <h3 class="sub-title">Our customers</h3>
  <p>We also feel proud to share below few of our customers with whom we are continuously providing our products and services:</p>
  <ul>
    <li>Fertilizers (Adani Ports (Mundra, Dhamra, Krishnapatnam, Dahej, Tuna, Gangavaram), IFFCO, KRIBHCO, Zuari Agro, MCF, SPIC , PPL, JM Balshi, Bothra Shipping etc)</li>
    <li>Food Grains (Adani Agri Logistics Limited, KRBL, LT Foods BLV Exports and Various Rice Mills Across India, over 600 Mills)</li>
    <li>Other Industries (ABIS Exports, Hindalco, continental Carbon, Polyplex, DUPONT,Saint Gobain, KRBL, Philips Carbon, RQS, Kumar Metals, Growel Feeds etc)</li>
  </ul>
  <h3 class="sub-title">Few Of Our Product range:</h3>
  <ul><li><b>Electronic Weighing and Bagging Machines including conveying equipment.</b></li></ul>
  <p class="indent-block">Manufacturer of Bagging machines with (Three Speed) Electronic Net Weighing &amp; Bagging (Two Weighers with Common Bag Holder) for high speed and extremely high weighing accuracy. Bagging machines are designed to provide extremely high performance and consistency.</p>
  <p class="indent-block">Feeding Can Be Gravity, Screw, Belt or Vibratory Depending Upon Product Flow Characteristics</p>
  <ul><li><b>Continuous Flow Weighers (Range up to 700 T Per hour)</b></li></ul>
  <p class="indent-block">It is applied to continuously measure flow capacity and total weight of flowable bulk. The system provides practicable, accurate, dependable, robust, and easy-to-handle services.</p>
  <p class="indent-block">All common cereals, animal feed, granules, pellets, but also bruised grains and various grinded products can be applied for weighing. The system is also suited for the application of seeds and can optionally be supplied with stainless steel qualities.</p>
  <ul><li><b>Bag Handling equipment.</b></li></ul>
  <p class="indent-block">Manufacturing optimum quality range of Bag Stacker, Hydraulic Bag Stacker, Hydraulic Belt Conveyor, Belt Conveyor, Portable Bag Stacker, Truck Loading Unloading System, Bag Handling System, and many more.</p>
  <p class="indent-block">Machines offered by us have a long functional life and are known for features such as rust resistance, efficiency, easy installation, and reliability. We fabricate our products making use of high-grade raw material sourced from dependable vendors. Owing to the technical expertise of our professionals, we can manufacture machines in varied technical specifications.</p>

  <p><b>Our continuous efforts to provide quality and cost-effective products as per the customers' requirements has given us the opportunity to serve many of our customer in these industries in India.</b></p>
  <p><b>We strongly believe in maintaining quality. To achieve this, we take measures to check quality at each stage of manufacturing.</b></p>
  <p><b>Further Please Note-</b></p>
  <ul>
    <li>We Have a Huge Customer Base Across India</li>
    <li>We Have Strong Design, Engineering Team</li>
    <li>All Manufacturing Facilities Including Shot Blasting, Painting Etc.</li>
    <li>We Adopt Latest Technologies (Laser Cutting, Investment Casting) In Manufacturing</li>
    <li>We Have a Strong Service Team</li>
    <li>We Keep 100% Spares in Stock to Meet Timely Delivery</li>
  </ul>
  `;
}

// Decides how a picked item's picture and summary blurb share the Equipment
// Description page, based on the picture's own aspect ratio rather than a
// fixed layout for every item: a wide/landscape photo reads better with its
// summary stacked underneath (squeezing it into a side column would shrink
// the photo too much to be useful), while a narrower portrait or roughly
// square photo leaves enough horizontal room to sit beside the text
// instead, so the two share the page more efficiently. Falls back to the
// original simple stacked layout - no summary paragraph at all - for an
// item with no summary text, or whose image can't be measured (corrupt or
// unrecognized data), so an offer with no summaries set renders exactly as
// it always has.
const LANDSCAPE_ASPECT_THRESHOLD = 1.2;
function equipmentDescriptionBlock(it) {
  const title = esc(it.section_title || it.description || '');
  const summaryHtml = it.summary ? nl2br(it.summary) : '';
  // A reference-only entry (offer_equipment_references) can genuinely have
  // no picture - its library entry was never given one - but still carries
  // real title/summary text worth printing, so text-only is a real case
  // here, not just a defensive fallback.
  if (!it.image_data_uri) {
    return `<div class="box">
      <p><b>${title}</b></p>
      ${summaryHtml ? `<p>${summaryHtml}</p>` : ''}
    </div>`;
  }
  if (!summaryHtml) {
    return `<div class="box">
      <p><b>${title}</b></p>
      <img src="${it.image_data_uri}" style="max-width:100%;max-height:280px;">
    </div>`;
  }

  let dimensions = null;
  try {
    const base64 = String(it.image_data_uri).split(',')[1] || '';
    dimensions = imageSize(Buffer.from(base64, 'base64'));
  } catch (e) { /* unrecognized/corrupt image data - stacked layout below is a safe default */ }
  const isLandscape = !dimensions || (dimensions.width / dimensions.height) >= LANDSCAPE_ASPECT_THRESHOLD;

  if (isLandscape) {
    return `<div class="box">
      <p><b>${title}</b></p>
      <img src="${it.image_data_uri}" style="max-width:100%;max-height:280px;display:block;margin:0 auto;">
      <p style="margin-top:8px;">${summaryHtml}</p>
    </div>`;
  }
  return `<div class="box" style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;">
    <img src="${it.image_data_uri}" style="max-width:45%;max-height:280px;flex:0 0 auto;">
    <div style="flex:1 1 220px;min-width:200px;">
      <p><b>${title}</b></p>
      <p>${summaryHtml}</p>
    </div>
  </div>`;
}

async function bodyHtml(offer, client, items, techSpecs, boughtOut, terms, company, template, tokens, equipmentReferences, annexures, bankQrDataUri) {
  // A full custom body template (an uploaded Word doc, converted to HTML
  // and hand-marked with {{token}}/{{#offer_items}} by an Admin - see
  // lib/settings.js's custom_body_active/custom_body_html) replaces
  // everything below - the hand-tuned default letterhead body, Company
  // Profile pages, all of it. Header/footer/cover/watermark stay in effect
  // either way, since those are independent pieces (see coverPage() and
  // headerTemplate()/footerTemplate() below).
  if (template && template.custom_body_active && template.custom_body_html) {
    const grandTotal = items.reduce((a, b) => a + Number(b.total_price || 0), 0);
    const itemRowsData = items.map(it => ({
      item_code: it.item_code, description: it.description, qty: it.qty,
      unit_price: fmt(it.unit_price), total_price: fmt(it.total_price), section_title: it.section_title,
    }));
    const customTokenMap = Object.assign({}, tokens.mergeTokenMap, {
      'client.address': client && client.address, 'client.gstin': client && client.gstin,
      'offer.contact_person': offer.contact_person, 'offer.contact_phone': offer.contact_phone, 'offer.contact_email': offer.contact_email,
      'offer.drawing_no': offer.drawing_no, 'offer.grand_total': fmt(grandTotal),
    });
    const expanded = expandRepeatBlocks(template.custom_body_html, { offer_items: itemRowsData });
    const customBody = substituteTokens(expanded, customTokenMap);
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${baseCss(tokens)}</style></head><body>
    ${await coverPage(template, tokens)}
    ${watermarkHtml(company, 'Venkateshwara Engineers')}
    ${customBody}
    </body></html>`;
  }
  // Per-offer section toggles - NULL (a pre-existing offer, since ALTER
  // TABLE doesn't backfill old rows here) is treated as "show", same as an
  // explicit 1, so only an explicit 0 hides a section.
  const showTechSpecs = offer.show_tech_specs !== 0;
  const showBoughtOut = showBoughtOutSection(offer, boughtOut);
  const showInclExcl = offer.show_inclusions_exclusions !== 0;
  // Offer Format (2026-10-12): a Spares/quick-quote offer drops the
  // sales-pitch pages that make sense for a full machinery offer but not a
  // short spares quote - Cover Page, Company Profile, Project Data Sheet,
  // and Equipment Description (item/reference photos). Scope Of Supply and
  // Terms & Conditions always render either way - the actual quote and its
  // terms - and the pre-existing showBoughtOut/showInclExcl toggles above
  // stay independent of this, unrelated to what was asked.
  const isSpares = offer.offer_format === 'Spares';

  const itemRows = items.map(it => `
    ${it.section_title ? `<tr><td colspan="5" class="section-header">${esc(it.section_title)}</td></tr>` : ''}
    <tr>
      <td>${esc(it.item_code)}</td>
      <td>${nl2br(it.description)}</td>
      <td class="center">${it.qty}</td>
      <td class="right">${fmt(it.unit_price)}</td>
      <td class="right">${fmt(it.total_price)}</td>
    </tr>`).join('');
  // Spares-format Scope Of Supply table (2026-10-15) - Unit of Measurement
  // and a flat Discount Amount per line, Item Code dropped (the owner's own
  // call: redundant once Description is right there), and a per-item
  // Picture column using the same it.image_data_uri the Equipment
  // Description page already relies on - genuinely different from the
  // Standard-mode table above rather than a few extra optional columns, so
  // this is its own render path, swapped in below.
  // Discount/Picture columns only appear at all when at least one line
  // actually has that data (2026-10-15 follow-up) - a column nobody filled
  // in for any line is dead weight on the document, not just a blank cell.
  const hasDiscount = items.some(it => Number(it.discount_amount) > 0);
  const hasPicture = items.some(it => it.image_data_uri);
  // Remarks (2026-10-22) follows the same column-level gating as Discount.
  const hasRemarks = items.some(it => it.remarks && String(it.remarks).trim());
  const sparesColsBeforeTaxable = 5 + (hasDiscount ? 1 : 0);
  const sparesTotalCols = sparesColsBeforeTaxable + 1 + (hasRemarks ? 1 : 0) + (hasPicture ? 1 : 0);
  let sparesDescWidth = 21;
  if (!hasDiscount) sparesDescWidth += 12;
  if (!hasPicture) sparesDescWidth += 10;
  if (!hasRemarks) sparesDescWidth += 12;
  const itemRowsSpares = items.map((it, i) => `
    ${it.section_title ? `<tr><td colspan="${sparesTotalCols}" class="section-header">${esc(it.section_title)}</td></tr>` : ''}
    <tr>
      <td class="center">${i + 1}</td>
      <td>${it.machine_type ? `<b>Machine Type:</b> ${esc(it.machine_type)}<br>` : ''}${nl2br(it.description)}</td>
      <td class="center">${it.qty}</td>
      <td class="center">${esc(it.unit || 'Nos')}</td>
      <td class="right">${fmt(it.unit_price)}</td>
      ${hasDiscount ? `<td class="right">${it.discount_amount ? fmt(it.discount_amount) : ''}</td>` : ''}
      <td class="right">${fmt(it.total_price)}</td>
      ${hasRemarks ? `<td>${nl2br(it.remarks)}</td>` : ''}
      ${hasPicture ? `<td class="center">${it.image_data_uri ? `<img src="${it.image_data_uri}" style="max-width:60px;max-height:60px;">` : ''}</td>` : ''}
    </tr>`).join('');
  const grandTotal = items.reduce((a, b) => a + Number(b.total_price || 0), 0);

  const specRows = techSpecs.map(s => `<tr><td style="width:42%"><b>${esc(s.spec_key)}</b></td><td>${nl2br(s.spec_value)}</td></tr>`).join('');
  const boughtOutRows = boughtOut.map(b => `<tr><td style="width:32%"><b>${esc(b.component)}</b></td><td>${nl2br(b.make)}</td></tr>`).join('');
  const termRows = terms.map(t => `<tr><td style="width:32%"><b>${esc(t.term_key)}</b></td><td>${nl2br(t.term_value)}</td></tr>`).join('');

  // Reference-only entries (offer_equipment_references - picked purely for
  // customer reference, never priced/part of Scope of Supply, see
  // db/index.js's comment on that table) share the same Equipment
  // Description page as priced items with a picture - normalized to the
  // same shape equipmentDescriptionBlock() expects so one function renders
  // both. Unlike a priced Scope-of-Supply item (which this page exists to
  // show a picture of, so no-picture items are correctly excluded below), a
  // reference entry's own library source can genuinely have no picture
  // uploaded and still carries real title/summary text worth printing - so
  // every reference renders here regardless of whether it has an image.
  const referenceBlocks = (equipmentReferences || [])
    .map(r => equipmentDescriptionBlock({ section_title: r.title, summary: r.summary, image_data_uri: r.image_data_uri }));
  const imageBlocks = items.filter(it => it.image_data_uri).map(equipmentDescriptionBlock).concat(referenceBlocks).join('');

  const dateStr = formatDate(offer.offer_date);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${baseCss(tokens)}</style></head><body>
  ${isSpares ? '' : await coverPage(template, tokens)}
  ${watermarkHtml(company, 'Venkateshwara Engineers')}
  <div style="text-align:right;">${dateStr}</div>
  ${client ? `<p>To,<br>
  <b>${esc(client.name)}</b><br>
  ${offer.contact_person ? `<b>${esc(offer.contact_person)}</b><br>` : ''}
  ${offer.contact_phone ? `<b>Cell:</b> ${esc(offer.contact_phone)}<br>` : ''}
  ${offer.contact_email ? `<b>Email:</b> ${esc(offer.contact_email)}<br>` : ''}
  <b>Address:</b> ${esc(client.address)}<br>
  ${client.gstin ? `<b>GSTIN:</b> ${esc(client.gstin)}<br>` : ''}
  ${offer.customer_reference ? `<br><b>Reference (Email/RFQ):</b> ${esc(offer.customer_reference)}<br>` : ''}
  </p>` : `<p><b>Standard Template - preview only, not addressed to any customer.</b></p>`}
  <p>Dear Sir,<br>
  Thank You Very Much for The Kind Courtesy Extended to The Under Signed during telephonic conversation. As Discussed, we are Pleased to Submit Our Offer for ${esc(offer.subject || 'the requested equipment')} as under for Your Perusal.</p>
  <p>Should you require any further information / clarifications please contact us.</p>
  <p><b>Thanking You</b><br><b>Yours Faithfully,</b><br><b>For M/S Venkateshwara Engineers</b></p>
  <p><b>Authorized Signatory</b></p>

  ${isSpares ? '' : companyProfilePages()}

  ${isSpares ? '' : `<div class="page-break"></div>
  <p class="highlight-title"><span>Project Data Sheet</span></p>
  <p>The Equipment Offered Is Based on Application Information Currently at Hand. We Reserve the Right to Review Our Offer When All Relevant Data Is Available Should This Conflict With The Current Assumption.</p>
  <p><u>Application</u><br>${nl2br(offer.application)}<br>
  <b>Type Of System</b> : ${esc(offer.type_of_system)}<br>
  <b>Material Of Construction</b> : ${esc(offer.material_of_construction)}</p>
  ${showTechSpecs ? `<table><colgroup><col style="width:42%"><col style="width:58%"></colgroup><thead><tr><th colspan="2">Specifications</th></tr></thead><tbody>${specRows}</tbody></table>` : ''}`}

  <div class="page-break"></div>
  <h2 class="section-title">Scope Of Supply</h2>
  <p><b>${esc(offer.subject)}</b>${offer.drawing_no ? ` &mdash; Drawing No: ${esc(offer.drawing_no)}` : ''}</p>
  ${isSpares ? `
  <table>
    <colgroup><col style="width:5%"><col style="width:${sparesDescWidth}%"><col style="width:7%"><col style="width:8%"><col style="width:12%">${hasDiscount ? '<col style="width:12%">' : ''}<col style="width:13%">${hasRemarks ? '<col style="width:12%">' : ''}${hasPicture ? '<col style="width:10%">' : ''}</colgroup>
    <thead><tr><th>S.No</th><th>Description</th><th>Qty</th><th>Unit</th><th>Rate</th>${hasDiscount ? '<th>Discount (₹)</th>' : ''}<th>Taxable</th>${hasRemarks ? '<th>Remarks</th>' : ''}${hasPicture ? '<th>Picture</th>' : ''}</tr></thead>
    <tbody>
    ${itemRowsSpares}
    <tr><td colspan="${sparesColsBeforeTaxable}" class="right"><b>Grand Total</b></td><td class="right"><b>${fmt(grandTotal)}</b></td>${hasRemarks ? '<td></td>' : ''}${hasPicture ? '<td></td>' : ''}</tr>
    </tbody>
  </table>` : `
  <table>
    <colgroup><col style="width:6%"><col style="width:46%"><col style="width:10%"><col style="width:19%"><col style="width:19%"></colgroup>
    <thead><tr><th>Item</th><th>Description</th><th>Qty</th><th>Unit Price (Ex Works)</th><th>Total Price</th></tr></thead>
    <tbody>
    ${itemRows}
    <tr><td colspan="4" class="right"><b>Grand Total</b></td><td class="right"><b>${fmt(grandTotal)}</b></td></tr>
    </tbody>
  </table>`}

  ${offer.scope_notes ? `<p><b>Notes:</b><br>${nl2br(offer.scope_notes)}</p>` : ''}

  ${(!isSpares && imageBlocks) ? `<div class="page-break"></div><h2 class="section-title">Equipment Description</h2>${imageBlocks}` : ''}

  <div class="page-break"></div>
  ${showBoughtOut ? `<h2 class="section-title">Make Of Bought Out Items</h2>
  <table><colgroup><col style="width:32%"><col style="width:68%"></colgroup>${boughtOutRows}</table>` : ''}
  ${terms.length ? `<h2 class="section-title">Terms And Conditions</h2>
  <table><colgroup><col style="width:32%"><col style="width:68%"></colgroup>${termRows}</table>` : ''}

  ${bankBlockHtml(company, bankQrDataUri)}

  ${showInclExcl && (offer.inclusions || offer.exclusions || offer.utilities_requirement || offer.instrument_air_supply) ? `<div class="page-break"></div>
  ${offer.inclusions ? `<div class="box"><b>Inclusions:-</b><br>${nl2br(offer.inclusions)}</div>` : ''}
  ${offer.exclusions ? `<div class="box"><b>Exclusions:-</b><br>${nl2br(offer.exclusions)}</div>` : ''}
  ${offer.utilities_requirement ? `<div class="box"><b>Utilities Requirement:</b><br>${nl2br(offer.utilities_requirement)}</div>` : ''}
  ${offer.instrument_air_supply ? `<div class="box"><b>Instrument Air Supply:</b><br>${nl2br(offer.instrument_air_supply)}</div>` : ''}` : ''}

  ${annexureAppendixHtml(annexures)}

  </body></html>`;
}

// Company bank details (Company Settings) + a plain-text QR of the same data
// - same scan-to-read QR the Proforma Invoice prints, not a UPI pay link.
// Omitted entirely when no bank detail is on file.
function bankBlockHtml(company, bankQrDataUri) {
  const text = bankDetailsText(company);
  if (!text) return '';
  // Same single bordered box as the Proforma Invoice's bank block.
  return `<div class="box" style="margin-top:20px;border:1px solid #ccc;border-radius:4px;display:flex;justify-content:space-between;align-items:center;gap:16px;">
    <div><b>Bank Details for Payment</b><br>${esc(text).replace(/\n/g, '<br>')}</div>
    ${bankQrDataUri ? `<img src="${bankQrDataUri}" width="90" height="90" alt="Bank details QR">` : ''}
  </div>`;
}

// Excel-pasted/uploaded appendix (offer_annexures) - its own last page, only
// when it actually has rows. 9 columns, matching the real-world template
// (S.No/Item Code/HSN Code/Description/Qty/Uom/Rate/Amount/Remarks,
// confirmed 2026-10-29 against the owner's own sample file - PR #229's
// original format) rather than the earlier, narrower 5-column shape.
function annexureAppendixHtml(annexures) {
  if (!annexures || !annexures.length) return '';
  return `<div class="page-break"></div>
  <h2 class="section-title">Annexure</h2>
  <table><colgroup><col style="width:4%"><col style="width:10%"><col style="width:9%"><col style="width:27%"><col style="width:6%"><col style="width:7%"><col style="width:9%"><col style="width:10%"><col style="width:18%"></colgroup>
  <thead><tr><th>S.No</th><th>Item Code</th><th>HSN Code</th><th>Description</th><th>Qty</th><th>Uom</th><th>Rate (Rs)</th><th>Amount (Rs)</th><th>Remarks</th></tr></thead>
  <tbody>${annexures.map((a, i) => `<tr><td class="center">${i + 1}</td><td class="center">${esc(a.item_code)}</td><td class="center">${esc(a.hsn_code)}</td><td>${nl2br(a.description)}</td><td class="center">${esc(a.qty)}</td><td class="center">${esc(a.unit)}</td><td class="right">${a.rate ? fmt(a.rate) : ''}</td><td class="right">${a.amount ? fmt(a.amount) : ''}</td><td>${nl2br(a.remarks)}</td></tr>`).join('')}</tbody></table>`;
}

// Generates the offer PDF and returns its filesystem path (caller should
// delete the returned tmpDir after streaming it). `items` should already
// have `image_data_uri` set (base64 data: URI) instead of a file path -
// see routes/offers.js.
async function generateOfferPdf(offer, client, items, techSpecs, boughtOut, terms, equipmentReferences, annexures) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offer-'));
  const outPath = path.join(tmpDir, 'offer.pdf');
  // Optional admin override (lib/settings.js) - every piece defaults to off,
  // so an installation that has never touched Offer PDF Template settings
  // gets exactly the hand-tuned default letterhead, unchanged.
  const template = getOfferPdfTemplate();
  const company = getCompanySettings();
  // Optional visual layout (lib/settings.js's getOfferPdfLayout()) - the
  // newer, higher-precedence alternative to `template` above. Each of its
  // three pieces defaults to inactive, so an installation that has never
  // opened the Offer PDF Layout Designer renders exactly as before.
  const layout = getOfferPdfLayout();
  const offerDateStr = formatDate(offer.offer_date);
  // Flat {{token}} -> value map for substituteTokens() - the fields a piece
  // designed in the Layout Designer can reference. Keep in sync with the
  // token picker list public/js/app.js shows in that page.
  const mergeTokenMap = {
    'client.name': client && client.name,
    'offer.no': offer.offer_no,
    'offer.subject': offer.subject,
    'offer.date': offerDateStr,
    'offer.version': offer.version ? 'v' + offer.version : '',
    'offer.application': offer.application,
    'offer.type_of_system': offer.type_of_system,
    'offer.material_of_construction': offer.material_of_construction,
    'company.legal_name': company.legal_name,
    'company.registered_address': company.registered_address,
    'company.gstin': company.gstin,
    'company.pan': company.pan,
  };
  // Fixed design tokens (lib/settings.js's DEFAULT_OFFER_DESIGN_TOKENS, not
  // admin-editable), plus pdfLayout/mergeTokenMap for the Layout Designer -
  // headerTemplate()/footerTemplate()/coverPage() only ever receive
  // `tokens`, not a separate parameter for each.
  const tokens = {
    ...DEFAULT_OFFER_DESIGN_TOKENS,
    pdfLayout: layout,
    mergeTokenMap,
  };

  const bankText = bankDetailsText(company);
  const bankQrDataUri = bankText ? await QRCode.toDataURL(bankText, { margin: 1, width: 180 }).catch(() => null) : null;

  const browser = await getBrowser();
  let page;
  try {
    page = await browser.newPage();
    await page.setContent(await bodyHtml(offer, client, items, techSpecs, boughtOut, terms, company, template, tokens, equipmentReferences, annexures, bankQrDataUri), { waitUntil: 'load' });
    await page.pdf({
      path: outPath,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: headerTemplate(template, tokens),
      footerTemplate: footerTemplate(template, tokens),
      // bottom is generous rather than a tight fit to the footer's own
      // 4-line/13.3px content height, since Chrome doesn't reliably clip a
      // footer that slightly exceeds its reserved margin - it can instead
      // overlap the last line of body content, which is worse.
      margin: { top: `${PAGE_MARGIN_MM.top}mm`, bottom: `${PAGE_MARGIN_MM.bottom}mm`, left: `${PAGE_MARGIN_MM.side}mm`, right: `${PAGE_MARGIN_MM.side}mm` },
    });
  } finally {
    if (page) await page.close();
  }

  return { outPath, tmpDir };
}

module.exports = { generateOfferPdf, bodyHtml, coverPage, headerTemplate, footerTemplate, baseCss };
