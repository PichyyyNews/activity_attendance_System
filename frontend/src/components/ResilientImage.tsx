import { useState, useEffect } from 'react';
import { CameraOff, RotateCw } from 'lucide-react';

interface ResilientImageProps {
  src?: string | null;
  alt?: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  fallbackText?: string;
  onClick?: () => void;
  onFinalError?: () => void;
}

export default function ResilientImage({
  src,
  alt = '',
  className = '',
  loading = 'lazy',
  fallbackText = 'ไม่สามารถโหลดภาพได้',
  onClick,
  onFinalError,
}: ResilientImageProps) {
  const [retryCount, setRetryCount] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setRetryCount(0);
    setFailed(false);
  }, [src]);

  if (!src) {
    return (
      <div className="w-full h-full bg-surface-soft flex flex-col items-center justify-center gap-1.5 text-muted-soft p-2 text-center">
        <CameraOff size={20} className="opacity-45" />
        <span className="text-[10px]">ไม่มีรูปถ่าย</span>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="w-full h-full bg-surface-soft flex flex-col items-center justify-center gap-1.5 text-muted-soft p-2 text-center">
        <CameraOff size={20} className="opacity-45" />
        <span className="text-[10px]">{fallbackText}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setFailed(false);
            setRetryCount((c) => c + 1);
          }}
          className="mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded border border-hairline bg-canvas text-[10px] text-ink hover:bg-surface-card cursor-pointer"
        >
          <RotateCw size={10} />
          <span>โหลดใหม่</span>
        </button>
      </div>
    );
  }

  const effectiveSrc =
    retryCount === 0
      ? src
      : `${src}${src.includes('?') ? '&' : '?'}r=${retryCount}_${Date.now()}`;

  const handleError = () => {
    if (retryCount < 2) {
      setTimeout(() => {
        setRetryCount((c) => c + 1);
      }, 400 * (retryCount + 1));
    } else {
      setFailed(true);
      onFinalError?.();
    }
  };

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      loading={loading}
      onError={handleError}
      onClick={onClick}
      className={className}
    />
  );
}
