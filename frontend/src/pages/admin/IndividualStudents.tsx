import { useState, useEffect, useMemo } from 'react';
import { useOutletContext } from 'react-router-dom';
import axios from 'axios';
import {
  Search,
  Printer,
  RotateCcw,
  CameraOff,
  SlidersHorizontal,
  ArrowUpDown,
  Loader2,
  Users,
  Ban,
  CheckCircle2,
  AlertTriangle,
  Eye,
} from 'lucide-react';
import Pagination from '../../components/Pagination';
import ResilientImage from '../../components/ResilientImage';
import StudentEdaModal from './individual/StudentEdaModal';
import PhotoGalleryLightbox, { type GalleryPhotoItem } from './individual/PhotoGalleryLightbox';
import { printAllStudentsReport, type IndividualStudentRow } from './individual/printReports';

type SortKey =
  | 'student_id_asc'
  | 'student_id_desc'
  | 'name_asc'
  | 'name_desc'
  | 'prefix_male'
  | 'prefix_female'
  | 'group'
  | 'room'
  | 'absent_desc'
  | 'absent_asc'
  | 'late_desc'
  | 'late_asc'
  | 'leave_desc'
  | 'leave_asc'
  | 'assembly_rate_asc'
  | 'assembly_rate_desc'
  | 'activity_rate_asc'
  | 'activity_rate_desc';

function CardPhoto({
  src,
  studentName,
  onZoom,
}: {
  src: string | null;
  studentName: string;
  onZoom: (url: string) => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src) {
    return (
      <div className="w-full h-full bg-surface-soft flex flex-col items-center justify-center gap-1.5 text-muted-soft">
        <CameraOff size={22} className="opacity-45" />
        <span className="text-[10px]">ไม่มีรูปถ่ายเข้าแถว</span>
      </div>
    );
  }

  return (
    <>
      <ResilientImage
        src={src}
        alt=""
        loading="lazy"
        onFinalError={() => setFailed(true)}
        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
      />
      {!failed && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onZoom(src);
          }}
          className="absolute bottom-2 right-2 p-1.5 bg-black/60 hover:bg-black/80 text-white rounded-lg backdrop-blur-xs transition-colors cursor-pointer z-10"
          title={`ขยายดูภาพของ ${studentName}`}
        >
          <Eye size={13} />
        </button>
      )}
    </>
  );
}

