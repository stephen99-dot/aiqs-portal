// ═══════════════════════════════════════════════════════════════════════════════
// CONTRACT PDF — server/contractPdf.js
//
// Renders a contract document (contractTerms.build) to an A4 PDF in the
// builder's branding: key facts, the terms, Schedule 1 (the works), the
// payments, signatures, the model cancellation form (consumer contracts) and,
// once signed, a signing certificate with the audit trail and the document
// fingerprint. Pure rendering: the caller passes rows it has already authorised.
//
//   renderContractPdf({ doc, contract, branding, events }) → Promise<Buffer>
// ═══════════════════════════════════════════════════════════════════════════════

const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { money } = require('./contractTerms');

const DATA_DIR = fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data');
const brandingDir = path.join(DATA_DIR, 'branding');

const INK = '#1F2937';
const MUTED = '#6B7280';
const RULE = '#E5E7EB';

function ukDateTime(s) {
  if (!s) return '';
  const d = new Date(String(s).includes('T') || String(s).endsWith('Z') ? s : String(s).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return String(s);
  return d.toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function ukDate(s) {
  if (!s) return '';
  const d = new Date(String(s).includes('T') || String(s).endsWith('Z') ? s : String(s).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return String(s);
  return d.toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' });
}

const EVENT_LABELS = {
  created: 'Contract drafted', sent: 'Sent to the client', resent: 'Sent again', viewed: 'Opened by the client',
  signed: 'Signed by the client', early_start: 'Client asked for work to start within the 14-day cancellation period',
  no_early_start: 'Client chose for work to start after the 14-day cancellation period', edited: 'Changed by the builder',
  cancelled: 'Cancelled', void: 'Withdrawn', emailed: 'Signed copy emailed', aitp: 'Sent to AI Trades Pilot',
  stored: 'Signed copy kept', store_failed: 'Signed copy not kept',
};

// A drawn signature (strokes of x,y pairs, already checked by the caller),
// scaled to fit the box and drawn as lines — no image to decode.
function drawStrokes(pdf, strokes, x, y, w, h, colour) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const s of strokes) for (let i = 0; i < s.length; i += 2) {
    minX = Math.min(minX, s[i]); maxX = Math.max(maxX, s[i]);
    minY = Math.min(minY, s[i + 1]); maxY = Math.max(maxY, s[i + 1]);
  }
  if (!Number.isFinite(minX)) return;
  const bw = Math.max(maxX - minX, 1);
  const bh = Math.max(maxY - minY, 1);
  const k = Math.min(w / bw, h / bh);
  const ox = x;
  const oy = y + (h - bh * k) / 2;
  pdf.save().lineWidth(1.1).lineCap('round').lineJoin('round').strokeColor(colour).fillColor(colour);
  for (const s of strokes) {
    if (s.length === 2) { pdf.circle(ox + (s[0] - minX) * k, oy + (s[1] - minY) * k, 0.7).fill(); continue; }
    pdf.moveTo(ox + (s[0] - minX) * k, oy + (s[1] - minY) * k);
    for (let i = 2; i < s.length; i += 2) pdf.lineTo(ox + (s[i] - minX) * k, oy + (s[i + 1] - minY) * k);
    pdf.stroke();
  }
  pdf.restore();
}

function renderContractPdf({ doc: d, contract = {}, branding = {}, events = [] }) {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: (d.title || 'Contract') + (d.number ? ' ' + d.number : ''), Author: d.parties.builder.name } });
    const chunks = [];
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const primary = branding.primary_colour || '#1B2A4A';
    const accent = branding.accent_colour || '#F59E0B';
    const W = pdf.page.width - 96;
    const L = 48;
    const cur = (d.price && d.price.currency) || 'GBP';
    const m = (n) => money(n, cur);

    const ensure = (h) => { if (pdf.y + h > pdf.page.height - 70) pdf.addPage(); };
    const heading = (text, size = 13) => {
      ensure(80); // keep a heading with the start of what follows
      pdf.moveDown(0.6);
      pdf.fillColor(primary).font('Helvetica-Bold').fontSize(size).text(text, L, pdf.y, { width: W });
      pdf.moveDown(0.25);
      pdf.fillColor(INK);
    };
    const para = (text, opts = {}) => {
      pdf.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size || 9.5).fillColor(opts.color || INK);
      const h = pdf.heightOfString(text, { width: opts.width || W });
      ensure(Math.min(h, 120));
      pdf.text(text, opts.x || L, pdf.y, { width: opts.width || W, align: opts.align || 'left', lineGap: 1.5 });
    };

    // ── Header band ──
    pdf.rect(0, 0, pdf.page.width, 86).fill(primary);
    let titleX = L;
    if (branding.logo_filename && /\.(png|jpe?g)$/i.test(branding.logo_filename)) {
      const logo = path.join(brandingDir, path.basename(branding.logo_filename));
      if (fs.existsSync(logo)) { try { pdf.image(logo, L, 20, { fit: [110, 46] }); titleX = L + 125; } catch (e) { /* skip a bad image */ } }
    }
    pdf.fillColor('#ffffff').font('Helvetica-Bold').fontSize(18)
      .text(d.parties.builder.short || d.parties.builder.name, titleX, 24, { width: pdf.page.width - titleX - L, height: 22, ellipsis: true });
    pdf.font('Helvetica').fontSize(9)
      .text((d.title || 'Building contract') + (d.number ? '  ·  ' + d.number : ''), titleX, 50)
      .text(d.parties.builder.contact || '', titleX, 63, { width: pdf.page.width - titleX - L, height: 12, ellipsis: true });

    const status = contract.status || 'draft';
    let y = 96;
    if (status === 'signed' || status === 'cancelled' || status === 'void' || status === 'draft') {
      const label = status === 'signed' ? 'SIGNED ' + ukDate(contract.client_signed_at).toUpperCase()
        : status === 'cancelled' ? 'CANCELLED ' + ukDate(contract.cancelled_at).toUpperCase()
          : status === 'void' ? 'WITHDRAWN — NOT VALID' : 'DRAFT — NOT YET SENT';
      const colour = status === 'signed' ? '#10B981' : status === 'draft' ? accent : '#DC2626';
      pdf.rect(0, 86, pdf.page.width, 18).fill(colour);
      pdf.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9.5).text(label, L, 91);
      y = 116;
    }
    pdf.y = y;

    // ── Key facts ──
    pdf.fillColor(INK).font('Helvetica-Bold').fontSize(15).text(d.project_name || d.title, L, pdf.y, { width: W });
    pdf.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(
      'Between ' + d.parties.builder.name + ' and ' + d.parties.client.display + ' · ' + d.site + ' · ' + d.jurisdiction_name,
      { width: W },
    );
    pdf.moveDown(0.6);
    const kfTop = pdf.y;
    pdf.font('Helvetica-Bold').fontSize(10).fillColor(primary).text('Key information', L + 10, kfTop + 8);
    pdf.moveDown(0.3);
    for (const f of d.key_facts) {
      const ky = pdf.y;
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(f.k, L + 10, ky, { width: 110 });
      pdf.font('Helvetica').fontSize(8.5).text(f.v, L + 125, ky, { width: W - 135, lineGap: 1 });
      pdf.y = Math.max(pdf.y, ky + 11) + 3;
    }
    const kfBottom = pdf.y + 4;
    pdf.save().roundedRect(L, kfTop, W, kfBottom - kfTop, 6).lineWidth(0.8).strokeColor(RULE).stroke().restore();
    pdf.y = kfBottom + 6;

    // ── Terms ──
    for (const s of d.sections) {
      heading(s.number + '. ' + s.title, 11.5);
      for (const c of s.clauses) {
        pdf.font('Helvetica').fontSize(9.5);
        const h = pdf.heightOfString(c.text, { width: W - 30, lineGap: 1.5 });
        ensure(Math.min(h + 6, 140));
        const cy = pdf.y;
        pdf.fillColor(MUTED).font('Helvetica-Bold').fontSize(8.5).text(c.ref, L, cy + 0.5, { width: 28 });
        pdf.fillColor(INK).font('Helvetica').fontSize(9.5).text(c.text, L + 30, cy, { width: W - 30, lineGap: 1.5 });
        pdf.moveDown(0.35);
      }
    }

    // ── Schedule 1: the works ──
    pdf.addPage();
    heading('Schedule 1 — the works', 13);
    para('From ' + (d.quote_number ? 'quote ' + d.quote_number : 'our quote') + '. Quantities and rates are for information; the contract price is in section 2.', { color: MUTED, size: 8.5 });
    pdf.moveDown(0.4);
    const cols = [{ k: 'Item', w: W - 230 }, { k: 'Qty', w: 50, a: 'right' }, { k: 'Unit', w: 40 }, { k: 'Rate', w: 65, a: 'right' }, { k: 'Total', w: 75, a: 'right' }];
    const row = (vals, bold, fill) => {
      pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      const h = Math.max(12, pdf.heightOfString(vals[0], { width: cols[0].w - 6 }) + 4);
      ensure(h + 2);
      const ry = pdf.y;
      if (fill) pdf.save().rect(L, ry - 1, W, h + 1).fill(fill).restore();
      let x = L;
      vals.forEach((v, i) => {
        pdf.fillColor(INK).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5)
          .text(String(v == null ? '' : v), x + 3, ry + 1, { width: cols[i].w - 6, align: cols[i].a || 'left' });
        x += cols[i].w;
      });
      pdf.y = ry + h;
      pdf.save().moveTo(L, pdf.y).lineTo(L + W, pdf.y).lineWidth(0.4).strokeColor(RULE).stroke().restore();
    };
    for (const sec of d.schedule.sections) {
      ensure(40);
      pdf.moveDown(0.3);
      row([sec.name, '', '', '', m(sec.total)], true, '#F3F4F6');
      for (const it of sec.items) {
        const label = it.item + (it.description && it.description !== it.item ? ' — ' + it.description : '');
        row([label, it.qty || '', it.unit || '', it.rate ? m(it.rate) : '', m(it.total)], false);
      }
    }
    pdf.moveDown(0.5);
    const totalsRow = (k, v, bold) => {
      ensure(16);
      const ty = pdf.y;
      pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10.5 : 9.5).fillColor(INK)
        .text(k, L + W - 260, ty, { width: 170, align: 'right' }).text(v, L + W - 90, ty, { width: 90, align: 'right' });
      pdf.y = ty + (bold ? 16 : 13);
    };
    const extra = Math.round((d.price.net - d.schedule.total) * 100) / 100;
    if (Math.abs(extra) > 0.01) {
      totalsRow('Works as itemised', m(d.schedule.total));
      totalsRow(extra > 0 ? 'Preliminaries, overheads and contingency' : 'Discount', m(Math.abs(extra)));
    }
    totalsRow('Price before VAT', m(d.price.net));
    if (d.price.vat > 0) totalsRow('VAT at ' + d.price.vat_pct + '%', m(d.price.vat));
    totalsRow('Contract price', m(d.price.total), true);

    heading('Payments', 11.5);
    for (const p of d.payments) {
      ensure(14);
      const py = pdf.y;
      pdf.font('Helvetica').fontSize(9.5).fillColor(INK).text(p.label + ' — ' + p.due_text, L, py, { width: W - 100 });
      pdf.font('Helvetica-Bold').text(m(p.amount), L + W - 100, py, { width: 100, align: 'right' });
      pdf.y = Math.max(pdf.y, py + 12) + 2;
    }

    // ── Signatures ──
    heading('Signatures', 11.5);
    para('By signing, both parties agree to this contract, including Schedule 1. Signed electronically.', { color: MUTED, size: 8.5 });
    pdf.moveDown(0.5);
    ensure(110);
    const sy = pdf.y;
    const half = (W - 20) / 2;
    const drawing = Array.isArray(contract.client_signature_drawing) && contract.client_signature_drawing.length ? contract.client_signature_drawing : null;
    const sigBlock = (x, who, name, signature, when, extra, strokes) => {
      pdf.fillColor(MUTED).font('Helvetica-Bold').fontSize(8).text(who.toUpperCase(), x, sy, { width: half });
      if (strokes) drawStrokes(pdf, strokes, x + 2, sy + 11, half - 4, 27, INK);
      else pdf.fillColor(INK).font('Helvetica-Oblique').fontSize(16).text(signature || ' ', x, sy + 14, { width: half, height: 22, ellipsis: true });
      pdf.save().moveTo(x, sy + 40).lineTo(x + half, sy + 40).lineWidth(0.6).strokeColor('#9CA3AF').stroke().restore();
      pdf.fillColor(INK).font('Helvetica').fontSize(8.5).text(name || 'Name: ____________________', x, sy + 45, { width: half })
        .text(when ? 'Date: ' + when : 'Date: ____________________', x, sy + 57, { width: half });
      if (extra) pdf.fillColor(MUTED).fontSize(8).text(extra, x, sy + 69, { width: half });
    };
    const b = d.parties.builder;
    sigBlock(L, 'For ' + b.name, b.signatory + (b.signatory_role ? ', ' + b.signatory_role : ''), contract.builder_sign_name || null, contract.builder_signed_at ? ukDate(contract.builder_signed_at) : null);
    sigBlock(L + half + 20, 'Client — ' + d.parties.client.display, contract.client_sign_name || d.parties.client.name, contract.client_signature || null,
      contract.client_signed_at ? ukDateTime(contract.client_signed_at) : null,
      contract.client_signed_at && d.applies.cancellation_rights ? (contract.early_start ? 'Asked for work to start within the 14-day cancellation period.' : 'Did not ask for work to start within the 14-day cancellation period.') : null,
      contract.client_signed_at ? drawing : null);
    pdf.y = sy + 90;

    // ── Model cancellation form ──
    if (d.cancellation) {
      pdf.addPage();
      heading(d.cancellation.form.title, 13);
      para(d.cancellation.form.intro, { color: MUTED });
      pdf.moveDown(0.6);
      for (const line of d.cancellation.form.lines) { para(line); pdf.moveDown(0.6); }
    }

    // ── Signing certificate ──
    if (contract.client_signed_at || (events && events.length && status !== 'draft')) {
      pdf.addPage();
      heading('Signing certificate', 13);
      para('This record is part of the contract. It shows when and how it was sent, opened and signed.', { color: MUTED, size: 8.5 });
      pdf.moveDown(0.4);
      const facts = [
        ['Contract', (d.number || '') + ' — ' + (d.project_name || d.title)],
        ['Template', 'AI QS UK building contract ' + d.template + ' · ' + d.client_type_label + ' · ' + d.jurisdiction_name],
        ['Document fingerprint', (contract.doc_hash || '') + ' (SHA-256)'],
        contract.client_signed_at ? ['Signed by', (contract.client_sign_name || '') + (contract.client_sign_email ? ' <' + contract.client_sign_email + '>' : '')
          + (drawing ? ', signature drawn on screen (' + drawing.length + ' stroke' + (drawing.length === 1 ? '' : 's') + ', ' + drawing.reduce((n, s) => n + s.length / 2, 0) + ' points)' : ', typed signature "' + (contract.client_signature || '') + '"')] : null,
        contract.client_signed_at ? ['Signed at', ukDateTime(contract.client_signed_at) + ' (UK time) from IP ' + (contract.client_ip || 'unknown')] : null,
        contract.client_user_agent ? ['Device', contract.client_user_agent.slice(0, 160)] : null,
      ].filter(Boolean);
      for (const [k, v] of facts) {
        const fy = pdf.y;
        pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text(k, L, fy, { width: 120 });
        pdf.font('Helvetica').fontSize(8.5).text(v, L + 125, fy, { width: W - 125 });
        pdf.y = Math.max(pdf.y, fy + 11) + 3;
      }
      pdf.moveDown(0.6);
      pdf.font('Helvetica-Bold').fontSize(9.5).fillColor(primary).text('Audit trail', L);
      pdf.moveDown(0.2);
      for (const e of events || []) {
        ensure(14);
        const ey = pdf.y;
        pdf.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(ukDateTime(e.created_at), L, ey, { width: 140 });
        pdf.fillColor(INK).text((EVENT_LABELS[e.event] || e.event) + (e.detail ? ' — ' + e.detail : '') + (e.ip ? ' (IP ' + e.ip + ')' : ''), L + 145, ey, { width: W - 145 });
        pdf.y = Math.max(pdf.y, ey + 11) + 2;
      }
    }

    // ── Footers ──
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      pdf.page.margins.bottom = 0; // writing in the margin must not start a new page
      const fy = pdf.page.height - 36;
      pdf.save().moveTo(L, fy - 6).lineTo(L + W, fy - 6).lineWidth(0.4).strokeColor(RULE).stroke().restore();
      pdf.font('Helvetica').fontSize(7.5).fillColor(MUTED)
        .text((d.number ? 'Contract ' + d.number + ' · ' : '') + d.parties.builder.name + ' · ' + d.parties.client.display, L, fy, { width: W - 80, height: 10, ellipsis: true, lineBreak: false })
        .text('Page ' + (i - range.start + 1) + ' of ' + range.count, L + W - 80, fy, { width: 80, align: 'right', lineBreak: false });
    }
    pdf.end();
  });
}

module.exports = { renderContractPdf, ukDate, ukDateTime, EVENT_LABELS };
