import React from 'react';
import { MaxPlaceholder } from './max/MaxCharacter';
import { TrustpilotStrip } from './TrustpilotReviewCarousel';
import { MicIcon, CoinsIcon, FilePenIcon, ImageIcon, SparklesIcon, CheckIcon } from './Icons';
import '../styles/authMax.css';

// ═══ The left half of the sign-in and register pages: MAX ════════════════════
// A headline, an example of MAX pricing a job (a still, illustrated card, not
// a real estimate: marked "Example"), four things MAX does, and the
// Trustpilot score. Always on the dark brand background, in both themes.
//
// Native-safe: no plan prices and no purchase links, so it can show in the
// iOS / Android app too (where it only appears on tablets: the panel hides
// under 768px wide).

const LINES = [
  { label: 'Strip out and skip', value: '£620' },
  { label: 'Wall and floor tiling · 21.6 m²', value: '£1,940' },
  { label: 'Suite, shower and plumbing', value: '£2,860' },
  { label: 'Electrics, extractor, making good', value: '£780' },
];

const FEATURES = [
  { icon: MicIcon, title: 'Talk or type the job', text: 'No forms. MAX asks if anything is missing.' },
  { icon: CoinsIcon, title: "Today's material prices", text: 'Wickes, Screwfix, Toolstation and B&Q.' },
  { icon: FilePenIcon, title: 'Contracts signed online', text: 'Written to UK law, signed on their phone.' },
  { icon: ImageIcon, title: 'Show them it finished', text: 'The Visualiser paints the work onto your photo.' },
];

export default function AuthMaxPanel() {
  return (
    <div className="auth-left-panel amx">
      <div className="amx__deco" aria-hidden="true">
        <span className="amx__glow" />
        <span className="amx__ring" />
        <span className="amx__grid" />
      </div>

      <div className="amx__inner">
        <div className="amx__top">
          <div className="amx__brand">
            <div className="amx__wordmark">AI <span>QS</span></div>
            <div className="amx__tagline">Quantity Surveying</div>
          </div>
          <span className="amx__pill"><SparklesIcon size={13} /> Meet MAX</span>
        </div>

        <h2 className="amx__title">
          Say the job.<br />
          <span>MAX prices it.</span>
        </h2>
        <p className="amx__lede">
          Your AI estimator. Describe the work in your own words and MAX measures it,
          prices it at today's merchant prices, and turns it into a quote and a contract
          your client signs on their phone.
        </p>

        <div className="amx__demo" role="img" aria-label="Example: a builder describes a bathroom refit and MAX replies with a priced estimate">
          <div className="amx__you">
            <span className="amx__you-mic"><MicIcon size={14} /></span>
            <span>“Bathroom refit in Cambuslang, 2.4 by 1.8, tiled floor to ceiling, new suite with a shower over the bath.”</span>
          </div>

          <div className="amx__card">
            <div className="amx__card-head">
              <MaxPlaceholder size={30} style={{ flexShrink: 0 }} />
              <span className="amx__card-name">MAX</span>
              <span className="amx__card-tag">Example</span>
            </div>
            <div className="amx__card-title">Bathroom refit · Cambuslang</div>
            <ul className="amx__lines">
              {LINES.map((l, i) => (
                <li key={l.label} style={{ '--i': i }}>
                  <span>{l.label}</span>
                  <b>{l.value}</b>
                </li>
              ))}
            </ul>
            <div className="amx__mats"><CoinsIcon size={13} /> Materials costed at today's prices</div>
            <div className="amx__total">
              <span>Total</span>
              <b>£6,200 <small>+ VAT</small></b>
            </div>
            <div className="amx__next">
              <span><CheckIcon size={12} /> Quote ready to send</span>
              <span><FilePenIcon size={12} /> Make contract</span>
            </div>
          </div>
        </div>

        <ul className="amx__features">
          {FEATURES.map((f) => {
            const Icon = f.icon;
            return (
              <li key={f.title}>
                <span className="amx__feat-icon"><Icon size={16} /></span>
                <span>
                  <b>{f.title}</b>
                  <span>{f.text}</span>
                </span>
              </li>
            );
          })}
        </ul>

        <TrustpilotStrip />
      </div>
    </div>
  );
}
