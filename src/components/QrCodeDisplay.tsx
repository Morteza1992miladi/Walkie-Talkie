import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeDisplayProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCodeDisplay({ value, size = 220, label }: QrCodeDisplayProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [qrFailed, setQrFailed] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    if (!value) {
      setDataUrl('');
      setQrFailed(false);
      return;
    }
    setQrFailed(false);
    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'L',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) {
          setDataUrl(url);
          setQrFailed(false);
        }
      })
      .catch(() => {
        if (active) {
          setDataUrl('');
          setQrFailed(true);
        }
      });

    return () => {
      active = false;
    };
  }, [value, size]);

  if (!value) return null;

  if (qrFailed) {
    return (
      <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 text-center max-w-xs">
        QR render fallback: copy and paste the WL1 code below.
      </div>
    );
  }

  if (!dataUrl) {
    return (
      <div
        style={{ width: size + 24, height: size + 24 }}
        className="inline-flex items-center justify-center p-3 bg-white rounded-2xl border border-slate-200 text-xs text-slate-400 font-mono"
      >
        QR...
      </div>
    );
  }

  return (
    <div className="inline-flex flex-col items-center gap-2 p-3 bg-white rounded-2xl border border-slate-200 shadow-sm">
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
