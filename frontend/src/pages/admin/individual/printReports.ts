export interface IndividualStudentRow {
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
  latest_photo: string | null;
  latest_photo_date: string | null;
  assembly: {
    totalDays: number;
    present: number;
    late: number;
    leave: number;
    absent: number;
    exempted: number;
    rate: number;
    isPass: boolean;
  };
  activity: {
    totalSessions: number;
    present: number;
    absent: number;
    rate: number;
    isPass: boolean;
  };
  overall: {
    totalEvents: number;
    attendedEvents: number;
    rate: number;
    hasAnyCheckin: boolean;
  };
}

export interface StudentEdaDetail {
  student: {
    id: number;
    student_id: string;
    prefix?: string;
    first_name: string;
    last_name: string;
    level?: string;
    year?: string;
    major_name?: string;
    major_code?: string;
    room?: string;
    latest_photo?: string | null;
  };
  academic_year: string;
  term: string;
  assembly: {
    summary: {
      totalDays: number;
      present: number;
      late: number;
      leave: number;
      absent: number;
      exempted: number;
      rate: number;
      isPass: boolean;
      avgCheckinTime: string;
      earliestTime: string;
      latestTime: string;
    };
    byDayOfWeek: Array<{
      day: string;
      dayNum: number;
      present: number;
      late: number;
      leave: number;
      absent: number;
    }>;
    timeline: Array<{
      date: string;
      label: string;
      dayName: string;
      status: string;
      attended_at: string | null;
      checkInMinutes: number | null;
      checkInTimeStr: string;
      matched_location: string;
      photo_path: string | null;
      remark: string;
    }>;
    photos: Array<{
      date: string;
      attended_at: string;
      photo_path: string;
      status: string;
      matched_location: string;
    }>;
  };
  activity: {
    summary: {
      totalSessions: number;
      present: number;
      absent: number;
      rate: number;
      isPass: boolean;
    };
    timeline: Array<{
      sessionId: number;
      weekNumber: number;
      title: string;
      date: string;
      status: string;
      attended_at: string | null;
      checkInTimeStr: string;
    }>;
  };
  combined: {
    totalEvents: number;
    attendedEvents: number;
    overallRate: number;
  };
}

function escapeHtml(str: string | null | undefined): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const statusLabelMap: Record<string, string> = {
  present: 'ทันเวลา',
  late: 'มาสาย',
  leave: 'ลา',
  absent: 'ขาด',
  exempted: 'ยกเว้น/สลับวัน',
};

const basePrintStyles = `
  @import url('https://fonts.googleapis.com/css2?family=Sarabun:wght@400;500;600;700&display=swap');
  * { box-sizing: border-box; }
  body {
    font-family: 'Sarabun', sans-serif;
    color: #111827;
    background: #ffffff;
    margin: 0;
    padding: 20px;
    font-size: 12px;
    line-height: 1.45;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #111827;
    padding-bottom: 12px;
    margin-bottom: 16px;
  }
  .header h1 { margin: 0; font-size: 18px; font-weight: 700; }
  .header p { margin: 3px 0 0 0; font-size: 12px; color: #4b5563; }
  .meta-right { text-align: right; font-size: 11px; color: #4b5563; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 8px;
    font-size: 11px;
  }
  th, td {
    border: 1px solid #d1d5db;
    padding: 6px 8px;
    text-align: left;
  }
  th {
    background-color: #f3f4f6;
    font-weight: 700;
    color: #111827;
  }
  tr:nth-child(even) td { background-color: #f9fafb; }
  .text-center { text-align: center; }
  .text-right { text-align: right; }
  .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 10px;
    font-weight: 600;
  }
  .badge-pass { background: #dcfce7; color: #166534; }
  .badge-fail { background: #fee2e2; color: #991b1b; }
  .badge-warn { background: #fef3c7; color: #92400e; }
  .badge-muted { background: #f3f4f6; color: #4b5563; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 16px;
  }
  .kpi-box {
    border: 1px solid #e5e7eb;
    border-radius: 6px;
    padding: 8px 10px;
    background: #fafafa;
  }
  .kpi-label { font-size: 10px; color: #6b7280; }
  .kpi-value { font-size: 16px; font-weight: 700; margin-top: 2px; }
  .section-title {
    font-size: 13px;
    font-weight: 700;
    margin: 16px 0 6px 0;
    padding-bottom: 4px;
    border-bottom: 1px solid #e5e7eb;
  }
  .footer-sign {
    margin-top: 32px;
    display: flex;
    justify-content: flex-end;
    font-size: 11px;
  }
  .sign-box { text-align: center; width: 220px; }
  @media print {
    body { padding: 0; }
    th { background-color: #f3f4f6 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .badge { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    tr { page-break-inside: avoid; }
    .page-break { page-break-before: always; }
  }
`;

