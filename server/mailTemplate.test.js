// Tests for the shared email template.
//
// What matters: platform mail wears AI QS (never the recipient's own logo),
// builder mail wears the builder, everything user-supplied is escaped, and
// the CTA always has a plain-link fallback.

const test = require('node:test');
const assert = require('node:assert');

const { renderHtml, renderText, PLATFORM } = require('./mailTemplate');

const BRANDING = {
  primary_colour: '#14532D',
  accent_colour: '#C2410C',
  footer_text: 'Bloggs Electrics — NICEIC approved',
  company_address: '1 High Street\nMaidstone',
};

const BASE = {
  heading: 'Your rates make the AI QS yours',
  paragraphs: ['Hi John, a week in and your account is still pricing jobs with generic UK rates.', 'Second paragraph.'],
  ctaText: 'Add your rates now',
  ctaUrl: 'https://example.com/my-rates',
};

test('platform mail wears AI QS, not the recipient', () => {
  const html = renderHtml({ ...BASE, platform: true, branding: BRANDING, companyName: 'J l building ltd', hasLogo: true });
  assert.ok(html.includes('AI&nbsp;<span'), 'wordmark missing');
  assert.ok(html.includes(PLATFORM.tagline));
  assert.ok(!html.includes('J l building ltd'), 'recipient branding leaked into platform mail');
  assert.ok(!html.includes('cid:brandlogo'), 'recipient logo leaked into platform mail');
  assert.ok(html.includes(PLATFORM.primary), 'platform colour missing');
  assert.ok(!html.includes('#14532D'), 'builder colour leaked into platform mail');
  assert.ok(html.includes('AI QS account'), 'platform footer missing');
});

test('builder mail wears the builder — name, logo, colours, footer, address', () => {
  const html = renderHtml({ ...BASE, branding: BRANDING, companyName: 'Bloggs Electrics', hasLogo: true });
  assert.ok(html.includes('Bloggs Electrics'));
  assert.ok(html.includes('cid:brandlogo'));
  assert.ok(html.includes('#14532D') && html.includes('#C2410C'));
  assert.ok(html.includes('NICEIC approved'));
  assert.ok(html.includes('1 High Street'));
  assert.ok(!html.includes(PLATFORM.tagline));
});

test('user-supplied text is escaped everywhere it lands', () => {
  const html = renderHtml({
    heading: 'Hello <script>alert(1)</script>',
    paragraphs: ['A & B <tag>'],
    ctaText: '"Go"',
    ctaUrl: 'https://example.com/?a=1&b=2',
    branding: {},
    companyName: 'Nasty <b>Co</b>',
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('A &amp; B &lt;tag&gt;'));
  assert.ok(!html.includes('<b>Co</b>'));
});

test('CTA renders a button plus a copyable link fallback', () => {
  const html = renderHtml({ ...BASE, branding: {}, companyName: 'X' });
  const occurrences = html.split('https://example.com/my-rates').length - 1;
  assert.ok(occurrences >= 2, 'expected the CTA URL on the button and the fallback line');
  assert.ok(html.includes('Copy this link'));
});

test('button-object paragraphs render as stacked buttons', () => {
  const html = renderHtml({
    heading: 'Top up',
    paragraphs: ['Pick a pack:', { button: true, label: '5 credits', url: 'https://example.com/p5' }],
    branding: {}, companyName: 'X',
  });
  assert.ok(html.includes('https://example.com/p5'));
  assert.ok(html.includes('5 credits'));
});

test('bare URLs inside paragraphs become real links', () => {
  const html = renderHtml({ heading: 'H', paragraphs: ['See https://example.com/x now'], branding: {}, companyName: 'X' });
  assert.ok(html.includes('<a href="https://example.com/x"'));
});

test('preheader defaults to the first non-button paragraph', () => {
  const html = renderHtml({ ...BASE, branding: {}, companyName: 'X' });
  assert.ok(html.includes('display:none') && html.includes('Hi John, a week in'));
});

test('renderText mirrors the content for plain-text clients', () => {
  const text = renderText(BASE);
  assert.ok(text.includes('Your rates make the AI QS yours'));
  assert.ok(text.includes('Add your rates now: https://example.com/my-rates'));
});

// A builder picked white as their accent: the "Read and sign" button came out
// white on a white card with white text. Buttons must always be visible.
test('a white or pale brand colour never makes an invisible button', () => {
  const { buttonColour, textOn } = require('./mailTemplate');
  const html = renderHtml({
    heading: 'Your contract is ready to sign', paragraphs: ['Hello'],
    ctaText: 'Read and sign the contract', ctaUrl: 'https://example.com/c/abc',
    branding: { primary_colour: '#E8A838', accent_colour: '#FFFFFF' }, companyName: 'The AI QS',
  });
  assert.ok(!/bgcolor="#FFFFFF"[^>]*>\s*<a/i.test(html), 'the button cell is not white');
  assert.ok(html.includes('bgcolor="#E8A838"'), 'falls back to the main colour');
  assert.ok(html.includes('color:#14161A;') && html.includes('Read and sign the contract'), 'dark text on a light button');
  // Both colours pale: the AI QS navy, white text.
  assert.equal(buttonColour('#FFFFFF', '#FDF6E3'), '#1B2A4A');
  assert.equal(textOn('#1B2A4A'), '#FFFFFF');
  // Junk never reaches the HTML.
  const junk = renderHtml({ heading: 'H', paragraphs: ['x'], ctaText: 'Go', ctaUrl: 'https://x.test', branding: { primary_colour: 'red;}</style><script>', accent_colour: 'nope' }, companyName: 'X' });
  assert.ok(!junk.includes('<script>'));
});

test('the header name reads on a pale header band', () => {
  const html = renderHtml({ heading: 'H', paragraphs: ['x'], branding: { primary_colour: '#FFFFFF' }, companyName: 'Pale Builders' });
  assert.ok(/color:#14161A;font-size:18px[^>]*>Pale Builders/.test(html));
});

test('the footer does not repeat an address already in the footer line', () => {
  const same = renderHtml({ heading: 'H', paragraphs: ['x'], companyName: 'The AI QS',
    branding: { footer_text: '270a Cumbernauld Road, G21 2UL, The AI QS', company_address: '270a Cumbernauld Road, G21 2UL' } });
  assert.equal(same.split('Cumbernauld').length - 1, 1);
  const different = renderHtml({ heading: 'H', paragraphs: ['x'], companyName: 'Acme',
    branding: { footer_text: 'Acme Building Ltd', company_address: '1 High Street, Leeds' } });
  assert.ok(different.includes('1 High Street, Leeds'));
});
