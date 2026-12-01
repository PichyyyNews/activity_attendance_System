import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useOutletContext } from 'react-router-dom';
import axios from 'axios';
import {
  FileText,
  Search,
  CheckCircle2,
  XCircle,
  Clock,
  Paperclip,
  Eye,
  Download,
  Copy,
  Check,
  Loader2,
  X,
  RotateCcw,
} from 'lucide-react';

interface AdminPetition {
  id: number;
  student_id: string;
  prefix: string;
  first_name: string;
  last_name: string;
  level: string;
  year: string;
  major_name: string;
  major_code: string;
  room: string;
  academic_year: string;
  term: string;
  petition_type: 'activity' | 'assembly';
  session_id: number | null;
  target_date: string | null;
  target_title: string;
  original_status: string;
  requested_status: string;
  reason_category: string;
  reason_text: string;
  attachment_path: string | null;
  attachment_name: string | null;
  attachment_mime: string | null;
  status: 'pending' | 'approved' | 'rejected';
  admin_remark: string | null;
  reviewed_at: string | null;
  created_at: string;
}

const REASON_CATEGORY_LABEL: Record<string, string> = {
  sick: 'ลาป่วย',
  personal: 'ลากิจ',
  system_error: 'สแกนไม่ติด / ระบบขัดข้อง',
  late_excuse: 'มาสายมีเหตุจำเป็น',
  other: 'อื่นๆ',
};

const PETITION_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'รอตรวจสอบ', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  approved: { label: 'อนุมัติแล้ว', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  rejected: { label: 'ไม่อนุมัติ', cls: 'bg-red-50 text-red-700 border-red-200' },
};

function isImageAttachment(p: AdminPetition): boolean {
  if (p.attachment_mime?.startsWith('image/')) return true;
  if (!p.attachment_path) return false;
  return /\.(jpg|jpeg|png|gif|webp|heic|heif)$/i.test(p.attachment_path);
}

