import React, { useMemo } from 'react';
import qrcode from 'qrcode-generator';

// A QR code for a link, drawn as SVG (no network, no canvas). Dark modules on
// white whatever the theme, so phones can read it.
export default function QrCode({ value, size = 160, title = 'QR code' }) {
  const svg = useMemo(() => {
    if (!value) return '';
    const qr = qrcode(0, 'M');
    qr.addData(String(value));
    qr.make();
    const count = qr.getModuleCount();
    const margin = 2;
    const dim = count + margin * 2;
    let path = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) path += 'M' + (c + margin) + ' ' + (r + margin) + 'h1v1h-1z';
      }
    }
    return { dim, path };
  }, [value]);
  if (!svg) return null;
  return (
    <svg role="img" aria-label={title} width={size} height={size} viewBox={'0 0 ' + svg.dim + ' ' + svg.dim} shapeRendering="crispEdges" style={{ background: '#fff', borderRadius: 8, display: 'block' }}>
      <rect width={svg.dim} height={svg.dim} fill="#fff" />
      <path d={svg.path} fill="#0A0F1C" />
    </svg>
  );
}