export default function IndividualStudents() {
  const outletCtx = useOutletContext<{ activeYear?: string; activeTerm?: string }>() || {};
  const activeYear = outletCtx.activeYear;
  const activeTerm = outletCtx.activeTerm;

  const [loading, setLoading] = useState(true);
  const [students, setStudents] = useState<IndividualStudentRow[]>([]);
  const [meta, setMeta] = useState({ academic_year: '', term: '', assemblyTotalDates: 0, activityTotalSessions: 0 });

  // Search & Include Filters
  const [search, setSearch] = useState('');
  const [filterLevel, setFilterLevel] = useState('');
  const [filterYear, setFilterYear] = useState('');
  const [filterMajor, setFilterMajor] = useState('');
  const [filterRoom, setFilterRoom] = useState('');

  // Sort
  const [sortBy, setSortBy] = useState<SortKey>('student_id_asc');

  // Exclusions (ยกเว้น)
  const [showExcludePanel, setShowExcludePanel] = useState(false);
  const [excludeMale, setExcludeMale] = useState(false);
  const [excludeFemale, setExcludeFemale] = useState(false);
  const [excludeHasAbsent, setExcludeHasAbsent] = useState(false);
  const [excludeNoPhoto, setExcludeNoPhoto] = useState(false);
  const [excludeNeverChecked, setExcludeNeverChecked] = useState(false);
  const [excludedGroups, setExcludedGroups] = useState<string[]>([]);
  const [excludedRooms, setExcludedRooms] = useState<string[]>([]);

  // Pagination & Modal
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(24);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [galleryState, setGalleryState] = useState<{
    studentId: string;
    name: string;
    photos: GalleryPhotoItem[];
  } | null>(null);

  const openStudentPhotoGallery = (s: IndividualStudentRow, fallbackUrl: string) => {
    const title = `${s.student_id} ${s.prefix}${s.first_name} ${s.last_name}`;
    setGalleryState({
      studentId: s.student_id,
      name: title,
      photos: [{ date: s.latest_photo_date || '', photo_path: fallbackUrl }],
    });

    const params: Record<string, string> = {};
    if (activeYear) params.academic_year = activeYear;
    if (activeTerm) params.term = activeTerm;

    axios
      .get(`/api/admin/individual-students/${encodeURIComponent(s.student_id)}`, { params })
      .then((res) => {
        const allPhotos: GalleryPhotoItem[] = res.data?.assembly?.photos || [];
        if (allPhotos.length > 0) {
          setGalleryState((prev) =>
            prev && prev.studentId === s.student_id ? { ...prev, photos: allPhotos } : prev
          );
        }
      })
      .catch(() => {
        // Fallback already showing latest photo
      });
  };

  const fetchStudents = () => {
    setLoading(true);
    const params: Record<string, string> = {};
    if (activeYear) params.academic_year = activeYear;
    if (activeTerm) params.term = activeTerm;

    axios
      .get('/api/admin/individual-students', { params })
      .then((res) => {
        setStudents(res.data?.students || []);
        setMeta({
          academic_year: res.data?.academic_year || activeYear || '',
          term: res.data?.term || activeTerm || '',
          assemblyTotalDates: res.data?.assemblyTotalDates || 0,
          activityTotalSessions: res.data?.activityTotalSessions || 0,
        });
      })
      .catch((err) => {
        console.error('Error loading individual students:', err);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchStudents();
  }, [activeYear, activeTerm]);

  // Dynamic Filter Options
  const levels = useMemo(
    () => Array.from(new Set(students.map((s) => s.level).filter(Boolean))).sort(),
    [students]
  );
  const years = useMemo(
    () =>
      Array.from(
        new Set(students.filter((s) => !filterLevel || s.level === filterLevel).map((s) => s.year).filter(Boolean))
      ).sort((a, b) => Number(a) - Number(b)),
    [students, filterLevel]
  );
  const majors = useMemo(() => {
    const map = new Map<string, string>();
    students
      .filter((s) => (!filterLevel || s.level === filterLevel) && (!filterYear || s.year === filterYear))
      .forEach((s) => {
        if (s.major_code) map.set(s.major_code, s.major_name || s.major_code);
      });
    return Array.from(map.entries()).map(([code, name]) => ({ code, name }));
  }, [students, filterLevel, filterYear]);
  const rooms = useMemo(
    () =>
      Array.from(
        new Set(
          students
            .filter(
              (s) =>
                (!filterLevel || s.level === filterLevel) &&
                (!filterYear || s.year === filterYear) &&
                (!filterMajor || s.major_code === filterMajor)
            )
            .map((s) => s.room)
            .filter(Boolean)
        )
      ).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)),
    [students, filterLevel, filterYear, filterMajor]
  );

  // Unique study groups & rooms for exclusion chips
  const allGroups = useMemo(() => {
    const set = new Set<string>();
    students.forEach((s) => {
      const g = `${s.level} ${s.year}`.trim();
      if (g) set.add(g);
    });
    return Array.from(set).sort();
  }, [students]);

  const allRooms = useMemo(() => {
    return Array.from(new Set(students.map((s) => s.room).filter(Boolean))).sort(
      (a, b) => Number(a) - Number(b) || a.localeCompare(b)
    );
  }, [students]);

  const toggleExcludedGroup = (g: string) => {
    setExcludedGroups((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  };
  const toggleExcludedRoom = (r: string) => {
    setExcludedRooms((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]));
  };

  const activeExclusionCount =
    (excludeMale ? 1 : 0) +
    (excludeFemale ? 1 : 0) +
    (excludeHasAbsent ? 1 : 0) +
    (excludeNoPhoto ? 1 : 0) +
    (excludeNeverChecked ? 1 : 0) +
    excludedGroups.length +
    excludedRooms.length;

  const resetAllFilters = () => {
    setSearch('');
    setFilterLevel('');
    setFilterYear('');
    setFilterMajor('');
    setFilterRoom('');
    setExcludeMale(false);
    setExcludeFemale(false);
    setExcludeHasAbsent(false);
    setExcludeNoPhoto(false);
    setExcludeNeverChecked(false);
    setExcludedGroups([]);
    setExcludedRooms([]);
    setSortBy('student_id_asc');
    setPage(1);
  };

  // Filtered + Sorted list
  const filteredAndSorted = useMemo(() => {
    const q = search.trim().toLowerCase();

    const filtered = students.filter((s) => {
      if (filterLevel && s.level !== filterLevel) return false;
      if (filterYear && s.year !== filterYear) return false;
      if (filterMajor && s.major_code !== filterMajor) return false;
      if (filterRoom && s.room !== filterRoom) return false;

      // Exclusions
      const pfx = (s.prefix || '').trim();
      if (excludeMale && pfx === 'นาย') return false;
      if (excludeFemale && (pfx === 'นางสาว' || pfx === 'น.ส.')) return false;
      if (excludeHasAbsent && (s.assembly.absent > 0 || s.activity.absent > 0)) return false;
      if (excludeNoPhoto && !s.latest_photo) return false;
      if (excludeNeverChecked && !s.overall.hasAnyCheckin) return false;

      const groupKey = `${s.level} ${s.year}`.trim();
      if (excludedGroups.length > 0 && excludedGroups.includes(groupKey)) return false;
      if (excludedRooms.length > 0 && excludedRooms.includes(s.room)) return false;

      if (q) {
        const fullName = `${s.prefix}${s.first_name} ${s.last_name}`.toLowerCase();
        const matchId = s.student_id.toLowerCase().includes(q);
        const matchName = fullName.includes(q);
        const matchMajor = (s.major_name || '').toLowerCase().includes(q);
        if (!matchId && !matchName && !matchMajor) return false;
      }

      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'student_id_asc':
          return a.student_id.localeCompare(b.student_id, 'th');
        case 'student_id_desc':
          return b.student_id.localeCompare(a.student_id, 'th');
        case 'name_asc':
          return `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`, 'th');
        case 'name_desc':
          return `${b.first_name} ${b.last_name}`.localeCompare(`${a.first_name} ${a.last_name}`, 'th');
        case 'prefix_male': {
          const rank = (p: string) => (p === 'นาย' ? 0 : p.includes('นางสาว') || p.includes('น.ส.') ? 1 : 2);
          return rank(a.prefix) - rank(b.prefix) || a.student_id.localeCompare(b.student_id);
        }
        case 'prefix_female': {
          const rank = (p: string) => (p.includes('นางสาว') || p.includes('น.ส.') ? 0 : p === 'นาย' ? 1 : 2);
          return rank(a.prefix) - rank(b.prefix) || a.student_id.localeCompare(b.student_id);
        }
        case 'group':
          return (
            a.level.localeCompare(b.level, 'th') ||
            Number(a.year) - Number(b.year) ||
            a.major_name.localeCompare(b.major_name, 'th') ||
            (Number(a.room) || 0) - (Number(b.room) || 0) ||
            a.student_id.localeCompare(b.student_id)
          );
        case 'room':
          return (
            (Number(a.room) || 0) - (Number(b.room) || 0) ||
            a.room.localeCompare(b.room, 'th') ||
            a.student_id.localeCompare(b.student_id)
          );
        case 'absent_desc':
          return (
            b.assembly.absent + b.activity.absent - (a.assembly.absent + a.activity.absent) ||
            a.student_id.localeCompare(b.student_id)
          );
        case 'absent_asc':
          return (
            a.assembly.absent + a.activity.absent - (b.assembly.absent + b.activity.absent) ||
            a.student_id.localeCompare(b.student_id)
          );
        case 'late_desc':
          return b.assembly.late - a.assembly.late || a.student_id.localeCompare(b.student_id);
        case 'late_asc':
          return a.assembly.late - b.assembly.late || a.student_id.localeCompare(b.student_id);
        case 'leave_desc':
          return b.assembly.leave - a.assembly.leave || a.student_id.localeCompare(b.student_id);
        case 'leave_asc':
          return a.assembly.leave - b.assembly.leave || a.student_id.localeCompare(b.student_id);
        case 'assembly_rate_asc':
          return a.assembly.rate - b.assembly.rate || a.student_id.localeCompare(b.student_id);
        case 'assembly_rate_desc':
          return b.assembly.rate - a.assembly.rate || a.student_id.localeCompare(b.student_id);
        case 'activity_rate_asc':
          return a.activity.rate - b.activity.rate || a.student_id.localeCompare(b.student_id);
        case 'activity_rate_desc':
          return b.activity.rate - a.activity.rate || a.student_id.localeCompare(b.student_id);
        default:
          return 0;
      }
    });

    return sorted;
  }, [
    students,
    search,
    filterLevel,
    filterYear,
    filterMajor,
    filterRoom,
    excludeMale,
    excludeFemale,
    excludeHasAbsent,
    excludeNoPhoto,
    excludeNeverChecked,
    excludedGroups,
    excludedRooms,
    sortBy,
  ]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setPage(1);
  }, [
    search,
    filterLevel,
    filterYear,
    filterMajor,
    filterRoom,
    excludeMale,
    excludeFemale,
    excludeHasAbsent,
    excludeNoPhoto,
    excludeNeverChecked,
    excludedGroups,
    excludedRooms,
    sortBy,
    pageSize,
  ]);

  const paginatedStudents = useMemo(() => {
    if (pageSize >= 9999) return filteredAndSorted;
    const start = (page - 1) * pageSize;
    return filteredAndSorted.slice(start, start + pageSize);
  }, [filteredAndSorted, page, pageSize]);

  const handlePrintAll = () => {
    const parts: string[] = [];
    if (filterLevel) parts.push(`ระดับ ${filterLevel}`);
    if (filterYear) parts.push(`ปี ${filterYear}`);
    if (filterMajor) parts.push(`สาขา ${filterMajor}`);
    if (filterRoom) parts.push(`ห้อง ${filterRoom}`);
    if (excludeMale) parts.push('ยกเว้น นาย');
    if (excludeFemale) parts.push('ยกเว้น นางสาว');
    if (excludeHasAbsent) parts.push('ยกเว้นคนมีวันขาด');
    if (excludeNoPhoto) parts.push('ยกเว้นคนไม่มีรูป');
    if (excludeNeverChecked) parts.push('ยกเว้นคนไม่เคยเช็ก');
    if (excludedGroups.length > 0) parts.push(`ยกเว้นกลุ่ม: ${excludedGroups.join(', ')}`);
    if (excludedRooms.length > 0) parts.push(`ยกเว้นห้อง: ${excludedRooms.join(', ')}`);

    printAllStudentsReport(filteredAndSorted, meta.academic_year, meta.term, parts.join(' | '));
  };

  return (
    <div className="space-y-4 tab-content-anim">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink flex items-center gap-2">
            <Users size={20} className="text-primary" />
            <span>นักศึกษารายบุคคล</span>
          </h1>
          <p className="text-xs text-muted mt-0.5">
            ปีการศึกษา {meta.academic_year || '-'} ภาคเรียนที่ {meta.term || '-'} • แสดง{' '}
            <strong className="text-ink font-mono">{filteredAndSorted.length}</strong> จาก{' '}
            <span className="font-mono">{students.length}</span> คน (กดที่การ์ดเพื่อดูกราฟ EDA และตารางสรุป)
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowExcludePanel((v) => !v)}
            className={`h-9 px-3 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
              showExcludePanel || activeExclusionCount > 0
                ? 'bg-primary text-white border-primary'
                : 'bg-canvas border-hairline text-ink hover:bg-surface-soft'
            }`}
          >
            <Ban size={14} />
            <span>ยกเว้นข้อมูล</span>
            {activeExclusionCount > 0 && (
              <span className="px-1.5 py-0.2 bg-white/20 rounded text-[10px] font-mono">
                {activeExclusionCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={handlePrintAll}
            disabled={filteredAndSorted.length === 0}
            className="h-9 px-3.5 bg-primary hover:bg-primary-active disabled:opacity-50 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Printer size={14} />
            <span>พิมพ์ PDF รายงาน ({filteredAndSorted.length})</span>
          </button>
        </div>
      </div>

      {/* Search, Filters & Sort */}
      <div className="p-3.5 rounded-xl border border-hairline bg-canvas space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          {/* Search */}
          <div className="relative lg:col-span-2">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหารหัส, ชื่อ, นามสกุล, สาขา..."
              className="w-full h-9 pl-8 pr-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink focus:outline-hidden focus:border-primary"
            />
          </div>

          {/* Level */}
          <select
            value={filterLevel}
            onChange={(e) => {
              setFilterLevel(e.target.value);
              setFilterYear('');
              setFilterMajor('');
              setFilterRoom('');
            }}
            className="h-9 px-2.5 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
          >
            <option value="">ทุกระดับชั้น</option>
            {levels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>

          {/* Year */}
          <select
            value={filterYear}
            onChange={(e) => {
              setFilterYear(e.target.value);
              setFilterMajor('');
              setFilterRoom('');
            }}
            className="h-9 px-2.5 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
          >
            <option value="">ทุกชั้นปี</option>
            {years.map((y) => (
              <option key={y} value={y}>
                ปี {y}
              </option>
            ))}
          </select>

          {/* Major */}
          <select
            value={filterMajor}
            onChange={(e) => {
              setFilterMajor(e.target.value);
              setFilterRoom('');
            }}
            className="h-9 px-2.5 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
          >
            <option value="">ทุกสาขาวิชา</option>
            {majors.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name}
              </option>
            ))}
          </select>

          {/* Room */}
          <select
            value={filterRoom}
            onChange={(e) => setFilterRoom(e.target.value)}
            className="h-9 px-2.5 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
          >
            <option value="">ทุกห้องเรียน</option>
            {rooms.map((r) => (
              <option key={r} value={r}>
                ห้อง {r}
              </option>
            ))}
          </select>
        </div>

        {/* Sort + Page Size + Reset Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-hairline-soft">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <ArrowUpDown size={13} />
              <span>เรียงลำดับ:</span>
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="h-8 px-2.5 rounded-lg border border-hairline bg-canvas text-xs font-medium text-ink"
            >
              <option value="student_id_asc">รหัสนักศึกษา (น้อย → มาก)</option>
              <option value="student_id_desc">รหัสนักศึกษา (มาก → น้อย)</option>
              <option value="name_asc">ชื่อ-นามสกุล (ก → ฮ)</option>
              <option value="name_desc">ชื่อ-นามสกุล (ฮ → ก)</option>
              <option value="prefix_male">คำนำหน้า (นาย ขึ้นก่อน)</option>
              <option value="prefix_female">คำนำหน้า (นางสาว ขึ้นก่อน)</option>
              <option value="group">กลุ่มเรียน / ระดับ / สาขา / ห้อง</option>
              <option value="room">เรียงตามห้องเรียน</option>
              <option value="absent_desc">จำนวนขาด (มากสุด → น้อยสุด)</option>
              <option value="absent_asc">จำนวนขาด (น้อยสุด → มากสุด)</option>
              <option value="late_desc">จำนวนมาสาย (มากสุด → น้อยสุด)</option>
              <option value="late_asc">จำนวนมาสาย (น้อยสุด → มากสุด)</option>
              <option value="leave_desc">จำนวนลา (มากสุด → น้อยสุด)</option>
              <option value="leave_asc">จำนวนลา (น้อยสุด → มากสุด)</option>
              <option value="assembly_rate_asc">อัตราเข้าแถว (น้อยสุด → มากสุด)</option>
              <option value="assembly_rate_desc">อัตราเข้าแถว (มากสุด → น้อยสุด)</option>
              <option value="activity_rate_asc">อัตราเข้ากิจกรรม (น้อยสุด → มากสุด)</option>
              <option value="activity_rate_desc">อัตราเข้ากิจกรรม (มากสุด → น้อยสุด)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="h-8 px-2 rounded-lg border border-hairline bg-canvas text-xs text-ink"
            >
              <option value={24}>แสดง 24 คน/หน้า</option>
              <option value={48}>แสดง 48 คน/หน้า</option>
              <option value={96}>แสดง 96 คน/หน้า</option>
              <option value={9999}>แสดงทั้งหมด</option>
            </select>

            {(search || filterLevel || filterYear || filterMajor || filterRoom || activeExclusionCount > 0 || sortBy !== 'student_id_asc') && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="h-8 px-2.5 rounded-lg border border-hairline hover:bg-surface-soft text-xs text-muted hover:text-ink flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw size={12} />
                <span>ล้างทั้งหมด</span>
              </button>
            )}
          </div>
        </div>

        {/* Exclusion Panel (ยกเว้น) */}
        {showExcludePanel && (
          <div className="pt-3 border-t border-hairline space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
              <SlidersHorizontal size={13} />
              <span>ตัวเลือกยกเว้นข้อมูล (คลิกเพื่อตัดออกจากการแสดงผลและรายงาน PDF)</span>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setExcludeMale((v) => !v)}
                className={`h-7 px-2.5 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  excludeMale
                    ? 'bg-red-50 text-red-700 border-red-300'
                    : 'bg-surface-soft text-body border-hairline hover:bg-surface-card'
                }`}
              >
                {excludeMale ? '✓ ยกเว้น นาย' : 'ยกเว้น นาย'}
              </button>

              <button
                type="button"
                onClick={() => setExcludeFemale((v) => !v)}
                className={`h-7 px-2.5 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  excludeFemale
                    ? 'bg-red-50 text-red-700 border-red-300'
                    : 'bg-surface-soft text-body border-hairline hover:bg-surface-card'
                }`}
              >
                {excludeFemale ? '✓ ยกเว้น นางสาว' : 'ยกเว้น นางสาว'}
              </button>

              <button
                type="button"
                onClick={() => setExcludeHasAbsent((v) => !v)}
                className={`h-7 px-2.5 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  excludeHasAbsent
                    ? 'bg-red-50 text-red-700 border-red-300'
                    : 'bg-surface-soft text-body border-hairline hover:bg-surface-card'
                }`}
              >
                {excludeHasAbsent ? '✓ ยกเว้นคนมีวันขาด' : 'ยกเว้นคนมีวันขาด'}
              </button>

              <button
                type="button"
                onClick={() => setExcludeNoPhoto((v) => !v)}
                className={`h-7 px-2.5 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  excludeNoPhoto
                    ? 'bg-red-50 text-red-700 border-red-300'
                    : 'bg-surface-soft text-body border-hairline hover:bg-surface-card'
                }`}
              >
                {excludeNoPhoto ? '✓ ยกเว้นคนไม่มีรูปเลย' : 'ยกเว้นคนไม่มีรูปเลย'}
              </button>

              <button
                type="button"
                onClick={() => setExcludeNeverChecked((v) => !v)}
                className={`h-7 px-2.5 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  excludeNeverChecked
                    ? 'bg-red-50 text-red-700 border-red-300'
                    : 'bg-surface-soft text-body border-hairline hover:bg-surface-card'
                }`}
              >
                {excludeNeverChecked ? '✓ ยกเว้นคนไม่เคยเช็กเลย' : 'ยกเว้นคนไม่เคยเช็กเลย'}
              </button>
            </div>

            {allGroups.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-muted">ยกเว้นกลุ่มเรียน:</div>
                <div className="flex flex-wrap gap-1.5">
                  {allGroups.map((g) => {
                    const active = excludedGroups.includes(g);
                    return (
                      <button
                        key={g}
                        type="button"
                        onClick={() => toggleExcludedGroup(g)}
                        className={`h-6 px-2 rounded border text-[11px] cursor-pointer transition-colors ${
                          active
                            ? 'bg-red-50 text-red-700 border-red-300 font-semibold'
                            : 'bg-canvas text-muted border-hairline hover:text-ink'
                        }`}
                      >
                        {active ? `✕ ${g}` : g}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {allRooms.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-muted">ยกเว้นห้องเรียน:</div>
                <div className="flex flex-wrap gap-1.5">
                  {allRooms.map((r) => {
                    const active = excludedRooms.includes(r);
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() => toggleExcludedRoom(r)}
                        className={`h-6 px-2 rounded border text-[11px] cursor-pointer transition-colors ${
                          active
                            ? 'bg-red-50 text-red-700 border-red-300 font-semibold'
                            : 'bg-canvas text-muted border-hairline hover:text-ink'
                        }`}
                      >
                        {active ? `✕ ห้อง ${r}` : `ห้อง ${r}`}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Cards Grid */}
      {loading ? (
        <div className="py-20 flex flex-col items-center justify-center gap-2 text-muted">
          <Loader2 size={26} className="animate-spin" />
          <span className="text-xs">กำลังโหลดข้อมูลนักศึกษารายบุคคล...</span>
        </div>
      ) : paginatedStudents.length === 0 ? (
        <div className="py-16 text-center border border-dashed border-hairline rounded-xl bg-canvas">
          <p className="text-sm font-medium text-ink">ไม่พบข้อมูลนักศึกษาตามเงื่อนไขที่เลือก</p>
          <p className="text-xs text-muted mt-1">ลองปรับตัวกรองหรือล้างรายการยกเว้น</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
          {paginatedStudents.map((s) => {
            const isPassAll = s.overall.rate >= 80;
            return (
              <div
                key={s.student_id}
                onClick={() => setSelectedStudentId(s.student_id)}
                className="group rounded-xl border border-hairline bg-canvas hover:border-primary/50 overflow-hidden transition-colors cursor-pointer flex flex-col"
              >
                {/* Photo Area */}
                <div className="relative h-44 bg-surface-soft border-b border-hairline overflow-hidden">
                  <CardPhoto
                    src={s.latest_photo}
                    studentName={`${s.first_name} ${s.last_name}`}
                    onZoom={(url) => openStudentPhotoGallery(s, url)}
                  />

                  <div className="absolute top-2 left-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border bg-canvas/95 ${
                        isPassAll
                          ? 'text-emerald-700 border-emerald-200'
                          : 'text-red-700 border-red-200'
                      }`}
                    >
                      {isPassAll ? <CheckCircle2 size={10} /> : <AlertTriangle size={10} />}
                      {s.overall.rate}% รวม
                    </span>
                  </div>

                  <div className="absolute top-2 right-2">
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-black/65 text-white">
                      ห้อง {s.room}
                    </span>
                  </div>
                </div>

                {/* Info Body */}
                <div className="p-3.5 flex-1 flex flex-col justify-between space-y-2.5">
                  <div>
                    <div className="font-mono text-[11px] text-muted">{s.student_id}</div>
                    <div className="text-sm font-bold text-ink truncate mt-0.5">
                      {s.prefix}
                      {s.first_name} {s.last_name}
                    </div>
                    <div className="text-[11px] text-muted truncate mt-0.5">
                      {s.level} ปี {s.year} • {s.major_name}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-hairline-soft space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-muted">เข้าแถว:</span>
                      <span className="font-mono font-semibold text-ink">
                        มา {s.assembly.present} • สาย {s.assembly.late} • ขาด {s.assembly.absent}{' '}
                        <span className={s.assembly.isPass ? 'text-success' : 'text-error'}>
                          ({s.assembly.rate}%)
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">กิจกรรม:</span>
                      <span className="font-mono font-semibold text-ink">
                        {s.activity.present}/{s.activity.totalSessions} คาบ{' '}
                        <span className={s.activity.isPass ? 'text-success' : 'text-error'}>
                          ({s.activity.rate}%)
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {pageSize < 9999 && filteredAndSorted.length > pageSize && (
        <Pagination
          currentPage={page}
          totalPages={Math.max(1, Math.ceil(filteredAndSorted.length / pageSize))}
          totalItems={filteredAndSorted.length}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[24, 48, 96]}
        />
      )}

      {/* Detail Modal */}
      {selectedStudentId && (
        <StudentEdaModal
          studentId={selectedStudentId}
          academicYear={meta.academic_year}
          term={meta.term}
          onClose={() => setSelectedStudentId(null)}
        />
      )}

      {/* Photo Gallery Lightbox (All Days + Download via Portal) */}
      {galleryState && (
        <PhotoGalleryLightbox
          photos={galleryState.photos}
          studentTitle={galleryState.name}
          studentId={galleryState.studentId}
          onClose={() => setGalleryState(null)}
        />
      )}
    </div>
  );
}