export default function AdminPetitions() {
  const outletCtx = useOutletContext<{ activeYear?: string; activeTerm?: string }>() || {};
  const activeYear = outletCtx.activeYear;
  const activeTerm = outletCtx.activeTerm;

  const [loading, setLoading] = useState(true);
  const [petitions, setPetitions] = useState<AdminPetition[]>([]);
  const [counts, setCounts] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 });

  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'activity' | 'assembly'>('all');
  const [search, setSearch] = useState('');

  const [processingId, setProcessingId] = useState<number | null>(null);
  const [remarkMap, setRemarkMap] = useState<Record<number, string>>({});
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const fetchPetitions = () => {
    setLoading(true);
    const params: Record<string, string> = {
      status: statusFilter,
      type: typeFilter,
    };
    if (activeYear) params.academic_year = activeYear;
    if (activeTerm) params.term = activeTerm;

    axios
      .get('/api/admin/petitions', { params })
      .then((res) => {
        setPetitions(res.data?.petitions || []);
        setCounts(res.data?.counts || { total: 0, pending: 0, approved: 0, rejected: 0 });
      })
      .catch((err) => {
        console.error('Error fetching petitions:', err);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchPetitions();
  }, [activeYear, activeTerm, statusFilter, typeFilter]);

  const filteredPetitions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return petitions;
    return petitions.filter((p) => {
      const fullName = `${p.prefix}${p.first_name} ${p.last_name}`.toLowerCase();
      return (
        p.student_id.toLowerCase().includes(q) ||
        fullName.includes(q) ||
        (p.target_title || '').toLowerCase().includes(q) ||
        (p.reason_text || '').toLowerCase().includes(q)
      );
    });
  }, [petitions, search]);

  const handleReview = async (
    petition: AdminPetition,
    action: 'approve' | 'reject',
    approvedStatus?: 'present' | 'leave'
  ) => {
    setProcessingId(petition.id);
    try {
      await axios.post(`/api/admin/petitions/${petition.id}/review`, {
        action,
        approved_status: approvedStatus,
        admin_remark: remarkMap[petition.id] || '',
      });
      fetchPetitions();
    } catch (err: any) {
      alert(err?.response?.data?.error || 'ไม่สามารถดำเนินการคำร้องได้');
    } finally {
      setProcessingId(null);
    }
  };

  const copyPetitionLink = () => {
    const url = `${window.location.origin}/petition`;
    navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  return (
    <div className="space-y-4 tab-content-anim">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink flex items-center gap-2">
            <FileText size={20} className="text-primary" />
            <span>จัดการคำร้องนักศึกษา</span>
          </h1>
          <p className="text-xs text-muted mt-0.5">
            ตรวจสอบคำร้องขอแก้ไขสถานะกิจกรรมและเข้าแถว พร้อมอนุมัติอัปเดตตารางอัตโนมัติ
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={copyPetitionLink}
            className="h-9 px-3 rounded-lg border border-hairline bg-canvas hover:bg-surface-soft text-xs font-semibold text-ink inline-flex items-center gap-1.5 cursor-pointer"
          >
            {copiedLink ? <Check size={14} className="text-success" /> : <Copy size={14} />}
            <span>{copiedLink ? 'คัดลอกลิงก์แล้ว' : 'คัดลอกลิงก์หน้าคำร้องนักศึกษา'}</span>
          </button>
          <button
            type="button"
            onClick={fetchPetitions}
            className="h-9 px-3 rounded-lg border border-hairline bg-canvas hover:bg-surface-soft text-xs font-semibold text-ink inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw size={14} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div
          onClick={() => setStatusFilter('pending')}
          className={`p-3.5 rounded-xl border cursor-pointer transition-colors ${
            statusFilter === 'pending' ? 'border-amber-400 bg-amber-50/40' : 'border-hairline bg-canvas'
          }`}
        >
          <div className="text-[11px] font-medium text-muted">รอตรวจสอบ</div>
          <div className="text-xl font-bold font-mono text-amber-700 mt-0.5">{counts.pending}</div>
        </div>
        <div
          onClick={() => setStatusFilter('approved')}
          className={`p-3.5 rounded-xl border cursor-pointer transition-colors ${
            statusFilter === 'approved' ? 'border-emerald-400 bg-emerald-50/40' : 'border-hairline bg-canvas'
          }`}
        >
          <div className="text-[11px] font-medium text-muted">อนุมัติแล้ว</div>
          <div className="text-xl font-bold font-mono text-success mt-0.5">{counts.approved}</div>
        </div>
        <div
          onClick={() => setStatusFilter('rejected')}
          className={`p-3.5 rounded-xl border cursor-pointer transition-colors ${
            statusFilter === 'rejected' ? 'border-red-400 bg-red-50/40' : 'border-hairline bg-canvas'
          }`}
        >
          <div className="text-[11px] font-medium text-muted">ไม่อนุมัติ</div>
          <div className="text-xl font-bold font-mono text-error mt-0.5">{counts.rejected}</div>
        </div>
        <div
          onClick={() => setStatusFilter('all')}
          className={`p-3.5 rounded-xl border cursor-pointer transition-colors ${
            statusFilter === 'all' ? 'border-primary bg-surface-soft' : 'border-hairline bg-canvas'
          }`}
        >
          <div className="text-[11px] font-medium text-muted">คำร้องทั้งหมด</div>
          <div className="text-xl font-bold font-mono text-ink mt-0.5">{counts.total}</div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="p-3.5 rounded-xl border border-hairline bg-canvas flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหารหัสนักศึกษา, ชื่อ, เหตุผล..."
            className="w-full h-9 pl-8 pr-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink focus:outline-hidden focus:border-primary"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as 'all' | 'activity' | 'assembly')}
          className="h-9 px-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
        >
          <option value="all">ทุกประเภท (กิจกรรม + เข้าแถว)</option>
          <option value="activity">เฉพาะคาบกิจกรรม</option>
          <option value="assembly">เฉพาะเข้าแถวหน้าเสาธง</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as any)}
          className="h-9 px-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
        >
          <option value="all">ทุกสถานะ</option>
          <option value="pending">รอตรวจสอบ</option>
          <option value="approved">อนุมัติแล้ว</option>
          <option value="rejected">ไม่อนุมัติ</option>
        </select>
      </div>

      {/* Petition List */}
      {loading ? (
        <div className="py-16 flex flex-col items-center justify-center gap-2 text-muted">
          <Loader2 size={24} className="animate-spin" />
          <span className="text-xs">กำลังโหลดรายการคำร้อง...</span>
        </div>
      ) : filteredPetitions.length === 0 ? (
        <div className="py-16 text-center border border-dashed border-hairline rounded-xl bg-canvas text-xs text-muted">
          ยังไม่มีคำร้องตามเงื่อนไขที่เลือก
        </div>
      ) : (
        <div className="space-y-3">
          {filteredPetitions.map((p) => {
            const st = PETITION_STATUS[p.status] || PETITION_STATUS.pending;
            const isImg = isImageAttachment(p);
            const isBusy = processingId === p.id;

            return (
              <div
                key={p.id}
                className="p-4 rounded-xl border border-hairline bg-canvas space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                          p.petition_type === 'activity'
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : 'bg-sky-50 text-sky-700 border-sky-200'
                        }`}
                      >
                        {p.petition_type === 'activity' ? 'คาบกิจกรรม' : 'เข้าแถวหน้าเสาธง'}
                      </span>
                      <span className="text-sm font-bold text-ink">
                        {p.prefix}
                        {p.first_name} {p.last_name}
                      </span>
                      <span className="font-mono text-xs px-2 py-0.5 rounded bg-surface-soft border border-hairline text-muted">
                        {p.student_id}
                      </span>
                    </div>
                    <div className="text-xs text-muted">
                      {p.level} ปี {p.year} {p.major_name} ห้อง {p.room} •{' '}
                      <strong className="text-ink">{p.target_title}</strong>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2.5 py-0.5 rounded border text-[11px] font-semibold ${st.cls}`}>
                      {st.label}
                    </span>
                  </div>
                </div>

                {/* Reason & Attachment */}
                <div className="p-3 rounded-lg bg-surface-soft border border-hairline-soft flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-muted">
                      หมวดเหตุผล: {REASON_CATEGORY_LABEL[p.reason_category] || p.reason_category}
                      {p.petition_type === 'assembly' && (
                        <> • ขอปรับเป็น: {p.requested_status === 'leave' ? 'ลา' : 'ทันเวลา'}</>
                      )}
                    </div>
                    <p className="text-xs text-ink">{p.reason_text}</p>
                    <div className="text-[10px] text-muted font-mono">ยื่นเมื่อ: {p.created_at}</div>
                  </div>

                  {p.attachment_path && (
                    <div className="flex items-center gap-2 shrink-0">
                      {isImg ? (
                        <button
                          type="button"
                          onClick={() => setLightboxImage(p.attachment_path)}
                          className="group relative w-20 h-16 rounded-lg border border-hairline overflow-hidden bg-black/5 cursor-pointer"
                          title="กดดูภาพหลักฐาน"
                        >
                          <img
                            src={p.attachment_path}
                            alt=""
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity">
                            <Eye size={14} />
                          </div>
                        </button>
                      ) : null}
                      <a
                        href={p.attachment_path}
                        target="_blank"
                        rel="noopener noreferrer"
                        download={p.attachment_name || undefined}
                        className="h-8 px-3 rounded-lg border border-hairline bg-canvas hover:bg-surface-card text-xs font-semibold text-ink inline-flex items-center gap-1.5"
                      >
                        <Paperclip size={13} />
                        <span>{isImg ? 'ดาวน์โหลด' : p.attachment_name || 'เปิดไฟล์แนบ'}</span>
                        <Download size={12} />
                      </a>
                    </div>
                  )}
                </div>

                {/* Admin Action Bar */}
                {p.status === 'pending' ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
                    <input
                      type="text"
                      value={remarkMap[p.id] || ''}
                      onChange={(e) =>
                        setRemarkMap((prev) => ({ ...prev, [p.id]: e.target.value }))
                      }
                      placeholder="หมายเหตุถึงนักศึกษา (ไม่บังคับ)..."
                      className="flex-1 h-9 px-3 rounded-lg border border-hairline bg-canvas text-xs text-ink focus:outline-hidden focus:border-primary"
                    />
                    <div className="flex items-center gap-2 flex-wrap">
                      {p.petition_type === 'assembly' ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReview(p, 'approve', 'present')}
                            className="h-9 px-3.5 rounded-lg bg-success hover:opacity-90 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {isBusy ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={14} />}
                            <span>อนุมัติ (ทันเวลา)</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReview(p, 'approve', 'leave')}
                            className="h-9 px-3.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Clock size={14} />
                            <span>อนุมัติ (ลา)</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleReview(p, 'approve', 'present')}
                          className="h-9 px-3.5 rounded-lg bg-success hover:opacity-90 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {isBusy ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={14} />}
                          <span>อนุมัติ (เข้าร่วมกิจกรรม)</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleReview(p, 'reject')}
                        className="h-9 px-3.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-50 text-red-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <XCircle size={14} />
                        <span>ไม่อนุมัติ</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-muted flex items-center justify-between flex-wrap gap-2">
                    <span>
                      ตรวจสอบเมื่อ: {p.reviewed_at || '-'}
                      {p.admin_remark ? ` • หมายเหตุ: ${p.admin_remark}` : ''}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Image Lightbox */}
      {lightboxImage &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setLightboxImage(null)}
          >
            <div
              className="relative max-w-3xl w-full flex flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="self-end p-2 rounded-lg bg-black/60 hover:bg-black/80 text-white cursor-pointer"
              >
                <X size={18} />
              </button>
              <img
                src={lightboxImage}
                alt="หลักฐาน"
                className="max-w-full max-h-[82vh] rounded-xl object-contain bg-black"
              />
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
