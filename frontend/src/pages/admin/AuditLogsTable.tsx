import { useState, useEffect } from 'react';
import axios from 'axios';
import {
  Search,
  RefreshCw,
  Download,
  Globe,
  Shield,
  UserCheck,
  FileText,
  MousePointerClick,
  MonitorSmartphone,
  Loader2,
} from 'lucide-react';
import Pagination from '../../components/Pagination';

interface AuditLogRow {
  id: number;
  category: string;
  action: string;
  actor_type: string;
  actor_id: string | null;
  path: string;
  method: string;
  ip_address: string;
  user_agent: string;
  device_summary: string;
  device_uuid: string | null;
  status_code: number;
  details: string;
  created_at: string;
}

const CATEGORY_META: Record<string, { label: string; cls: string }> = {
  page_visit: { label: 'เข้าชมเว็บ', cls: 'bg-surface-soft text-body border-hairline' },
  student_lookup: { label: 'เช็กสถานะตัวเอง', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  checkin: { label: 'กดเช็กชื่อ', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  petition: { label: 'ยื่นคำร้อง', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  admin_access: { label: 'เข้าหน้า Admin', cls: 'bg-purple-50 text-purple-700 border-purple-200' },
  admin_action: { label: 'คำสั่ง Admin', cls: 'bg-zinc-900 text-white border-zinc-900' },
};

function formatBangkokDateTime(iso: string): string {
  if (!iso) return '-';
  try {
    // SQLite CURRENT_TIMESTAMP is UTC 'YYYY-MM-DD HH:MM:SS'
    const normalized = iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z';
    const d = new Date(normalized);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleString('th-TH', {
      timeZone: 'Asia/Bangkok',
      year: '2-digit',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function AuditLogsTable() {
  const [loading, setLoading] = useState(true);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({
    all: 0,
    page_visit: 0,
    student_lookup: 0,
    checkin: 0,
    petition: 0,
    admin_access: 0,
    admin_action: 0,
  });

  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const fetchAuditLogs = () => {
    setLoading(true);
    axios
      .get('/api/admin/audit-logs', {
        params: { category, search: debouncedSearch, page, limit },
      })
      .then((res) => {
        setLogs(res.data?.logs || []);
        setTotal(res.data?.total || 0);
        if (res.data?.counts) setCounts(res.data.counts);
      })
      .catch((err) => console.error('Error fetching audit logs:', err))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchAuditLogs();
  }, [category, debouncedSearch, page, limit]);

  const handleExportCsv = () => {
    if (logs.length === 0) return;
    const header = 'ID,เวลา,หมวดหมู่,ประเภทผู้ใช้,รหัส,IP,อุปกรณ์,Method,Path,สถานะ HTTP,รายละเอียด\n';
    const rows = logs
      .map(
        (l) =>
          `${l.id},"${formatBangkokDateTime(l.created_at)}","${CATEGORY_META[l.category]?.label || l.category}","${l.actor_type}","${l.actor_id || ''}","${l.ip_address}","${(l.device_summary || '').replace(/"/g, '""')}","${l.method}","${l.path}",${l.status_code},"${(l.details || '').replace(/"/g, '""')}"`
      )
      .join('\n');
    const blob = new Blob(['\uFEFF' + header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit_logs_${category}_p${page}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Category KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {[
          { key: 'all', label: 'ทั้งหมด', icon: Globe, count: counts.all },
          { key: 'page_visit', label: 'เข้าออกเว็บ', icon: MousePointerClick, count: counts.page_visit },
          { key: 'student_lookup', label: 'เช็กสถานะตัวเอง', icon: UserCheck, count: counts.student_lookup },
          { key: 'checkin', label: 'กดเช็กชื่อ', icon: MonitorSmartphone, count: counts.checkin },
          { key: 'petition', label: 'ยื่นคำร้อง', icon: FileText, count: counts.petition },
          {
            key: 'admin_access',
            label: 'เข้าหน้า Admin',
            icon: Shield,
            count: (counts.admin_access || 0) + (counts.admin_action || 0),
          },
        ].map((item) => {
          const Icon = item.icon;
          const active = category === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setCategory(item.key);
                setPage(1);
              }}
              className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                active
                  ? 'border-primary bg-surface-soft'
                  : 'border-hairline bg-canvas hover:bg-surface-soft/50'
              }`}
            >
              <div className="flex items-center justify-between text-muted">
                <span className="text-[11px] font-medium truncate">{item.label}</span>
                <Icon size={13} />
              </div>
              <div className="text-lg font-bold font-mono text-ink mt-1">
                {(item.count || 0).toLocaleString()}
              </div>
            </button>
          );
        })}
      </div>

      {/* Filter & Actions */}
      <div className="p-3.5 rounded-xl border border-hairline bg-canvas flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหารหัส, IP Address, อุปกรณ์/เบราว์เซอร์, เส้นทาง URL..."
            className="w-full h-9 pl-8 pr-3 rounded-lg border border-hairline bg-surface-soft text-xs text-ink focus:outline-hidden focus:border-primary"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            className="h-9 px-2.5 rounded-lg border border-hairline bg-surface-soft text-xs text-ink"
          >
            <option value="all">ทุกเหตุการณ์</option>
            <option value="page_visit">เข้าชมเว็บ (Page Visit)</option>
            <option value="student_lookup">เช็กสถานะตัวเอง</option>
            <option value="checkin">กดเช็กชื่อ (สำเร็จ/ปฏิเสธ)</option>
            <option value="petition">ยื่นคำร้อง</option>
            <option value="admin_access">เข้าหน้า Admin / PIN</option>
            <option value="admin_action">คำสั่งจัดการของ Admin</option>
          </select>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={logs.length === 0}
            className="h-9 px-3 rounded-lg border border-hairline bg-canvas hover:bg-surface-soft text-xs font-semibold text-ink inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Download size={13} />
            <span>CSV</span>
          </button>

          <button
            type="button"
            onClick={fetchAuditLogs}
            className="h-9 px-3 rounded-lg border border-hairline bg-canvas hover:bg-surface-soft text-xs font-semibold text-ink inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {/* Responsive Data Table */}
      <div className="border border-hairline rounded-xl bg-canvas overflow-hidden">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-muted">
            <Loader2 size={24} className="animate-spin" />
            <span className="text-xs">กำลังโหลดบันทึกระบบ...</span>
          </div>
        ) : logs.length === 0 ? (
          <div className="py-14 text-center text-xs text-muted">ไม่พบข้อมูลบันทึกตามเงื่อนไขที่เลือก</div>
        ) : (
          <>
            {/* Desktop Data Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-surface-soft text-muted border-b border-hairline">
                  <tr>
                    <th className="py-2.5 px-3 whitespace-nowrap">เวลา (ไทย)</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">หมวดหมู่</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">ผู้ใช้ / รหัส</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">IP & อุปกรณ์</th>
                    <th className="py-2.5 px-3">รายละเอียด / เส้นทาง</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap">HTTP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline-soft">
                  {logs.map((row) => {
                    const meta = CATEGORY_META[row.category] || {
                      label: row.category,
                      cls: 'bg-surface-soft text-muted border-hairline',
                    };
                    const statusCls =
                      row.status_code >= 400
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200';
                    return (
                      <tr key={row.id} className="hover:bg-surface-soft/50">
                        <td className="py-2.5 px-3 font-mono text-[11px] text-muted whitespace-nowrap">
                          {formatBangkokDateTime(row.created_at)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${meta.cls}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-mono font-semibold text-ink">
                            {row.actor_id || row.actor_type}
                          </div>
                          {row.device_uuid && (
                            <div className="text-[10px] font-mono text-muted-soft truncate max-w-[120px]">
                              {row.device_uuid}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-mono text-[11px] text-ink">{row.ip_address || '-'}</div>
                          <div className="text-[10px] text-muted truncate max-w-[180px]" title={row.user_agent}>
                            {row.device_summary || '-'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-ink font-medium">{row.details || row.action}</div>
                          <div className="text-[10px] font-mono text-muted truncate max-w-[260px]">
                            {row.method} {row.path}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-bold ${statusCls}`}>
                            {row.status_code}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-hairline-soft">
              {logs.map((row) => {
                const meta = CATEGORY_META[row.category] || {
                  label: row.category,
                  cls: 'bg-surface-soft text-muted border-hairline',
                };
                return (
                  <div key={row.id} className="p-3.5 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${meta.cls}`}>
                        {meta.label}
                      </span>
                      <span className="font-mono text-[10px] text-muted">
                        {formatBangkokDateTime(row.created_at)}
                      </span>
                    </div>
                    <div className="font-medium text-ink">{row.details || row.action}</div>
                    <div className="text-[11px] text-muted flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-mono">
                        {row.actor_id || row.actor_type} • {row.ip_address || '-'}
                      </span>
                      <span>{row.device_summary}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Pagination */}
      {total > 0 && (
        <Pagination
          currentPage={page}
          totalPages={Math.max(1, Math.ceil(total / limit))}
          totalItems={total}
          pageSize={limit}
          onPageChange={setPage}
          onPageSizeChange={setLimit}
          pageSizeOptions={[50, 100, 200]}
        />
      )}
    </div>
  );
}
