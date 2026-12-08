import React from 'react';

// ═══ The contract, as a document ═════════════════════════════════════════════
// Renders the document server/contractTerms.js builds — key information first,
// then every numbered clause, Schedule 1 (the works), the payments and, for a
// consumer, the model cancellation form. The same component is the builder's
// live preview and the page the client reads and signs, so what the builder
// checks is what the client sees. Always "paper": light, whatever the theme.

const money = (n, currency) => (currency === 'EUR' ? '€' : '£') + (Number(n) || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function ContractDocument({ doc, primary = '#1B2A4A', compact = false, showForm = true, children }) {
  if (!doc) return null;
  const cur = (doc.price && doc.price.currency) || 'GBP';
  const extra = Math.round(((doc.price ? doc.price.net : 0) - (doc.schedule ? doc.schedule.total : 0)) * 100) / 100;
  return (
    <article className={'cdoc' + (compact ? ' cdoc--compact' : '')} style={{ '--cdoc-primary': primary }}>
      <header className="cdoc__head">
        <div className="cdoc__kicker">{doc.title}{doc.number ? ' · ' + doc.number : ''}</div>
        <h1 className="cdoc__title">{doc.project_name || 'Building work'}</h1>
        <div className="cdoc__sub">Between {doc.parties.builder.name} and {doc.parties.client.display} · {doc.site} · {doc.jurisdiction_name}</div>
      </header>

      <section className="cdoc__facts" aria-label="Key information">
        <h2>Key information</h2>
        <dl>
          {doc.key_facts.map((f) => (
            <div key={f.k} className="cdoc__fact"><dt>{f.k}</dt><dd>{f.v}</dd></div>
          ))}
        </dl>
      </section>

      {doc.sections.map((s) => (
        <section key={s.id} className="cdoc__section" id={'cdoc-' + s.id}>
          <h2>{s.number}. {s.title}</h2>
          <ol className="cdoc__clauses">
            {s.clauses.map((c) => (
              <li key={c.ref}><span className="cdoc__ref">{c.ref}</span><p>{c.text}</p></li>
            ))}
          </ol>
        </section>
      ))}

      <section className="cdoc__section" id="cdoc-schedule">
        <h2>Schedule 1 — the works</h2>
        <p className="cdoc__note">From {doc.quote_number ? 'quote ' + doc.quote_number : 'our quote'}. Quantities and rates are for information; the contract price is in section 2.</p>
        <div className="cdoc__tablewrap">
          <table className="cdoc__table">
            <thead><tr><th>Item</th><th className="num">Qty</th><th>Unit</th><th className="num">Rate</th><th className="num">Total</th></tr></thead>
            <tbody>
              {doc.schedule.sections.map((sec) => (
                <React.Fragment key={sec.name}>
                  <tr className="cdoc__secrow"><td colSpan={4}>{sec.name}</td><td className="num">{money(sec.total, cur)}</td></tr>
                  {sec.items.map((it, i) => (
                    <tr key={i}>
                      <td><strong>{it.item}</strong>{it.description && it.description !== it.item ? <span className="cdoc__desc">{it.description}</span> : null}</td>
                      <td className="num">{it.qty || ''}</td><td>{it.unit || ''}</td>
                      <td className="num">{it.rate ? money(it.rate, cur) : ''}</td><td className="num">{money(it.total, cur)}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="cdoc__totals">
          {Math.abs(extra) > 0.01 && <><dt>Works as itemised</dt><dd>{money(doc.schedule.total, cur)}</dd><dt>{extra > 0 ? 'Preliminaries, overheads and contingency' : 'Discount'}</dt><dd>{money(Math.abs(extra), cur)}</dd></>}
          <dt>Price before VAT</dt><dd>{money(doc.price.net, cur)}</dd>
          {doc.price.vat > 0 && <><dt>VAT at {doc.price.vat_pct}%</dt><dd>{money(doc.price.vat, cur)}</dd></>}
          <dt className="cdoc__grand">Contract price</dt><dd className="cdoc__grand">{money(doc.price.total, cur)}</dd>
        </dl>
      </section>

      <section className="cdoc__section">
        <h2>Payments</h2>
        <ul className="cdoc__payments">
          {doc.payments.map((p, i) => <li key={i}><span>{p.label} — {p.due_text}</span><strong>{money(p.amount, cur)}</strong></li>)}
        </ul>
      </section>

      {children}

      {showForm && doc.cancellation && (
        <section className="cdoc__section cdoc__form" id="cdoc-cancel-form">
          <h2>{doc.cancellation.form.title}</h2>
          <p className="cdoc__note">{doc.cancellation.form.intro}</p>
          {doc.cancellation.form.lines.map((l, i) => <p key={i}>{l}</p>)}
        </section>
      )}
    </article>
  );
}

export { money as contractMoney };
