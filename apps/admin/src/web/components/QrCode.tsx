import QRCode from 'qrcode';

/** The invite link as a QR code, drawn here (no outside service). */
export function QrCode({ text, size = 200, label = 'QR code for the invite link' }: { text: string; size?: number; label?: string }) {
  const m = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const n = m.size;
  const quiet = 4;
  const cells: string[] = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m.get(x, y)) cells.push(`M${x + quiet} ${y + quiet}h1v1h-1z`);
  const total = n + quiet * 2;
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${total} ${total}`} shapeRendering="crispEdges" style={{ background: '#fff', borderRadius: 8 }}>
      <path d={cells.join('')} fill="#000" />
    </svg>
  );
}