export function printAllStudentsReport(
  students: IndividualStudentRow[],
  academicYear: string,
  term: string,
  filterSummary: string
) {
  const win = window.open('', '_blank', 'width=1024,height=768');
  if (!win) {
    alert('กรุณาอนุญาตป๊อปอัป (Pop-up) เพื่อพิมพ์รายงาน PDF');
    return;
  }

  const nowStr = new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });
  const avgAssembly = students.length
    ? Math.round(students.reduce((s, x) => s + x.assembly.rate, 0) / students.length)
    : 0;
  const avgActivity = students.length
    ? Math.round(students.reduce((s, x) => s + x.activity.rate, 0) / students.length)
    : 0;
  const passCount = students.filter(s => s.assembly.isPass && s.activity.isPass).length;

  const rowsHtml = students
    .map((s, idx) => {
      const fullName = `${escapeHtml(s.prefix)}${escapeHtml(s.first_name)} ${escapeHtml(s.last_name)}`;
      const groupStr = `${escapeHtml(s.level)} ${escapeHtml(s.year)} ${escapeHtml(s.major_name)} ห้อง ${escapeHtml(s.room)}`;
      return `
        <tr>
          <td class="text-center">${idx + 1}</td>
          <td class="font-mono">${escapeHtml(s.student_id)}</td>
          <td>${fullName}</td>
          <td>${groupStr}</td>
          <td class="text-center">${s.assembly.present}</td>
          <td class="text-center">${s.assembly.late}</td>
          <td class="text-center">${s.assembly.leave}</td>
          <td class="text-center">${s.assembly.absent}</td>
          <td class="text-center font-mono">${s.assembly.rate}%</td>
          <td class="text-center">${s.activity.present}/${s.activity.totalSessions}</td>
          <td class="text-center font-mono">${s.activity.rate}%</td>
          <td class="text-center">
            <span class="badge ${s.overall.rate >= 80 ? 'badge-pass' : 'badge-fail'}">${s.overall.rate}%</span>
          </td>
        </tr>
      `;
    })
    .join('');

  const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <title>รายงานสรุปนักศึกษารายบุคคล - ปีการศึกษา ${escapeHtml(academicYear)}/${escapeHtml(term)}</title>
  <style>${basePrintStyles}</style>
