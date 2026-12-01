import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, ChevronLeft, ChevronRight, Download, Calendar, MapPin } from 'lucide-react';
import ResilientImage from '../../../components/ResilientImage';

export interface GalleryPhotoItem {
  date: string;
  attended_at?: string | null;
  photo_path: string;
  status?: string;
  matched_location?: string;
}

interface PhotoGalleryLightboxProps {
  photos: GalleryPhotoItem[];
  initialIndex?: number;
  studentTitle: string;
  studentId: string;
  onClose: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  present: 'ทันเวลา',
  late: 'มาสาย',
  leave: 'ลา',
  absent: 'ขาด',
  exempted: 'ยกเว้น',
};

export async function downloadPhotoFile(url: string, filename: string) {
  try {
    const res = await fetch(url);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);
  } catch {
    window.open(url, '_blank');
  }
}

export default function PhotoGalleryLightbox({
  photos,
  initialIndex = 0,
  studentTitle,
  studentId,
  onClose,
}: PhotoGalleryLightboxProps) {
  const [index, setIndex] = useState(Math.min(Math.max(0, initialIndex), Math.max(0, photos.length - 1)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') setIndex((i) => (i > 0 ? i - 1 : photos.length - 1));
      else if (e.key === 'ArrowRight') setIndex((i) => (i < photos.length - 1 ? i + 1 : 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [photos.length, onClose]);

  if (photos.length === 0) return null;
  const current = photos[index] || photos[0];
  const ext = current.photo_path.split('.').pop()?.split('?')[0] || 'jpg';
  const downloadName = `${studentId}_${current.date}.${ext}`;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-xs flex flex-col justify-between p-3 sm:p-5"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      {/* Top Bar */}
      <div
        className="flex items-center justify-between gap-3 text-white max-w-5xl w-full mx-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <div className="text-sm font-bold truncate">{studentTitle}</div>
          <div className="text-xs text-white/75 flex items-center gap-3 flex-wrap mt-0.5">
            <span className="inline-flex items-center gap-1 font-mono">
              <Calendar size={12} />
              {current.date}
            </span>
            {current.status && (
              <span className="px-1.5 py-0.5 rounded bg-white/15 text-[10px]">
                {STATUS_LABEL[current.status] || current.status}
              </span>
            )}
            {current.matched_location && current.matched_location !== '-' && (
              <span className="inline-flex items-center gap-1">
                <MapPin size={12} />
                {current.matched_location}
              </span>
            )}
            <span className="font-mono text-white/60">
              รูปที่ {index + 1} / {photos.length}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => downloadPhotoFile(current.photo_path, downloadName)}
            className="h-9 px-3 rounded-lg bg-white text-zinc-900 hover:bg-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Download size={14} />
            <span>ดาวน์โหลดรูป</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-lg bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer transition-colors"
            title="ปิด"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Main Image + Prev/Next */}
      <div
        className="relative flex-1 flex items-center justify-center my-3 max-w-5xl w-full mx-auto min-h-0"
        onClick={(e) => e.stopPropagation()}
      >
        {photos.length > 1 && (
          <button
            type="button"
            onClick={() => setIndex((i) => (i > 0 ? i - 1 : photos.length - 1))}
            className="absolute left-1 sm:left-3 z-10 p-2.5 rounded-full bg-black/60 hover:bg-black/85 text-white cursor-pointer transition-colors"
            title="รูปก่อนหน้า"
          >
            <ChevronLeft size={22} />
          </button>
        )}

        <ResilientImage
          src={current.photo_path}
          alt=""
          loading="eager"
          className="max-w-full max-h-[68vh] rounded-xl object-contain bg-black/40"
        />

        {photos.length > 1 && (
          <button
            type="button"
            onClick={() => setIndex((i) => (i < photos.length - 1 ? i + 1 : 0))}
            className="absolute right-1 sm:right-3 z-10 p-2.5 rounded-full bg-black/60 hover:bg-black/85 text-white cursor-pointer transition-colors"
            title="รูปถัดไป"
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>

      {/* Thumbnail Strip for All Days */}
      {photos.length > 1 && (
        <div
          className="max-w-5xl w-full mx-auto overflow-x-auto pb-1"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 w-max mx-auto px-2">
            {photos.map((p, idx) => (
              <button
                key={`${p.date}-${idx}`}
                type="button"
                onClick={() => setIndex(idx)}
                className={`relative w-16 h-16 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-all ${
                  idx === index ? 'border-white scale-105' : 'border-transparent opacity-60 hover:opacity-100'
                }`}
                title={p.date}
              >
                <ResilientImage src={p.photo_path} alt="" loading="eager" className="w-full h-full object-cover" />
                <div className="absolute bottom-0 inset-x-0 bg-black/70 text-white text-[9px] font-mono text-center py-0.5 truncate">
                  {p.date.slice(5)}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}
