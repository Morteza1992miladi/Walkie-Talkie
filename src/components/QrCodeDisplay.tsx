import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeDisplayProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCodeDisplay({ value, size = 180, label }: QrCodeDisplayProps) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    if (!value) {
      setDataUrl('');
      return;
    }
    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [value, size]);

  if (!dataUrl) return null;

  return (
    <div className="inline-flex flex-col items-center gap-2 p-3 bg-white rounded-2xl border border-slate-200">
      <img
        src={dataUrl}
        alt={label || 'QR Code'}
        width={size}
        height={size}
        className="rounded-lg block"
      />
      {label ? <span className="text-xs font-mono text-slate-600">{label}</span> : null}
    </div>
  );
}
