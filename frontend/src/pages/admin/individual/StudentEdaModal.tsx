import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import {
  X,
  Printer,
  BarChart3,
  Table as TableIcon,
  Camera,
  CameraOff,
  Clock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  Download,
} from 'lucide-react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  LineChart,
  Line,
  ReferenceLine,
  Legend,
} from 'recharts';
import { printIndividualStudentReport, type StudentEdaDetail } from './printReports';
import PhotoGalleryLightbox, { downloadPhotoFile } from './PhotoGalleryLightbox';
import ResilientImage from '../../../components/ResilientImage';

interface StudentEdaModalProps {
  studentId: string;
  academicYear?: string;
  term?: string;
  onClose: () => void;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  present: { label: 'ทันเวลา', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  late: { label: 'มาสาย', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  leave: { label: 'ลา', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  absent: { label: 'ขาด', cls: 'bg-red-50 text-red-700 border-red-200' },
  exempted: { label: 'ยกเว้น/สลับวัน', cls: 'bg-surface-soft text-muted border-hairline' },
};

function formatMins(mins: number) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export default function StudentEdaModal({
  studentId,
  academicYear,
  term,
  onClose,
}: StudentEdaModalProps) {
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<StudentEdaDetail | null>(null);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState<'charts' | 'tables' | 'photos'>('charts');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [avatarErr, setAvatarErr] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setAvatarErr(false);

    const params: Record<string, string> = {};
    if (academicYear) params.academic_year = academicYear;
    if (term) params.term = term;

    axios
      .get(`/api/admin/individual-students/${encodeURIComponent(studentId)}`, { params })
      .then((res) => {
        if (active) setDetail(res.data);
      })
      .catch((err) => {
        if (active) setError(err?.response?.data?.error || 'ไม่สามารถโหลดข้อมูลนักศึกษาได้');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [studentId, academicYear, term]);

  const assemblyPieData = detail
    ? [
        { name: 'ทันเวลา', value: detail.assembly.summary.present, color: '#16a34a' },
        { name: 'มาสาย', value: detail.assembly.summary.late, color: '#d97706' },
        { name: 'ลา', value: detail.assembly.summary.leave, color: '#0284c7' },
        { name: 'ขาด', value: detail.assembly.summary.absent, color: '#dc2626' },
      ].filter((d) => d.value > 0)
    : [];

  const activityPieData = detail
    ? [
        { name: 'เข้าร่วม', value: detail.activity.summary.present, color: '#16a34a' },
        { name: 'ขาด', value: detail.activity.summary.absent, color: '#dc2626' },
      ].filter((d) => d.value > 0)
    : [];

  const checkinTimeSeries = detail
    ? detail.assembly.timeline
        .filter((t) => t.checkInMinutes !== null)
        .map((t) => ({
          label: t.label,
          date: t.date,
          minutes: t.checkInMinutes as number,
          timeStr: t.checkInTimeStr,
          status: STATUS_BADGE[t.status]?.label || t.status,
        }))
    : [];

  const activityBarSeries = detail
    ? detail.activity.timeline.map((a) => ({
        week: `ส.${a.weekNumber}`,
        title: a.title,
        attended: a.status === 'present' ? 1 : 0,
        statusLabel: a.status === 'present' ? 'เข้าร่วม' : 'ขาด',
      }))
    : [];

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-canvas border border-hairline rounded-xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-hairline flex flex-wrap items-center justify-between gap-3 bg-surface-soft">
          {detail ? (
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-12 h-14 rounded-lg border border-hairline bg-canvas overflow-hidden shrink-0 flex items-center justify-center">
                {detail.student.latest_photo && !avatarErr ? (
                  <img
                    src={detail.student.latest_photo}
                    alt=""
                    onError={() => setAvatarErr(true)}
                    onClick={() => setLightboxIndex(0)}
                    className="w-full h-full object-cover cursor-pointer"
                    title="กดดูภาพถ่ายทุกวัน"
                  />
                ) : (
                  <CameraOff size={18} className="text-muted-soft" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base sm:text-lg font-bold text-ink truncate">
                    {detail.student.prefix}
                    {detail.student.first_name} {detail.student.last_name}
                  </h2>
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-canvas border border-hairline text-muted">
                    {detail.student.student_id}
                  </span>
                </div>
                <p className="text-xs text-muted mt-0.5 truncate">
                  {detail.student.level} ปี {detail.student.year} • {detail.student.major_name} • ห้อง{' '}
                  {detail.student.room} (ปีการศึกษา {detail.academic_year}/{detail.term})
                </p>
              </div>
            </div>
          ) : (
            <div className="text-sm font-semibold text-ink">ข้อมูลรายบุคคล ({studentId})</div>
          )}

          <div className="flex items-center gap-2">
            {detail && (
              <button
                type="button"
                onClick={() => printIndividualStudentReport(detail)}
                className="h-9 px-3.5 bg-primary text-white hover:bg-primary-active rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Printer size={14} />
                <span>พิมพ์ PDF รายบุคคล</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-9 rounded-lg border border-hairline bg-canvas hover:bg-surface-card flex items-center justify-center text-muted hover:text-ink transition-colors cursor-pointer"
              title="ปิดหน้าต่าง"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-muted">
              <Loader2 size={24} className="animate-spin" />
              <span className="text-xs">กำลังประมวลผลข้อมูล EDA รายบุคคล...</span>
            </div>
          ) : error ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-error">
              <AlertCircle size={24} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          ) : detail ? (
            <>
              {/* KPI Summary Grid */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl border border-hairline bg-canvas">
                  <div className="text-[11px] font-medium text-muted">เข้าแถวหน้าเสาธง</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-xl font-bold font-mono text-ink">
                      {detail.assembly.summary.rate}%
                    </span>
                    <span className="text-xs text-muted">
                      {detail.assembly.summary.present + detail.assembly.summary.late}/
                      {detail.assembly.summary.totalDays} วัน
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-muted flex gap-2">
                    <span className="text-success">มา {detail.assembly.summary.present}</span>
                    <span className="text-amber-600">สาย {detail.assembly.summary.late}</span>
                    <span className="text-sky-600">ลา {detail.assembly.summary.leave}</span>
                    <span className="text-error">ขาด {detail.assembly.summary.absent}</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-hairline bg-canvas">
                  <div className="text-[11px] font-medium text-muted">เวลาเช็กชื่อเข้าแถวเฉลี่ย</div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <Clock size={16} className="text-muted" />
                    <span className="text-xl font-bold font-mono text-ink">
                      {detail.assembly.summary.avgCheckinTime}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-muted">
                    เร็วสุด {detail.assembly.summary.earliestTime} • ช้าสุด{' '}
                    {detail.assembly.summary.latestTime}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-hairline bg-canvas">
                  <div className="text-[11px] font-medium text-muted">คาบกิจกรรม</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-xl font-bold font-mono text-ink">
                      {detail.activity.summary.rate}%
                    </span>
                    <span className="text-xs text-muted">
                      {detail.activity.summary.present}/{detail.activity.summary.totalSessions} คาบ
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-muted flex gap-2">
                    <span className="text-success">เข้าร่วม {detail.activity.summary.present}</span>
                    <span className="text-error">ขาด {detail.activity.summary.absent}</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-hairline bg-canvas">
                  <div className="text-[11px] font-medium text-muted">ภาพรวมทั้ง 2 ระบบ</div>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-xl font-bold font-mono text-ink">
                      {detail.combined.overallRate}%
                    </span>
                    <span
                      className={`text-[11px] font-semibold inline-flex items-center gap-1 ${
                        detail.combined.overallRate >= 80 ? 'text-success' : 'text-error'
                      }`}
                    >
                      <CheckCircle2 size={12} />
                      {detail.combined.overallRate >= 80 ? 'ผ่านเกณฑ์' : 'ต้องติดตาม'}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-muted">
                    รวม {detail.combined.attendedEvents}/{detail.combined.totalEvents} ครั้ง
                  </div>
                </div>
              </div>

              {/* View Mode Switcher */}
              <div className="flex items-center gap-1.5 border-b border-hairline pb-3">
                <button
                  type="button"
                  onClick={() => setViewMode('charts')}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                    viewMode === 'charts'
                      ? 'bg-primary text-white'
                      : 'bg-surface-soft text-body hover:bg-surface-card'
                  }`}
                >
                  <BarChart3 size={14} />
                  <span>EDA Graph & Chart View</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('tables')}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                    viewMode === 'tables'
                      ? 'bg-primary text-white'
                      : 'bg-surface-soft text-body hover:bg-surface-card'
                  }`}
                >
                  <TableIcon size={14} />
                  <span>ตารางประวัติ ({detail.assembly.timeline.length + detail.activity.timeline.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('photos')}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                    viewMode === 'photos'
                      ? 'bg-primary text-white'
                      : 'bg-surface-soft text-body hover:bg-surface-card'
                  }`}
                >
                  <Camera size={14} />
                  <span>ภาพถ่ายเข้าแถว ({detail.assembly.photos.length})</span>
                </button>
              </div>

              {/* TAB 1: CHARTS */}
              {viewMode === 'charts' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Pie 1: Assembly Status */}
                  <div className="p-4 rounded-xl border border-hairline bg-canvas">
                    <div className="text-xs font-bold text-ink mb-3">
                      สัดส่วนสถานะเข้าแถวหน้าเสาธง
                    </div>
                    {assemblyPieData.length > 0 ? (
                      <div className="h-52">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={assemblyPieData}
                              dataKey="value"
                              nameKey="name"
                              cx="50%"
                              cy="50%"
                              innerRadius={45}
                              outerRadius={72}
                              paddingAngle={2}
                            >
                              {assemblyPieData.map((entry, idx) => (
                                <Cell key={idx} fill={entry.color} />
                              ))}
                            </Pie>
                            <Tooltip />
                            <Legend wrapperStyle={{ fontSize: '11px' }} />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="h-52 flex items-center justify-center text-xs text-muted">
                        ยังไม่มีข้อมูลเข้าแถว
                      </div>
                    )}
                  </div>

                  {/* Pie 2: Activity Status */}
                  <div className="p-4 rounded-xl border border-hairline bg-canvas">
                    <div className="text-xs font-bold text-ink mb-3">
                      สัดส่วนการเข้าร่วมคาบกิจกรรม
                    </div>
                    {activityPieData.length > 0 ? (
                      <div className="h-52">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={activityPieData}
                              dataKey="value"
                              nameKey="name"
                              cx="50%"
                              cy="50%"
                              innerRadius={45}
                              outerRadius={72}
                              paddingAngle={2}
                            >
                              {activityPieData.map((entry, idx) => (
                                <Cell key={idx} fill={entry.color} />
                              ))}
                            </Pie>
                            <Tooltip />
                            <Legend wrapperStyle={{ fontSize: '11px' }} />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="h-52 flex items-center justify-center text-xs text-muted">
                        ยังไม่มีข้อมูลคาบกิจกรรม
                      </div>
                    )}
                  </div>

                  {/* Line Chart: Check-in Time Trend */}
                  <div className="p-4 rounded-xl border border-hairline bg-canvas lg:col-span-2">
                    <div className="flex items-center justify-between mb-3">
                      <div className="text-xs font-bold text-ink">
                        แนวโน้มเวลาเช็กชื่อเข้าแถว (รายวัน)
                      </div>
                      <div className="text-[11px] text-muted">เส้นประ 08:00 น.</div>
                    </div>
                    {checkinTimeSeries.length > 0 ? (
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={checkinTimeSeries}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                            <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                            <YAxis
                              domain={['auto', 'auto']}
                              tickFormatter={(v) => formatMins(Number(v))}
                              tick={{ fontSize: 10 }}
                              width={45}
                            />
                            <Tooltip
                              formatter={(value: unknown) => [formatMins(Number(value)), 'เวลาเช็กชื่อ']}
                              labelFormatter={(lbl) => `วันที่ ${lbl}`}
                            />
                            <ReferenceLine y={480} stroke="#d97706" strokeDasharray="4 4" />
                            <Line
                              type="monotone"
                              dataKey="minutes"
                              stroke="#111111"
                              strokeWidth={2}
                              dot={{ r: 3, fill: '#111111' }}
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="h-56 flex items-center justify-center text-xs text-muted">
                        ยังไม่มีประวัติเวลาการเช็กชื่อเข้าแถว
                      </div>
                    )}
                  </div>

                  {/* Bar Chart: Day of Week Pattern */}
                  <div className="p-4 rounded-xl border border-hairline bg-canvas">
                    <div className="text-xs font-bold text-ink mb-3">
                      พฤติกรรมการเข้าแถวแยกตามวัน (จันทร์ - ศุกร์)
                    </div>
                    <div className="h-52">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={detail.assembly.byDayOfWeek}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                          <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 10 }} width={28} />
                          <Tooltip />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          <Bar dataKey="present" name="ทันเวลา" stackId="a" fill="#16a34a" />
                          <Bar dataKey="late" name="มาสาย" stackId="a" fill="#d97706" />
                          <Bar dataKey="leave" name="ลา" stackId="a" fill="#0284c7" />
                          <Bar dataKey="absent" name="ขาด" stackId="a" fill="#dc2626" />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Bar Chart: Activity Sessions by Week */}
                  <div className="p-4 rounded-xl border border-hairline bg-canvas">
                    <div className="text-xs font-bold text-ink mb-3">
                      สถิติการเข้าร่วมกิจกรรมรายสัปดาห์
                    </div>
                    {activityBarSeries.length > 0 ? (
                      <div className="h-52">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={activityBarSeries}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                            <XAxis dataKey="week" tick={{ fontSize: 10 }} />
                            <YAxis
                              domain={[0, 1]}
                              ticks={[0, 1]}
                              tickFormatter={(v) => (v === 1 ? 'เข้า' : 'ขาด')}
                              tick={{ fontSize: 10 }}
                              width={32}
                            />
                            <Tooltip
                              formatter={(value: unknown) => [
                                Number(value) === 1 ? 'เข้าร่วม' : 'ขาด',
                                'สถานะ',
                              ]}
                            />
                            <Bar dataKey="attended" name="สถานะ">
                              {activityBarSeries.map((entry, idx) => (
                                <Cell
                                  key={idx}
                                  fill={entry.attended === 1 ? '#16a34a' : '#dc2626'}
                                />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <div className="h-52 flex items-center justify-center text-xs text-muted">
                        ยังไม่มีคาบกิจกรรมในภาคเรียนนี้
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: TABLES */}
              {viewMode === 'tables' && (
                <div className="space-y-6">
                  {/* Assembly Table */}
                  <div className="border border-hairline rounded-xl overflow-hidden bg-canvas">
                    <div className="px-4 py-2.5 bg-surface-soft border-b border-hairline text-xs font-bold text-ink">
                      ประวัติการเช็กชื่อเข้าแถวหน้าเสาธง ({detail.assembly.timeline.length} วัน)
                    </div>
                    <div className="overflow-x-auto max-h-72 overflow-y-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-surface-soft text-muted sticky top-0 border-b border-hairline">
                          <tr>
                            <th className="py-2 px-3">วันที่</th>
                            <th className="py-2 px-3 text-center">วัน</th>
                            <th className="py-2 px-3 text-center">สถานะ</th>
                            <th className="py-2 px-3 text-center">เวลาเช็ก</th>
                            <th className="py-2 px-3">จุดเช็ก</th>
                            <th className="py-2 px-3">หมายเหตุ</th>
                            <th className="py-2 px-3 text-center">รูป</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-hairline-soft">
                          {detail.assembly.timeline
                            .slice()
                            .reverse()
                            .map((row) => {
                              const st = STATUS_BADGE[row.status] || {
                                label: row.status,
                                cls: 'bg-surface-soft text-muted border-hairline',
                              };
                              return (
                                <tr key={row.date} className="hover:bg-surface-soft/50">
                                  <td className="py-2 px-3 font-mono">{row.date}</td>
                                  <td className="py-2 px-3 text-center">{row.dayName}</td>
                                  <td className="py-2 px-3 text-center">
                                    <span
                                      className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${st.cls}`}
                                    >
                                      {st.label}
                                    </span>
                                  </td>
                                  <td className="py-2 px-3 text-center font-mono">
                                    {row.checkInTimeStr}
                                  </td>
                                  <td className="py-2 px-3 text-muted">{row.matched_location}</td>
                                  <td className="py-2 px-3 text-muted">{row.remark || '-'}</td>
                                  <td className="py-2 px-3 text-center">
                                    {row.photo_path ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const idx = detail.assembly.photos.findIndex(
                                            (p) => p.photo_path === row.photo_path
                                          );
                                          setLightboxIndex(idx >= 0 ? idx : 0);
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-hairline hover:bg-surface-card text-[11px] cursor-pointer"
                                      >
                                        <Eye size={12} />
                                        <span>ดู</span>
                                      </button>
                                    ) : (
                                      <span className="text-muted-soft">-</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          {detail.assembly.timeline.length === 0 && (
                            <tr>
                              <td colSpan={7} className="py-6 text-center text-muted">
                                ยังไม่มีข้อมูลเข้าแถว
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Activity Table */}
                  <div className="border border-hairline rounded-xl overflow-hidden bg-canvas">
                    <div className="px-4 py-2.5 bg-surface-soft border-b border-hairline text-xs font-bold text-ink">
                      ประวัติการเช็กชื่อคาบกิจกรรม ({detail.activity.timeline.length} คาบ)
                    </div>
                    <div className="overflow-x-auto max-h-72 overflow-y-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-surface-soft text-muted sticky top-0 border-b border-hairline">
                          <tr>
                            <th className="py-2 px-3 text-center">สัปดาห์</th>
                            <th className="py-2 px-3">ชื่อคาบกิจกรรม</th>
                            <th className="py-2 px-3">วันที่</th>
                            <th className="py-2 px-3 text-center">สถานะ</th>
                            <th className="py-2 px-3 text-center">เวลาเช็ก</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-hairline-soft">
                          {detail.activity.timeline.map((row) => (
                            <tr key={row.sessionId} className="hover:bg-surface-soft/50">
                              <td className="py-2 px-3 text-center font-mono">
                                สัปดาห์ {row.weekNumber}
                              </td>
                              <td className="py-2 px-3 font-medium text-ink">{row.title}</td>
                              <td className="py-2 px-3 font-mono text-muted">{row.date}</td>
                              <td className="py-2 px-3 text-center">
                                <span
                                  className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                    row.status === 'present'
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      : 'bg-red-50 text-red-700 border-red-200'
                                  }`}
                                >
                                  {row.status === 'present' ? 'เข้าร่วม' : 'ขาด'}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-center font-mono">
                                {row.checkInTimeStr}
                              </td>
                            </tr>
                          ))}
                          {detail.activity.timeline.length === 0 && (
                            <tr>
                              <td colSpan={5} className="py-6 text-center text-muted">
                                ยังไม่มีคาบกิจกรรมในภาคเรียนนี้
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: PHOTOS */}
              {viewMode === 'photos' && (
                <div>
                  {detail.assembly.photos.length > 0 ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                      {detail.assembly.photos.map((p, idx) => (
                        <div
                          key={idx}
                          className="border border-hairline rounded-xl overflow-hidden bg-canvas cursor-pointer group"
                          onClick={() => setLightboxIndex(idx)}
                        >
                          <div className="relative aspect-[4/3] bg-surface-soft overflow-hidden">
                            <ResilientImage
                              src={p.photo_path}
                              alt=""
                              loading="eager"
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                            />
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const ext = p.photo_path.split('.').pop()?.split('?')[0] || 'jpg';
                                downloadPhotoFile(
                                  p.photo_path,
                                  `${detail.student.student_id}_${p.date}.${ext}`
                                );
                              }}
                              className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-black/65 hover:bg-black/85 text-white cursor-pointer"
                              title="ดาวน์โหลดรูปนี้"
                            >
                              <Download size={13} />
                            </button>
                          </div>
                          <div className="p-2 text-[11px] flex items-center justify-between">
                            <span className="font-mono text-ink">{p.date}</span>
                            <span className="text-muted">
                              {STATUS_BADGE[p.status]?.label || p.status}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-12 text-center text-xs text-muted border border-dashed border-hairline rounded-xl">
                      นักศึกษาคนนี้ยังไม่มีภาพถ่ายจากการเช็กชื่อเข้าแถว
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

      {/* Multi-day Photo Gallery Lightbox */}
      {detail && lightboxIndex !== null && detail.assembly.photos.length > 0 && (
        <PhotoGalleryLightbox
          photos={detail.assembly.photos}
          initialIndex={lightboxIndex}
          studentTitle={`${detail.student.prefix || ''}${detail.student.first_name} ${detail.student.last_name}`}
          studentId={detail.student.student_id}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>,
    document.body
  );
}
