import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams, Link } from 'react-router-dom';
import axios from 'axios';
import {
  Search,
  FileText,
  Upload,
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  X,
  Calendar,
  Flag,
  ArrowLeft,
  Paperclip,
  Loader2,
  GraduationCap,
} from 'lucide-react';

interface PetitionRecord {
  id: number;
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
  status: 'pending' | 'approved' | 'rejected';
  admin_remark: string | null;
  created_at: string;
}

interface ActivityHistoryItem {
  session_id: number;
  week_number: number;
  title: string;
  date: string;
  status: 'present' | 'absent';
  attended_at: string | null;
  checkInTimeStr: string;
  petition: PetitionRecord | null;
}

interface AssemblyHistoryItem {
  date: string;
  dayName: string;
  status: 'present' | 'late' | 'leave' | 'absent' | 'exempted';
  attended_at: string | null;
  checkInTimeStr: string;
  remark: string;
  petition: PetitionRecord | null;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  present: { label: 'มา / ทันเวลา', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  late: { label: 'มาสาย', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  leave: { label: 'ลา', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  absent: { label: 'ขาด', cls: 'bg-red-50 text-red-700 border-red-200' },
  exempted: { label: 'ไม่มีแถว/ยกเว้น', cls: 'bg-surface-soft text-muted border-hairline' },
};

const PETITION_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: { label: 'รอตรวจสอบ', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  approved: { label: 'อนุมัติแล้ว', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  rejected: { label: 'ไม่อนุมัติ', cls: 'bg-red-50 text-red-700 border-red-200' },
};

async function compressImageIfNeeded(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;
  if (file.size <= 1.2 * 1024 * 1024) return file;

  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1600;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(file);
            return;
          }
          const baseName = file.name.replace(/\.[^.]+$/, '') || 'evidence';
          resolve(new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.82
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

export default function UserPetition() {
  const [searchParams] = useSearchParams();
  const [studentId, setStudentId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [student, setStudent] = useState<any>(null);
  const [semInfo, setSemInfo] = useState({ academic_year: '', term: '' });
  const [activityHistory, setActivityHistory] = useState<ActivityHistoryItem[]>([]);
  const [assemblyHistory, setAssemblyHistory] = useState<AssemblyHistoryItem[]>([]);
  const [petitions, setPetitions] = useState<PetitionRecord[]>([]);

  const [activeTab, setActiveTab] = useState<'activity' | 'assembly' | 'submitted'>('activity');

  // Petition Modal State
  const [modalTarget, setModalTarget] = useState<{
    type: 'activity' | 'assembly';
    session_id?: number;
    target_date: string;
    target_title: string;
    original_status: string;
  } | null>(null);
  const [requestedStatus, setRequestedStatus] = useState<'present' | 'leave'>('present');
  const [reasonCategory, setReasonCategory] = useState('system_error');
  const [reasonText, setReasonText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');

  const loadStudentData = async (idToLoad: string) => {
    const cleanId = idToLoad.trim();
    if (!/^\d{11}$/.test(cleanId)) {
      setError('กรุณากรอกรหัสนักศึกษาตัวเลข 11 หลัก');
      return;
    }

    setLoading(true);
    setError('');
    setSubmitSuccess('');
    try {
      const res = await axios.get(`/api/petitions/student/${encodeURIComponent(cleanId)}`);
      setStudent(res.data.student);
      setSemInfo({ academic_year: res.data.academic_year, term: res.data.term });
      setActivityHistory(res.data.activityHistory || []);
      setAssemblyHistory(res.data.assemblyHistory || []);
      setPetitions(res.data.petitions || []);
    } catch (err: any) {
      setStudent(null);
      setError(err?.response?.data?.error || 'ไม่พบข้อมูลนักศึกษา');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const idParam = searchParams.get('id');
    const modeParam = searchParams.get('mode');
    if (modeParam === 'assembly') setActiveTab('assembly');
    if (idParam && /^\d{11}$/.test(idParam)) {
      setStudentId(idParam);
      loadStudentData(idParam);
    }
  }, [searchParams]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    loadStudentData(studentId);
  };

  const openPetitionModal = (target: {
    type: 'activity' | 'assembly';
    session_id?: number;
    target_date: string;
    target_title: string;
    original_status: string;
  }) => {
    setModalTarget(target);
    setRequestedStatus('present');
    setReasonCategory(target.original_status === 'absent' ? 'sick' : 'system_error');
    setReasonText('');
    setSelectedFile(null);
    setPreviewUrl(null);
    setSubmitError('');
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setSubmitError('ไฟล์มีขนาดใหญ่เกิน 15 MB กรุณาเลือกไฟล์ที่เล็กลง');
      return;
    }
    setSubmitError('');
    const processed = await compressImageIfNeeded(file);
    setSelectedFile(processed);
    if (processed.type.startsWith('image/')) {
      setPreviewUrl(URL.createObjectURL(processed));
    } else {
      setPreviewUrl(null);
    }
  };

  const handleSubmitPetition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalTarget || !student) return;
    if (!reasonText.trim()) {
      setSubmitError('กรุณากรอกเหตุผลการยื่นคำร้อง');
      return;
    }

    setSubmitting(true);
    setSubmitError('');
    try {
      const formData = new FormData();
      formData.append('student_id', student.student_id);
      formData.append('petition_type', modalTarget.type);
      if (modalTarget.session_id) formData.append('session_id', String(modalTarget.session_id));
      formData.append('target_date', modalTarget.target_date);
      formData.append('target_title', modalTarget.target_title);
      formData.append('original_status', modalTarget.original_status);
      formData.append('requested_status', modalTarget.type === 'activity' ? 'present' : requestedStatus);
      formData.append('reason_category', reasonCategory);
      formData.append('reason_text', reasonText.trim());
      if (selectedFile) {
        formData.append('attachment', selectedFile);
      }

      await axios.post('/api/petitions', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });

      setModalTarget(null);
      setSubmitSuccess('ส่งคำร้องเรียบร้อยแล้ว กรุณารออาจารย์/ผู้ดูแลตรวจสอบ');
      await loadStudentData(student.student_id);
    } catch (err: any) {
      setSubmitError(err?.response?.data?.error || 'ไม่สามารถส่งคำร้องได้ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-surface-soft text-body flex flex-col">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 bg-canvas border-b border-hairline px-4 sm:px-6 h-14 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <FileText size={18} className="text-primary" />
          <span className="font-bold text-sm sm:text-base text-ink">ระบบยื่นคำร้องนักศึกษา</span>
        </div>
        <Link
          to={student ? `/?id=${student.student_id}` : '/'}
          className="text-xs font-medium text-muted hover:text-ink inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-hairline bg-canvas"
        >
          <ArrowLeft size={13} />
          <span>หน้าเช็กประวัติ</span>
        </Link>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-4xl mx-auto p-3.5 sm:p-6 space-y-4">
        {/* Step 1: Student Lookup Form */}
        <div className="bg-canvas border border-hairline rounded-xl p-4 sm:p-5 space-y-3">
          <div>
            <h1 className="text-base sm:text-lg font-bold text-ink">
              ยื่นคำร้องขอแก้ไขสถานะ / แนบหลักฐานการลา
            </h1>
            <p className="text-xs text-muted mt-0.5">
              กรอกรหัสนักศึกษา 11 หลัก เพื่อดูตารางกิจกรรมและเข้าแถวทั้งหมดของคุณแล้วกดยื่นคำร้อง
            </p>
          </div>

          <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={11}
                value={studentId}
                onChange={(e) => setStudentId(e.target.value.replace(/\D/g, ''))}
                placeholder="รหัสนักศึกษา 11 หลัก (เช่น 68319090001)"
                className="w-full h-11 pl-9 pr-3 rounded-lg border border-hairline bg-surface-soft text-sm font-mono text-ink focus:outline-hidden focus:border-primary"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="h-11 px-5 rounded-lg bg-primary hover:bg-primary-active disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer shrink-0"
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
              <span>ตรวจสอบข้อมูล</span>
            </button>
          </form>

          {error && (
            <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {submitSuccess && (
            <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 text-xs flex items-center gap-2">
              <CheckCircle2 size={15} className="shrink-0" />
              <span>{submitSuccess}</span>
            </div>
          )}
        </div>

        {/* Step 2: Verified Student Card + Tables */}
        {student && (
          <>
            {/* Student Profile Summary */}
            <div className="bg-canvas border border-hairline rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-surface-card border border-hairline flex items-center justify-center text-primary shrink-0">
                  <GraduationCap size={20} />
                </div>
                <div>
                  <div className="text-sm font-bold text-ink">
                    {student.prefix}
                    {student.first_name} {student.last_name}
                  </div>
                  <div className="text-xs text-muted mt-0.5">
                    รหัส <span className="font-mono text-ink">{student.student_id}</span> •{' '}
                    {student.level} ปี {student.year} {student.major_name} ห้อง {student.room}
                  </div>
                </div>
              </div>
              <div className="text-xs text-muted">
                ปีการศึกษา {semInfo.academic_year}/{semInfo.term}
              </div>
            </div>

            {/* Tabs */}
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setActiveTab('activity')}
                className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer border transition-colors ${
                  activeTab === 'activity'
                    ? 'bg-primary text-white border-primary'
                    : 'bg-canvas text-body border-hairline hover:bg-surface-card'
                }`}
              >
                <Calendar size={14} />
                <span>คาบกิจกรรม ({activityHistory.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('assembly')}
                className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer border transition-colors ${
                  activeTab === 'assembly'
                    ? 'bg-primary text-white border-primary'
                    : 'bg-canvas text-body border-hairline hover:bg-surface-card'
                }`}
              >
                <Flag size={14} />
                <span>เข้าแถวหน้าเสาธง ({assemblyHistory.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('submitted')}
                className={`h-9 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer border transition-colors ${
                  activeTab === 'submitted'
                    ? 'bg-primary text-white border-primary'
                    : 'bg-canvas text-body border-hairline hover:bg-surface-card'
                }`}
              >
                <FileText size={14} />
                <span>คำร้องที่ยื่นแล้ว ({petitions.length})</span>
              </button>
            </div>

            {/* TAB: ACTIVITY */}
            {activeTab === 'activity' && (
              <div className="bg-canvas border border-hairline rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-surface-soft border-b border-hairline text-xs font-bold text-ink">
                  ประวัติการเช็กชื่อคาบกิจกรรมทั้งหมด
                </div>
                {activityHistory.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted">
                    ยังไม่มีคาบกิจกรรมในภาคเรียนนี้
                  </div>
                ) : (
                  <div className="divide-y divide-hairline-soft">
                    {activityHistory.map((item) => {
                      const st = STATUS_BADGE[item.status] || STATUS_BADGE.absent;
                      const petBadge = item.petition
                        ? PETITION_STATUS_BADGE[item.petition.status]
                        : null;
                      return (
                        <div
                          key={item.session_id}
                          className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-surface-soft/50"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-xs font-bold text-ink">
                                สัปดาห์ {item.week_number}
                              </span>
                              <span className="text-xs font-semibold text-ink">{item.title}</span>
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${st.cls}`}
                              >
                                {st.label}
                              </span>
                              {petBadge && (
                                <span
                                  className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${petBadge.cls}`}
                                >
                                  คำร้อง: {petBadge.label}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-muted font-mono">
                              วันที่ {item.date} {item.checkInTimeStr !== '-' ? `• เช็กเวลา ${item.checkInTimeStr}` : ''}
                            </div>
                          </div>

                          <div className="shrink-0 flex items-center justify-end">
                            {item.status === 'present' ? (
                              <span
                                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-emerald-50 text-success border border-emerald-200"
                                title="เข้าร่วมปกติ"
                              >
                                <CheckCircle2 size={17} />
                              </span>
                            ) : item.petition?.status === 'pending' ? (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-700 font-medium">
                                <Clock size={13} />
                                รอแอดมินตรวจสอบ
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  openPetitionModal({
                                    type: 'activity',
                                    session_id: item.session_id,
                                    target_date: item.date,
                                    target_title: `สัปดาห์ที่ ${item.week_number}: ${item.title}`,
                                    original_status: item.status,
                                  })
                                }
                                className="w-full sm:w-auto h-9 px-3.5 rounded-lg border border-hairline bg-canvas hover:bg-surface-card text-xs font-semibold text-ink cursor-pointer transition-colors"
                              >
                                ยื่นคำร้อง
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB: ASSEMBLY */}
            {activeTab === 'assembly' && (
              <div className="bg-canvas border border-hairline rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-surface-soft border-b border-hairline text-xs font-bold text-ink">
                  ประวัติการเช็กชื่อเข้าแถวหน้าเสาธงทุกวัน
                </div>
                {assemblyHistory.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted">
                    ยังไม่มีบันทึกการเข้าแถวในภาคเรียนนี้
                  </div>
                ) : (
                  <div className="divide-y divide-hairline-soft">
                    {assemblyHistory.map((item) => {
                      const st = STATUS_BADGE[item.status] || STATUS_BADGE.absent;
                      const petBadge = item.petition
                        ? PETITION_STATUS_BADGE[item.petition.status]
                        : null;
                      return (
                        <div
                          key={item.date}
                          className="p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-surface-soft/50"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-xs font-bold text-ink">
                                {item.date} ({item.dayName})
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${st.cls}`}
                              >
                                {st.label}
                              </span>
                              {petBadge && (
                                <span
                                  className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${petBadge.cls}`}
                                >
                                  คำร้อง: {petBadge.label}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-muted">
                              {item.checkInTimeStr !== '-' ? `เวลาเช็ก ${item.checkInTimeStr} • ` : ''}
                              {item.remark || '-'}
                            </div>
                          </div>

                          <div className="shrink-0 flex items-center justify-end">
                            {item.status === 'present' ? (
                              <span
                                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-emerald-50 text-success border border-emerald-200"
                                title="มาทันเวลาปกติ"
                              >
                                <CheckCircle2 size={17} />
                              </span>
                            ) : item.status === 'leave' ? (
                              <span
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-50 text-sky-700 border border-sky-200 text-[11px] font-semibold"
                                title="ลา"
                              >
                                <CheckCircle2 size={14} />
                                <span>ลา</span>
                              </span>
                            ) : item.status === 'exempted' ? (
                              <span className="text-[11px] text-muted-soft">ไม่มีรอบเข้าแถว</span>
                            ) : item.petition?.status === 'pending' ? (
                              <span className="inline-flex items-center gap-1 text-xs text-amber-700 font-medium">
                                <Clock size={13} />
                                รอแอดมินตรวจสอบ
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  openPetitionModal({
                                    type: 'assembly',
                                    target_date: item.date,
                                    target_title: `เข้าแถววันที่ ${item.date} (${item.dayName})`,
                                    original_status: item.status,
                                  })
                                }
                                className="w-full sm:w-auto h-9 px-3.5 rounded-lg border border-hairline bg-canvas hover:bg-surface-card text-xs font-semibold text-ink cursor-pointer transition-colors"
                              >
                                ยื่นคำร้อง
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB: SUBMITTED PETITIONS */}
            {activeTab === 'submitted' && (
              <div className="bg-canvas border border-hairline rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-surface-soft border-b border-hairline text-xs font-bold text-ink">
                  รายการคำร้องที่คุณยื่นไว้ ({petitions.length})
                </div>
                {petitions.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted">
                    คุณยังไม่เคยยื่นคำร้องในภาคเรียนนี้
                  </div>
                ) : (
                  <div className="divide-y divide-hairline-soft">
                    {petitions.map((p) => {
                      const badge = PETITION_STATUS_BADGE[p.status] || PETITION_STATUS_BADGE.pending;
                      return (
                        <div key={p.id} className="p-4 space-y-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="px-2 py-0.5 rounded bg-surface-soft border border-hairline text-[10px] font-semibold">
                                {p.petition_type === 'activity' ? 'คาบกิจกรรม' : 'เข้าแถวหน้าเสาธง'}
                              </span>
                              <span className="text-xs font-bold text-ink">{p.target_title}</span>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <p className="text-xs text-body">{p.reason_text}</p>
                          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-muted">
                            <span>ยื่นเมื่อ: {p.created_at}</span>
                            {p.attachment_path && (
                              <a
                                href={p.attachment_path}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                              >
                                <Paperclip size={12} />
                                ดูหลักฐานที่แนบ
                              </a>
                            )}
                          </div>
                          {p.admin_remark && (
                            <div className="p-2.5 rounded-lg bg-surface-soft border border-hairline text-xs text-ink">
                              <strong>หมายเหตุจากผู้ดูแล:</strong> {p.admin_remark}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {/* Petition Submission Modal (Portal to document.body for 100% mobile reliability) */}
      {modalTarget &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
            onClick={() => !submitting && setModalTarget(null)}
          >
            <div
              className="bg-canvas border border-hairline rounded-t-2xl sm:rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-4 sm:p-6 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-ink">แบบฟอร์มยื่นคำร้อง</h2>
                  <p className="text-xs text-muted mt-0.5">{modalTarget.target_title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => !submitting && setModalTarget(null)}
                  className="p-1.5 rounded-lg border border-hairline hover:bg-surface-soft text-muted cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              <form onSubmit={handleSubmitPetition} className="space-y-3.5">
                {modalTarget.type === 'assembly' && (
                  <div>
                    <label className="block text-xs font-semibold text-ink mb-1">
                      สถานะที่ขอแก้ไข
                    </label>
                    <select
                      value={requestedStatus}
                      onChange={(e) => setRequestedStatus(e.target.value as 'present' | 'leave')}
                      className="w-full h-10 px-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
                    >
                      <option value="present">ขอแก้ไขเป็น ทันเวลา (มาเข้าแถว)</option>
                      <option value="leave">ขอลา (ลาป่วย / ลากิจ)</option>
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">หมวดหมู่เหตุผล</label>
                  <select
                    value={reasonCategory}
                    onChange={(e) => setReasonCategory(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
                  >
                    <option value="sick">ลาป่วย (มีใบรับรองแพทย์/หลักฐาน)</option>
                    <option value="personal">ลากิจจำเป็น</option>
                    <option value="system_error">สแกนไม่ติด / ระบบขัดข้อง</option>
                    <option value="late_excuse">มาสายเนื่องจากเหตุจำเป็น</option>
                    <option value="other">เหตุผลอื่นๆ</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">
                    เหตุผล / รายละเอียดเพิ่มเติม <span className="text-error">*</span>
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={reasonText}
                    onChange={(e) => setReasonText(e.target.value)}
                    placeholder="ระบุเหตุผลที่ขอแก้ไขสถานะหรือแจ้งลา..."
                    className="w-full p-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink focus:outline-hidden focus:border-primary"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-ink mb-1">
                    แนบหลักฐาน (รูปถ่าย, ภาพหน้าจอ หรือไฟล์ PDF)
                  </label>
                  <label className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-xl border border-dashed border-hairline bg-surface-soft hover:bg-surface-card cursor-pointer transition-colors text-center">
                    <Upload size={20} className="text-muted" />
                    <span className="text-xs font-medium text-ink">
                      {selectedFile ? selectedFile.name : 'แตะเพื่อเลือกรูปภาพ ถ่ายรูป หรือเลือกไฟล์'}
                    </span>
                    <span className="text-[10px] text-muted">
                      รองรับมือถือ iOS / Android ทุกรุ่น (JPG, PNG, HEIC, PDF สูงสุด 15 MB)
                    </span>
                    <input
                      type="file"
                      accept="image/*,.pdf,.doc,.docx"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                  </label>
                  {previewUrl && (
                    <div className="mt-2 rounded-lg border border-hairline overflow-hidden bg-black/5">
                      <img
                        src={previewUrl}
                        alt="Evidence preview"
                        className="max-h-44 w-full object-contain"
                      />
                    </div>
                  )}
                </div>

                {submitError && (
                  <div className="p-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-xs flex items-center gap-2">
                    <XCircle size={14} className="shrink-0" />
                    <span>{submitError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setModalTarget(null)}
                    className="h-10 px-4 rounded-lg border border-hairline text-xs font-semibold text-body hover:bg-surface-soft cursor-pointer"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-10 px-5 rounded-lg bg-primary hover:bg-primary-active disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {submitting && <Loader2 size={14} className="animate-spin" />}
                    <span>ส่งคำร้อง</span>
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