</head>
<body>
  <div class="header">
    <div>
      <h1>รายงานสรุปการเข้าแถวและกิจกรรมนักศึกษารายบุคคล</h1>
      <p>ปีการศึกษา ${escapeHtml(academicYear)} ภาคเรียนที่ ${escapeHtml(term)} • ${escapeHtml(filterSummary || 'ข้อมูลทั้งหมด')}</p>
    </div>
    <div class="meta-right">
      <div>จำนวนนักศึกษา: <strong>${students.length}</strong> คน</div>
      <div>พิมพ์เมื่อ: ${escapeHtml(nowStr)}</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-box">
      <div class="kpi-label">จำนวนนักศึกษาในรายงาน</div>
      <div class="kpi-value">${students.length} คน</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">ผ่านเกณฑ์ทั้ง 2 ระบบ (&ge;80%)</div>
      <div class="kpi-value">${passCount} คน</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">เฉลี่ยเข้าแถวหน้าเสาธง</div>
      <div class="kpi-value">${avgAssembly}%</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">เฉลี่ยเข้าคาบกิจกรรม</div>
      <div class="kpi-value">${avgActivity}%</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th class="text-center" rowspan="2">#</th>
        <th rowspan="2">รหัสนักศึกษา</th>
        <th rowspan="2">ชื่อ - นามสกุล</th>
        <th rowspan="2">กลุ่มเรียน / ห้อง</th>
        <th class="text-center" colspan="5">เข้าแถวหน้าเสาธง (วัน)</th>
        <th class="text-center" colspan="2">คาบกิจกรรม</th>
        <th class="text-center" rowspan="2">ภาพรวม</th>
      </tr>
      <tr>
        <th class="text-center">มา</th>
        <th class="text-center">สาย</th>
        <th class="text-center">ลา</th>
        <th class="text-center">ขาด</th>
        <th class="text-center">%</th>
        <th class="text-center">เข้า/รวม</th>
        <th class="text-center">%</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="12" class="text-center">ไม่มีข้อมูลนักศึกษาตามเงื่อนไขที่เลือก</td></tr>'}
    </tbody>
  </table>

  <div class="footer-sign">
    <div class="sign-box">
      <p>ลงชื่อ .......................................................</p>
      <p>( อาจารย์ผู้รับผิดชอบ / งานกิจกรรมนักศึกษา )</p>
    </div>
  </div>
</body>
</html>`;

  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 400);
}

export function printIndividualStudentReport(detail: StudentEdaDetail) {
  const win = window.open('', '_blank', 'width=960,height=768');
  if (!win) {
    alert('กรุณาอนุญาตป๊อปอัป (Pop-up) เพื่อพิมพ์รายงาน PDF');
    return;
  }

  const s = detail.student;
  const fullName = `${escapeHtml(s.prefix)}${escapeHtml(s.first_name)} ${escapeHtml(s.last_name)}`;
  const nowStr = new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });
  const photoUrl = s.latest_photo ? `${window.location.origin}${s.latest_photo}` : '';

  const assemblyRows = detail.assembly.timeline
    .slice()
    .reverse()
    .map((item, idx) => {
      const badgeCls =
        item.status === 'present'
          ? 'badge-pass'
          : item.status === 'late'
          ? 'badge-warn'
          : item.status === 'absent'
          ? 'badge-fail'
          : 'badge-muted';
      return `
        <tr>
          <td class="text-center">${idx + 1}</td>
          <td class="font-mono">${escapeHtml(item.date)}</td>
          <td class="text-center">${escapeHtml(item.dayName)}</td>
          <td class="text-center"><span class="badge ${badgeCls}">${escapeHtml(statusLabelMap[item.status] || item.status)}</span></td>
          <td class="text-center font-mono">${escapeHtml(item.checkInTimeStr)}</td>
          <td>${escapeHtml(item.matched_location)}</td>
          <td>${escapeHtml(item.remark || '-')}</td>
        </tr>
      `;
    })
    .join('');

  const activityRows = detail.activity.timeline
    .map((item, idx) => {
      const badgeCls = item.status === 'present' ? 'badge-pass' : 'badge-fail';
      return `
        <tr>
          <td class="text-center">${idx + 1}</td>
          <td class="text-center">สัปดาห์ที่ ${item.weekNumber}</td>
          <td>${escapeHtml(item.title)}</td>
          <td class="font-mono">${escapeHtml(item.date)}</td>
          <td class="text-center"><span class="badge ${badgeCls}">${item.status === 'present' ? 'เข้าร่วม' : 'ขาด'}</span></td>
          <td class="text-center font-mono">${escapeHtml(item.checkInTimeStr)}</td>
        </tr>
      `;
    })
    .join('');

  const html = `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <title>รายงานรายบุคคล - ${escapeHtml(s.student_id)} ${fullName}</title>
  <style>
    ${basePrintStyles}
    .profile-card {
      display: flex;
      gap: 16px;
      align-items: center;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 16px;
      background: #f9fafb;
    }
    .profile-photo {
      width: 90px;
      height: 110px;
      object-fit: cover;
      border-radius: 6px;
      border: 1px solid #d1d5db;
      background: #e5e7eb;
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>รายงานสรุปสถิติรายบุคคล (เข้าแถวและกิจกรรม)</h1>
      <p>ปีการศึกษา ${escapeHtml(detail.academic_year)} ภาคเรียนที่ ${escapeHtml(detail.term)}</p>
    </div>
    <div class="meta-right">
      <div>พิมพ์เมื่อ: ${escapeHtml(nowStr)}</div>
    </div>
  </div>

  <div class="profile-card">
    ${photoUrl ? `<img src="${escapeHtml(photoUrl)}" class="profile-photo" alt="Student Photo" />` : ''}
    <div>
      <div style="font-size: 16px; font-weight: 700;">${fullName}</div>
      <div style="margin-top: 4px;">รหัสนักศึกษา: <strong class="font-mono">${escapeHtml(s.student_id)}</strong></div>
      <div style="margin-top: 2px;">ระดับชั้น/สาขา: ${escapeHtml(s.level)} ปี ${escapeHtml(s.year)} • ${escapeHtml(s.major_name)} • ห้อง ${escapeHtml(s.room)}</div>
      <div style="margin-top: 4px;">
        เวลาเข้าแถวเฉลี่ย: <strong class="font-mono">${escapeHtml(detail.assembly.summary.avgCheckinTime)}</strong>
        (เร็วสุด ${escapeHtml(detail.assembly.summary.earliestTime)} / ช้าสุด ${escapeHtml(detail.assembly.summary.latestTime)})
      </div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-box">
      <div class="kpi-label">เข้าแถวหน้าเสาธง</div>
      <div class="kpi-value">${detail.assembly.summary.rate}% (${detail.assembly.summary.present + detail.assembly.summary.late}/${detail.assembly.summary.totalDays} วัน)</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">มา / สาย / ลา / ขาด</div>
      <div class="kpi-value" style="font-size: 13px;">${detail.assembly.summary.present} / ${detail.assembly.summary.late} / ${detail.assembly.summary.leave} / ${detail.assembly.summary.absent}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">คาบกิจกรรม</div>
      <div class="kpi-value">${detail.activity.summary.rate}% (${detail.activity.summary.present}/${detail.activity.summary.totalSessions} คาบ)</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">อัตราการเข้าร่วมรวม</div>
      <div class="kpi-value">${detail.combined.overallRate}%</div>
    </div>
  </div>

  <div class="section-title">ประวัติการเช็กชื่อเข้าแถวหน้าเสาธง (${detail.assembly.timeline.length} รายการ)</div>
  <table>
    <thead>
      <tr>
        <th class="text-center">#</th>
        <th>วันที่</th>
        <th class="text-center">วัน</th>
        <th class="text-center">สถานะ</th>
        <th class="text-center">เวลาเช็ก</th>
        <th>จุดเช็ก</th>
        <th>หมายเหตุ</th>
      </tr>
    </thead>
    <tbody>
      ${assemblyRows || '<tr><td colspan="7" class="text-center">ยังไม่มีข้อมูลเข้าแถว</td></tr>'}
    </tbody>
  </table>

  <div class="section-title">ประวัติการเช็กชื่อคาบกิจกรรม (${detail.activity.timeline.length} คาบ)</div>
  <table>
    <thead>
      <tr>
        <th class="text-center">#</th>
        <th class="text-center">สัปดาห์</th>
        <th>ชื่อคาบกิจกรรม</th>
        <th>วันที่</th>
        <th class="text-center">สถานะ</th>
        <th class="text-center">เวลาเช็ก</th>
      </tr>
    </thead>
    <tbody>
      ${activityRows || '<tr><td colspan="6" class="text-center">ยังไม่มีคาบกิจกรรม</td></tr>'}
    </tbody>
  </table>

  <div class="footer-sign">
    <div class="sign-box">
      <p>ลงชื่อ .......................................................</p>
      <p>( อาจารย์ผู้รับผิดชอบ / อาจารย์ที่ปรึกษา )</p>
    </div>
  </div>
</body>
</html>`;

  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 400);
}
