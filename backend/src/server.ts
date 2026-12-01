import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import multer from 'multer';
import { google } from 'googleapis';
import db from './db';

// Load environment variables from root workspace .env
dotenv.config({ path: path.join(__dirname, '../../.env') });

const app = express();
const PORT = process.env.BACKEND_PORT || process.env.PORT || 5000;

const allowedOrigins = process.env.ALLOWED_ORIGINS 
  ? process.env.ALLOWED_ORIGINS.split(',') 
  : [];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, curl, or same-origin requests)
    if (!origin) return callback(null, true);
    // Allow local development origins and configured domains
    if (
      origin.startsWith('http://localhost:') || 
      origin.startsWith('http://127.0.0.1:') || 
      allowedOrigins.includes(origin)
    ) {
      return callback(null, true);
    }
    callback(null, false);
  }
}));
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// In-memory tracker for rate limiting admin PIN verification attempts
interface FailedAttemptEntry {
  count: number;
  resetTime: number;
}
const failedAttempts = new Map<string, FailedAttemptEntry>();

function isRateLimited(ip: string, windowMs: number, max: number): boolean {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (entry && now < entry.resetTime && entry.count >= max) {
    return true;
  }
  return false;
}

function recordFailedAttempt(ip: string, windowMs: number) {
  const now = Date.now();
  let entry = failedAttempts.get(ip);
  if (!entry || now > entry.resetTime) {
    entry = { count: 0, resetTime: now + windowMs };
  }
  entry.count++;
  failedAttempts.set(ip, entry);
}

function clearFailedAttempts(ip: string) {
  failedAttempts.delete(ip);
}

// Timing-safe string comparison helper to prevent timing attacks
function safeCompare(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) {
      // Perform a dummy timingSafeEqual to avoid leaking length info via response time
      crypto.timingSafeEqual(bufA, bufA);
      return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

// Admin API Authentication Middleware
app.use((req, res, next) => {
  const path = req.path;
  const method = req.method;
  const ADMIN_PIN = process.env.ADMIN_PIN || '250669';

  // Get client IP address
  let ip = '';
  const xForwardedFor = req.headers['x-forwarded-for'];
  if (xForwardedFor) {
    const list = typeof xForwardedFor === 'string' ? xForwardedFor.split(',') : xForwardedFor[0].split(',');
    ip = list[0].trim();
  } else {
    ip = req.socket.remoteAddress || '';
  }

  const isAdminPath = 
    path.startsWith('/api/admin/') ||
    path.startsWith('/api/settings') ||
    path.startsWith('/api/systemlogs') ||
    path.startsWith('/api/academic-years') ||
    path.startsWith('/api/backup/') ||
    path === '/api/attendance-heatmap' ||
    path === '/api/attendances/update-status-remark' ||
    (path.startsWith('/api/attendances/session/') && !path.includes('/device/')) ||
    (path.startsWith('/api/attendances/') && (method === 'PUT' || method === 'DELETE')) ||
    path === '/api/attendances/recent' ||
    (path.startsWith('/api/sessions') && method !== 'GET') ||
    (path === '/api/students' || (path.startsWith('/api/students/') && method !== 'GET')) ||
    (path.startsWith('/api/majors') && method !== 'GET') ||
    path.startsWith('/api/device-registrations') ||
    (path.startsWith('/api/attendance-rejections') && !path.endsWith('/log-attempt')) ||
    path.startsWith('/api/assembly/settings') ||
    path.startsWith('/api/assembly/override') ||
    (path.startsWith('/api/assembly/holidays') && method !== 'GET') ||
    path.startsWith('/api/assembly/dashboard-summary') ||
    path.startsWith('/api/assembly/attendance-daily') ||
    path.startsWith('/api/assembly/attendance-matrix') ||
    path.startsWith('/api/assembly/update-status') ||
    path.startsWith('/api/assembly/systemlogs') ||
    path.startsWith('/api/assembly/rejections') ||
    path.startsWith('/api/assembly/report-export');

  if (isAdminPath) {
    const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
    const MAX_ATTEMPTS = 5;

    if (isRateLimited(ip, WINDOW_MS, MAX_ATTEMPTS)) {
      writeAuditLog({
        category: 'admin_access',
        action: 'ADMIN_PIN_RATE_LIMITED',
        actor_type: 'guest',
        path,
        method,
        ip_address: ip,
        user_agent: req.headers['user-agent'] || '',
        status_code: 429,
        details: `Blocked admin access due to too many failed PIN attempts`
      });
      return res.status(429).json({ error: 'มีการพยายามเข้าสู่ระบบผิดพลาดมากเกินไป กรุณาลองใหม่อีกครั้งใน 15 นาที' });
    }

    const pin = req.header('X-Admin-Pin');
    if (!pin || !safeCompare(pin, ADMIN_PIN)) {
      recordFailedAttempt(ip, WINDOW_MS);
      writeAuditLog({
        category: 'admin_access',
        action: 'ADMIN_PIN_FAILED',
        actor_type: 'guest',
        path,
        method,
        ip_address: ip,
        user_agent: req.headers['user-agent'] || '',
        status_code: 401,
        details: `Invalid Admin PIN attempt on ${method} ${path}`
      });
      return res.status(401).json({ error: 'ไม่พบสิทธิ์การใช้งานของแอดมินหรือรหัส PIN ไม่ถูกต้อง' });
    }

    // Success: reset attempts
    clearFailedAttempts(ip);
  }

  // Non-blocking comprehensive audit trail hook
  res.on('finish', () => {
    try {
      const ua = String(req.headers['user-agent'] || '');
      const statusCode = res.statusCode;

      if (path === '/api/auth/verify' && method === 'POST') {
        writeAuditLog({
          category: 'admin_access',
          action: statusCode === 200 ? 'ADMIN_LOGIN_SUCCESS' : 'ADMIN_LOGIN_FAILED',
          actor_type: statusCode === 200 ? 'admin' : 'guest',
          actor_id: statusCode === 200 ? 'admin' : null,
          path,
          method,
          ip_address: ip,
          user_agent: ua,
          status_code: statusCode,
          details: statusCode === 200 ? 'เข้าสู่ระบบผู้ดูแล (PIN ถูกต้อง)' : 'พยายามเข้าสู่ระบบผู้ดูแล (PIN ไม่ถูกต้อง)'
        });
        return;
      }

      if (isAdminPath && method !== 'GET') {
        writeAuditLog({
          category: 'admin_action',
          action: `${method} ${path}`,
          actor_type: 'admin',
          actor_id: 'admin',
          path,
          method,
          ip_address: ip,
          user_agent: ua,
          status_code: statusCode,
          details: `Admin executed ${method} ${path}`
        });
        return;
      }

      if (
        method === 'GET' &&
        (path.startsWith('/api/attendances/student/') ||
          path.startsWith('/api/assembly/student-summary/') ||
          path.startsWith('/api/petitions/student/'))
      ) {
        const sid = path.split('/').pop() || '';
        const modeLabel = path.includes('assembly') ? 'เข้าแถว' : path.includes('petitions') ? 'คำร้อง' : 'กิจกรรม';
        writeAuditLog({
          category: 'student_lookup',
          action: `CHECK_OWN_STATUS_${modeLabel.toUpperCase()}`,
          actor_type: 'student',
          actor_id: sid,
          path,
          method,
          ip_address: ip,
          user_agent: ua,
          status_code: statusCode,
          details: `นักศึกษา ${sid} ตรวจสอบสถานะ (${modeLabel})`
        });
        return;
      }

      if (method === 'POST' && (path === '/api/attendances' || path === '/api/assembly/checkin')) {
        const sid = String(req.body?.student_id || '').trim() || null;
        const devUuid = String(req.body?.device_uuid || '').trim() || null;
        const kind = path === '/api/assembly/checkin' ? 'เข้าแถวหน้าเสาธง' : 'คาบกิจกรรม';
        writeAuditLog({
          category: 'checkin',
          action: statusCode < 400 ? 'CHECKIN_SUCCESS' : 'CHECKIN_REJECTED',
          actor_type: 'student',
          actor_id: sid,
          path,
          method,
          ip_address: ip,
          user_agent: ua,
          device_uuid: devUuid,
          status_code: statusCode,
          details: `${kind}: ${sid || '-'} (${statusCode < 400 ? 'สำเร็จ' : 'ไม่ผ่าน/ถูกปฏิเสธ'})`
        });
        return;
      }

      if (method === 'POST' && path === '/api/petitions') {
        const sid = String(req.body?.student_id || '').trim() || null;
        writeAuditLog({
          category: 'petition',
          action: statusCode < 400 ? 'PETITION_SUBMITTED' : 'PETITION_FAILED',
          actor_type: 'student',
          actor_id: sid,
          path,
          method,
          ip_address: ip,
          user_agent: ua,
          status_code: statusCode,
          details: `นักศึกษา ${sid || '-'} ยื่นคำร้อง (${req.body?.petition_type || '-'})`
        });
      }
    } catch {
      // Never affect response
    }
  });

  next();
});

function parseDeviceSummary(ua: string): string {
  if (!ua) return 'Unknown';
  let os = 'Other';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Line\//i.test(ua)) browser = 'LINE In-App';
  else if (/FBAN|FBAV/i.test(ua)) browser = 'Facebook In-App';
  else if (/Edg/i.test(ua)) browser = 'Edge';
  else if (/Chrome|CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';
  else if (/Firefox/i.test(ua)) browser = 'Firefox';
  else if (/curl/i.test(ua)) browser = 'curl';

  const formFactor = /Mobile|Android|iPhone|iPad/i.test(ua) ? 'Mobile' : 'Desktop';
  return `${os} • ${browser} (${formFactor})`;
}

function writeAuditLog(entry: {
  category: string;
  action: string;
  actor_type?: string;
  actor_id?: string | null;
  path?: string;
  method?: string;
  ip_address?: string;
  user_agent?: string;
  device_uuid?: string | null;
  status_code?: number;
  details?: string;
}) {
  setImmediate(() => {
    try {
      const ua = String(entry.user_agent || '').slice(0, 500);
      const deviceSummary = parseDeviceSummary(ua);
      db.prepare(`
        INSERT INTO audit_logs (
          category, action, actor_type, actor_id, path, method,
          ip_address, user_agent, device_summary, device_uuid, status_code, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        entry.category,
        entry.action,
        entry.actor_type || 'guest',
        entry.actor_id || null,
        entry.path || '',
        entry.method || 'GET',
        entry.ip_address || '',
        ua,
        deviceSummary,
        entry.device_uuid || null,
        entry.status_code ?? 200,
        entry.details || ''
      );
    } catch {
      // Never crash live server on audit log write
    }
  });
}

function getBangkokISOString(date: Date): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  
  const parts = formatter.formatToParts(date);
  const partMap: { [key: string]: string } = {};
  parts.forEach(p => {
    partMap[p.type] = p.value;
  });
  
  return `${partMap.year}-${partMap.month}-${partMap.day}T${partMap.hour}:${partMap.minute}:${partMap.second}+07:00`;
}

function getBangkokHourAndMinute(date: Date): { hour: number; minute: number } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(date);
  const partMap: { [key: string]: string } = {};
  parts.forEach(p => {
    partMap[p.type] = p.value;
  });
  return {
    hour: parseInt(partMap.hour, 10) || 0,
    minute: parseInt(partMap.minute, 10) || 0
  };
}

function getGenderFromPrefix(prefix: string = ''): 'male' | 'female' {
  const p = prefix.trim();
  if (p === 'นาย' || p === 'เด็กชาย' || p === 'ด.ช.' || p === 'ด.ช') {
    return 'male';
  }
  return 'female';
}

function getActiveSettings(): { academic_year: string; term: string } {
  try {
    const settings = db.prepare('SELECT academic_year, term FROM settings WHERE id = 1').get() as { academic_year: string, term: string } | undefined;
    return settings || { academic_year: '2569', term: '1' };
  } catch (e) {
    return { academic_year: '2569', term: '1' };
  }
}

// Helper to get Thai time from API with local offset fallback
async function getThaiTimeISO(): Promise<string> {
  // 1. Try timeapi.io
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const res = await fetch('https://timeapi.io/api/Time/current/zone?timeZone=Asia/Bangkok', { signal: controller.signal });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json() as any;
      if (data && data.dateTime) {
        const iso = data.dateTime.split('.')[0];
        return `${iso}+07:00`;
      }
    }
  } catch (err: any) {
    console.warn('timeapi.io failed:', err.message || err);
  }

  // 2. Try worldtimeapi.org
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const res = await fetch('https://worldtimeapi.org/api/timezone/Asia/Bangkok', { signal: controller.signal });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json() as any;
      if (data && data.datetime) {
        return data.datetime;
      }
    }
  } catch (err: any) {
    console.warn('worldtimeapi.org failed:', err.message || err);
  }

  // 3. Try fetching Google Date Header (extremely reliable fallback for synchronized atomic clock)
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const res = await fetch('https://www.google.com', { method: 'HEAD', signal: controller.signal });
    clearTimeout(timeoutId);
    const dateHeader = res.headers.get('date');
    if (dateHeader) {
      const gmtTime = new Date(dateHeader);
      if (!isNaN(gmtTime.getTime())) {
        return getBangkokISOString(gmtTime);
      }
    }
  } catch (err: any) {
    console.warn('Google Date header sync failed:', err.message || err);
  }

  // 4. Final fallback to local system time (adjusted to UTC+7 using Bangkok timezone helper)
  return getBangkokISOString(new Date());
}

let cachedSheetsClient: any = null;
let cachedCredentialsJson = '';

function getSheetsClient(credentialsJson: string): any {
  if (cachedSheetsClient && cachedCredentialsJson === credentialsJson) {
    return cachedSheetsClient;
  }
  try {
    const credentials = JSON.parse(credentialsJson);
    if (credentials.private_key) {
      credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
    }
    const auth = google.auth.fromJSON(credentials) as any;
    auth.scopes = ['https://www.googleapis.com/auth/spreadsheets'];
    cachedSheetsClient = google.sheets({ version: 'v4', auth: auth as any });
    cachedCredentialsJson = credentialsJson;
    return cachedSheetsClient;
  } catch (err) {
    console.error('Failed to initialize Google Sheets client:', err);
    throw err;
  }
}

// Helper function to sync attendance row to Google Sheets
async function syncToGoogleSheets(
  session: { week_number: number; title: string; academic_year?: string; term?: string }, 
  attendance: { student_id: string; prefix?: string; first_name: string; last_name: string; class_year: string; major_code: string; room: string; attended_at?: string; level?: string; year?: string; major_name?: string }
) {
  try {
    const stmt = db.prepare('SELECT * FROM settings WHERE id = 1');
    const settings = stmt.get() as { sheet_id: string; credentials_json: string } | undefined;

    if (!settings || !settings.sheet_id || !settings.credentials_json) {
      console.log('Google Sheets sync skipped: settings not fully configured.');
      return;
    }

    const rawSheetId = settings.sheet_id;
    const sheetIdMatch = rawSheetId.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    const sheetId = sheetIdMatch ? sheetIdMatch[1] : rawSheetId.trim();

    const sheets = getSheetsClient(settings.credentials_json);
    
    // Check if sheet already has header row (row 1)
    let hasHeaders = false;
    try {
      const checkRes = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId,
        range: 'A1:N1'
      });
      if (checkRes.data.values && checkRes.data.values.length > 0) {
        hasHeaders = true;
      }
    } catch (err: any) {
      console.log('Determined sheet is empty or check failed, writing headers. Error:', err.message || err);
    }

    const values = [];
    if (!hasHeaders) {
      values.push([
        'ปีการศึกษา',
        'เทอม',
        'ระดับชั้น',
        'ชั้นปี',
        'ชื่อย่อสาขา',
        'ชื่อเต็มสาขา',
        'กลุ่ม',
        'สัปดาห์ที่',
        'หัวข้อกิจกรรม',
        'รหัสนักศึกษา',
        'คำนำหน้า',
        'ชื่อจริง',
        'นามสกุล',
        'เวลาเช็กชื่อ'
      ]);
    }

    values.push([
      session.academic_year || '2569',
      session.term || '1',
      attendance.level || 'ปวช',
      attendance.year || attendance.class_year || '1',
      attendance.major_code,
      attendance.major_name || 'เทคนิคคอมพิวเตอร์',
      attendance.room,
      session.week_number,
      session.title,
      attendance.student_id,
      attendance.prefix || '',
      attendance.first_name,
      attendance.last_name,
      new Date(attendance.attended_at || new Date()).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })
    ]);

    await sheets.spreadsheets.values.append({
      spreadsheetId: sheetId,
      range: 'A:N',
      valueInputOption: 'USER_ENTERED',
      requestBody: { values }
    });

    console.log(`Successfully synced check-in for student ${attendance.student_id} to Google Sheet.`);
  } catch (error) {
    console.error('Failed to sync to Google Sheets:', error);
  }
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'API is running' });
});

app.post('/api/auth/verify', (req, res) => {
  const { pin } = req.body;
  const ADMIN_PIN = process.env.ADMIN_PIN || '250669';

  // Get client IP address
  let ip = '';
  const xForwardedFor = req.headers['x-forwarded-for'];
  if (xForwardedFor) {
    const list = typeof xForwardedFor === 'string' ? xForwardedFor.split(',') : xForwardedFor[0].split(',');
    ip = list[0].trim();
  } else {
    ip = req.socket.remoteAddress || '';
  }

  const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
  const MAX_ATTEMPTS = 5;

  if (isRateLimited(ip, WINDOW_MS, MAX_ATTEMPTS)) {
    return res.status(429).json({ error: 'มีการพยายามเข้าสู่ระบบผิดพลาดมากเกินไป กรุณาลองใหม่อีกครั้งใน 15 นาที' });
  }

  if (!pin) {
    return res.status(400).json({ error: 'กรุณากรอกรหัส PIN' });
  }

  if (safeCompare(pin, ADMIN_PIN)) {
    clearFailedAttempts(ip);
    res.json({ success: true });
  } else {
    recordFailedAttempt(ip, WINDOW_MS);
    res.status(401).json({ error: 'รหัส PIN ไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง' });
  }
});

// Settings CRUD
app.get('/api/settings', (req, res) => {
  try {
    const stmt = db.prepare('SELECT * FROM settings WHERE id = 1');
    const settings = stmt.get() as any;
    res.json(settings || { sheet_id: '', credentials_json: '', academic_year: '2569', term: '1' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.get('/api/academic-years', (req, res) => {
  try {
    // Return full objects from academic_years table, merged with any years not yet in the table
    const rows = db.prepare('SELECT id, year, term, is_active FROM academic_years ORDER BY year DESC, term ASC').all() as { id: number; year: string; term: string; is_active: number }[];
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch academic years' });
  }
});

// Get active year as simple strings (used by sidebar dropdowns)
app.get('/api/academic-years/list', (req, res) => {
  try {
    const rows = db.prepare('SELECT DISTINCT year FROM academic_years ORDER BY year DESC').all() as { year: string }[];
    res.json(rows.map(r => r.year));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch academic years list' });
  }
});

// Create new academic year
app.post('/api/academic-years', (req, res) => {
  try {
    const { year, term } = req.body;
    if (!year || !/^\d{4}$/.test(year.trim())) {
      return res.status(400).json({ error: 'ปีการศึกษาต้องเป็นตัวเลข 4 หลัก' });
    }
    const termVal = term || '1';
    const result = db.prepare('INSERT OR IGNORE INTO academic_years (year, term, is_active) VALUES (?, ?, 0)').run(year.trim(), termVal);
    if (result.changes === 0) {
      return res.status(409).json({ error: `ปีการศึกษา ${year} เทอม ${termVal} มีอยู่ในระบบแล้ว` });
    }
    const inserted = db.prepare('SELECT id, year, term, is_active FROM academic_years WHERE year = ? AND term = ?').get(year.trim(), termVal);
    res.json(inserted);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create academic year' });
  }
});

// Update (rename) an academic year
app.put('/api/academic-years/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { year, term } = req.body;
    if (!year || !/^\d{4}$/.test(year.trim())) {
      return res.status(400).json({ error: 'ปีการศึกษาต้องเป็นตัวเลข 4 หลัก' });
    }
    const termVal = term || '1';
    // Check if the new year+term combo already exists (and it's not the same row)
    const existing = db.prepare('SELECT id FROM academic_years WHERE year = ? AND term = ? AND id != ?').get(year.trim(), termVal, id);
    if (existing) {
      return res.status(409).json({ error: `ปีการศึกษา ${year} เทอม ${termVal} มีอยู่ในระบบแล้ว` });
    }

    // Get current row to detect if active (need to sync settings)
    const current = db.prepare('SELECT year, term, is_active FROM academic_years WHERE id = ?').get(id) as { year: string; term: string; is_active: number } | undefined;
    if (!current) return res.status(404).json({ error: 'ไม่พบข้อมูลปีการศึกษา' });

    db.prepare('UPDATE academic_years SET year = ?, term = ? WHERE id = ?').run(year.trim(), termVal, id);

    // If this was the active year, update settings too
    if (current.is_active) {
      db.prepare('UPDATE settings SET academic_year = ?, term = ? WHERE id = 1').run(year.trim(), termVal);
    }

    const updated = db.prepare('SELECT id, year, term, is_active FROM academic_years WHERE id = ?').get(id);
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update academic year' });
  }
});

// Delete an academic year
app.delete('/api/academic-years/:id', (req, res) => {
  try {
    const { id } = req.params;
    const row = db.prepare('SELECT year, term, is_active FROM academic_years WHERE id = ?').get(id) as { year: string; term: string; is_active: number } | undefined;
    if (!row) return res.status(404).json({ error: 'ไม่พบข้อมูลปีการศึกษา' });
    if (row.is_active) {
      return res.status(400).json({ error: 'ไม่สามารถลบปีการศึกษาที่กำลังใช้งานอยู่ได้ กรุณาเปลี่ยนปีการศึกษาที่ใช้งานก่อน' });
    }
    db.prepare('DELETE FROM academic_years WHERE id = ?').run(id);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete academic year' });
  }
});

// Activate an academic year (set as current)
app.post('/api/academic-years/:id/activate', (req, res) => {
  try {
    const { id } = req.params;
    const row = db.prepare('SELECT year, term FROM academic_years WHERE id = ?').get(id) as { year: string; term: string } | undefined;
    if (!row) return res.status(404).json({ error: 'ไม่พบข้อมูลปีการศึกษา' });

    // Deactivate all, then activate selected
    db.prepare('UPDATE academic_years SET is_active = 0').run();
    db.prepare('UPDATE academic_years SET is_active = 1 WHERE id = ?').run(id);

    // Sync to settings table
    db.prepare('UPDATE settings SET academic_year = ?, term = ? WHERE id = 1').run(row.year, row.term);

    res.json({ success: true, year: row.year, term: row.term });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to activate academic year' });
  }
});

app.get('/api/terms', (req, res) => {
  try {
    const termsRows = db.prepare(`
      SELECT DISTINCT term FROM students 
      UNION 
      SELECT DISTINCT term FROM majors 
      UNION 
      SELECT DISTINCT term FROM settings
    `).all() as { term: string }[];
    
    const terms = termsRows
      .map(r => r.term)
      .filter(t => t && t.trim() !== '')
      .sort((a, b) => a.localeCompare(b));
      
    res.json(terms);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch terms' });
  }
});

app.post('/api/settings', (req, res) => {
  const { sheet_id, credentials_json, academic_year, term } = req.body;
  const sheetIdMatch = (sheet_id || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  const cleanSheetId = sheetIdMatch ? sheetIdMatch[1] : (sheet_id || '').trim();
  try {
    const stmt = db.prepare(`
      INSERT INTO settings (id, sheet_id, credentials_json, academic_year, term) 
      VALUES (1, ?, ?, ?, ?) 
      ON CONFLICT(id) DO UPDATE SET 
      sheet_id = excluded.sheet_id, 
      credentials_json = excluded.credentials_json,
      academic_year = excluded.academic_year,
      term = excluded.term
    `);
    stmt.run(cleanSheetId, credentials_json || '', academic_year || '2569', term || '1');

    const finalYear = (academic_year || '2569').trim();
    const finalTerm = (term || '1').trim();
    db.prepare('INSERT OR IGNORE INTO academic_years (year, term, is_active) VALUES (?, ?, 0)').run(finalYear, finalTerm);
    db.prepare('UPDATE academic_years SET is_active = 0').run();
    db.prepare('UPDATE academic_years SET is_active = 1 WHERE year = ? AND term = ?').run(finalYear, finalTerm);

    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

app.post('/api/settings/sync-all', async (req, res) => {
  try {
    const stmtSettings = db.prepare('SELECT * FROM settings WHERE id = 1');
    const settings = stmtSettings.get() as { sheet_id: string; credentials_json: string } | undefined;

    if (!settings || !settings.sheet_id || !settings.credentials_json) {
      return res.status(400).json({ error: 'กรุณาตั้งค่า Google Sheets API และ Spreadsheet ID ในระบบก่อน' });
    }

    const rawSheetId = settings.sheet_id;
    const sheetIdMatch = rawSheetId.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    const sheetId = sheetIdMatch ? sheetIdMatch[1] : rawSheetId.trim();

    const sheets = getSheetsClient(settings.credentials_json);

    // Fetch all attendance records joined with session info
    const attendances = db.prepare(`
      SELECT a.*, s.week_number, s.title as session_title
      FROM attendances a 
      JOIN sessions s ON a.session_id = s.id 
      ORDER BY s.week_number ASC, a.attended_at ASC
    `).all() as any[];

    // Clear existing data in A:N
    try {
      await sheets.spreadsheets.values.clear({
        spreadsheetId: sheetId,
        range: 'A:N',
      });
    } catch (clearErr: any) {
      console.error('Error clearing sheet:', clearErr);
      return res.status(500).json({ error: 'ไม่สามารถล้างข้อมูลใน Google Sheets ได้: ' + (clearErr.message || clearErr) });
    }

    // Build values array
    const values = [
      [
        'ปีการศึกษา',
        'เทอม',
        'ระดับชั้น',
        'ชั้นปี',
        'ชื่อย่อสาขา',
        'ชื่อเต็มสาขา',
        'กลุ่ม',
        'สัปดาห์ที่',
        'หัวข้อกิจกรรม',
        'รหัสนักศึกษา',
        'คำนำหน้า',
        'ชื่อจริง',
        'นามสกุล',
        'เวลาเช็กชื่อ'
      ]
    ];

    attendances.forEach(att => {
      values.push([
        att.academic_year || '2569',
        att.term || '1',
        att.level || 'ปวช',
        att.year || att.class_year || '1',
        att.major_code,
        att.major_name || 'เทคนิคคอมพิวเตอร์',
        att.room,
        att.week_number,
        att.session_title,
        att.student_id,
        att.prefix || '',
        att.first_name,
        att.last_name,
        new Date(att.attended_at || new Date()).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })
      ]);
    });

    // Write all values
    await sheets.spreadsheets.values.update({
      spreadsheetId: sheetId,
      range: 'A1',
      valueInputOption: 'USER_ENTERED',
      requestBody: { values }
    });

    res.json({ success: true, count: attendances.length });
  } catch (error: any) {
    console.error('Failed to sync all to Google Sheets:', error);
    res.status(500).json({ error: 'การเขียนข้อมูลลง Google Sheets ล้มเหลว: ' + (error.message || error) });
  }
});

// Majors CRUD
app.get('/api/majors', (req, res) => {
  try {
    const { academic_year, term } = getActiveSettings();
    const stmt = db.prepare('SELECT * FROM majors WHERE academic_year = ? AND term = ? ORDER BY level ASC, year ASC, major_code ASC, room ASC');
    const list = stmt.all(academic_year, term);
    res.json(list);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch majors' });
  }
});

app.post('/api/majors', (req, res) => {
  const { level, year, major_name, major_code, room } = req.body;
  const { academic_year, term } = getActiveSettings();
  if (!level || !year || !major_name || !major_code || !room) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }
  try {
    const stmt = db.prepare('INSERT INTO majors (academic_year, term, level, year, major_name, major_code, room) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const result = stmt.run(academic_year, term, level.trim(), year.trim(), major_name.trim(), major_code.trim().toUpperCase(), room.trim());
    res.json({ 
      id: result.lastInsertRowid, 
      academic_year, 
      term, 
      level: level.trim(), 
      year: year.trim(), 
      major_name: major_name.trim(), 
      major_code: major_code.trim().toUpperCase(), 
      room: room.trim() 
    });
  } catch (error: any) {
    if (error.message.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'สาขาวิชา/กลุ่มนี้มีอยู่ในระบบแล้ว' });
    }
    console.error(error);
    res.status(500).json({ error: 'Failed to add major' });
  }
});

app.delete('/api/majors/:id', (req, res) => {
  const { id } = req.params;
  try {
    const stmt = db.prepare('DELETE FROM majors WHERE id = ?');
    stmt.run(id);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete major' });
  }
});

// Sessions CRUD
app.get('/api/sessions', (req, res) => {
  try {
    const { academic_year, term } = getActiveSettings();
    const stmt = db.prepare('SELECT * FROM sessions WHERE academic_year = ? AND term = ? ORDER BY week_number ASC');
    const list = stmt.all(academic_year, term);
    res.json(list);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

// Lookup session by secure token (must be before /:id to avoid conflict)
app.get('/api/sessions/by-token/:token', (req, res) => {
  const { token } = req.params;
  try {
    const stmt = db.prepare('SELECT * FROM sessions WHERE token = ?');
    const session = stmt.get(token);
    if (!session) {
      return res.status(404).json({ error: 'ไม่พบคาบกิจกรรมที่ระบุ' });
    }
    res.json(session);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch session by token' });
  }
});

app.get('/api/sessions/:id', (req, res) => {
  const { id } = req.params;
  try {
    const stmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
    const session = stmt.get(id);
    if (!session) {
      return res.status(404).json({ error: 'ไม่พบคาบกิจกรรมที่ระบุ' });
    }
    res.json(session);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch session' });
  }
});

app.post('/api/sessions', (req, res) => {
  const { week_number, title, date, close_at, latitude, longitude, radius, require_device_fingerprint } = req.body;
  const { academic_year, term } = getActiveSettings();
  if (!week_number || !title || !date) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }
  try {
    const token = crypto.randomBytes(16).toString('hex');
    const rad = radius !== undefined && radius !== null && radius !== '' ? parseInt(radius) : 500;
    const lat = latitude !== undefined && latitude !== null && latitude !== '' ? parseFloat(latitude) : null;
    const lng = longitude !== undefined && longitude !== null && longitude !== '' ? parseFloat(longitude) : null;
    const reqFp = require_device_fingerprint === 1 ? 1 : 0;
    
    const stmt = db.prepare('INSERT INTO sessions (week_number, title, date, close_at, academic_year, term, token, latitude, longitude, radius, require_device_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const result = stmt.run(...[week_number, title, date, close_at || null, academic_year, term, token, lat, lng, rad, reqFp] as any[]);
    res.json({ id: result.lastInsertRowid, week_number, title, date, close_at: close_at || null, academic_year, term, token, latitude: lat, longitude: lng, radius: rad, require_device_fingerprint: reqFp });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create session' });
  }
});

app.post('/api/sessions/:id/toggle', (req, res) => {
  const { id } = req.params;
  const { is_active } = req.body;
  try {
    const stmt = db.prepare('UPDATE sessions SET is_active = ? WHERE id = ?');
    stmt.run(is_active ? 1 : 0, id);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to toggle session status' });
  }
});

app.post('/api/sessions/:id/close-time', (req, res) => {
  const { id } = req.params;
  const { close_at } = req.body;
  try {
    const stmt = db.prepare('UPDATE sessions SET close_at = ? WHERE id = ?');
    stmt.run(close_at || null, id);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update close time' });
  }
});

// Update a specific session/week
app.put('/api/sessions/:id', (req, res) => {
  const { id } = req.params;
  const { week_number, title, date, close_at, latitude, longitude, radius, require_device_fingerprint } = req.body;
  if (!week_number || !title || !date) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }
  try {
    const rad = radius !== undefined && radius !== null && radius !== '' ? parseInt(radius) : 500;
    const lat = latitude !== undefined && latitude !== null && latitude !== '' ? parseFloat(latitude) : null;
    const lng = longitude !== undefined && longitude !== null && longitude !== '' ? parseFloat(longitude) : null;
    const reqFp = require_device_fingerprint === 1 ? 1 : 0;

    const stmt = db.prepare('UPDATE sessions SET week_number = ?, title = ?, date = ?, close_at = ?, latitude = ?, longitude = ?, radius = ?, require_device_fingerprint = ? WHERE id = ?');
    const result = stmt.run(...[week_number, title, date, close_at || null, lat, lng, rad, reqFp, id] as any[]);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'ไม่พบคาบกิจกรรมที่ระบุ' });
    }
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update session' });
  }
});

// Delete a specific session/week (and its attendances)
app.delete('/api/sessions/:id', (req, res) => {
  const { id } = req.params;
  try {
    // Delete attendance records for this session first to satisfy SQLite reference rules
    const deleteAttendances = db.prepare('DELETE FROM attendances WHERE session_id = ?');
    deleteAttendances.run(id);

    // Delete session
    const deleteSession = db.prepare('DELETE FROM sessions WHERE id = ?');
    const result = deleteSession.run(id);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'ไม่พบคาบกิจกรรมที่ระบุ' });
    }
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete session' });
  }
});

function getDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3; // Earth radius in meters
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c; // in meters
}

// Composite Device Identification — Confidence Scoring
interface DeviceSignals {
  hardwareFingerprint?: string;
  screenInfo?: string;
  cpuCores?: number;
  deviceMemory?: number | null;
  timezone?: string;
  platform?: string;
  os?: string;
  gpuVendor?: string;
  gpuRenderer?: string;
  canvasHash?: string;
  batteryLevel?: number | null;
  userAgent?: string;
}

interface ConfidenceResult {
  score: number;
  flags: Record<string, boolean>;
  matchDetails: Record<string, number>;
}

function calculateConfidenceScore(
  signals: DeviceSignals,
  deviceUuid: string,
  ipAddress: string,
  registrations: any[]
): ConfidenceResult {
  const flags: Record<string, boolean> = {};
  const matchDetails: Record<string, number> = {};

  // If no registrations exist for this student, this is a new device
  if (!registrations || registrations.length === 0) {
    flags.new_device = true;
    // New device gets a moderate score — not suspicious, just unknown
    return { score: 0.6, flags, matchDetails: { hardware: 0, uuid: 0, network: 0, battery: 0 } };
  }

  // Weight configuration
  const W_HARDWARE = 0.4;
  const W_UUID = 0.3;
  const W_NETWORK = 0.2;
  const W_BATTERY = 0.1;

  let bestHwMatch = 0;
  let bestUuidMatch = 0;
  let bestNetworkMatch = 0;
  let bestBatteryMatch = 0;

  for (const reg of registrations) {
    // Hardware fingerprint match
    let hwScore = 0;
    if (signals.hardwareFingerprint && reg.hardware_fingerprint) {
      if (signals.hardwareFingerprint === reg.hardware_fingerprint) {
        hwScore = 1.0;
      } else if (signals.screenInfo && reg.screen_info && signals.screenInfo === reg.screen_info) {
        // Screen matches but overall fingerprint changed (iOS update, browser change)
        hwScore = 0.6;
        flags.fingerprint_changed = true;
      } else {
        hwScore = 0;
      }
    }

    // Software UUID match
    let uuidScore = 0;
    if (deviceUuid && reg.device_uuid) {
      if (deviceUuid === reg.device_uuid) {
        uuidScore = 1.0;
      }
    }

    // Network (IP subnet) match — compare first 3 octets for IPv4
    let networkScore = 0;
    if (ipAddress && reg.ip_address) {
      const currentSubnet = ipAddress.split('.').slice(0, 3).join('.');
      const regSubnet = reg.ip_address.split('.').slice(0, 3).join('.');
      if (currentSubnet === regSubnet) {
        networkScore = 1.0;
      } else if (ipAddress.split('.').slice(0, 2).join('.') === reg.ip_address.split('.').slice(0, 2).join('.')) {
        networkScore = 0.5; // Same /16 subnet
      }
    }

    // Battery level pattern — not compared against registration, just adds slight entropy
    // We give a base score of 0.5 if battery data is available
    let batteryScore = 0.5; // neutral baseline
    if (signals.batteryLevel !== null && signals.batteryLevel !== undefined) {
      batteryScore = 0.7; // Having battery data is slightly positive
    }

    bestHwMatch = Math.max(bestHwMatch, hwScore);
    bestUuidMatch = Math.max(bestUuidMatch, uuidScore);
    bestNetworkMatch = Math.max(bestNetworkMatch, networkScore);
    bestBatteryMatch = Math.max(bestBatteryMatch, batteryScore);
  }

  // If UUID matches perfectly but hardware changed, it's likely the same device with updates
  if (bestUuidMatch === 1.0 && bestHwMatch < 1.0 && bestHwMatch > 0) {
    flags.fingerprint_changed = true;
  }

  matchDetails.hardware = bestHwMatch;
  matchDetails.uuid = bestUuidMatch;
  matchDetails.network = bestNetworkMatch;
  matchDetails.battery = bestBatteryMatch;

  const totalScore = (W_HARDWARE * bestHwMatch) + (W_UUID * bestUuidMatch) + (W_NETWORK * bestNetworkMatch) + (W_BATTERY * bestBatteryMatch);

  return { score: Math.round(totalScore * 100) / 100, flags, matchDetails };
}

function upsertDeviceRegistration(
  studentId: string,
  deviceUuid: string,
  signals: DeviceSignals,
  ipAddress: string
): void {
  try {
    const existing = db.prepare('SELECT id, times_seen FROM device_registrations WHERE student_id = ? AND device_uuid = ?').get(studentId, deviceUuid) as any;
    const now = getBangkokISOString(new Date());

    if (existing) {
      db.prepare(`UPDATE device_registrations SET 
        hardware_fingerprint = COALESCE(?, hardware_fingerprint),
        screen_info = COALESCE(?, screen_info),
        user_agent = COALESCE(?, user_agent),
        ip_address = COALESCE(?, ip_address),
        last_seen_at = ?,
        times_seen = times_seen + 1
        WHERE id = ?`
      ).run(
        signals.hardwareFingerprint || null,
        signals.screenInfo || null,
        signals.userAgent || null,
        ipAddress || null,
        now,
        existing.id
      );
    } else {
      db.prepare(`INSERT INTO device_registrations (student_id, device_uuid, hardware_fingerprint, screen_info, user_agent, ip_address, created_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        studentId,
        deviceUuid,
        signals.hardwareFingerprint || null,
        signals.screenInfo || null,
        signals.userAgent || null,
        ipAddress || null,
        now,
        now
      );
    }
  } catch (e) {
    console.error('Error upserting device registration:', e);
  }
}

// Logs rejected check-in attempts with similarity details for admin audit
function logAttendanceRejection(
  sessionId: number | null,
  studentId: string,
  prefix: string,
  firstName: string,
  lastName: string,
  level: string,
  year: string,
  majorName: string,
  majorCode: string,
  room: string,
  deviceUuid: string | null,
  hwFingerprint: string | null,
  ipAddress: string | null,
  confidenceScore: number | null,
  deviceFlags: Record<string, any> | null,
  reason: string
): void {
  try {
    const flagsStr = deviceFlags ? JSON.stringify(deviceFlags) : null;
    db.prepare(`
      INSERT INTO attendance_rejections (
        session_id, student_id, prefix, first_name, last_name, level, year, major_name, major_code, room, 
        device_uuid, hardware_fingerprint, ip_address, confidence_score, device_flags, rejection_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId, studentId, prefix || null, firstName || null, lastName || null, level || null, year || null, majorName || null, majorCode || null, room || null,
      deviceUuid || null, hwFingerprint || null, ipAddress || null, confidenceScore, flagsStr, reason
    );
  } catch (e) {
    console.error('Error logging attendance rejection:', e);
  }
}

// Attendance CRUD
app.post('/api/attendances', async (req, res) => {
  const { session_id, prefix, first_name, last_name, student_id, level, year, major_name, major_code, room, device_uuid, latitude, longitude, bypass_gps, device_signals } = req.body;
  
  if (!session_id || !prefix || !first_name || !last_name || !student_id || !level || !year || !major_name || !major_code || !room) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }

  // Validate student ID: exactly 11 digits
  if (!/^\d{11}$/.test(student_id)) {
    return res.status(400).json({ error: 'รหัสนักศึกษาต้องเป็นตัวเลข 11 หลักเท่านั้น' });
  }

  try {
    // Check if session exists and is active/not expired
    const sessionStmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
    const session = sessionStmt.get(session_id) as any;

    if (!session) {
      return res.status(404).json({ error: 'ไม่พบคราบกิจกรรมนี้ในระบบ' });
    }

    if (session.is_active === 0) {
      return res.status(400).json({ error: 'ผู้ดูแลระบบได้ปิดการสแกนเช็กชื่อสำหรับคาบกิจกรรมนี้แล้ว' });
    }

    const attendedAt = await getThaiTimeISO();

    if (session.close_at) {
      const now = new Date(attendedAt);
      const closeTime = new Date(session.close_at);
      if (now > closeTime) {
        return res.status(400).json({ error: 'หมดเวลาสำหรับการเช็กชื่อเข้าร่วมกิจกรรมในคาบเรียนนี้แล้ว' });
      }
    }

    // GPS Geofence Check (Bypassed if bypass_gps flag is set, but requires Admin PIN verification)
    if (bypass_gps === true) {
      const ADMIN_PIN = process.env.ADMIN_PIN || '250669';
      const pin = req.header('X-Admin-Pin');
      if (!pin || !safeCompare(pin, ADMIN_PIN)) {
        return res.status(401).json({ error: 'ไม่พบสิทธิ์การใช้งานของแอดมินหรือรหัส PIN ไม่ถูกต้องสำหรับการข้ามพิกัด GPS' });
      }
    }

    if (session.latitude !== null && session.longitude !== null && bypass_gps !== true) {
      if (latitude === undefined || latitude === null || latitude === '' ||
          longitude === undefined || longitude === null || longitude === '') {
        return res.status(400).json({ error: 'กรุณาเปิดระบบระบุตำแหน่ง GPS บนอุปกรณ์ของท่านเพื่อทำรายการเช็กชื่อ' });
      }
      
      const sLat = parseFloat(latitude);
      const sLng = parseFloat(longitude);
      if (isNaN(sLat) || isNaN(sLng)) {
        return res.status(400).json({ error: 'พิกัด GPS ไม่ถูกต้อง' });
      }
      
      const distance = getDistance(session.latitude, session.longitude, sLat, sLng);
      const allowedRadius = session.radius || 500;
      if (distance > allowedRadius) {
        const distanceStr = distance >= 1000 
          ? `${(distance / 1000).toFixed(2)} กิโลเมตร` 
          : `${Math.round(distance)} เมตร`;
        const allowedRadiusStr = allowedRadius >= 1000 
          ? `${(allowedRadius / 1000).toFixed(2)} กิโลเมตร` 
          : `${allowedRadius} เมตร`;
        return res.status(400).json({ 
          error: `คุณอยู่นอกพื้นที่เช็กชื่อกิจกรรมที่กำหนด (คุณอยู่ห่างจากสถานที่กิจกรรมประมาณ ${distanceStr} ซึ่งเกินระยะที่อนุญาต ${allowedRadiusStr})` 
        });
      }
    }

    // Check duplicate check-in
    const duplicateStmt = db.prepare('SELECT id FROM attendances WHERE session_id = ? AND student_id = ?');
    if (duplicateStmt.get(session_id, student_id)) {
      return res.status(400).json({ error: 'คุณได้เช็กชื่อเข้าร่วมคาบกิจกรรมสัปดาห์นี้ไปแล้ว' });
    }

    // Get client IP address
    let ipAddress = '';
    const xForwardedFor = req.headers['x-forwarded-for'];
    if (xForwardedFor) {
      const list = typeof xForwardedFor === 'string' ? xForwardedFor.split(',') : xForwardedFor[0].split(',');
      ipAddress = list[0].trim();
    } else {
      ipAddress = req.socket.remoteAddress || '';
    }

    // --- Composite Device Identification ---
    const signals: DeviceSignals = device_signals || {};
    let confidenceScore: number | null = null;
    let deviceFlags: Record<string, any> = {};
    const hwFingerprint = signals.hardwareFingerprint || null;

    if (session.require_device_fingerprint === 1) {
      // Get student's registered devices
      const registrations = db.prepare('SELECT * FROM device_registrations WHERE student_id = ? AND is_active = 1').all(student_id) as any[];

      // Calculate confidence score
      const confidence = calculateConfidenceScore(signals, device_uuid, ipAddress, registrations);
      confidenceScore = confidence.score;
      deviceFlags = confidence.flags;
      deviceFlags.match_details = confidence.matchDetails;
      deviceFlags.weights = { hardware: 0.4, uuid: 0.3, network: 0.2, battery: 0.1 };

      // Check if hardware fingerprint was already used by ANOTHER student in this session
      if (hwFingerprint) {
        const hwDuplicateStmt = db.prepare('SELECT student_id, first_name, last_name FROM attendances WHERE session_id = ? AND hardware_fingerprint = ? AND student_id != ?');
        const hwExisting = hwDuplicateStmt.get(session_id, hwFingerprint, student_id) as any;
        if (hwExisting) {
          // Same hardware fingerprint used by different student in same session
          // Check if this is a genuine collision (e.g. same iPhone model) or proxy attempt
          if (confidenceScore >= 0.7) {
            // High confidence this is the same device — likely proxy check-in
            const reason = `เครื่องนี้ได้ทำการเช็กชื่อกิจกรรมครั้งนี้ไปแล้ว (รหัสนักศึกษา: ${hwExisting.student_id} - ${hwExisting.first_name} ${hwExisting.last_name}) ไม่สามารถใช้เช็กชื่อให้บุคคลอื่นได้`;
            logAttendanceRejection(session_id, student_id, prefix, first_name, last_name, level, year, major_name, major_code, room, device_uuid, hwFingerprint, ipAddress, confidenceScore, deviceFlags, reason);
            return res.status(400).json({
              error: reason
            });
          } else {
            // Low confidence — possibly different devices with same fingerprint (iPhone collision)
            // Allow but flag it
            deviceFlags.possible_fingerprint_collision = true;
          }
        }
      }

      // Also check software UUID duplicate (original check, kept as secondary)
      if (device_uuid) {
        const deviceDuplicateStmt = db.prepare('SELECT student_id, first_name, last_name FROM attendances WHERE session_id = ? AND device_uuid = ? AND student_id != ?');
        const existing = deviceDuplicateStmt.get(session_id, device_uuid, student_id) as any;
        if (existing) {
          const reason = `เครื่องนี้ได้ทำการเช็กชื่อกิจกรรมครั้งนี้ไปแล้ว (รหัสนักศึกษา: ${existing.student_id} - ${existing.first_name} ${existing.last_name}) ไม่สามารถใช้เช็กชื่อให้บุคคลอื่นได้`;
          logAttendanceRejection(session_id, student_id, prefix, first_name, last_name, level, year, major_name, major_code, room, device_uuid, hwFingerprint, ipAddress, confidenceScore, deviceFlags, reason);
          return res.status(400).json({
            error: reason
          });
        }
      }

      // Register/update device for this student
      upsertDeviceRegistration(student_id, device_uuid || `anon_${Date.now()}`, signals, ipAddress);

    } else {
      // Legacy mode: require_device_fingerprint === 0 — use original binary UUID check
      if (device_uuid) {
        const deviceDuplicateStmt = db.prepare('SELECT student_id, first_name, last_name FROM attendances WHERE session_id = ? AND device_uuid = ?');
        const existing = deviceDuplicateStmt.get(session_id, device_uuid) as any;
        if (existing) {
          const reason = `เครื่องนี้ได้ทำการเช็กชื่อกิจกรรมครั้งนี้ไปแล้ว (รหัสนักศึกษา: ${existing.student_id} - ${existing.first_name} ${existing.last_name}) ไม่สามารถใช้เช็กชื่อให้บุคคลอื่นได้`;
          logAttendanceRejection(session_id, student_id, prefix, first_name, last_name, level, year, major_name, major_code, room, device_uuid, hwFingerprint, ipAddress, confidenceScore, deviceFlags, reason);
          return res.status(400).json({
            error: reason
          });
        }
      }
    }

    const studentLat = latitude !== undefined && latitude !== null && latitude !== '' ? parseFloat(latitude) : null;
    const studentLng = longitude !== undefined && longitude !== null && longitude !== '' ? parseFloat(longitude) : null;

    // Insert attendance
    const insertStmt = db.prepare(`
      INSERT INTO attendances (session_id, prefix, first_name, last_name, student_id, major, class_year, major_code, room, attended_at, academic_year, term, level, year, major_name, device_uuid, latitude, longitude, ip_address, confidence_score, device_flags, hardware_fingerprint)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = insertStmt.run(
      session_id, 
      prefix.trim(), 
      first_name.trim(), 
      last_name.trim(), 
      student_id, 
      `${year.trim()}${major_code.trim().toUpperCase()}${room.trim()}`,
      year.trim(), 
      major_code.trim().toUpperCase(), 
      room.trim(),
      attendedAt,
      session.academic_year,
      session.term,
      level.trim(),
      year.trim(),
      major_name.trim(),
      device_uuid || null,
      studentLat,
      studentLng,
      ipAddress || null,
      confidenceScore,
      Object.keys(deviceFlags).length > 0 ? JSON.stringify(deviceFlags) : null,
      hwFingerprint
    );
    
    const attendanceRecord = {
      id: result.lastInsertRowid,
      session_id,
      prefix: prefix.trim(),
      first_name: first_name.trim(),
      last_name: last_name.trim(),
      student_id,
      class_year: year.trim(),
      major_code: major_code.trim().toUpperCase(),
      room: room.trim(),
      attended_at: attendedAt,
      academic_year: session.academic_year,
      term: session.term,
      level: level.trim(),
      year: year.trim(),
      major_name: major_name.trim(),
      ip_address: ipAddress || null,
      confidence_score: confidenceScore,
      device_flags: Object.keys(deviceFlags).length > 0 ? JSON.stringify(deviceFlags) : null
    };

    // Trigger async sync to Google Sheets
    syncToGoogleSheets(session, attendanceRecord);

    // Return confidence warning if score is low
    const response: any = { success: true, attendance: attendanceRecord };
    if (confidenceScore !== null && confidenceScore < 0.8) {
      response.confidence_warning = true;
      response.confidence_score = confidenceScore;
      if (confidenceScore < 0.5) {
        response.confidence_level = 'low';
      } else {
        response.confidence_level = 'medium';
      }
    }
    res.json(response);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to record attendance' });
  }
});

// Check if a specific device has already checked in for a session
// Uses composite check: first by device_uuid, then by hardware_fingerprint
app.get('/api/attendances/session/:sessionId/device/:deviceUuid', (req, res) => {
  const { sessionId, deviceUuid } = req.params;
  const hwFingerprint = req.query.hw as string | undefined;
  try {
    // First check by software UUID
    let attendance = db.prepare('SELECT student_id, prefix, first_name, last_name, level, year, major_code, major_name, room, attended_at FROM attendances WHERE session_id = ? AND device_uuid = ?').get(sessionId, deviceUuid) as any;

    // If not found by UUID and hardware fingerprint is provided, check by hardware fingerprint
    if (!attendance && hwFingerprint) {
      attendance = db.prepare('SELECT student_id, prefix, first_name, last_name, level, year, major_code, major_name, room, attended_at FROM attendances WHERE session_id = ? AND hardware_fingerprint = ?').get(sessionId, hwFingerprint) as any;
    }

    res.json(attendance || null);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to check device attendance' });
  }
});

// Get device registrations for a specific student (admin only)
app.get('/api/device-registrations/:studentId', (req, res) => {
  const { studentId } = req.params;
  try {
    const registrations = db.prepare('SELECT * FROM device_registrations WHERE student_id = ? ORDER BY last_seen_at DESC').all(studentId);
    res.json(registrations);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch device registrations' });
  }
});

// Delete a device registration (admin only)
app.delete('/api/device-registrations/:id', (req, res) => {
  const { id } = req.params;
  try {
    db.prepare('DELETE FROM device_registrations WHERE id = ?').run(id);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete device registration' });
  }
});

// Get rejected check-in attempts (admin only)
app.get('/api/attendance-rejections', (req, res) => {
  try {
    const { academic_year, term } = getActiveSettings();
    const rejections = db.prepare(`
      SELECT r.*, s.title as session_title, s.week_number 
      FROM attendance_rejections r
      JOIN sessions s ON r.session_id = s.id
      WHERE s.academic_year = ? AND s.term = ?
      ORDER BY r.rejected_at DESC
    `).all(academic_year, term);
    res.json(rejections);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch attendance rejections' });
  }
});

// Log background check-in duplicate attempt silently (no user interface intervention)
app.post('/api/attendance-rejections/log-attempt', (req, res) => {
  const { session_id, device_uuid, hardware_fingerprint, stored_student_id, device_signals } = req.body;

  try {
    // 1. Get client IP address
    let ipAddress = '';
    const xForwardedFor = req.headers['x-forwarded-for'];
    if (xForwardedFor) {
      const list = typeof xForwardedFor === 'string' ? xForwardedFor.split(',') : xForwardedFor[0].split(',');
      ipAddress = list[0].trim();
    } else {
      ipAddress = req.socket.remoteAddress || '';
    }

    // 2. Query who has already checked in on this device in this session
    let existingAttendance = null;
    if (device_uuid) {
      existingAttendance = db.prepare('SELECT student_id, prefix, first_name, last_name FROM attendances WHERE session_id = ? AND device_uuid = ?').get(session_id, device_uuid) as any;
    }
    if (!existingAttendance && hardware_fingerprint) {
      existingAttendance = db.prepare('SELECT student_id, prefix, first_name, last_name FROM attendances WHERE session_id = ? AND hardware_fingerprint = ?').get(session_id, hardware_fingerprint) as any;
    }

    // If no duplicate checked-in on this device, it's a normal load, nothing to log as rejection
    if (!existingAttendance) {
      return res.json({ success: true, logged: false });
    }

    // If the student currently loading is the SAME student who checked in:
    // This is just page reload, not a spoof attempt. Do not log.
    if (stored_student_id && stored_student_id === existingAttendance.student_id) {
      return res.json({ success: true, logged: false });
    }

    // This is a duplicate attempt (either a different student, or someone with a clean browser)
    // 3. Look up current student's information if stored_student_id is provided
    let currentStudent = { prefix: null, first_name: 'ผู้ใช้ปริศนา (Anonymous)', last_name: '', level: null, year: null, major_name: null, major_code: null, room: null };
    if (stored_student_id) {
      const studentDetails = db.prepare('SELECT prefix, first_name, last_name, level, year, major_name, major_code, room FROM students WHERE student_id = ?').get(stored_student_id) as any;
      if (studentDetails) {
        currentStudent = studentDetails;
      }
    }

    // 4. Calculate confidence scoring compared to the student who already checked in
    const signals: DeviceSignals = device_signals || {};
    const registrations = db.prepare('SELECT * FROM device_registrations WHERE student_id = ? AND is_active = 1').all(existingAttendance.student_id) as any[];

    const confidence = calculateConfidenceScore(signals, device_uuid, ipAddress, registrations);
    const confidenceScore = confidence.score;
    const deviceFlags: Record<string, any> = { ...confidence.flags };
    deviceFlags.match_details = confidence.matchDetails;
    deviceFlags.weights = { hardware: 0.4, uuid: 0.3, network: 0.2, battery: 0.1 };

    // 5. Construct rejection reason
    let reason = '';
    if (stored_student_id) {
      reason = `ผู้ใช้งานรหัส ${stored_student_id} (${currentStudent.prefix || ''}${currentStudent.first_name || ''} ${currentStudent.last_name || ''}) พยายามเข้าหน้าเช็กชื่อ บนเครื่องที่ถูกใช้เช็กชื่อไปก่อนหน้านี้โดยรหัส ${existingAttendance.student_id} (${existingAttendance.prefix || ''}${existingAttendance.first_name || ''} ${existingAttendance.last_name || ''})`;
    } else {
      reason = `ผู้ใช้นิรนาม/ล้างแคช พยายามเข้าหน้าเช็กชื่อ บนเครื่องที่ถูกใช้เช็กชื่อไปก่อนหน้านี้โดยรหัส ${existingAttendance.student_id} (${existingAttendance.prefix || ''}${existingAttendance.first_name || ''} ${existingAttendance.last_name || ''})`;
    }

    // 6. Log it into database
    logAttendanceRejection(
      session_id,
      stored_student_id || 'UNKNOWN',
      currentStudent.prefix || '',
      currentStudent.first_name || '',
      currentStudent.last_name || '',
      currentStudent.level || '',
      currentStudent.year || '',
      currentStudent.major_name || '',
      currentStudent.major_code || '',
      currentStudent.room || '',
      device_uuid || null,
      hardware_fingerprint || null,
      ipAddress || null,
      confidenceScore,
      deviceFlags,
      reason
    );

    res.json({ success: true, logged: true });
  } catch (error) {
    console.error('Error logging background rejection attempt:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// Fetch all attendance records for a specific session/week
app.get('/api/attendances/session/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  try {
    const stmt = db.prepare(`
      SELECT * FROM attendances 
      WHERE session_id = ? 
      ORDER BY attended_at DESC
    `);
    const records = stmt.all(sessionId);
    res.json(records);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch session attendance' });
  }
});

// Attendance heatmap: returns sessions + students with per-session attendance flags
app.get('/api/attendance-heatmap', (req, res) => {
  const { level, year, major_code, room } = req.query as Record<string, string>;
  const { academic_year, term } = getActiveSettings();
  try {
    // 1) Get all sessions for this term
    const sessions = db.prepare(
      'SELECT id, week_number, title, date FROM sessions WHERE academic_year = ? AND term = ? ORDER BY week_number ASC'
    ).all(academic_year, term) as { id: number; week_number: number; title: string; date: string }[];

    // 2) Build student query with optional filters
    let studentQuery = 'SELECT * FROM students WHERE academic_year = ? AND term = ?';
    const studentParams: any[] = [academic_year, term];
    if (level)      { studentQuery += ' AND level = ?';      studentParams.push(level); }
    if (year)       { studentQuery += ' AND year = ?';       studentParams.push(year); }
    if (major_code) { studentQuery += ' AND major_code = ?'; studentParams.push(major_code); }
    if (room)       { studentQuery += ' AND room = ?';       studentParams.push(room); }
    studentQuery += ' ORDER BY student_id ASC';
    const students = db.prepare(studentQuery).all(studentParams) as any[];

    // 3) Get attendance flags for these students in this term
    const sessionIds = sessions.map(s => s.id);
    if (sessionIds.length === 0) {
      return res.json({ sessions, students: students.map(s => ({ ...s, attendance: {}, remarks: {} })) });
    }
    const placeholders = sessionIds.map(() => '?').join(',');
    const studentIds = students.map(s => s.student_id);
    if (studentIds.length === 0) {
      return res.json({ sessions, students: [] });
    }
    const studentPlaceholders = studentIds.map(() => '?').join(',');
    const attRows = db.prepare(`
      SELECT student_id, session_id, attended_at
      FROM attendances
      WHERE session_id IN (${placeholders})
        AND student_id IN (${studentPlaceholders})
    `).all([...sessionIds, ...studentIds]) as { student_id: string; session_id: number; attended_at: string }[];

    // 4) Build lookup map: student_id -> { session_id: attended_at }
    const attMap: Record<string, Record<number, string>> = {};
    for (const row of attRows) {
      if (!attMap[row.student_id]) attMap[row.student_id] = {};
      attMap[row.student_id][row.session_id] = row.attended_at;
    }

    // 5) Fetch attendance remarks for these students and sessions
    const remarkRows = db.prepare(`
      SELECT student_id, session_id, remark
      FROM attendance_remarks
      WHERE session_id IN (${placeholders})
        AND student_id IN (${studentPlaceholders})
    `).all([...sessionIds, ...studentIds]) as { student_id: string; session_id: number; remark: string }[];

    const remarkMap: Record<string, Record<number, string>> = {};
    for (const row of remarkRows) {
      if (!remarkMap[row.student_id]) remarkMap[row.student_id] = {};
      remarkMap[row.student_id][row.session_id] = row.remark;
    }

    const result = students.map(s => ({
      ...s,
      attendance: attMap[s.student_id] || {},
      remarks: remarkMap[s.student_id] || {}
    }));

    res.json({ sessions, students: result });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch attendance heatmap' });
  }
});

// Update attendance status and remark
app.post('/api/attendances/update-status-remark', (req, res) => {
  const { student_id, session_id, status, remark } = req.body;
  if (!student_id || !session_id || !status) {
    return res.status(400).json({ error: 'กรุณาระบุข้อมูลให้ครบถ้วน' });
  }

  try {
    // 1) Handle status
    const currentAtt = db.prepare('SELECT id FROM attendances WHERE session_id = ? AND student_id = ?').get(session_id, student_id) as { id: number } | undefined;

    if (status === 'present') {
      if (!currentAtt) {
        // Need to fetch student info to insert attendance record
        const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(student_id) as any;
        const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(session_id) as any;

        if (student && session) {
          const insertStmt = db.prepare(`
            INSERT INTO attendances (session_id, prefix, first_name, last_name, student_id, major, class_year, major_code, room, attended_at, academic_year, term, level, year, major_name)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          const attendedAt = new Date().toISOString();
          insertStmt.run(
            session_id,
            student.prefix || '',
            student.first_name,
            student.last_name,
            student_id,
            `${student.year}${student.major_code}${student.room}`,
            student.year,
            student.major_code,
            student.room,
            attendedAt,
            session.academic_year,
            session.term,
            student.level,
            student.year,
            student.major_name
          );

          // Trigger sync to Google Sheets
          const attendanceRecord = {
            session_id,
            prefix: student.prefix || '',
            first_name: student.first_name,
            last_name: student.last_name,
            student_id,
            class_year: student.year,
            major_code: student.major_code,
            room: student.room,
            attended_at: attendedAt,
            academic_year: session.academic_year,
            term: session.term,
            level: student.level,
            year: student.year,
            major_name: student.major_name
          };
          syncToGoogleSheets(session, attendanceRecord);
        }
      }
    } else if (status === 'absent') {
      if (currentAtt) {
        // Delete attendance record
        db.prepare('DELETE FROM attendances WHERE id = ?').run(currentAtt.id);
      }
    }

    // 2) Handle remark
    if (remark && remark.trim() !== '') {
      db.prepare(`
        INSERT OR REPLACE INTO attendance_remarks (session_id, student_id, remark)
        VALUES (?, ?, ?)
      `).run(session_id, student_id, remark.trim());
    } else {
      db.prepare('DELETE FROM attendance_remarks WHERE session_id = ? AND student_id = ?').run(session_id, student_id);
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Error updating attendance status and remark:', error);
    res.status(500).json({ error: 'ไม่สามารถบันทึกข้อมูลได้' });
  }
});


// Update a specific attendance record
app.put('/api/attendances/:id', (req, res) => {
  const { id } = req.params;
  const { prefix, first_name, last_name, student_id, level, year, major_name, major_code, room } = req.body;

  if (!prefix || !first_name || !last_name || !student_id || !level || !year || !major_name || !major_code || !room) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }

  if (!/^\d{11}$/.test(student_id)) {
    return res.status(400).json({ error: 'รหัสนักศึกษาต้องเป็นตัวเลข 11 หลักเท่านั้น' });
  }

  try {
    const stmt = db.prepare(`
      UPDATE attendances 
      SET prefix = ?, first_name = ?, last_name = ?, student_id = ?, major = ?, class_year = ?, major_code = ?, room = ?, level = ?, year = ?, major_name = ?
      WHERE id = ?
    `);
    const result = stmt.run(
      prefix.trim(),
      first_name.trim(),
      last_name.trim(),
      student_id,
      `${year.trim()}${major_code.trim().toUpperCase()}${room.trim()}`,
      year.trim(),
      major_code.trim().toUpperCase(),
      room.trim(),
      level.trim(),
      year.trim(),
      major_name.trim(),
      id
    );

    if (result.changes === 0) {
      return res.status(404).json({ error: 'ไม่พบรายการที่ต้องการแก้ไข' });
    }

    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update attendance record' });
  }
});

// Delete a specific attendance record
app.delete('/api/attendances/:id', (req, res) => {
  const { id } = req.params;
  try {
    const stmt = db.prepare('DELETE FROM attendances WHERE id = ?');
    const result = stmt.run(id);

    if (result.changes === 0) {
      return res.status(404).json({ error: 'ไม่พบรายการที่ต้องการลบ' });
    }

    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete attendance record' });
  }
});

// System Logs for Admin
app.get('/api/systemlogs', (req, res) => {
  try {
    const { academic_year, term } = getActiveSettings();
    
    // Fetch all attendances with session info for current semester
    const stmt = db.prepare(`
      SELECT a.*, s.title as session_title, s.week_number 
      FROM attendances a
      JOIN sessions s ON a.session_id = s.id
      WHERE s.academic_year = ? AND s.term = ?
      ORDER BY a.attended_at DESC
    `);
    const logs = stmt.all(academic_year, term) as any[];

    // Calculate flagging logic
    // A record is flagged if there is another record with the same session_id, same non-empty ip_address,
    // different student_id, and check-in times within 5 minutes (300,000 ms) of each other.
    const windowMs = 5 * 60 * 1000;
    
    const processedLogs = logs.map((log) => {
      const currentLogTime = new Date(log.attended_at).getTime();
      
      // Find matches
      const matches = logs.filter((other) => {
        if (other.id === log.id) return false;
        if (other.session_id !== log.session_id) return false;
        if (!log.ip_address || !other.ip_address) return false;
        if (log.ip_address !== other.ip_address) return false;
        if (log.student_id === other.student_id) return false;
        
        const otherLogTime = new Date(other.attended_at).getTime();
        return Math.abs(currentLogTime - otherLogTime) <= windowMs;
      });

      return {
        ...log,
        is_flagged: matches.length > 0,
        flagged_count: matches.length,
        flagged_details: matches.map(m => ({
          student_id: m.student_id,
          name: `${m.prefix || ''}${m.first_name} ${m.last_name}`,
          attended_at: m.attended_at
        }))
      };
    });

    res.json(processedLogs);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch system logs' });
  }
});

// Search student attendance history
app.get('/api/attendances/recent', (req, res) => {
  const { academic_year, term } = getActiveSettings();
  try {
    const stmt = db.prepare(`
      SELECT 
        a.id, 
        a.prefix,
        a.first_name, 
        a.last_name, 
        a.student_id, 
        a.class_year,
        a.major_code,
        a.room,
        a.attended_at,
        a.level,
        a.year,
        a.major_name,
        s.week_number, 
        s.title as session_title
      FROM attendances a
      JOIN sessions s ON a.session_id = s.id
      WHERE a.academic_year = ? AND a.term = ?
      ORDER BY a.attended_at DESC
      LIMIT 10
    `);
    const records = stmt.all(academic_year, term);
    res.json(records);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch recent attendances' });
  }
});

app.get('/api/attendances/student/:studentId', (req, res) => {
  const { studentId } = req.params;
  const { academic_year, term } = getActiveSettings();
  try {
    const stmt = db.prepare(`
      SELECT 
        a.id, 
        a.session_id, 
        a.prefix,
        a.first_name, 
        a.last_name, 
        a.student_id, 
        a.class_year,
        a.major_code,
        a.room,
        a.attended_at,
        a.level,
        a.year,
        a.major_name,
        s.week_number, 
        s.title as session_title, 
        s.date as session_date 
      FROM attendances a 
      JOIN sessions s ON a.session_id = s.id 
      WHERE a.student_id = ? AND a.academic_year = ? AND a.term = ?
      ORDER BY s.week_number ASC
    `);
    const records = stmt.all(studentId, academic_year, term);
    res.json(records);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch student attendance' });
  }
});

// Stats overview
app.get('/api/stats', (req, res) => {
  const { academic_year, term } = getActiveSettings();
  try {
    const totalSessions = (db.prepare('SELECT COUNT(*) as count FROM sessions WHERE academic_year = ? AND term = ?').get(academic_year, term) as { count: number }).count;
    const totalAttendances = (db.prepare('SELECT COUNT(*) as count FROM attendances WHERE academic_year = ? AND term = ?').get(academic_year, term) as { count: number }).count;
    const totalStudents = (db.prepare('SELECT COUNT(*) as count FROM students WHERE academic_year = ? AND term = ?').get(academic_year, term) as { count: number }).count;
    
    // Check if Sheets is connected
    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() as { sheet_id: string; credentials_json: string } | undefined;
    const isSheetsConnected = !!(settings && settings.sheet_id && settings.credentials_json);

    res.json({
      totalSessions,
      totalAttendances,
      totalStudents,
      isSheetsConnected
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// Advanced Stats API for redone dashboard
app.get('/api/admin/dashboard-stats', (req, res) => {
  const { academic_year, term } = getActiveSettings();
  try {
    const sessionIdQuery = req.query.sessionId;
    const level = req.query.level as string || '';
    const classYear = req.query.classYear as string || ''; // representing 'year'
    const majorCode = req.query.majorCode as string || '';
    const room = req.query.room as string || '';
    const gender = req.query.gender as string || '';

    const excludeLevel = req.query.excludeLevel === 'true';
    const excludeClassYear = req.query.excludeClassYear === 'true';
    const excludeMajorCode = req.query.excludeMajorCode === 'true';
    const excludeRoom = req.query.excludeRoom === 'true';
    const excludeGender = req.query.excludeGender === 'true';

    const excludedGroupsStr = req.query.excludedGroups as string || '';
    const excludedGroupsList = excludedGroupsStr ? excludedGroupsStr.split(',') : [];

    // 1. Fetch all sessions for selection dropdown (filtered by active semester)
    const allSessions = db.prepare('SELECT id, week_number, title, date, is_active, close_at, latitude, longitude, radius FROM sessions WHERE academic_year = ? AND term = ? ORDER BY week_number ASC').all(academic_year, term) as any[];

    if (allSessions.length === 0) {
      return res.json({
        sessions: [],
        selectedSessionId: null,
        totalExpected: 0,
        totalPresent: 0,
        totalAbsent: 0,
        attendanceRate: 0,
        presentList: [],
        absentList: [],
        weeklyTrend: [],
        roomStats: [],
        allGroups: [],
        genderStats: {
          male: { expected: 0, present: 0, absent: 0, rate: 0 },
          female: { expected: 0, present: 0, absent: 0, rate: 0 }
        }
      });
    }

    // Determine target sessionId (can be 'all' or a specific number)
    let targetSessionId: number | 'all' = 'all';
    if (sessionIdQuery !== 'all') {
      const parsed = sessionIdQuery ? Number(sessionIdQuery) : null;
      if (parsed && !isNaN(parsed)) {
        targetSessionId = parsed;
      } else {
        // Default to active session if exists, otherwise the latest session
        const activeSession = db.prepare('SELECT id FROM sessions WHERE is_active = 1 AND academic_year = ? AND term = ? ORDER BY date DESC, id DESC LIMIT 1').get(academic_year, term) as { id: number } | undefined;
        if (activeSession) {
          targetSessionId = activeSession.id;
        } else {
          targetSessionId = allSessions[allSessions.length - 1].id;
        }
      }
    }

    // Build base filter strings (excluding gender filter)
    let baseFilterSql = '';
    const baseFilterParams: any[] = [];

    if (level) {
      baseFilterSql += excludeLevel ? ' AND level != ?' : ' AND level = ?';
      baseFilterParams.push(level);
    }
    if (classYear) {
      baseFilterSql += excludeClassYear ? ' AND year != ?' : ' AND year = ?';
      baseFilterParams.push(classYear);
    }
    if (majorCode) {
      baseFilterSql += excludeMajorCode ? ' AND major_code != ?' : ' AND major_code = ?';
      baseFilterParams.push(majorCode);
    }
    if (room) {
      baseFilterSql += excludeRoom ? ' AND room != ?' : ' AND room = ?';
      baseFilterParams.push(room);
    }

    if (excludedGroupsList.length > 0) {
      const placeholders = excludedGroupsList.map(() => '?').join(',');
      baseFilterSql += ` AND (year || major_code || room) NOT IN (${placeholders})`;
      baseFilterParams.push(...excludedGroupsList);
    }

    // Full filters (including gender filter)
    let filterSql = baseFilterSql;
    const filterParams = [...baseFilterParams];
    if (gender === 'male') {
      if (excludeGender) {
        filterSql += " AND NOT (prefix = 'นาย' OR prefix = 'เด็กชาย' OR prefix = 'ด.ช.' OR prefix = 'ด.ช')";
      } else {
        filterSql += " AND (prefix = 'นาย' OR prefix = 'เด็กชาย' OR prefix = 'ด.ช.' OR prefix = 'ด.ช')";
      }
    } else if (gender === 'female') {
      if (excludeGender) {
        filterSql += " AND NOT (prefix != 'นาย' AND prefix != 'เด็กชาย' AND prefix != 'ด.ช.' AND prefix != 'ด.ช')";
      } else {
        filterSql += " AND (prefix != 'นาย' AND prefix != 'เด็กชาย' AND prefix != 'ด.ช.' AND prefix != 'ด.ช')";
      }
    }

    // 2. Fetch expected students from roster (with full filters)
    const rosterStmt = db.prepare(`SELECT * FROM students WHERE academic_year = ? AND term = ? ${filterSql} ORDER BY student_id ASC`);
    const expectedStudents = rosterStmt.all(academic_year, term, ...filterParams) as any[];

    // 3. Fetch present students checked in
    let presentList: any[] = [];
    if (targetSessionId === 'all') {
      const presentStmt = db.prepare(`
        SELECT a.*, s.week_number, s.title as session_title 
        FROM attendances a
        JOIN sessions s ON a.session_id = s.id
        WHERE a.academic_year = ? AND a.term = ? ${filterSql} 
        ORDER BY a.attended_at DESC
      `);
      presentList = presentStmt.all(academic_year, term, ...filterParams) as any[];
    } else {
      const presentStmt = db.prepare(`
        SELECT * FROM attendances 
        WHERE session_id = ? ${filterSql} 
        ORDER BY attended_at DESC
      `);
      presentList = presentStmt.all(targetSessionId, ...filterParams) as any[];
    }
    const totalPresent = presentList.length;

    // 4. Calculate absent students
    let absentList: any[] = [];
    if (targetSessionId === 'all') {
      for (const session of allSessions) {
        const sessionAbsentStmt = db.prepare(`
          SELECT s.*, ? as session_id, ? as week_number, ? as session_title
          FROM students s
          WHERE s.academic_year = ? AND s.term = ? ${filterSql} 
            AND s.student_id NOT IN (
              SELECT student_id FROM attendances WHERE session_id = ?
            )
        `);
        const sessionAbsents = sessionAbsentStmt.all(session.id, session.week_number, session.title, academic_year, term, ...filterParams, session.id) as any[];
        absentList.push(...sessionAbsents);
      }
      absentList.sort((a, b) => a.student_id.localeCompare(b.student_id) || a.week_number - b.week_number);
    } else {
      const absentStmt = db.prepare(`
        SELECT * FROM students 
        WHERE academic_year = ? AND term = ? ${filterSql} 
          AND student_id NOT IN (
            SELECT student_id FROM attendances WHERE session_id = ?
          )
        ORDER BY student_id ASC
      `);
      absentList = absentStmt.all(academic_year, term, ...filterParams, targetSessionId) as any[];
    }
    const totalAbsent = absentList.length;

    // Adjust totalExpected to include both check-ins and absent roster students (preventing > 100% rate)
    const totalExpected = totalPresent + totalAbsent;
    const attendanceRate = totalExpected > 0 ? Math.round((totalPresent / totalExpected) * 100) : 0;

    // 5. Weekly trend statistics (all sessions) - frontend controls display limit via slider
    const trendSessions = allSessions;
    const weeklyTrend = trendSessions.map(s => {
      const presCount = db.prepare(`SELECT COUNT(*) as count FROM attendances WHERE session_id = ? ${filterSql}`).get(s.id, ...filterParams) as { count: number };
      const absCount = db.prepare(`
        SELECT COUNT(*) as count FROM students 
        WHERE academic_year = ? AND term = ? ${filterSql} 
          AND student_id NOT IN (
            SELECT student_id FROM attendances WHERE session_id = ?
          )
      `).get(academic_year, term, ...filterParams, s.id) as { count: number };
      
      const totalExp = presCount.count + absCount.count;
      const rate = totalExp > 0 ? Math.round((presCount.count / totalExp) * 100) : 0;
      return {
        sessionId: s.id,
        weekNumber: s.week_number,
        title: s.title,
        rate
      };
    });

    // 6. Stats by Class Group (level + year + major_name + major_code + room/group) for the selected session
    const classGroups = db.prepare(`
      SELECT DISTINCT level, year, major_name, major_code, room FROM students WHERE academic_year = ? AND term = ?
      UNION
      SELECT level, year, major_name, major_code, room FROM majors WHERE academic_year = ? AND term = ?
      ORDER BY level ASC, year ASC, major_code ASC, room ASC
    `).all(academic_year, term, academic_year, term) as Array<{ level: string; year: string; major_name: string; major_code: string; room: string }>;

    const roomStats = classGroups.map(g => {
      const gLabel = `${g.year}${g.major_code}${g.room}`;
      const gDetails = `${g.level} ปี ${g.year} ${g.major_name} กลุ่ม ${g.room}`;
      
      let gFilterSql = ' AND level = ? AND year = ? AND major_code = ? AND room = ?';
      const gFilterParams = [g.level, g.year, g.major_code, g.room];

      if (gender === 'male') {
        if (excludeGender) {
          gFilterSql += " AND NOT (prefix = 'นาย' OR prefix = 'เด็กชาย' OR prefix = 'ด.ช.' OR prefix = 'ด.ช')";
        } else {
          gFilterSql += " AND (prefix = 'นาย' OR prefix = 'เด็กชาย' OR prefix = 'ด.ช.' OR prefix = 'ด.ช')";
        }
      } else if (gender === 'female') {
        if (excludeGender) {
          gFilterSql += " AND NOT (prefix != 'นาย' AND prefix != 'เด็กชาย' AND prefix != 'ด.ช.' AND prefix != 'ด.ช')";
        } else {
          gFilterSql += " AND (prefix != 'นาย' AND prefix != 'เด็กชาย' AND prefix != 'ด.ช.' AND prefix != 'ด.ช')";
        }
      }

      let gPresentCount = 0;
      let gAbsentCount = 0;

      if (targetSessionId === 'all') {
        const pres = db.prepare(`SELECT COUNT(*) as count FROM attendances WHERE academic_year = ? AND term = ? ${gFilterSql}`).get(academic_year, term, ...gFilterParams) as { count: number };
        gPresentCount = pres.count;

        for (const session of allSessions) {
          const abs = db.prepare(`
            SELECT COUNT(*) as count FROM students 
            WHERE academic_year = ? AND term = ? ${gFilterSql} 
              AND student_id NOT IN (
                SELECT student_id FROM attendances WHERE session_id = ?
              )
          `).get(academic_year, term, ...gFilterParams, session.id) as { count: number };
          gAbsentCount += abs.count;
        }
      } else {
        const pres = db.prepare(`SELECT COUNT(*) as count FROM attendances WHERE session_id = ? ${gFilterSql}`).get(targetSessionId, ...gFilterParams) as { count: number };
        gPresentCount = pres.count;

        const abs = db.prepare(`
          SELECT COUNT(*) as count FROM students 
          WHERE academic_year = ? AND term = ? ${gFilterSql} 
            AND student_id NOT IN (
              SELECT student_id FROM attendances WHERE session_id = ?
            )
        `).get(academic_year, term, ...gFilterParams, targetSessionId) as { count: number };
        gAbsentCount = abs.count;
      }

      const gExpected = gPresentCount + gAbsentCount;

      return {
        room: gLabel,
        roomDetails: gDetails,
        expected: gExpected,
        present: gPresentCount,
        absent: gAbsentCount,
        rate: gExpected > 0 ? Math.round((gPresentCount / gExpected) * 100) : 0
      };
    }).filter(stat => stat.expected > 0);

    // 7. Scan Peak time distribution (timezone-safe)
    const timeMap: { [key: string]: number } = {};
    presentList.forEach(p => {
      if (!p.attended_at) return;
      try {
        const d = new Date(p.attended_at);
        if (isNaN(d.getTime())) return;
        const { hour, minute } = getBangkokHourAndMinute(d);
        const key = `${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')} น.`;
        timeMap[key] = (timeMap[key] || 0) + 1;
      } catch (e) {
        // Ignore
      }
    });

    const scanDistribution = Object.keys(timeMap)
      .sort()
      .map(time => ({
        time,
        count: timeMap[time]
      }));

    // 8. Gender comparison stats (computed using base filters)
    let genderPresentList: any[] = [];
    let genderAbsentList: any[] = [];

    if (targetSessionId === 'all') {
      let attBaseFilterSql = baseFilterSql.replace(/(class_year|major_code|room|prefix)/g, 'a.$1');
      const presentStmt = db.prepare(`
        SELECT a.prefix FROM attendances a
        WHERE 1=1 ${attBaseFilterSql}
      `);
      genderPresentList = presentStmt.all(...baseFilterParams) as any[];

      for (const session of allSessions) {
        const sessionAbsentStmt = db.prepare(`
          SELECT prefix FROM students 
          WHERE 1=1 ${baseFilterSql} 
            AND student_id NOT IN (
              SELECT student_id FROM attendances WHERE session_id = ?
            )
        `);
        const sessionAbsents = sessionAbsentStmt.all(...baseFilterParams, session.id) as any[];
        genderAbsentList.push(...sessionAbsents);
      }
    } else {
      const presentStmt = db.prepare(`
        SELECT prefix FROM attendances 
        WHERE session_id = ? ${baseFilterSql}
      `);
      genderPresentList = presentStmt.all(targetSessionId, ...baseFilterParams) as any[];

      const absentStmt = db.prepare(`
        SELECT prefix FROM students 
        WHERE 1=1 ${baseFilterSql} 
          AND student_id NOT IN (
            SELECT student_id FROM attendances WHERE session_id = ?
          )
      `);
      genderAbsentList = absentStmt.all(...baseFilterParams, targetSessionId) as any[];
    }

    let mPres = 0, fPres = 0;
    genderPresentList.forEach(p => {
      if (getGenderFromPrefix(p.prefix) === 'male') mPres++;
      else fPres++;
    });

    let mAbs = 0, fAbs = 0;
    genderAbsentList.forEach(a => {
      if (getGenderFromPrefix(a.prefix) === 'male') mAbs++;
      else fAbs++;
    });

    const mExp = mPres + mAbs;
    const fExp = fPres + fAbs;

    const genderStats = {
      male: {
        expected: mExp,
        present: mPres,
        absent: mAbs,
        rate: mExp > 0 ? Math.round((mPres / mExp) * 100) : 0
      },
      female: {
        expected: fExp,
        present: fPres,
        absent: fAbs,
        rate: fExp > 0 ? Math.round((fPres / fExp) * 100) : 0
      }
    };

    const filteredRoomStats = roomStats.filter(stat => !excludedGroupsList.includes(stat.room));

    res.json({
      sessions: allSessions,
      selectedSessionId: targetSessionId,
      totalExpected,
      totalPresent,
      totalAbsent,
      attendanceRate,
      presentList,
      absentList,
      weeklyTrend,
      roomStats: filteredRoomStats,
      allGroups: classGroups.map(g => ({
        code: `${g.year}${g.major_code}${g.room}`,
        label: `${g.year}${g.major_code}${g.room} (${g.level})`,
        level: g.level
      })),
      scanDistribution,
      genderStats
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch advanced dashboard stats' });
  }
});

// GET /api/admin/student-attendance/:studentId
app.get('/api/admin/student-attendance/:studentId', (req, res) => {
  try {
    const studentId = req.params.studentId;
    
    // 1. Fetch student info
    const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentId) as any;
    
    // If student not found in roster, check if they checked in at least once
    let studentInfo = student;
    if (!studentInfo) {
      const attendance = db.prepare('SELECT prefix, first_name, last_name, class_year, major_code, room FROM attendances WHERE student_id = ? LIMIT 1').get(studentId) as any;
      if (attendance) {
        studentInfo = {
          student_id: studentId,
          prefix: attendance.prefix,
          first_name: attendance.first_name,
          last_name: attendance.last_name,
          class_year: attendance.class_year,
          major_code: attendance.major_code,
          room: attendance.room,
          is_temporary: true
        };
      } else {
        return res.status(404).json({ error: 'ไม่พบข้อมูลนักศึกษารหัสนี้' });
      }
    }

    // 2. Fetch all sessions
    const sessions = db.prepare('SELECT id, week_number, title, date, is_active FROM sessions ORDER BY week_number ASC').all() as any[];

    // 3. Fetch check-in records for this student
    const checkins = db.prepare('SELECT session_id, attended_at FROM attendances WHERE student_id = ?').all(studentId) as any[];
    const checkinMap = new Map(checkins.map(c => [c.session_id, c.attended_at]));

    // 4. Combine session and check-in info
    const history = sessions.map(s => {
      const attendedAt = checkinMap.get(s.id);
      return {
        sessionId: s.id,
        weekNumber: s.week_number,
        title: s.title,
        date: s.date,
        status: attendedAt ? 'present' : 'absent',
        attended_at: attendedAt || null
      };
    });

    const totalSessions = sessions.length;
    const totalPresent = checkins.length;
    const totalAbsent = totalSessions - totalPresent;
    const attendanceRate = totalSessions > 0 ? Math.round((totalPresent / totalSessions) * 100) : 0;

    res.json({
      student: studentInfo,
      stats: {
        totalSessions,
        totalPresent,
        totalAbsent,
        attendanceRate
      },
      history
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch student attendance history' });
  }
});

app.get('/api/time', async (req, res) => {
  try {
    const datetime = await getThaiTimeISO();
    res.json({ datetime });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch current time' });
  }
});

// Helper to parse Thai name and extract prefix, first name, last name
function parseStudentName(fullName: string) {
  fullName = fullName.trim();
  const prefixes = ['นาย', 'นางสาว', 'นาง', 'เด็กชาย', 'เด็กหญิง', 'ด.ช.', 'ด.ญ.', 'น.ส.', 'ด.ญ', 'ด.ช'];
  let prefix = '';
  let restOfName = fullName;
  
  for (const p of prefixes) {
    if (fullName.startsWith(p)) {
      prefix = p;
      restOfName = fullName.slice(p.length).trim();
      break;
    }
  }

  // Normalize prefix to 'นาย' or 'นางสาว' (Gender Splitting)
  if (prefix === 'น.ส.' || prefix === 'น.ส' || prefix === 'นาง' || prefix === 'นางสาว' || prefix === 'เด็กหญิง' || prefix === 'ด.ญ.' || prefix === 'ด.ญ') {
    prefix = 'นางสาว';
  } else if (prefix === 'นาย' || prefix === 'เด็กชาย' || prefix === 'ด.ช.' || prefix === 'ด.ช') {
    prefix = 'นาย';
  }
  
  const parts = restOfName.split(/\s+/).filter(Boolean);
  const first_name = parts[0] || '';
  const last_name = parts.slice(1).join(' ') || '';
  
  return { prefix, first_name, last_name };
}

// Student APIs
app.get('/api/students', (req, res) => {
  const { search, level, year, major_code, room } = req.query;
  const { academic_year, term } = getActiveSettings();
  try {
    let query = 'SELECT * FROM students WHERE academic_year = ? AND term = ?';
    const params: any[] = [academic_year, term];
    
    if (search) {
      query += ' AND (student_id LIKE ? OR first_name LIKE ? OR last_name LIKE ?)';
      const searchParam = `%${search}%`;
      params.push(searchParam, searchParam, searchParam);
    }
    
    if (level) {
      query += ' AND level = ?';
      params.push(level);
    }
    
    if (year) {
      query += ' AND year = ?';
      params.push(year);
    }
    
    if (major_code) {
      query += ' AND major_code = ?';
      params.push(major_code);
    }
    
    if (room) {
      query += ' AND room = ?';
      params.push(room);
    }
    
    query += ' ORDER BY student_id ASC';
    
    const stmt = db.prepare(query);
    const list = stmt.all(params);
    res.json(list);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch students' });
  }
});

app.get('/api/students/:studentId', (req, res) => {
  const { studentId } = req.params;
  const { academic_year, term } = getActiveSettings();
  try {
    const stmt = db.prepare('SELECT * FROM students WHERE student_id = ? AND academic_year = ? AND term = ?');
    const student = stmt.get(studentId, academic_year, term);
    if (!student) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลนักศึกษาในระบบลงทะเบียนล่วงหน้า' });
    }
    res.json(student);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch student' });
  }
});

app.post('/api/students/import', (req, res) => {
  const { level, year, major_name, major_code, room, student_ids, student_names } = req.body;
  const { academic_year, term } = getActiveSettings();
  
  if (!level || !year || !major_name || !major_code || !room || !student_ids || !student_names) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }
  
  const ids = student_ids.split('\n').map((line: string) => line.trim()).filter(Boolean);
  const names = student_names.split('\n').map((line: string) => line.trim()).filter(Boolean);
  
  if (ids.length !== names.length) {
    return res.status(400).json({ error: `จำนวนรายการไม่เท่ากัน: รหัสนักศึกษามี ${ids.length} รายการ แต่รายชื่อมี ${names.length} รายการ` });
  }
  
  try {
    const insertStmt = db.prepare(`
      INSERT OR REPLACE INTO students (student_id, prefix, first_name, last_name, academic_year, term, level, year, major_name, major_code, room)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    const runTransaction = db.transaction((dataList: any[]) => {
      for (const data of dataList) {
        insertStmt.run(
          data.student_id,
          data.prefix,
          data.first_name,
          data.last_name,
          data.academic_year,
          data.term,
          data.level,
          data.year,
          data.major_name,
          data.major_code,
          data.room
        );
      }
    });
    
    const parsedStudents = ids.map((id: string, idx: number) => {
      const { prefix, first_name, last_name } = parseStudentName(names[idx]);
      return {
        student_id: id,
        prefix,
        first_name,
        last_name,
        academic_year,
        term,
        level: level.trim(),
        year: year.trim(),
        major_name: major_name.trim(),
        major_code: major_code.trim().toUpperCase(),
        room: room.trim()
      };
    });
    
    runTransaction(parsedStudents);
    res.json({ success: true, count: parsedStudents.length });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to import students' });
  }
});

app.put('/api/students/:id', (req, res) => {
  const { id } = req.params;
  const { student_id, prefix, first_name, last_name, level, year, major_name, major_code, room } = req.body;
  const { academic_year, term } = getActiveSettings();

  if (!student_id || !prefix || !first_name || !last_name || !level || !year || !major_name || !major_code || !room) {
    return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
  }

  if (!/^\d{11}$/.test(student_id)) {
    return res.status(400).json({ error: 'รหัสนักศึกษาต้องเป็นตัวเลข 11 หลักเท่านั้น' });
  }

  try {
    const checkStmt = db.prepare('SELECT id FROM students WHERE student_id = ? AND academic_year = ? AND term = ? AND id != ?');
    const existing = checkStmt.get(student_id, academic_year, term, id);
    if (existing) {
      return res.status(400).json({ error: 'รหัสนักศึกษานี้ถูกใช้งานโดยนักศึกษาคนอื่นในเทอมนี้แล้ว' });
    }

    const stmt = db.prepare(`
      UPDATE students 
      SET student_id = ?, prefix = ?, first_name = ?, last_name = ?, level = ?, year = ?, major_name = ?, major_code = ?, room = ?
      WHERE id = ?
    `);
    stmt.run(student_id, prefix, first_name, last_name, level, year, major_name, major_code, room, id);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update student' });
  }
});

app.delete('/api/students/:id', (req, res) => {
  const { id } = req.params;
  try {
    const stmt = db.prepare('DELETE FROM students WHERE id = ?');
    stmt.run(id);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete student' });
  }
});

app.delete('/api/students', (req, res) => {
  try {
    const stmt = db.prepare('DELETE FROM students');
    stmt.run();
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to clear students roster' });
  }
});

// ============================================================
// BACKUP SYSTEM ROUTES
// ============================================================

const dataDir = path.join(__dirname, '../data');
const backupDir = path.join(dataDir, 'backups');
const snapshotsDir = path.join(backupDir, 'snapshots');

// Ensure backup directories exist
if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
if (!fs.existsSync(snapshotsDir)) fs.mkdirSync(snapshotsDir, { recursive: true });

// Multer for import uploads (memory storage)
const importStorage = multer.memoryStorage();
const importUpload = multer({ storage: importStorage, limits: { fileSize: 100 * 1024 * 1024 } });

function logBackupAction(log_type: string, action: string, description: string, metadata: object, status: string = 'success') {
  try {
    db.prepare(
      'INSERT INTO backup_logs (log_type, action, description, metadata, status) VALUES (?, ?, ?, ?, ?)'
    ).run(log_type, action, description, JSON.stringify(metadata), status);
  } catch (e) {
    console.error('Error writing backup log:', e);
  }
}

function getTableRecordCounts(): Record<string, number> {
  const tables = ['settings', 'sessions', 'attendances', 'majors', 'students', 'academic_years', 'attendance_remarks'];
  const counts: Record<string, number> = {};
  for (const t of tables) {
    try {
      const row = db.prepare(`SELECT COUNT(*) as cnt FROM ${t}`).get() as { cnt: number };
      counts[t] = row.cnt;
    } catch { counts[t] = 0; }
  }
  return counts;
}

// GET /api/backup/export — Export all tables as downloadable JSON
app.get('/api/backup/export', (req, res) => {
  try {
    const tables = ['settings', 'sessions', 'attendances', 'majors', 'students', 'academic_years', 'attendance_remarks'];
    const exportData: Record<string, any[]> = {};
    for (const table of tables) {
      try {
        let rows = db.prepare(`SELECT * FROM ${table}`).all() as any[];
        if (table === 'settings') {
          rows = rows.map(r => {
            const { credentials_json, ...rest } = r;
            return rest;
          });
        }
        exportData[table] = rows;
      } catch { exportData[table] = []; }
    }
    const payload = {
      exported_at: new Date().toISOString(),
      version: '1.0',
      system: 'AAS-Activity-Attendance-System',
      record_counts: getTableRecordCounts(),
      data: exportData
    };
    const filename = `AAS_backup_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    logBackupAction('export', 'EXPORT_DATA', 'ส่งออกข้อมูลทั้งระบบเป็นไฟล์ JSON', { filename, record_counts: payload.record_counts });
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/json');
    res.json(payload);
  } catch (error) {
    console.error('Export error:', error);
    logBackupAction('export', 'EXPORT_DATA', 'ส่งออกข้อมูลล้มเหลว', {}, 'error');
    res.status(500).json({ error: 'Export failed' });
  }
});

// POST /api/backup/import — Import JSON backup
app.post('/api/backup/import', importUpload.single('backup_file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'ไม่พบไฟล์ที่อัปโหลด' });
    }
    const raw = req.file.buffer.toString('utf8');
    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      return res.status(400).json({ error: 'รูปแบบไฟล์ไม่ถูกต้อง ต้องเป็น JSON' });
    }
    if (!payload.data || !payload.version) {
      return res.status(400).json({ error: 'ไฟล์ backup ไม่ถูกต้อง (missing data/version fields)' });
    }
    const { data } = payload;
    const importedCounts: Record<string, number> = {};
    const importTx = db.transaction(() => {
      // Sessions
      if (Array.isArray(data.sessions)) {
        db.prepare('DELETE FROM sessions').run();
        const ins = db.prepare(`
          INSERT OR REPLACE INTO sessions (
            id, week_number, title, date, is_active, close_at, created_at, academic_year, term, token, latitude, longitude, radius, require_device_fingerprint
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of data.sessions) {
          ins.run(
            r.id,
            r.week_number,
            r.title,
            r.date,
            r.is_active !== undefined ? r.is_active : 1,
            r.close_at || null,
            r.created_at,
            r.academic_year,
            r.term,
            r.token || null,
            r.latitude !== undefined ? r.latitude : null,
            r.longitude !== undefined ? r.longitude : null,
            r.radius !== undefined ? r.radius : 500,
            r.require_device_fingerprint !== undefined ? r.require_device_fingerprint : 0
          );
        }
        importedCounts['sessions'] = data.sessions.length;
      }
      // Attendances
      if (Array.isArray(data.attendances)) {
        db.prepare('DELETE FROM attendances').run();
        const ins = db.prepare(`
          INSERT OR REPLACE INTO attendances (
            id, session_id, prefix, first_name, last_name, student_id, major, class_year, major_code, room, attended_at, academic_year, term, level, year, major_name, device_uuid, latitude, longitude, ip_address, confidence_score, device_flags, hardware_fingerprint
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of data.attendances) {
          ins.run(
            r.id,
            r.session_id,
            r.prefix || null,
            r.first_name,
            r.last_name,
            r.student_id,
            r.major || null,
            r.class_year || null,
            r.major_code || null,
            r.room || null,
            r.attended_at,
            r.academic_year,
            r.term,
            r.level || null,
            r.year || null,
            r.major_name || null,
            r.device_uuid || null,
            r.latitude !== undefined ? r.latitude : null,
            r.longitude !== undefined ? r.longitude : null,
            r.ip_address || null,
            r.confidence_score !== undefined ? r.confidence_score : null,
            r.device_flags || null,
            r.hardware_fingerprint || null
          );
        }
        importedCounts['attendances'] = data.attendances.length;
      }
      // Students
      if (Array.isArray(data.students)) {
        db.prepare('DELETE FROM students').run();
        const ins = db.prepare('INSERT OR REPLACE INTO students (id,student_id,prefix,first_name,last_name,academic_year,term,level,year,major_name,major_code,room,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const r of data.students) ins.run(r.id,r.student_id,r.prefix,r.first_name,r.last_name,r.academic_year,r.term,r.level,r.year,r.major_name,r.major_code,r.room,r.created_at);
        importedCounts['students'] = data.students.length;
      }
      // Majors
      if (Array.isArray(data.majors)) {
        db.prepare('DELETE FROM majors').run();
        const ins = db.prepare('INSERT OR REPLACE INTO majors (id,academic_year,term,level,year,major_name,major_code,room,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
        for (const r of data.majors) ins.run(r.id,r.academic_year,r.term,r.level,r.year,r.major_name,r.major_code,r.room,r.created_at);
        importedCounts['majors'] = data.majors.length;
      }
      // Academic Years
      if (Array.isArray(data.academic_years)) {
        db.prepare('DELETE FROM academic_years').run();
        const ins = db.prepare('INSERT OR REPLACE INTO academic_years (id,year,term,is_active,created_at) VALUES (?,?,?,?,?)');
        for (const r of data.academic_years) ins.run(r.id,r.year,r.term,r.is_active,r.created_at);
        importedCounts['academic_years'] = data.academic_years.length;
      }
      // Attendance Remarks
      if (Array.isArray(data.attendance_remarks)) {
        db.prepare('DELETE FROM attendance_remarks').run();
        const ins = db.prepare('INSERT OR REPLACE INTO attendance_remarks (id,session_id,student_id,remark,created_at) VALUES (?,?,?,?,?)');
        for (const r of data.attendance_remarks) ins.run(r.id,r.session_id,r.student_id,r.remark,r.created_at);
        importedCounts['attendance_remarks'] = data.attendance_remarks.length;
      }
    });
    
    db.pragma('foreign_keys = OFF');
    try {
      importTx();
    } finally {
      db.pragma('foreign_keys = ON');
    }

    logBackupAction('import', 'IMPORT_DATA', `นำเข้าข้อมูลจากไฟล์ ${req.file.originalname}`, { filename: req.file.originalname, original_exported_at: payload.exported_at, imported_counts: importedCounts });
    res.json({ success: true, imported_counts: importedCounts });
  } catch (error: any) {
    console.error('Import error:', error);
    logBackupAction('import', 'IMPORT_DATA', 'นำเข้าข้อมูลล้มเหลว', { error: String(error) }, 'error');
    res.status(500).json({ error: 'Import failed: ' + error.message });
  }
});

// POST /api/backup/snapshot — Create a SQLite file snapshot
app.post('/api/backup/snapshot', express.json(), async (req, res) => {
  try {
    const label = (req.body?.label || '').trim() || 'snapshot';
    const description = (req.body?.description || '').trim();
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const snapshotId = `snap_${ts}`;
    const filename = `${snapshotId}.sqlite`;
    const destPath = path.join(snapshotsDir, filename);
    // Use SQLite backup API via better-sqlite3
    await (db as any).backup(destPath);
    const stats = fs.statSync(destPath);
    const counts = getTableRecordCounts();
    const metadata = {
      snapshotId,
      filename,
      label,
      description,
      size_bytes: stats.size,
      record_counts: counts,
      created_at: new Date().toISOString()
    };
    logBackupAction('snapshot', 'CREATE_SNAPSHOT', `สร้าง snapshot: ${label}`, metadata);
    res.json({ success: true, snapshot: metadata });
  } catch (error: any) {
    console.error('Snapshot error:', error);
    logBackupAction('snapshot', 'CREATE_SNAPSHOT', 'สร้าง snapshot ล้มเหลว', { error: String(error) }, 'error');
    res.status(500).json({ error: 'Snapshot failed: ' + error.message });
  }
});

// GET /api/backup/snapshots — List all snapshots
app.get('/api/backup/snapshots', (req, res) => {
  try {
    const snapshotLogs = db.prepare(
      `SELECT * FROM backup_logs WHERE log_type = 'snapshot' AND action = 'CREATE_SNAPSHOT' AND status = 'success' ORDER BY created_at DESC`
    ).all() as any[];
    const snapshots = snapshotLogs.map(log => {
      let meta: any = {};
      try { meta = JSON.parse(log.metadata || '{}'); } catch {}
      // Check if file still exists
      const filePath = path.join(snapshotsDir, meta.filename || '');
      const fileExists = meta.filename ? fs.existsSync(filePath) : false;
      let size_bytes = meta.size_bytes || 0;
      if (fileExists) {
        try { size_bytes = fs.statSync(filePath).size; } catch {}
      }
      return {
        id: log.id,
        snapshotId: meta.snapshotId,
        filename: meta.filename,
        label: meta.label || 'snapshot',
        description: meta.description || '',
        size_bytes,
        record_counts: meta.record_counts || {},
        created_at: log.created_at,
        file_exists: fileExists
      };
    });
    res.json(snapshots);
  } catch (error) {
    console.error('List snapshots error:', error);
    res.status(500).json({ error: 'Failed to list snapshots' });
  }
});

// POST /api/backup/rollback/:snapshotId — Rollback from snapshot
app.post('/api/backup/rollback/:snapshotId', async (req, res) => {
  try {
    const { snapshotId } = req.params;
    // Find snapshot log
    const snapshotLog = db.prepare(
      `SELECT * FROM backup_logs WHERE log_type = 'snapshot' AND action = 'CREATE_SNAPSHOT' AND status = 'success' AND id = ?`
    ).get(snapshotId) as any;
    if (!snapshotLog) {
      return res.status(404).json({ error: 'ไม่พบ snapshot ที่ระบุ' });
    }
    let meta: any = {};
    try { meta = JSON.parse(snapshotLog.metadata || '{}'); } catch {}
    const snapshotFile = path.join(snapshotsDir, meta.filename || '');
    if (!fs.existsSync(snapshotFile)) {
      return res.status(404).json({ error: 'ไม่พบไฟล์ snapshot บนเซิร์ฟเวอร์' });
    }
    // Before rollback: take automatic pre-rollback snapshot
    const preTs = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const preSnapshotId = `snap_prerollback_${preTs}`;
    const preFilename = `${preSnapshotId}.sqlite`;
    const preDest = path.join(snapshotsDir, preFilename);
    try {
      await (db as any).backup(preDest);
      const preStats = fs.statSync(preDest);
      logBackupAction('snapshot', 'CREATE_SNAPSHOT', `Auto snapshot ก่อน rollback`, {
        snapshotId: preSnapshotId,
        filename: preFilename,
        label: `[Auto] ก่อน rollback ไปยัง ${meta.label}`,
        description: 'สร้างอัตโนมัติก่อนทำ rollback',
        size_bytes: preStats.size,
        record_counts: getTableRecordCounts(),
        created_at: new Date().toISOString()
      });
    } catch (e) { console.error('Pre-rollback snapshot failed:', e); }
    // Restore: read snapshot data and write into current DB
    const Database = require('better-sqlite3');
    const snapDb = new Database(snapshotFile, { readonly: true });
    const tables = ['sessions', 'attendances', 'students', 'majors', 'academic_years', 'attendance_remarks'];
    const rollbackTx = db.transaction(() => {
      for (const table of tables) {
        try {
          db.prepare(`DELETE FROM ${table}`).run();
          const rows = snapDb.prepare(`SELECT * FROM ${table}`).all() as any[];
          if (rows.length === 0) continue;
          const cols = Object.keys(rows[0]);
          const placeholders = cols.map(() => '?').join(',');
          const ins = db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES (${placeholders})`);
          for (const row of rows) ins.run(cols.map((c: string) => row[c]));
        } catch (e) { console.error(`Rollback table ${table} error:`, e); }
      }
    });
    db.pragma('foreign_keys = OFF');
    try {
      rollbackTx();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    snapDb.close();
    const restoredCounts = getTableRecordCounts();
    logBackupAction('rollback', 'ROLLBACK_DATA', `คืนข้อมูลจาก snapshot: ${meta.label}`, {
      from_snapshot_id: meta.snapshotId,
      from_snapshot_label: meta.label,
      from_snapshot_created_at: snapshotLog.created_at,
      restored_counts: restoredCounts
    });
    res.json({ success: true, restored_counts: restoredCounts, from_snapshot: meta.label });
  } catch (error: any) {
    console.error('Rollback error:', error);
    logBackupAction('rollback', 'ROLLBACK_DATA', 'Rollback ล้มเหลว', { error: String(error) }, 'error');
    res.status(500).json({ error: 'Rollback failed: ' + error.message });
  }
});

// DELETE /api/backup/snapshots/:snapshotId — Delete snapshot
app.delete('/api/backup/snapshots/:snapshotId', (req, res) => {
  try {
    const { snapshotId } = req.params;
    const snapshotLog = db.prepare(
      `SELECT * FROM backup_logs WHERE id = ? AND log_type = 'snapshot'`
    ).get(snapshotId) as any;
    if (!snapshotLog) {
      return res.status(404).json({ error: 'ไม่พบ snapshot' });
    }
    let meta: any = {};
    try { meta = JSON.parse(snapshotLog.metadata || '{}'); } catch {}
    if (meta.filename) {
      const filePath = path.join(snapshotsDir, meta.filename);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    db.prepare('DELETE FROM backup_logs WHERE id = ?').run(snapshotId);
    res.json({ success: true });
  } catch (error: any) {
    console.error('Delete snapshot error:', error);
    res.status(500).json({ error: 'Delete snapshot failed' });
  }
});

// GET /api/backup/logs — Get all backup logs
app.get('/api/backup/logs', (req, res) => {
  try {
    const log_type = req.query.log_type as string | undefined;
    const limit = parseInt(req.query.limit as string || '100', 10);
    let query = 'SELECT * FROM backup_logs';
    const params: any[] = [];
    if (log_type) {
      query += ' WHERE log_type = ?';
      params.push(log_type);
    }
    query += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit);
    const logs = db.prepare(query).all(...params) as any[];
    const parsed = logs.map(l => ({ ...l, metadata: (() => { try { return JSON.parse(l.metadata || '{}'); } catch { return {}; } })() }));
    res.json(parsed);
  } catch (error) {
    console.error('Logs error:', error);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

// GET /api/backup/download/:snapshotId — Download snapshot file
app.get('/api/backup/download/:snapshotId', (req, res) => {
  try {
    const { snapshotId } = req.params;
    const snapshotLog = db.prepare(
      `SELECT * FROM backup_logs WHERE id = ? AND log_type = 'snapshot'`
    ).get(snapshotId) as any;
    if (!snapshotLog) return res.status(404).json({ error: 'ไม่พบ snapshot' });
    let meta: any = {};
    try { meta = JSON.parse(snapshotLog.metadata || '{}'); } catch {}
    const filePath = path.join(snapshotsDir, meta.filename || '');
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'ไม่พบไฟล์ snapshot' });
    res.download(filePath, meta.filename);
  } catch (error) {
    console.error('Download snapshot error:', error);
    res.status(500).json({ error: 'Download failed' });
  }
});

// ============================================================================
// MORNING ASSEMBLY (ระบบเช็กชื่อเข้าแถวหน้าเสาธง) ENDPOINTS & LOGIC
// ============================================================================

const assemblyUploadsDir = path.join(__dirname, '../uploads/assembly');
if (!fs.existsSync(assemblyUploadsDir)) {
  fs.mkdirSync(assemblyUploadsDir, { recursive: true });
}

const assemblyUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      cb(null, assemblyUploadsDir);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname) || '.jpg';
      const uniqueName = `assembly_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
      cb(null, uniqueName);
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024 }
});

function getBangkokDateOnly(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
  return parts; // Returns YYYY-MM-DD
}

function getBangkokTimeOnly(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date);
  return parts; // Returns HH:mm
}

function getBangkokDayNum(date: Date = new Date()): number {
  const dayStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    weekday: 'short'
  }).format(date);
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return map[dayStr] ?? date.getDay();
}

function saveBase64AssemblyPhoto(base64Data: string): string | null {
  try {
    const matches = base64Data.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
    let buffer: Buffer;
    let ext = '.jpg';
    if (matches && matches.length === 3) {
      ext = matches[1] === 'png' ? '.png' : '.jpg';
      buffer = Buffer.from(matches[2], 'base64');
    } else {
      buffer = Buffer.from(base64Data, 'base64');
    }
    const filename = `assembly_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const fullPath = path.join(assemblyUploadsDir, filename);
    fs.writeFileSync(fullPath, buffer);
    return `/uploads/assembly/${filename}`;
  } catch (err) {
    console.error('Error saving base64 assembly photo:', err);
    return null;
  }
}

async function syncAssemblyToGoogleSheets(record: {
  academic_year: string;
  term: string;
  date: string;
  attended_at: string;
  status: string;
  level: string;
  year: string;
  major_code: string;
  major_name: string;
  room: string;
  student_id: string;
  prefix: string;
  first_name: string;
  last_name: string;
  matched_location: string;
}) {
  try {
    const settings = db.prepare('SELECT * FROM settings WHERE id = 1').get() as { sheet_id: string; credentials_json: string } | undefined;
    if (!settings || !settings.sheet_id || !settings.credentials_json) return;

    const rawSheetId = settings.sheet_id;
    const match = rawSheetId.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    const spreadsheetId = match ? match[1] : rawSheetId.trim();
    const sheets = getSheetsClient(settings.credentials_json);

    const sheetTabTitle = 'ประวัติเข้าแถว';

    // Check if sheet tab exists, if not create it
    try {
      const meta = await sheets.spreadsheets.get({ spreadsheetId });
      const tabExists = (meta.data.sheets || []).some((s: any) => s.properties?.title === sheetTabTitle);

      if (!tabExists) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: {
            requests: [
              {
                addSheet: {
                  properties: { title: sheetTabTitle }
                }
              }
            ]
          }
        });
        // Add headers
        await sheets.spreadsheets.values.append({
          spreadsheetId,
          range: `'${sheetTabTitle}'!A1`,
          valueInputOption: 'USER_ENTERED',
          requestBody: {
            values: [[
              'ปีการศึกษา', 'เทอม', 'วันที่', 'เวลาเช็กชื่อ', 'สถานะ',
              'ระดับชั้น', 'ชั้นปี', 'รหัสสาขา', 'ชื่อสาขาวิชา', 'กลุ่มห้อง',
              'รหัสนักศึกษา', 'คำนำหน้า', 'ชื่อจริง', 'นามสกุล', 'จุดเช็กชื่อ'
            ]]
          }
        });
      }
    } catch (e) {
      console.warn('Google Sheet tab check/creation warning:', e);
    }

    const statusLabel = record.status === 'present' ? 'มา' : record.status === 'late' ? 'สาย' : record.status === 'leave' ? 'ลา' : 'ขาด';
    const values = [[
      record.academic_year,
      record.term,
      record.date,
      new Date(record.attended_at).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok' }),
      statusLabel,
      record.level,
      record.year,
      record.major_code,
      record.major_name,
      record.room,
      record.student_id,
      record.prefix || '',
      record.first_name,
      record.last_name,
      record.matched_location || '-'
    ]];

    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `'${sheetTabTitle}'!A:O`,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values }
    });
  } catch (error) {
    console.error('Failed to sync assembly to Google Sheets:', error);
  }
}

function getOrCreateTodayAssemblySession(): any {
  const today = getBangkokDateOnly();
  const activeSem = getActiveSettings();
  let session = db.prepare('SELECT * FROM assembly_sessions WHERE date = ?').get(today) as any;
  if (!session) {
    const dailyToken = crypto.randomBytes(8).toString('hex');
    db.prepare(`
      INSERT INTO assembly_sessions (date, daily_token, is_active, academic_year, term)
      VALUES (?, ?, 1, ?, ?)
    `).run(today, dailyToken, activeSem.academic_year, activeSem.term);
    session = db.prepare('SELECT * FROM assembly_sessions WHERE date = ?').get(today);
  }
  return session;
}

// 1. GET /api/assembly/settings
app.get('/api/assembly/settings', (req, res) => {
  try {
    let settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    if (!settings) {
      const defaultToken = crypto.randomBytes(8).toString('hex');
      db.prepare(`
        INSERT INTO assembly_settings (id, is_enabled, qr_mode, static_token, start_time, late_time, close_time, active_days, require_device_fingerprint)
        VALUES (1, 1, 'static', ?, '07:30', '08:00', '08:30', '1,2,3,4,5', 0)
      `).run(defaultToken);
      settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get();
    }
    const activeSem = getActiveSettings();
    const todaySession = getOrCreateTodayAssemblySession();
    res.json({
      ...settings,
      is_enabled: settings.is_enabled === 1 || settings.is_enabled === true ? 1 : 0,
      require_photo: settings.require_photo === 1 || settings.require_photo === true ? 1 : 0,
      require_gps: settings.require_gps === 1 || settings.require_gps === true ? 1 : 0,
      require_device_fingerprint: settings.require_device_fingerprint === 1 || settings.require_device_fingerprint === true ? 1 : 0,
      location2_enabled: settings.location2_enabled === 1 || settings.location2_enabled === true ? 1 : 0,
      active_days_voc: settings.active_days_voc || '1,3,5',
      active_days_dvoc: settings.active_days_dvoc || '2,4',
      academic_year: activeSem.academic_year,
      term: activeSem.term,
      today_date: getBangkokDateOnly(),
      today_daily_token: todaySession.daily_token
    });
  } catch (error) {
    console.error('Error getting assembly settings:', error);
    res.status(500).json({ error: 'Failed to fetch assembly settings' });
  }
});

// 2. POST /api/assembly/settings
app.post('/api/assembly/settings', (req, res) => {
  try {
    const {
      is_enabled,
      qr_mode,
      start_time,
      late_time,
      close_time,
      active_days,
      active_days_voc,
      active_days_dvoc,
      require_photo,
      require_gps,
      require_device_fingerprint,
      start_date,
      end_date_type,
      end_date,
      location1_name,
      location1_lat,
      location1_lng,
      location1_radius,
      location2_enabled,
      location2_name,
      location2_lat,
      location2_lng,
      location2_radius,
      regenerate_static_token
    } = req.body;

    let current = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    if (!current) {
      const defaultToken = crypto.randomBytes(8).toString('hex');
      db.prepare(`
        INSERT INTO assembly_settings (id, is_enabled, qr_mode, static_token, start_time, late_time, close_time, active_days, require_device_fingerprint)
        VALUES (1, 1, 'static', ?, '07:30', '08:00', '08:30', '1,2,3,4,5', 0)
      `).run(defaultToken);
      current = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    }

    if (start_date !== undefined && !start_date) {
      return res.status(400).json({ error: 'กรุณาระบุวันเริ่มต้นนับการเข้าแถว (วันเปิดภาคเรียน)' });
    }

    const resolvedStartDate = start_date !== undefined ? start_date : (current.start_date || '2026-05-18');
    const resolvedEndDateType = end_date_type !== undefined ? end_date_type : (current.end_date_type || 'manual');
    const resolvedEndDate = end_date !== undefined ? (end_date || null) : (current.end_date || null);

    if (resolvedEndDateType === 'specific' && resolvedEndDate && resolvedStartDate && resolvedEndDate < resolvedStartDate) {
      return res.status(400).json({ error: 'วันสิ้นสุดภาคเรียนต้องอยู่หลังวันเริ่มต้นภาคเรียน' });
    }

    let staticToken = current.static_token;
    if (!staticToken || regenerate_static_token) {
      staticToken = crypto.randomBytes(8).toString('hex');
    }

    const resolvedIsEnabled = is_enabled !== undefined ? (is_enabled ? 1 : 0) : (current.is_enabled ?? 1);
    const resolvedQrMode = qr_mode !== undefined ? qr_mode : (current.qr_mode || 'static');
    const resolvedStartTime = start_time !== undefined ? start_time : (current.start_time || '07:30');
    const resolvedLateTime = late_time !== undefined ? late_time : (current.late_time || '08:00');
    const resolvedCloseTime = close_time !== undefined ? close_time : (current.close_time || '08:30');
    const resolvedActiveDays = active_days !== undefined ? active_days : (current.active_days || '1,2,3,4,5');
    const resolvedActiveDaysVoc = active_days_voc !== undefined ? active_days_voc : (current.active_days_voc || '1,3,5');
    const resolvedActiveDaysDvoc = active_days_dvoc !== undefined ? active_days_dvoc : (current.active_days_dvoc || '2,4');
    const resolvedRequirePhoto = require_photo !== undefined ? (require_photo ? 1 : 0) : (current.require_photo ?? 1);
    const resolvedRequireGps = require_gps !== undefined ? (require_gps ? 1 : 0) : (current.require_gps ?? 1);
    const resolvedRequireFingerprint = require_device_fingerprint !== undefined ? (require_device_fingerprint ? 1 : 0) : (current.require_device_fingerprint ?? 0);
    const resolvedLocation1Name = location1_name !== undefined ? location1_name : (current.location1_name || 'ลานหน้าเสาธง');

    const parseCoord = (val: any, fallback: any) => {
      if (val === null || val === '') return null;
      if (val !== undefined) {
        const num = parseFloat(val);
        return isNaN(num) ? null : num;
      }
      return fallback !== undefined ? fallback : null;
    };

    const resolvedLoc1Lat = parseCoord(location1_lat, current.location1_lat);
    const resolvedLoc1Lng = parseCoord(location1_lng, current.location1_lng);
    const resolvedLoc1Radius = location1_radius !== undefined && location1_radius !== '' ? (parseInt(location1_radius, 10) || 150) : (current.location1_radius || 150);

    const resolvedLoc2Enabled = location2_enabled !== undefined ? (location2_enabled ? 1 : 0) : (current.location2_enabled ?? 0);
    const resolvedLoc2Name = location2_name !== undefined ? location2_name : (current.location2_name || 'โดมอเนกประสงค์');
    const resolvedLoc2Lat = parseCoord(location2_lat, current.location2_lat);
    const resolvedLoc2Lng = parseCoord(location2_lng, current.location2_lng);
    const resolvedLoc2Radius = location2_radius !== undefined && location2_radius !== '' ? (parseInt(location2_radius, 10) || 150) : (current.location2_radius || 150);

    db.prepare(`
      UPDATE assembly_settings SET
        is_enabled = ?,
        qr_mode = ?,
        static_token = ?,
        start_time = ?,
        late_time = ?,
        close_time = ?,
        active_days = ?,
        active_days_voc = ?,
        active_days_dvoc = ?,
        require_photo = ?,
        require_gps = ?,
        require_device_fingerprint = ?,
        start_date = ?,
        end_date_type = ?,
        end_date = ?,
        location1_name = ?,
        location1_lat = ?,
        location1_lng = ?,
        location1_radius = ?,
        location2_enabled = ?,
        location2_name = ?,
        location2_lat = ?,
        location2_lng = ?,
        location2_radius = ?
      WHERE id = 1
    `).run(
      resolvedIsEnabled,
      resolvedQrMode,
      staticToken,
      resolvedStartTime,
      resolvedLateTime,
      resolvedCloseTime,
      resolvedActiveDays,
      resolvedActiveDaysVoc,
      resolvedActiveDaysDvoc,
      resolvedRequirePhoto,
      resolvedRequireGps,
      resolvedRequireFingerprint,
      resolvedStartDate,
      resolvedEndDateType,
      resolvedEndDate,
      resolvedLocation1Name,
      resolvedLoc1Lat,
      resolvedLoc1Lng,
      resolvedLoc1Radius,
      resolvedLoc2Enabled,
      resolvedLoc2Name,
      resolvedLoc2Lat,
      resolvedLoc2Lng,
      resolvedLoc2Radius
    );

    const updated = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    const activeSem = getActiveSettings();
    const todaySession = getOrCreateTodayAssemblySession();

    res.json({
      success: true,
      static_token: staticToken,
      settings: {
        ...updated,
        is_enabled: updated.is_enabled === 1 ? 1 : 0,
        require_photo: updated.require_photo === 1 ? 1 : 0,
        require_gps: updated.require_gps === 1 ? 1 : 0,
        require_device_fingerprint: updated.require_device_fingerprint === 1 ? 1 : 0,
        location2_enabled: updated.location2_enabled === 1 ? 1 : 0,
        academic_year: activeSem.academic_year,
        term: activeSem.term,
        today_date: getBangkokDateOnly(),
        today_daily_token: todaySession.daily_token
      }
    });
  } catch (error) {
    console.error('Error updating assembly settings:', error);
    res.status(500).json({ error: 'Failed to update assembly settings' });
  }
});

// 3. POST /api/assembly/override (Manual open/close override)
app.post('/api/assembly/override', (req, res) => {
  try {
    const { open } = req.body;
    const today = getBangkokDateOnly();
    const overrideVal = open ? 1 : 0;
    db.prepare(`
      UPDATE assembly_settings SET
        manual_override_open = ?,
        manual_override_date = ?
      WHERE id = 1
    `).run(overrideVal, today);

    res.json({ success: true, manual_override_open: overrideVal, manual_override_date: today });
  } catch (error) {
    console.error('Error overriding assembly status:', error);
    res.status(500).json({ error: 'Failed to override assembly status' });
  }
});

// 4. Holidays CRUD
app.get('/api/assembly/holidays', (req, res) => {
  try {
    const activeSem = getActiveSettings();
    const holidays = db.prepare(`
      SELECT * FROM assembly_holidays 
      WHERE academic_year = ? AND term = ? 
      ORDER BY date ASC
    `).all(activeSem.academic_year, activeSem.term);
    res.json(holidays);
  } catch (error) {
    console.error('Error fetching holidays:', error);
    res.status(500).json({ error: 'Failed to fetch holidays' });
  }
});

app.post('/api/assembly/holidays', (req, res) => {
  try {
    const { date, title } = req.body;
    if (!date || !title) {
      return res.status(400).json({ error: 'กรุณากรอกวันที่และชื่อวันหยุด' });
    }
    const activeSem = getActiveSettings();
    db.prepare(`
      INSERT INTO assembly_holidays (date, title, academic_year, term)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET title = excluded.title
    `).run(date, title.trim(), activeSem.academic_year, activeSem.term);
    res.json({ success: true });
  } catch (error) {
    console.error('Error saving holiday:', error);
    res.status(500).json({ error: 'Failed to save holiday' });
  }
});

app.delete('/api/assembly/holidays/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM assembly_holidays WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting holiday:', error);
    res.status(500).json({ error: 'Failed to delete holiday' });
  }
});

// 5. GET /api/assembly/check-status (Public status for scan page)
app.get('/api/assembly/check-status', (req, res) => {
  try {
    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    if (!settings || settings.is_enabled === 0) {
      return res.json({
        isOpen: false,
        reason: 'ระบบเช็กชื่อเข้าแถวถูกปิดการใช้งานชั่วคราวโดยผู้ดูแลระบบ'
      });
    }

    const todayDate = getBangkokDateOnly();
    const currentTime = getBangkokTimeOnly();
    const dayNum = getBangkokDayNum();
    const todaySession = getOrCreateTodayAssemblySession();

    // Check manual override
    const isOverridden = settings.manual_override_open === 1 && settings.manual_override_date === todayDate;

    // Check semester start date
    if (settings.start_date && todayDate < settings.start_date && !isOverridden) {
      return res.json({
        isOpen: false,
        isBeforeSemester: true,
        reason: `ยังไม่ถึงกำหนดวันเริ่มต้นภาคเรียน (เริ่มวันที่ ${settings.start_date})`,
        todayDate,
        currentTime,
        startDate: settings.start_date
      });
    }

    // Check semester end date (if specific)
    if (settings.end_date_type === 'specific' && settings.end_date && todayDate > settings.end_date && !isOverridden) {
      return res.json({
        isOpen: false,
        isAfterSemester: true,
        reason: `สิ้นสุดภาคเรียนแล้ว (ปิดรับการเข้าแถวตั้งแต่วันที่ ${settings.end_date})`,
        todayDate,
        currentTime,
        endDate: settings.end_date
      });
    }

    // Check holiday
    const holiday = db.prepare('SELECT * FROM assembly_holidays WHERE date = ?').get(todayDate) as any;
    if (holiday && !isOverridden) {
      return res.json({
        isOpen: false,
        isHoliday: true,
        reason: `วันนี้เป็นวันหยุด: ${holiday.title}`,
        todayDate,
        currentTime
      });
    }

    // Check day of week
    const activeDays = (settings.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    if (!activeDays.includes(dayNum) && !isOverridden) {
      return res.json({
        isOpen: false,
        isExcludedDay: true,
        reason: 'วันนี้ไม่ใช่วันเข้าแถวตามกำหนดการ',
        todayDate,
        currentTime
      });
    }

    // Time window logic
    let isOpen = true;
    let currentStatus: 'present' | 'late' | 'closed' | 'not_started' = 'present';
    let reason = '';

    if (!isOverridden) {
      if (currentTime < settings.start_time) {
        isOpen = false;
        currentStatus = 'not_started';
        reason = `ยังไม่ถึงเวลาเริ่มเข้าแถว (เปิดรับเวลา ${settings.start_time} น.)`;
      } else if (currentTime > settings.close_time) {
        isOpen = false;
        currentStatus = 'closed';
        reason = `หมดเวลาการเข้าแถวสำหรับวันนี้แล้ว (ปิดรับเวลา ${settings.close_time} น.)`;
      } else if (currentTime > settings.late_time) {
        currentStatus = 'late';
        reason = `เช็กชื่อตอนนี้จะได้รับสถานะ "มาสาย" (เริ่มสายเวลา ${settings.late_time} น.)`;
      } else {
        currentStatus = 'present';
        reason = 'เปิดรับเช็กชื่อตามเวลาปกติ';
      }
    } else {
      reason = 'เปิดรับการเช็กชื่อรอบพิเศษโดยผู้ดูแลระบบ';
      if (currentTime > settings.late_time) {
        currentStatus = 'late';
      }
    }

    const locations = [];
    if (settings.location1_lat !== null && settings.location1_lng !== null) {
      locations.push({
        id: 1,
        name: settings.location1_name || 'จุดเข้าแถวที่ 1',
        lat: settings.location1_lat,
        lng: settings.location1_lng,
        radius: settings.location1_radius || 150
      });
    }
    if (settings.location2_enabled === 1 && settings.location2_lat !== null && settings.location2_lng !== null) {
      locations.push({
        id: 2,
        name: settings.location2_name || 'จุดเข้าแถวที่ 2',
        lat: settings.location2_lat,
        lng: settings.location2_lng,
        radius: settings.location2_radius || 150
      });
    }

    const validToken = settings.qr_mode === 'dynamic' ? todaySession.daily_token : settings.static_token;

    res.json({
      isOpen,
      currentStatus,
      reason,
      todayDate,
      currentTime,
      startTime: settings.start_time,
      lateTime: settings.late_time,
      closeTime: settings.close_time,
      activeDaysVoc: settings.active_days_voc || '1,3,5',
      activeDaysDvoc: settings.active_days_dvoc || '2,4',
      requirePhoto: settings.require_photo === 1,
      requireGps: settings.require_gps === 1,
      requireDeviceFingerprint: settings.require_device_fingerprint === 1,
      locations,
      qrMode: settings.qr_mode,
      activeToken: validToken,
      isOverridden
    });
  } catch (error) {
    console.error('Error checking assembly status:', error);
    res.status(500).json({ error: 'Failed to check assembly status' });
  }
});

// Helper to log rejection in Morning Assembly
function logAssemblyRejection(params: {
  date: string;
  student_id: string;
  prefix?: string;
  first_name?: string;
  last_name?: string;
  level?: string;
  year?: string;
  major_name?: string;
  major_code?: string;
  room?: string;
  device_uuid?: string | null;
  hardware_fingerprint?: string | null;
  ip_address?: string | null;
  confidence_score?: number | null;
  device_flags?: string | null;
  rejection_reason: string;
  academic_year?: string;
  term?: string;
}) {
  try {
    const activeSem = getActiveSettings();
    db.prepare(`
      INSERT INTO assembly_rejections (
        date, student_id, prefix, first_name, last_name,
        level, year, major_name, major_code, room,
        device_uuid, hardware_fingerprint, ip_address,
        confidence_score, device_flags, rejection_reason,
        academic_year, term
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.date,
      params.student_id,
      params.prefix || '',
      params.first_name || '',
      params.last_name || '',
      params.level || '',
      params.year || '',
      params.major_name || '',
      params.major_code || '',
      params.room || '',
      params.device_uuid || null,
      params.hardware_fingerprint || null,
      params.ip_address || null,
      params.confidence_score !== undefined && params.confidence_score !== null ? parseFloat(params.confidence_score as any) : null,
      params.device_flags || null,
      params.rejection_reason,
      params.academic_year || activeSem.academic_year,
      params.term || activeSem.term
    );
  } catch (e) {
    console.error('Failed to log assembly rejection:', e);
  }
}

// 6. POST /api/assembly/checkin (Public student check-in)
app.post('/api/assembly/checkin', assemblyUpload.single('photo'), async (req, res) => {
  try {
    const {
      student_id,
      token,
      device_uuid,
      latitude,
      longitude,
      bypass_gps,
      photo_base64,
      hardware_fingerprint,
      confidence_score,
      device_flags
    } = req.body;

    // Client IP
    let ipAddress = '';
    const xForwardedFor = req.headers['x-forwarded-for'];
    if (xForwardedFor) {
      const list = typeof xForwardedFor === 'string' ? xForwardedFor.split(',') : xForwardedFor[0].split(',');
      ipAddress = list[0].trim();
    } else {
      ipAddress = req.socket.remoteAddress || '';
    }

    const todayDate = getBangkokDateOnly();
    const currentTime = getBangkokTimeOnly();
    const dayNum = getBangkokDayNum();
    const activeSem = getActiveSettings();
    let devFlagsStr = typeof device_flags === 'object' ? JSON.stringify(device_flags) : device_flags || null;
    const confScoreNum = confidence_score !== undefined && confidence_score !== '' && confidence_score !== null ? parseFloat(confidence_score) : null;

    if (!student_id || !/^\d{11}$/.test(student_id.trim())) {
      logAssemblyRejection({
        date: todayDate,
        student_id: student_id || 'INVALID',
        device_uuid: device_uuid || null,
        hardware_fingerprint: hardware_fingerprint || null,
        ip_address: ipAddress,
        confidence_score: confScoreNum,
        device_flags: devFlagsStr,
        rejection_reason: 'รหัสนักศึกษาไม่ถูกต้อง (ต้องเป็นตัวเลข 11 หลัก)'
      });
      return res.status(400).json({ error: 'รหัสนักศึกษาต้องเป็นตัวเลข 11 หลักเท่านั้น' });
    }

    const cleanStudentId = student_id.trim();

    // 1. Verify student exists in students table
    const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(cleanStudentId) as any;
    if (!student) {
      logAssemblyRejection({
        date: todayDate,
        student_id: cleanStudentId,
        device_uuid: device_uuid || null,
        hardware_fingerprint: hardware_fingerprint || null,
        ip_address: ipAddress,
        confidence_score: confScoreNum,
        device_flags: devFlagsStr,
        rejection_reason: 'ไม่พบรหัสนักศึกษานี้ในฐานข้อมูลของวิทยาลัย'
      });
      return res.status(400).json({ error: 'ไม่พบรหัสนักศึกษานี้ในรายชื่อนักศึกษาของวิทยาลัย กรุณาติดต่อผู้ดูแลระบบ' });
    }

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    if (!settings || settings.is_enabled === 0) {
      return res.status(400).json({ error: 'ระบบเช็กชื่อเข้าแถวถูกปิดการใช้งานชั่วคราว' });
    }

    const todaySession = getOrCreateTodayAssemblySession();
    const isOverridden = settings.manual_override_open === 1 && settings.manual_override_date === todayDate;

    // 2. Token verification
    const expectedToken = settings.qr_mode === 'dynamic' ? todaySession.daily_token : settings.static_token;
    if (!token || token.trim() !== expectedToken) {
      logAssemblyRejection({
        date: todayDate,
        student_id: cleanStudentId,
        prefix: student.prefix,
        first_name: student.first_name,
        last_name: student.last_name,
        level: student.level,
        year: student.year,
        major_name: student.major_name,
        major_code: student.major_code,
        room: student.room,
        device_uuid: device_uuid || null,
        hardware_fingerprint: hardware_fingerprint || null,
        ip_address: ipAddress,
        confidence_score: confScoreNum,
        device_flags: devFlagsStr,
        rejection_reason: 'รหัส QR Code สำหรับเข้าแถวไม่ถูกต้องหรือหมดอายุ'
      });
      return res.status(400).json({ error: 'รหัส QR Code สำหรับเข้าแถวไม่ถูกต้องหรือหมดอายุแล้ว กรุณาสแกนใหม่จากป้ายหรือจอที่ลานเข้าแถว' });
    }

    // 2.1 Semester start & end dates verification
    if (settings.start_date && todayDate < settings.start_date && !isOverridden) {
      const rejMsg = `ยังไม่ถึงกำหนดวันเริ่มต้นภาคเรียน (เริ่มวันที่ ${settings.start_date})`;
      logAssemblyRejection({
        date: todayDate,
        student_id: cleanStudentId,
        prefix: student.prefix,
        first_name: student.first_name,
        last_name: student.last_name,
        level: student.level,
        year: student.year,
        major_name: student.major_name,
        major_code: student.major_code,
        room: student.room,
        device_uuid: device_uuid || null,
        hardware_fingerprint: hardware_fingerprint || null,
        ip_address: ipAddress,
        confidence_score: confScoreNum,
        device_flags: devFlagsStr,
        rejection_reason: rejMsg
      });
      return res.status(400).json({ error: rejMsg });
    }

    if (settings.end_date_type === 'specific' && settings.end_date && todayDate > settings.end_date && !isOverridden) {
      const rejMsg = `สิ้นสุดภาคเรียนแล้ว (ปิดรับการเข้าแถวตั้งแต่วันที่ ${settings.end_date})`;
      logAssemblyRejection({
        date: todayDate,
        student_id: cleanStudentId,
        prefix: student.prefix,
        first_name: student.first_name,
        last_name: student.last_name,
        level: student.level,
        year: student.year,
        major_name: student.major_name,
        major_code: student.major_code,
        room: student.room,
        device_uuid: device_uuid || null,
        hardware_fingerprint: hardware_fingerprint || null,
        ip_address: ipAddress,
        confidence_score: confScoreNum,
        device_flags: devFlagsStr,
        rejection_reason: rejMsg
      });
      return res.status(400).json({ error: rejMsg });
    }

    // 3. Holiday & day of week verification
    const holiday = db.prepare('SELECT * FROM assembly_holidays WHERE date = ?').get(todayDate) as any;
    if (holiday && !isOverridden) {
      return res.status(400).json({ error: `วันนี้เป็นวันหยุด (${holiday.title}) ไม่เปิดให้เช็กชื่อเข้าแถว` });
    }

    const activeDays = (settings.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysVoc = (settings.active_days_voc || '1,3,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysDvoc = (settings.active_days_dvoc || '2,4').split(',').map((d: string) => parseInt(d.trim(), 10));

    // Alternating Level Schedule Verification (ปวช: active_days_voc, ปวส: active_days_dvoc)
    if (!isOverridden) {
      const studentLevel = (student.level || '').trim();
      const isVoc = studentLevel.startsWith('ปวช');
      const isDvoc = studentLevel.startsWith('ปวส');

      const dayNamesTh: Record<number, string> = {
        1: 'จันทร์',
        2: 'อังคาร',
        3: 'พุธ',
        4: 'พฤหัสบดี',
        5: 'ศุกร์',
        6: 'เสาร์',
        7: 'อาทิตย์'
      };
      const formatDaysTh = (days: number[]) => days.map(d => dayNamesTh[d] || d.toString()).join(', ');

      if (isVoc && !activeDaysVoc.includes(dayNum)) {
        const scheduleStr = formatDaysTh(activeDaysVoc);
        const rejMsg = `วันนี้ไม่ใช่คิวเข้าแถวของระดับ ปวช. (ระดับ ปวช. มีกำหนดเข้าแถววัน: ${scheduleStr})`;
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          device_uuid: device_uuid || null,
          hardware_fingerprint: hardware_fingerprint || null,
          ip_address: ipAddress,
          confidence_score: confScoreNum,
          device_flags: devFlagsStr,
          rejection_reason: rejMsg
        });
        return res.status(400).json({ error: rejMsg });
      }

      if (isDvoc && !activeDaysDvoc.includes(dayNum)) {
        const scheduleStr = formatDaysTh(activeDaysDvoc);
        const rejMsg = `วันนี้ไม่ใช่คิวเข้าแถวของระดับ ปวส. (ระดับ ปวส. มีกำหนดเข้าแถววัน: ${scheduleStr})`;
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          device_uuid: device_uuid || null,
          hardware_fingerprint: hardware_fingerprint || null,
          ip_address: ipAddress,
          confidence_score: confScoreNum,
          device_flags: devFlagsStr,
          rejection_reason: rejMsg
        });
        return res.status(400).json({ error: rejMsg });
      }

      if (!isVoc && !isDvoc && !activeDays.includes(dayNum)) {
        return res.status(400).json({ error: 'วันนี้ไม่ใช่วันเข้าแถวตามกำหนดการ' });
      }
    }

    // 4. Time window check
    if (!isOverridden) {
      if (currentTime < settings.start_time) {
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          device_uuid: device_uuid || null,
          hardware_fingerprint: hardware_fingerprint || null,
          ip_address: ipAddress,
          confidence_score: confScoreNum,
          device_flags: devFlagsStr,
          rejection_reason: `สแกนก่อนเวลาเปิดรับ (${currentTime} น. < ${settings.start_time} น.)`
        });
        return res.status(400).json({ error: `ยังไม่ถึงเวลาเริ่มเข้าแถว (เปิดรับเวลา ${settings.start_time} น.)` });
      }
      if (currentTime > settings.close_time) {
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          device_uuid: device_uuid || null,
          hardware_fingerprint: hardware_fingerprint || null,
          ip_address: ipAddress,
          confidence_score: confScoreNum,
          device_flags: devFlagsStr,
          rejection_reason: `สแกนหลังเวลาปิดรับ (${currentTime} น. > ${settings.close_time} น.)`
        });
        return res.status(400).json({ error: `หมดเวลาสำหรับการเข้าแถววันนี้แล้ว (ปิดรับเวลา ${settings.close_time} น.)` });
      }
    }

    // Determine status (present or late)
    let finalStatus = 'present';
    if (currentTime > settings.late_time && !isOverridden) {
      finalStatus = 'late';
    }

    // 5. Check duplicate check-in for this student on today's date
    const existingAtt = db.prepare('SELECT id, attended_at, status FROM assembly_attendances WHERE date = ? AND student_id = ?').get(todayDate, cleanStudentId) as any;
    if (existingAtt) {
      const timeStr = new Date(existingAtt.attended_at).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok' });
      return res.status(400).json({ error: `คุณได้ทำการเช็กชื่อเข้าแถวสำหรับวันนี้ไปแล้ว (เวลา ${timeStr})` });
    }

    // 6. Device & Fingerprint Anti-Proxy Validation (enforced ONLY when require_device_fingerprint is enabled in settings)
    if (settings.require_device_fingerprint === 1) {
      // 6.1 Check if require_device_fingerprint is enforced but no device info present
      if (!hardware_fingerprint && !device_uuid) {
        const rejMsg = 'ระบบกำหนดให้ต้องตรวจสอบลายนิ้วมืออุปกรณ์ (Device Fingerprint) แต่ไม่พบข้อมูลจากเบราว์เซอร์';
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          ip_address: ipAddress,
          rejection_reason: rejMsg
        });
        return res.status(400).json({ error: rejMsg });
      }

      // 6.2 Check duplicate device_uuid scan (1 device cannot scan for multiple students on the same day)
      if (device_uuid) {
        const otherScan = db.prepare('SELECT student_id, first_name, last_name FROM assembly_attendances WHERE date = ? AND device_uuid = ? AND student_id != ?').get(todayDate, device_uuid, cleanStudentId) as any;
        if (otherScan) {
          const rejMsg = `อุปกรณ์เครื่องนี้ได้ทำการเช็กชื่อให้นักศึกษาคนอื่นแล้ว (${otherScan.student_id} ${otherScan.first_name} ${otherScan.last_name})`;
          logAssemblyRejection({
            date: todayDate,
            student_id: cleanStudentId,
            prefix: student.prefix,
            first_name: student.first_name,
            last_name: student.last_name,
            level: student.level,
            year: student.year,
            major_name: student.major_name,
            major_code: student.major_code,
            room: student.room,
            device_uuid: device_uuid,
            hardware_fingerprint: hardware_fingerprint || null,
            ip_address: ipAddress,
            confidence_score: confScoreNum,
            device_flags: devFlagsStr,
            rejection_reason: rejMsg
          });
          return res.status(400).json({ error: `${rejMsg} เพื่อความโปร่งใสไม่อนุญาตให้สแกนแทนกัน` });
        }
      }

      // 6.3 Check duplicate hardware fingerprint scan if present
      if (hardware_fingerprint) {
        const otherHwScan = db.prepare('SELECT student_id, first_name, last_name, device_uuid FROM assembly_attendances WHERE date = ? AND hardware_fingerprint = ? AND student_id != ?').get(todayDate, hardware_fingerprint, cleanStudentId) as any;
        if (otherHwScan) {
          // If device_uuid is also identical (or absent), it is the same physical device/browser
          // If device_uuid is different, it is a collision across identical hardware/browser models (e.g. two iPhones)
          const isSameDevice = !device_uuid || !otherHwScan.device_uuid || otherHwScan.device_uuid === device_uuid;
          if (isSameDevice) {
            const rejMsg = `ตรวจพบลายนิ้วมืออุปกรณ์ซ้ำซ้อนกับนักศึกษาคนอื่น (${otherHwScan.student_id} ${otherHwScan.first_name} ${otherHwScan.last_name})`;
            logAssemblyRejection({
              date: todayDate,
              student_id: cleanStudentId,
              prefix: student.prefix,
              first_name: student.first_name,
              last_name: student.last_name,
              level: student.level,
              year: student.year,
              major_name: student.major_name,
              major_code: student.major_code,
              room: student.room,
              device_uuid: device_uuid || null,
              hardware_fingerprint: hardware_fingerprint,
              ip_address: ipAddress,
              confidence_score: confScoreNum,
              device_flags: devFlagsStr,
              rejection_reason: rejMsg
            });
            return res.status(400).json({ error: `${rejMsg} เพื่อความโปร่งใสไม่อนุญาตให้สแกนแทนกัน` });
          } else {
            // Collision detected across different devices with identical canvas hash (e.g. same iPhone model)
            // Allow check-in but record the collision flag
            let flagsObj: any = {};
            try {
              flagsObj = devFlagsStr ? JSON.parse(devFlagsStr) : {};
            } catch (e) {}
            flagsObj.possible_fingerprint_collision = true;
            flagsObj.collided_with_student = otherHwScan.student_id;
            devFlagsStr = JSON.stringify(flagsObj);
          }
        }
      }
    }

    // 7. Geofence verification
    let matchedLocationName = 'ลานเข้าแถว';
    const adminPinHeader = req.header('X-Admin-Pin');
    const isBypassAuthorized = (bypass_gps === true || bypass_gps === 'true') && 
      Boolean(adminPinHeader && safeCompare(adminPinHeader, process.env.ADMIN_PIN || '250669'));
    if (settings.require_gps === 1 && !isBypassAuthorized) {
      const sLat = latitude !== undefined && latitude !== '' ? parseFloat(latitude) : NaN;
      const sLng = longitude !== undefined && longitude !== '' ? parseFloat(longitude) : NaN;

      if (isNaN(sLat) || isNaN(sLng)) {
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          device_uuid: device_uuid || null,
          hardware_fingerprint: hardware_fingerprint || null,
          ip_address: ipAddress,
          confidence_score: confScoreNum,
          device_flags: devFlagsStr,
          rejection_reason: 'ไม่ได้ระบุพิกัด GPS หรืออุปกรณ์ไม่สามารถอ่านค่าพิกัดได้'
        });
        return res.status(400).json({ error: 'กรุณาเปิดระบบระบุตำแหน่ง GPS บนอุปกรณ์ของท่านเพื่อทำรายการเช็กชื่อเข้าแถว' });
      }

      let inRange = false;
      let minDistance = 999999;
      let nearestAllowed = 150;

      // Check Location 1
      if (settings.location1_lat !== null && settings.location1_lng !== null) {
        const d1 = getDistance(settings.location1_lat, settings.location1_lng, sLat, sLng);
        if (d1 < minDistance) {
          minDistance = d1;
          nearestAllowed = settings.location1_radius || 150;
          matchedLocationName = settings.location1_name || 'จุดเข้าแถวที่ 1';
        }
        if (d1 <= (settings.location1_radius || 150)) {
          inRange = true;
          matchedLocationName = settings.location1_name || 'จุดเข้าแถวที่ 1';
        }
      }

      // Check Location 2 (if enabled)
      if (settings.location2_enabled === 1 && settings.location2_lat !== null && settings.location2_lng !== null) {
        const d2 = getDistance(settings.location2_lat, settings.location2_lng, sLat, sLng);
        if (d2 < minDistance) {
          minDistance = d2;
          nearestAllowed = settings.location2_radius || 150;
        }
        if (d2 <= (settings.location2_radius || 150)) {
          inRange = true;
          matchedLocationName = settings.location2_name || 'จุดเข้าแถวที่ 2';
        }
      }

      // If at least one location is configured, verify distance
      const hasConfiguredLocation = (settings.location1_lat !== null && settings.location1_lng !== null) ||
                                    (settings.location2_enabled === 1 && settings.location2_lat !== null && settings.location2_lng !== null);

      if (hasConfiguredLocation && !inRange) {
        const distStr = minDistance >= 1000 ? `${(minDistance / 1000).toFixed(2)} กิโลเมตร` : `${Math.round(minDistance)} เมตร`;
        const allowedStr = nearestAllowed >= 1000 ? `${(nearestAllowed / 1000).toFixed(2)} กิโลเมตร` : `${nearestAllowed} เมตร`;
        const rejMsg = `อยู่นอกพื้นที่เข้าแถว (ห่างจากจุดที่กำหนดประมาณ ${distStr} เกินระยะที่อนุญาต ${allowedStr})`;
        logAssemblyRejection({
          date: todayDate,
          student_id: cleanStudentId,
          prefix: student.prefix,
          first_name: student.first_name,
          last_name: student.last_name,
          level: student.level,
          year: student.year,
          major_name: student.major_name,
          major_code: student.major_code,
          room: student.room,
          device_uuid: device_uuid || null,
          hardware_fingerprint: hardware_fingerprint || null,
          ip_address: ipAddress,
          confidence_score: confScoreNum,
          device_flags: devFlagsStr,
          rejection_reason: rejMsg
        });
        return res.status(400).json({ error: `คุณอยู่นอกพื้นที่เข้าแถว (ห่างจากจุดที่กำหนดประมาณ ${distStr} ซึ่งเกินระยะที่อนุญาต ${allowedStr})` });
      }
    }

    // 8. Photo verification & save
    let photoPath: string | null = null;
    if (req.file) {
      photoPath = `/uploads/assembly/${req.file.filename}`;
    } else if (photo_base64 && typeof photo_base64 === 'string' && photo_base64.length > 50) {
      photoPath = saveBase64AssemblyPhoto(photo_base64);
    }

    if (settings.require_photo === 1 && !photoPath) {
      logAssemblyRejection({
        date: todayDate,
        student_id: cleanStudentId,
        prefix: student.prefix,
        first_name: student.first_name,
        last_name: student.last_name,
        level: student.level,
        year: student.year,
        major_name: student.major_name,
        major_code: student.major_code,
        room: student.room,
        device_uuid: device_uuid || null,
        hardware_fingerprint: hardware_fingerprint || null,
        ip_address: ipAddress,
        confidence_score: confScoreNum,
        device_flags: devFlagsStr,
        rejection_reason: 'ไม่ได้แนบภาพถ่ายหลักฐานในแถว'
      });
      return res.status(400).json({ error: 'กรุณาถ่ายภาพหรือแนบภาพถ่ายหลักฐานขณะอยู่ในแถว' });
    }

    const attendedAt = await getThaiTimeISO();

    // 10. Insert into assembly_attendances
    const insertStmt = db.prepare(`
      INSERT INTO assembly_attendances (
        assembly_session_id, date, student_id, prefix, first_name, last_name,
        level, year, major_name, major_code, room, status, photo_path, attended_at,
        academic_year, term, device_uuid, latitude, longitude, matched_location, ip_address,
        confidence_score, device_flags, hardware_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertStmt.run(
      todaySession.id,
      todayDate,
      cleanStudentId,
      student.prefix || '',
      student.first_name,
      student.last_name,
      student.level || 'ปวช',
      student.year || '1',
      student.major_name || '',
      student.major_code || '',
      student.room || '1',
      finalStatus,
      photoPath,
      attendedAt,
      activeSem.academic_year,
      activeSem.term,
      device_uuid || null,
      latitude !== undefined && latitude !== '' ? parseFloat(latitude) : null,
      longitude !== undefined && longitude !== '' ? parseFloat(longitude) : null,
      matchedLocationName,
      ipAddress,
      confScoreNum,
      devFlagsStr,
      hardware_fingerprint || null
    );

    // 11. Async sync to Google Sheets
    syncAssemblyToGoogleSheets({
      academic_year: activeSem.academic_year,
      term: activeSem.term,
      date: todayDate,
      attended_at: attendedAt,
      status: finalStatus,
      level: student.level || 'ปวช',
      year: student.year || '1',
      major_code: student.major_code || '',
      major_name: student.major_name || '',
      room: student.room || '1',
      student_id: cleanStudentId,
      prefix: student.prefix || '',
      first_name: student.first_name,
      last_name: student.last_name,
      matched_location: matchedLocationName
    });

    res.json({
      success: true,
      status: finalStatus,
      message: finalStatus === 'present' ? 'เช็กชื่อเข้าแถวสำเร็จทันเวลา' : 'เช็กชื่อเข้าแถวสำเร็จ (บันทึกเป็นมาสาย)',
      student: {
        student_id: cleanStudentId,
        prefix: student.prefix,
        first_name: student.first_name,
        last_name: student.last_name,
        level: student.level,
        year: student.year,
        major_code: student.major_code,
        major_name: student.major_name,
        room: student.room
      },
      attended_at: attendedAt,
      photo_path: photoPath
    });
  } catch (error: any) {
    console.error('Assembly check-in error:', error);
    if (error.message?.includes('UNIQUE constraint failed')) {
      return res.status(400).json({ error: 'คุณได้ทำการเช็กชื่อเข้าแถวสำหรับวันนี้ไปแล้ว' });
    }
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในการบันทึกการเข้าแถว กรุณาลองใหม่อีกครั้ง' });
  }
});

// 6.1 POST /api/assembly/log-rejection (Client-side rejection reporting)
app.post('/api/assembly/log-rejection', (req, res) => {
  try {
    const {
      student_id,
      device_uuid,
      hardware_fingerprint,
      confidence_score,
      device_flags,
      rejection_reason
    } = req.body;

    let student: any = null;
    if (student_id && /^\d{11}$/.test(student_id.trim())) {
      student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(student_id.trim());
    }

    let ipAddress = '';
    const xForwardedFor = req.headers['x-forwarded-for'];
    if (xForwardedFor) {
      const list = typeof xForwardedFor === 'string' ? xForwardedFor.split(',') : xForwardedFor[0].split(',');
      ipAddress = list[0].trim();
    } else {
      ipAddress = req.socket.remoteAddress || '';
    }

    logAssemblyRejection({
      date: getBangkokDateOnly(),
      student_id: student_id || 'UNKNOWN',
      prefix: student?.prefix || '',
      first_name: student?.first_name || '',
      last_name: student?.last_name || '',
      level: student?.level || '',
      year: student?.year || '',
      major_name: student?.major_name || '',
      major_code: student?.major_code || '',
      room: student?.room || '',
      device_uuid: device_uuid || null,
      hardware_fingerprint: hardware_fingerprint || null,
      ip_address: ipAddress || null,
      confidence_score: confidence_score !== undefined && confidence_score !== '' && confidence_score !== null ? parseFloat(confidence_score) : null,
      device_flags: typeof device_flags === 'object' ? JSON.stringify(device_flags) : device_flags || null,
      rejection_reason: rejection_reason || 'Client-side rejection'
    });

    res.json({ success: true, logged: true });
  } catch (err) {
    console.error('Error logging assembly rejection attempt:', err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// 7. GET /api/assembly/student-summary/:studentId (Student personal assembly summary)
app.get('/api/assembly/student-summary/:studentId', (req, res) => {
  try {
    const { studentId } = req.params;
    const activeSem = getActiveSettings();

    const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(studentId) as any;
    if (!student) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลนักศึกษา' });
    }

    // All assembly records for this student in current semester
    const attendances = db.prepare(`
      SELECT * FROM assembly_attendances
      WHERE student_id = ? AND academic_year = ? AND term = ?
      ORDER BY date DESC
    `).all(studentId, activeSem.academic_year, activeSem.term) as any[];

    // Distinct past assembly dates
    const distinctDates = db.prepare(`
      SELECT DISTINCT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
    `).all(activeSem.academic_year, activeSem.term) as { date: string }[];

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    const activeDaysVoc = (settings?.active_days_voc || '1,3,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysDvoc = (settings?.active_days_dvoc || '2,4').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDays = (settings?.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));

    const sLevel = (student.level || '').trim();
    const isVoc = sLevel.startsWith('ปวช');
    const isDvoc = sLevel.startsWith('ปวส');
    const studentActiveDays = isVoc ? activeDaysVoc : (isDvoc ? activeDaysDvoc : activeDays);

    const scheduledDates = distinctDates.filter(dRow => {
      const [y, m, d] = dRow.date.split('-').map(Number);
      const dayNum = new Date(y, m - 1, d).getDay();
      return studentActiveDays.includes(dayNum);
    });

    const nonExemptAttendances = attendances.filter(a => a.status !== 'exempted');
    const totalDays = Math.max(scheduledDates.length, nonExemptAttendances.length);
    const presentCount = attendances.filter(a => a.status === 'present').length;
    const lateCount = attendances.filter(a => a.status === 'late').length;
    const leaveCount = attendances.filter(a => a.status === 'leave').length;
    const attendedCount = presentCount + lateCount;
    const absentCount = Math.max(0, totalDays - attendedCount - leaveCount);
    const rate = totalDays > 0 ? Math.round((attendedCount / totalDays) * 100) : 0;

    res.json({
      student,
      summary: {
        totalDays,
        presentCount,
        lateCount,
        leaveCount,
        absentCount,
        rate,
        isPass: rate >= 80
      },
      history: attendances
    });
  } catch (error) {
    console.error('Error fetching student assembly summary:', error);
    res.status(500).json({ error: 'Failed to fetch student assembly summary' });
  }
});

// 8. GET /api/assembly/dashboard-summary (Admin Assembly EDA Analytics Overview)
app.get('/api/assembly/dashboard-summary', (req, res) => {
  try {
    const activeSem = getActiveSettings();
    const queryYear = (req.query.academic_year as string) || activeSem.academic_year;
    const queryTerm = (req.query.term as string) || activeSem.term;
    const timeframe = (req.query.timeframe as string) || '14d'; // '7d', '14d', '30d', 'term'
    const filterLevel = (req.query.level as string) || 'all'; // 'all', 'ปวช', 'ปวส'
    const today = getBangkokDateOnly();

    // Base student condition
    let studentWhere = `academic_year = ? AND term = ?`;
    const studentParams: any[] = [queryYear, queryTerm];
    if (filterLevel && filterLevel !== 'all') {
      studentWhere += ` AND level LIKE ?`;
      studentParams.push(`%${filterLevel}%`);
    }

    // Total enrolled students under filter
    const enrolledStudents = db.prepare(`
      SELECT student_id, level FROM students 
      WHERE ${studentWhere}
    `).all(...studentParams) as { student_id: string; level: string }[];
    const totalStudents = enrolledStudents.length;

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    const activeDaysVoc = (settings?.active_days_voc || '1,3,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysDvoc = (settings?.active_days_dvoc || '2,4').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDays = (settings?.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const isOverridden = settings?.manual_override_open === 1 && settings?.manual_override_date === today;
    const todayDayNum = getBangkokDayNum();

    let scheduledStudentsToday = totalStudents;
    if (!isOverridden) {
      scheduledStudentsToday = enrolledStudents.filter(s => {
        const lvl = (s.level || '').trim();
        const isVoc = lvl.startsWith('ปวช');
        const isDvoc = lvl.startsWith('ปวส');
        return isVoc ? activeDaysVoc.includes(todayDayNum) : (isDvoc ? activeDaysDvoc.includes(todayDayNum) : activeDays.includes(todayDayNum));
      }).length;
    }

    // 1. Today's attendances
    const todayAttendances = db.prepare(`
      SELECT status, COUNT(*) as count FROM assembly_attendances
      WHERE date = ? AND academic_year = ? AND term = ?
      ${filterLevel && filterLevel !== 'all' ? 'AND level LIKE ?' : ''}
      GROUP BY status
    `).all(...(filterLevel && filterLevel !== 'all' ? [today, queryYear, queryTerm, `%${filterLevel}%`] : [today, queryYear, queryTerm])) as { status: string; count: number }[];

    let todayPresent = 0;
    let todayLate = 0;
    let todayLeave = 0;
    for (const r of todayAttendances) {
      if (r.status === 'present') todayPresent = r.count;
      if (r.status === 'late') todayLate = r.count;
      if (r.status === 'leave') todayLeave = r.count;
    }
    const todayCheckedIn = todayPresent + todayLate;
    const todayExpected = scheduledStudentsToday > 0 ? scheduledStudentsToday : totalStudents;
    const todayAbsent = Math.max(0, todayExpected - todayCheckedIn - todayLeave);
    const todayRate = todayExpected > 0 ? Math.round((todayCheckedIn / todayExpected) * 100) : 0;
    const todayOnTimeRate = todayCheckedIn > 0 ? Math.round((todayPresent / todayCheckedIn) * 100) : 0;

    // 2. Determine past dates based on timeframe
    let limitClause = '';
    if (timeframe === '7d') limitClause = 'LIMIT 7';
    else if (timeframe === '14d') limitClause = 'LIMIT 14';
    else if (timeframe === '30d') limitClause = 'LIMIT 30';

    const pastDatesRows = db.prepare(`
      SELECT DISTINCT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
      ORDER BY date DESC
      ${limitClause}
    `).all(queryYear, queryTerm) as { date: string }[];

    const pastDates = pastDatesRows.map(r => r.date).reverse();

    // 3. Trend across timeframe
    const trend = [];
    let sumCheckedIn = 0;
    let sumPresent = 0;
    let sumLate = 0;
    let sumLeave = 0;
    let sumAbsent = 0;

    for (const d of pastDates) {
      const stats = db.prepare(`
        SELECT status, COUNT(*) as count FROM assembly_attendances
        WHERE date = ? AND academic_year = ? AND term = ?
        ${filterLevel && filterLevel !== 'all' ? 'AND level LIKE ?' : ''}
        GROUP BY status
      `).all(...(filterLevel && filterLevel !== 'all' ? [d, queryYear, queryTerm, `%${filterLevel}%`] : [d, queryYear, queryTerm])) as { status: string; count: number }[];

      let pres = 0;
      let late = 0;
      let leave = 0;
      for (const s of stats) {
        if (s.status === 'present') pres = s.count;
        if (s.status === 'late') late = s.count;
        if (s.status === 'leave') leave = s.count;
      }
      const chk = pres + late;

      const [y, m, day] = d.split('-').map(Number);
      const dDayNum = new Date(y, m - 1, day).getDay();
      let scheduledForD = enrolledStudents.filter(s => {
        const lvl = (s.level || '').trim();
        const isVoc = lvl.startsWith('ปวช');
        const isDvoc = lvl.startsWith('ปวส');
        return isVoc ? activeDaysVoc.includes(dDayNum) : (isDvoc ? activeDaysDvoc.includes(dDayNum) : activeDays.includes(dDayNum));
      }).length;
      if (scheduledForD === 0) scheduledForD = totalStudents;

      const abs = Math.max(0, scheduledForD - chk - leave);
      const rate = scheduledForD > 0 ? Math.round((chk / scheduledForD) * 100) : 0;
      const onTimeRate = chk > 0 ? Math.round((pres / chk) * 100) : 0;

      sumCheckedIn += chk;
      sumPresent += pres;
      sumLate += late;
      sumLeave += leave;
      sumAbsent += abs;

      trend.push({
        date: d,
        present: pres,
        late,
        leave,
        absent: abs,
        rate,
        on_time_rate: onTimeRate
      });
    }

    const timeframeDaysCount = pastDates.length;
    const avgAttendanceRate = timeframeDaysCount > 0 ? Math.round(trend.reduce((acc, cur) => acc + cur.rate, 0) / timeframeDaysCount) : 0;
    const avgOnTimeRate = timeframeDaysCount > 0 && sumCheckedIn > 0 ? Math.round((sumPresent / sumCheckedIn) * 100) : 0;

    // 4. Check-in Time Distribution (15-minute Buckets)
    const datesForTimeDist = pastDates.length > 0 ? pastDates : [today];
    const placeholders = datesForTimeDist.map(() => '?').join(',');
    
    const timeDistRows = db.prepare(`
      SELECT attended_at, status FROM assembly_attendances
      WHERE date IN (${placeholders}) AND academic_year = ? AND term = ?
      ${filterLevel && filterLevel !== 'all' ? 'AND level LIKE ?' : ''}
    `).all(...datesForTimeDist, queryYear, queryTerm, ...(filterLevel && filterLevel !== 'all' ? [`%${filterLevel}%`] : [])) as { attended_at: string; status: string }[];

    const timeBuckets = [
      { slot: 'ก่อน 07:15', range: '< 07:15', present: 0, late: 0, total: 0, sortKey: 0 },
      { slot: '07:15 - 07:30', range: '07:15 - 07:30', present: 0, late: 0, total: 0, sortKey: 1 },
      { slot: '07:30 - 07:45', range: '07:30 - 07:45', present: 0, late: 0, total: 0, sortKey: 2 },
      { slot: '07:45 - 08:00', range: '07:45 - 08:00', present: 0, late: 0, total: 0, sortKey: 3 },
      { slot: '08:00 - 08:15', range: '08:00 - 08:15 (สาย)', present: 0, late: 0, total: 0, sortKey: 4 },
      { slot: '08:15 - 08:30', range: '08:15 - 08:30 (สาย)', present: 0, late: 0, total: 0, sortKey: 5 },
      { slot: 'หลัง 08:30', range: '> 08:30 (สายมาก)', present: 0, late: 0, total: 0, sortKey: 6 },
    ];

    for (const r of timeDistRows) {
      if (!r.attended_at) continue;
      let timePart = '';
      if (r.attended_at.includes('T')) {
        timePart = r.attended_at.split('T')[1]?.substring(0, 5) || '';
      } else if (r.attended_at.includes(' ')) {
        timePart = r.attended_at.split(' ')[1]?.substring(0, 5) || '';
      }
      if (!timePart) continue;

      let idx = 0;
      if (timePart < '07:15') idx = 0;
      else if (timePart < '07:30') idx = 1;
      else if (timePart < '07:45') idx = 2;
      else if (timePart < '08:00') idx = 3;
      else if (timePart < '08:15') idx = 4;
      else if (timePart < '08:30') idx = 5;
      else idx = 6;

      if (r.status === 'present') timeBuckets[idx].present++;
      else if (r.status === 'late') timeBuckets[idx].late++;
      timeBuckets[idx].total++;
    }

    let peakSlot = timeBuckets[3];
    for (const b of timeBuckets) {
      if (b.total > peakSlot.total) peakSlot = b;
    }

    // 5. Day-of-Week Attendance Analysis (จันทร์ - ศุกร์)
    const weekdayBuckets: Record<number, { dayNum: number; name: string; datesCount: number; present: number; late: number; absent: number; checkedIn: number; totalStudentsEnrolled: number }> = {
      1: { dayNum: 1, name: 'วันจันทร์', datesCount: 0, present: 0, late: 0, absent: 0, checkedIn: 0, totalStudentsEnrolled: 0 },
      2: { dayNum: 2, name: 'วันอังคาร', datesCount: 0, present: 0, late: 0, absent: 0, checkedIn: 0, totalStudentsEnrolled: 0 },
      3: { dayNum: 3, name: 'วันพุธ', datesCount: 0, present: 0, late: 0, absent: 0, checkedIn: 0, totalStudentsEnrolled: 0 },
      4: { dayNum: 4, name: 'วันพฤหัสบดี', datesCount: 0, present: 0, late: 0, absent: 0, checkedIn: 0, totalStudentsEnrolled: 0 },
      5: { dayNum: 5, name: 'วันศุกร์', datesCount: 0, present: 0, late: 0, absent: 0, checkedIn: 0, totalStudentsEnrolled: 0 },
    };

    for (const d of pastDates) {
      const [y, m, day] = d.split('-').map(Number);
      const dt = new Date(y, m - 1, day);
      const dayOfWeek = dt.getDay();
      if (weekdayBuckets[dayOfWeek]) {
        weekdayBuckets[dayOfWeek].datesCount++;
        weekdayBuckets[dayOfWeek].totalStudentsEnrolled += totalStudents;
        const item = trend.find(t => t.date === d);
        if (item) {
          weekdayBuckets[dayOfWeek].present += item.present;
          weekdayBuckets[dayOfWeek].late += item.late;
          weekdayBuckets[dayOfWeek].absent += item.absent;
          weekdayBuckets[dayOfWeek].checkedIn += (item.present + item.late);
        }
      }
    }

    const dayOfWeekStats = Object.values(weekdayBuckets).map(w => {
      const avgPresent = w.datesCount > 0 ? Math.round(w.present / w.datesCount) : 0;
      const avgLate = w.datesCount > 0 ? Math.round(w.late / w.datesCount) : 0;
      const avgAbsent = w.datesCount > 0 ? Math.round(w.absent / w.datesCount) : 0;
      const rate = w.totalStudentsEnrolled > 0 ? Math.round((w.checkedIn / w.totalStudentsEnrolled) * 100) : 0;
      return {
        day: w.name,
        avg_present: avgPresent,
        avg_late: avgLate,
        avg_absent: avgAbsent,
        rate,
        dates_count: w.datesCount
      };
    });

    // 6. Level Comparison (ปวช.1, ปวช.2, ปวช.3, ปวส.1, ปวส.2)
    const levelRows = db.prepare(`
      SELECT level, year, COUNT(DISTINCT student_id) as total_students
      FROM students
      WHERE ${studentWhere}
      GROUP BY level, year
      ORDER BY level ASC, year ASC
    `).all(...studentParams) as { level: string; year: string; total_students: number }[];

    const levelStats = levelRows.map(lvl => {
      const label = `${lvl.level}.${lvl.year}`;
      const todayLvlCount = db.prepare(`
        SELECT 
          SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) as present,
          SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) as late,
          SUM(CASE WHEN status = 'leave' THEN 1 ELSE 0 END) as leave
        FROM assembly_attendances
        WHERE date = ? AND level = ? AND year = ? AND academic_year = ? AND term = ?
      `).get(today, lvl.level, lvl.year, queryYear, queryTerm) as any;

      const pres = todayLvlCount?.present || 0;
      const late = todayLvlCount?.late || 0;
      const leave = todayLvlCount?.leave || 0;
      const chk = pres + late;
      const abs = Math.max(0, lvl.total_students - chk - leave);
      const rate = lvl.total_students > 0 ? Math.round((chk / lvl.total_students) * 100) : 0;
      const onTimeRate = chk > 0 ? Math.round((pres / chk) * 100) : 0;

      return {
        name: label,
        level: lvl.level,
        year: lvl.year,
        total_students: lvl.total_students,
        present: pres,
        late,
        leave,
        absent: abs,
        rate,
        on_time_rate: onTimeRate
      };
    });

    // 7. Gender / Prefix Analysis
    const maleTotal = db.prepare(`
      SELECT COUNT(*) as count FROM students
      WHERE ${studentWhere} AND (prefix LIKE '%นาย%' OR prefix LIKE '%ด.ช.%')
    `).get(...studentParams) as { count: number };

    const femaleTotal = db.prepare(`
      SELECT COUNT(*) as count FROM students
      WHERE ${studentWhere} AND (prefix LIKE '%นางสาว%' OR prefix LIKE '%น.ส.%' OR prefix LIKE '%นาง%' OR prefix LIKE '%ด.ญ.%')
    `).get(...studentParams) as { count: number };

    const todayMaleChecked = db.prepare(`
      SELECT 
        SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) as late
      FROM assembly_attendances
      WHERE date = ? AND academic_year = ? AND term = ?
      AND (prefix LIKE '%นาย%' OR prefix LIKE '%ด.ช.%')
    `).get(today, queryYear, queryTerm) as any;

    const todayFemaleChecked = db.prepare(`
      SELECT 
        SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) as late
      FROM assembly_attendances
      WHERE date = ? AND academic_year = ? AND term = ?
      AND (prefix LIKE '%นางสาว%' OR prefix LIKE '%น.ส.%' OR prefix LIKE '%นาง%' OR prefix LIKE '%ด.ญ.%')
    `).get(today, queryYear, queryTerm) as any;

    const mTotal = maleTotal?.count || 0;
    const fTotal = femaleTotal?.count || 0;
    const mPres = todayMaleChecked?.present || 0;
    const mLate = todayMaleChecked?.late || 0;
    const mChk = mPres + mLate;
    const fPres = todayFemaleChecked?.present || 0;
    const fLate = todayFemaleChecked?.late || 0;
    const fChk = fPres + fLate;

    const genderStats = [
      {
        gender: 'ชาย',
        total: mTotal,
        checked_in: mChk,
        present: mPres,
        late: mLate,
        absent: Math.max(0, mTotal - mChk),
        rate: mTotal > 0 ? Math.round((mChk / mTotal) * 100) : 0,
        on_time_rate: mChk > 0 ? Math.round((mPres / mChk) * 100) : 0,
        color: '#3b82f6'
      },
      {
        gender: 'หญิง',
        total: fTotal,
        checked_in: fChk,
        present: fPres,
        late: fLate,
        absent: Math.max(0, fTotal - fChk),
        rate: fTotal > 0 ? Math.round((fChk / fTotal) * 100) : 0,
        on_time_rate: fChk > 0 ? Math.round((fPres / fChk) * 100) : 0,
        color: '#ec4899'
      }
    ];

    // 8. Student Attendance Risk Segmentation (>=80% Pass, 60-79% Warning, <60% Critical)
    const allSemesterDates = db.prepare(`
      SELECT DISTINCT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
    `).all(queryYear, queryTerm) as { date: string }[];
    const totalTermDays = allSemesterDates.length || 1;

    const studentAttCounts = db.prepare(`
      SELECT student_id, COUNT(*) as attended_count
      FROM assembly_attendances
      WHERE academic_year = ? AND term = ? AND (status = 'present' OR status = 'late')
      GROUP BY student_id
    `).all(queryYear, queryTerm) as { student_id: string; attended_count: number }[];

    const studentAttMap = new Map<string, number>();
    for (const s of studentAttCounts) {
      studentAttMap.set(s.student_id, s.attended_count);
    }

    const allStudentsList = db.prepare(`
      SELECT student_id, level, year, major_code, room FROM students
      WHERE ${studentWhere}
    `).all(...studentParams) as any[];

    let goodCount = 0;     // >= 80%
    let warningCount = 0;  // 60% - 79%
    let criticalCount = 0; // < 60%

    const roomAgg: Record<string, { key: string; major_code: string; level: string; year: string; room: string; total_students: number; total_attended: number; max_possible: number }> = {};

    for (const st of allStudentsList) {
      const att = studentAttMap.get(st.student_id) || 0;
      const pct = Math.round((att / totalTermDays) * 100);
      if (pct >= 80) goodCount++;
      else if (pct >= 60) warningCount++;
      else criticalCount++;

      const roomKey = `${st.level || ''}.${st.year || ''} ${st.major_code || ''} ห้อง ${st.room || ''}`;
      if (!roomAgg[roomKey]) {
        roomAgg[roomKey] = {
          key: roomKey,
          major_code: st.major_code || '',
          level: st.level || '',
          year: st.year || '',
          room: st.room || '',
          total_students: 0,
          total_attended: 0,
          max_possible: 0
        };
      }
      roomAgg[roomKey].total_students++;
      roomAgg[roomKey].total_attended += att;
      roomAgg[roomKey].max_possible += totalTermDays;
    }

    const riskSegmentation = {
      good: { count: goodCount, percentage: totalStudents > 0 ? Math.round((goodCount / totalStudents) * 100) : 0, label: 'ดีเยี่ยม (>= 80%)' },
      warning: { count: warningCount, percentage: totalStudents > 0 ? Math.round((warningCount / totalStudents) * 100) : 0, label: 'เฝ้าระวัง (60-79%)' },
      critical: { count: criticalCount, percentage: totalStudents > 0 ? Math.round((criticalCount / totalStudents) * 100) : 0, label: 'เสี่ยงตกกิจกรรม (< 60%)' },
      total_students: totalStudents,
      total_recorded_days: totalTermDays
    };

    // 9. Top 5 At-Risk Classrooms
    const atRiskRooms = Object.values(roomAgg)
      .filter(r => r.total_students >= 1)
      .map(r => {
        const rate = r.max_possible > 0 ? Math.round((r.total_attended / r.max_possible) * 100) : 0;
        const absentEstimated = r.max_possible - r.total_attended;
        return {
          room_name: r.key,
          major_code: r.major_code,
          level: r.level,
          year: r.year,
          room: r.room,
          total_students: r.total_students,
          rate,
          absent_count: Math.max(0, absentEstimated)
        };
      })
      .sort((a, b) => a.rate - b.rate)
      .slice(0, 5);

    // 10. Department Rankings (major_code)
    const majorStats = db.prepare(`
      SELECT major_code, major_name, COUNT(DISTINCT student_id) as student_count
      FROM students
      WHERE ${studentWhere}
      GROUP BY major_code
    `).all(...studentParams) as any[];

    const departmentRankings = majorStats.map(m => {
      const attCountRow = db.prepare(`
        SELECT COUNT(*) as count FROM assembly_attendances
        WHERE date = ? AND major_code = ? AND (status = 'present' OR status = 'late')
      `).get(today, m.major_code) as { count: number };
      const checkedIn = attCountRow?.count || 0;
      const rate = m.student_count > 0 ? Math.round((checkedIn / m.student_count) * 100) : 0;
      return {
        major_code: m.major_code,
        major_name: m.major_name,
        total_students: m.student_count,
        checked_in: checkedIn,
        rate
      };
    }).sort((a, b) => b.rate - a.rate);

    // 11. Location & Geo Stats
    const locationRows = db.prepare(`
      SELECT matched_location, COUNT(*) as count
      FROM assembly_attendances
      WHERE date = ? AND academic_year = ? AND term = ?
      GROUP BY matched_location
    `).all(today, queryYear, queryTerm) as { matched_location: string | null; count: number }[];

    const locationStats = locationRows.map(loc => ({
      name: loc.matched_location || 'ไม่ระบุพิกัด / เช็กชื่อธรรมดา',
      count: loc.count
    }));

    // 12. Rejection Summary in timeframe
    const rejectionRows = db.prepare(`
      SELECT rejection_reason, COUNT(*) as count
      FROM assembly_rejections
      WHERE date IN (${placeholders}) AND academic_year = ? AND term = ?
      GROUP BY rejection_reason
      ORDER BY count DESC
      LIMIT 5
    `).all(...datesForTimeDist, queryYear, queryTerm) as { rejection_reason: string; count: number }[];

    res.json({
      today_date: today,
      timeframe,
      total_students: totalStudents,
      today: {
        checked_in: todayCheckedIn,
        present: todayPresent,
        late: todayLate,
        leave: todayLeave,
        absent: todayAbsent,
        rate: todayRate,
        on_time_rate: todayOnTimeRate
      },
      timeframe_overview: {
        total_days: timeframeDaysCount,
        avg_attendance_rate: avgAttendanceRate,
        avg_on_time_rate: avgOnTimeRate,
        total_checked_in: sumCheckedIn,
        total_present: sumPresent,
        total_late: sumLate,
        total_absent: sumAbsent
      },
      trend,
      time_distribution: {
        buckets: timeBuckets,
        peak_slot: peakSlot?.slot || '07:45 - 08:00',
        total_scans: timeDistRows.length
      },
      day_of_week_stats: dayOfWeekStats,
      level_stats: levelStats,
      gender_stats: genderStats,
      risk_segmentation: riskSegmentation,
      at_risk_rooms: atRiskRooms,
      department_rankings: departmentRankings,
      location_stats: locationStats,
      rejection_summary: rejectionRows
    });
  } catch (error) {
    console.error('Error fetching assembly dashboard summary:', error);
    res.status(500).json({ error: 'Failed to fetch assembly dashboard summary' });
  }
});

// 9. GET /api/assembly/attendance-daily (Admin daily attendance list)
app.get('/api/assembly/attendance-daily', (req, res) => {
  try {
    const { date, level, year, major_code, room } = req.query;
    const activeSem = getActiveSettings();
    const queryAcademicYear = (req.query.academic_year as string) || activeSem.academic_year;
    const queryTerm = (req.query.term as string) || activeSem.term;
    const todayDate = getBangkokDateOnly();
    const queryDate = (date as string) || todayDate;

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;

    let studentQuery = `SELECT * FROM students WHERE academic_year = ? AND term = ?`;
    const studentParams: any[] = [queryAcademicYear, queryTerm];

    if (level) {
      studentQuery += ` AND level = ?`;
      studentParams.push(level);
    }
    if (year) {
      studentQuery += ` AND year = ?`;
      studentParams.push(year);
    }
    if (major_code) {
      studentQuery += ` AND major_code = ?`;
      studentParams.push(major_code);
    }
    if (room) {
      studentQuery += ` AND room = ?`;
      studentParams.push(room);
    }

    studentQuery += ` ORDER BY student_id ASC`;
    const students = db.prepare(studentQuery).all(...studentParams) as any[];

    // Fetch attendance records for this date
    const attendances = db.prepare(`
      SELECT * FROM assembly_attendances
      WHERE date = ? AND academic_year = ? AND term = ?
    `).all(queryDate, queryAcademicYear, queryTerm) as any[];

    const attMap = new Map<string, any>();
    for (const a of attendances) {
      attMap.set(a.student_id, a);
    }

    // Determine date status and classifications
    const isFuture = queryDate > todayDate;
    const isBeforeSemester = !!(settings?.start_date && queryDate < settings.start_date);
    const isAfterSemester = !!(settings?.end_date_type === 'specific' && settings?.end_date && queryDate > settings.end_date);

    // Day of week calculation
    const [qY, qM, qD] = queryDate.split('-').map(Number);
    const dateObj = new Date(qY, qM - 1, qD);
    let dayNum = dateObj.getDay();

    const activeDays = (settings?.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const isNonActiveDay = !activeDays.includes(dayNum);

    // Holiday check
    const holiday = db.prepare('SELECT * FROM assembly_holidays WHERE date = ?').get(queryDate) as any;

    let dateCategory: 'normal' | 'future' | 'before_semester' | 'after_semester' | 'holiday' | 'weekend' = 'normal';
    let dateMessage = '';

    if (isFuture) {
      dateCategory = 'future';
      dateMessage = 'ยังไม่ถึงกำหนดวันเข้าแถว (วันในอนาคต)';
    } else if (isBeforeSemester) {
      dateCategory = 'before_semester';
      dateMessage = `ยังไม่ถึงกำหนดวันเริ่มต้นภาคเรียน (เริ่มวันที่ ${settings?.start_date || '-'})`;
    } else if (isAfterSemester) {
      dateCategory = 'after_semester';
      dateMessage = `สิ้นสุดภาคเรียนแล้ว (ปิดภาคเรียนวันที่ ${settings?.end_date || '-'})`;
    } else if (holiday) {
      dateCategory = 'holiday';
      dateMessage = `วันหยุดวิทยาลัย: ${holiday.title}`;
    } else if (isNonActiveDay) {
      dateCategory = 'weekend';
      dateMessage = 'วันหยุดประจำสัปดาห์ (ไม่มีการจัดกิจกรรมเข้าแถว)';
    }

    let defaultStatus = 'absent';
    if (dateCategory === 'future') defaultStatus = 'not_reached';
    else if (dateCategory === 'before_semester') defaultStatus = 'before_term';
    else if (dateCategory === 'after_semester') defaultStatus = 'after_term';
    else if (dateCategory === 'holiday') defaultStatus = 'holiday';
    else if (dateCategory === 'weekend') defaultStatus = 'weekend';

    const activeDaysVoc = (settings?.active_days_voc || '1,3,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysDvoc = (settings?.active_days_dvoc || '2,4').split(',').map((d: string) => parseInt(d.trim(), 10));

    const list = students.map(s => {
      const att = attMap.get(s.student_id);
      if (att) {
        return {
          ...s,
          status: att.status,
          attended_at: att.attended_at,
          photo_path: att.photo_path,
          remark: att.remark || '',
          matched_location: att.matched_location
        };
      }

      let sStatus = defaultStatus;
      let sRemark = dateMessage ? dateMessage : '';

      // If normal assembly day, verify if this level is scheduled today
      if (dateCategory === 'normal') {
        const sLevel = (s.level || '').trim();
        const isVoc = sLevel.startsWith('ปวช');
        const isDvoc = sLevel.startsWith('ปวส');
        const isLevelActive = isVoc ? activeDaysVoc.includes(dayNum) : (isDvoc ? activeDaysDvoc.includes(dayNum) : activeDays.includes(dayNum));

        if (!isLevelActive) {
          sStatus = 'exempted'; // ไม่มีแถว / สลับวัน (ยกเว้น ไม่นับเป็นวันขาด)
          sRemark = isVoc ? 'ไม่มีคิวเข้าแถว (ปวช. เข้าแถว จ/พ/ศ)' : (isDvoc ? 'ไม่มีคิวเข้าแถว (ปวส. เข้าแถว อ/พฤ)' : 'ไม่มีการจัดเข้าแถวตามกำหนดการ');
        }
      }

      return {
        ...s,
        status: sStatus,
        attended_at: null,
        photo_path: null,
        remark: sRemark,
        matched_location: null
      };
    });

    const presentCount = list.filter(s => s.status === 'present').length;
    const lateCount = list.filter(s => s.status === 'late').length;
    const leaveCount = list.filter(s => s.status === 'leave').length;
    const exemptedCount = list.filter(s => s.status === 'exempted').length;
    // Only count as absent if it is a normal assembly day and not exempted
    const absentCount = dateCategory === 'normal' 
      ? list.filter(s => s.status === 'absent').length 
      : 0;
    const total = list.length;
    const expectedStudents = Math.max(0, total - exemptedCount);
    const rate = (expectedStudents > 0 && dateCategory === 'normal') 
      ? Math.round(((presentCount + lateCount) / expectedStudents) * 100) 
      : (presentCount + lateCount > 0 ? Math.round(((presentCount + lateCount) / total) * 100) : 0);

    // Latest date with checkins
    const latestAttRow = db.prepare(`
      SELECT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
      ORDER BY date DESC LIMIT 1
    `).get(queryAcademicYear, queryTerm) as any;
    const latestRecordDate = latestAttRow ? latestAttRow.date : null;

    res.json({
      date: queryDate,
      students: list,
      date_category: dateCategory,
      date_message: dateMessage,
      latest_record_date: latestRecordDate,
      summary: {
        total,
        present: presentCount,
        late: lateCount,
        leave: leaveCount,
        absent: absentCount,
        exempted: exemptedCount,
        rate
      }
    });
  } catch (error) {
    console.error('Error fetching daily assembly attendance:', error);
    res.status(500).json({ error: 'Failed to fetch daily assembly attendance' });
  }
});

// 10. GET /api/assembly/attendance-matrix (Admin weekly/monthly/semester matrix)
app.get('/api/assembly/attendance-matrix', (req, res) => {
  try {
    const { start_date, end_date, level, year, major_code, room } = req.query;
    const activeSem = getActiveSettings();

    let studentQuery = `SELECT * FROM students WHERE academic_year = ? AND term = ?`;
    const studentParams: any[] = [activeSem.academic_year, activeSem.term];

    if (level) { studentQuery += ` AND level = ?`; studentParams.push(level); }
    if (year) { studentQuery += ` AND year = ?`; studentParams.push(year); }
    if (major_code) { studentQuery += ` AND major_code = ?`; studentParams.push(major_code); }
    if (room) { studentQuery += ` AND room = ?`; studentParams.push(room); }
    studentQuery += ` ORDER BY student_id ASC`;

    const students = db.prepare(studentQuery).all(...studentParams) as any[];

    // Fetch dates
    let dateQuery = `SELECT DISTINCT date FROM assembly_attendances WHERE academic_year = ? AND term = ?`;
    const dateParams: any[] = [activeSem.academic_year, activeSem.term];

    if (start_date && end_date) {
      dateQuery += ` AND date >= ? AND date <= ?`;
      dateParams.push(start_date, end_date);
    }
    dateQuery += ` ORDER BY date ASC`;

    const distinctDates = db.prepare(dateQuery).all(...dateParams) as { date: string }[];
    const dates = distinctDates.map(d => d.date);

    // Fetch all attendance rows in this range
    let attQuery = `SELECT * FROM assembly_attendances WHERE academic_year = ? AND term = ?`;
    const attParams: any[] = [activeSem.academic_year, activeSem.term];
    if (start_date && end_date) {
      attQuery += ` AND date >= ? AND date <= ?`;
      attParams.push(start_date, end_date);
    }

    const attendances = db.prepare(attQuery).all(...attParams) as any[];
    const attLookup: Record<string, Record<string, any>> = {};
    for (const a of attendances) {
      if (!attLookup[a.student_id]) attLookup[a.student_id] = {};
      attLookup[a.student_id][a.date] = {
        status: a.status,
        attended_at: a.attended_at,
        photo_path: a.photo_path,
        remark: a.remark
      };
    }

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    const activeDays = (settings?.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysVoc = (settings?.active_days_voc || '1,3,5').split(',').map((d: string) => parseInt(d.trim(), 10));
    const activeDaysDvoc = (settings?.active_days_dvoc || '2,4').split(',').map((d: string) => parseInt(d.trim(), 10));

    const matrix = students.map(s => {
      const records = attLookup[s.student_id] || {};
      let presentCount = 0;
      let lateCount = 0;
      let leaveCount = 0;
      let exemptedCount = 0;
      let studentScheduledDays = 0;

      const sLevel = (s.level || '').trim();
      const isVoc = sLevel.startsWith('ปวช');
      const isDvoc = sLevel.startsWith('ปวส');

      for (const d of dates) {
        const [dY, dM, dD] = d.split('-').map(Number);
        const dayNum = new Date(dY, dM - 1, dD).getDay();
        const isScheduled = isVoc ? activeDaysVoc.includes(dayNum) : (isDvoc ? activeDaysDvoc.includes(dayNum) : activeDays.includes(dayNum));

        const item = records[d];
        if (item) {
          if (item.status === 'exempted') {
            exemptedCount++;
          } else {
            studentScheduledDays++;
            if (item.status === 'present') presentCount++;
            else if (item.status === 'late') lateCount++;
            else if (item.status === 'leave') leaveCount++;
          }
        } else if (!isScheduled) {
          // Exempted date for this student's level
          exemptedCount++;
          records[d] = { status: 'exempted', remark: 'ไม่มีแถว / สลับวัน' };
        } else {
          studentScheduledDays++;
        }
      }

      const totalAttended = presentCount + lateCount;
      const absentCount = Math.max(0, studentScheduledDays - totalAttended - leaveCount);
      const rate = studentScheduledDays > 0 ? Math.round((totalAttended / studentScheduledDays) * 100) : 0;

      return {
        ...s,
        attendance: records,
        attendance_map: records,
        stats: {
          totalDays: studentScheduledDays,
          total_school_days: studentScheduledDays,
          present: presentCount,
          present_days: presentCount,
          late: lateCount,
          late_days: lateCount,
          leave: leaveCount,
          leave_days: leaveCount,
          absent: absentCount,
          absent_days: absentCount,
          exempted: exemptedCount,
          exempted_days: exemptedCount,
          rate,
          rate_percent: rate
        }
      };
    });

    res.json({
      dates,
      students: matrix
    });
  } catch (error) {
    console.error('Error fetching assembly attendance matrix:', error);
    res.status(500).json({ error: 'Failed to fetch assembly attendance matrix' });
  }
});

// 11. POST /api/assembly/update-status (Admin manual update of status/remark)
app.post('/api/assembly/update-status', (req, res) => {
  try {
    const { student_id, date, status, remark } = req.body;
    if (!student_id || !date || !status) {
      return res.status(400).json({ error: 'กรุณาระบุ student_id, date และ status' });
    }

    const activeSem = getActiveSettings();
    const student = db.prepare('SELECT * FROM students WHERE student_id = ?').get(student_id) as any;
    if (!student) {
      return res.status(404).json({ error: 'ไม่พบนักศึกษา' });
    }

    const todaySession = getOrCreateTodayAssemblySession();
    const existing = db.prepare('SELECT id FROM assembly_attendances WHERE date = ? AND student_id = ?').get(date, student_id) as any;

    if (status === 'absent') {
      if (existing) {
        db.prepare('DELETE FROM assembly_attendances WHERE id = ?').run(existing.id);
      }
      return res.json({ success: true, status: 'absent' });
    }

    if (existing) {
      db.prepare(`
        UPDATE assembly_attendances SET
          status = ?,
          remark = COALESCE(?, remark)
        WHERE id = ?
      `).run(status, remark !== undefined ? remark : null, existing.id);
    } else {
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO assembly_attendances (
          assembly_session_id, date, student_id, prefix, first_name, last_name,
          level, year, major_name, major_code, room, status, remark, attended_at,
          academic_year, term, matched_location
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        todaySession.id,
        date,
        student_id,
        student.prefix || '',
        student.first_name,
        student.last_name,
        student.level || 'ปวช',
        student.year || '1',
        student.major_name || '',
        student.major_code || '',
        student.room || '1',
        status,
        remark || '',
        now,
        activeSem.academic_year,
        activeSem.term,
        'บันทึกโดยแอดมิน'
      );
    }

    res.json({ success: true, status });
  } catch (error) {
    console.error('Error updating assembly status:', error);
    res.status(500).json({ error: 'Failed to update assembly status' });
  }
});

// 12. GET /api/assembly/report-export (Admin export CSV)
app.get('/api/assembly/report-export', (req, res) => {
  try {
    const { start_date, end_date, level, year, major_code, room } = req.query;
    const activeSem = getActiveSettings();

    let studentQuery = `SELECT * FROM students WHERE academic_year = ? AND term = ?`;
    const studentParams: any[] = [activeSem.academic_year, activeSem.term];
    if (level) { studentQuery += ` AND level = ?`; studentParams.push(level); }
    if (year) { studentQuery += ` AND year = ?`; studentParams.push(year); }
    if (major_code) { studentQuery += ` AND major_code = ?`; studentParams.push(major_code); }
    if (room) { studentQuery += ` AND room = ?`; studentParams.push(room); }
    studentQuery += ` ORDER BY student_id ASC`;

    const students = db.prepare(studentQuery).all(...studentParams) as any[];

    let dateQuery = `SELECT DISTINCT date FROM assembly_attendances WHERE academic_year = ? AND term = ?`;
    const dateParams: any[] = [activeSem.academic_year, activeSem.term];
    if (start_date && end_date) {
      dateQuery += ` AND date >= ? AND date <= ?`;
      dateParams.push(start_date, end_date);
    }
    dateQuery += ` ORDER BY date ASC`;
    const dates = (db.prepare(dateQuery).all(...dateParams) as { date: string }[]).map(d => d.date);

    let attQuery = `SELECT * FROM assembly_attendances WHERE academic_year = ? AND term = ?`;
    const attParams: any[] = [activeSem.academic_year, activeSem.term];
    if (start_date && end_date) {
      attQuery += ` AND date >= ? AND date <= ?`;
      attParams.push(start_date, end_date);
    }
    const attendances = db.prepare(attQuery).all(...attParams) as any[];
    const attLookup: Record<string, Record<string, string>> = {};
    for (const a of attendances) {
      if (!attLookup[a.student_id]) attLookup[a.student_id] = {};
      attLookup[a.student_id][a.date] = a.status;
    }

    // Build CSV with UTF-8 BOM
    const headers = ['ลำดับ', 'รหัสนักศึกษา', 'คำนำหน้า', 'ชื่อ', 'นามสกุล', 'ระดับชั้น', 'ปี', 'สาขา', 'ห้อง', ...dates, 'มา', 'สาย', 'ลา', 'ขาด', 'ร้อยละ', 'ผลประเมิน'];
    const rows = [headers];

    students.forEach((s, idx) => {
      const records = attLookup[s.student_id] || {};
      let pres = 0;
      let late = 0;
      let leave = 0;
      const dateCols = dates.map(d => {
        const st = records[d];
        if (st === 'present') { pres++; return 'มา'; }
        if (st === 'late') { late++; return 'สาย'; }
        if (st === 'leave') { leave++; return 'ลา'; }
        return 'ขาด';
      });

      const attended = pres + late;
      const total = dates.length;
      const absent = Math.max(0, total - attended - leave);
      const rate = total > 0 ? Math.round((attended / total) * 100) : 0;
      const pass = rate >= 80 ? 'ผ่าน' : 'ไม่ผ่าน';

      rows.push([
        (idx + 1).toString(),
        s.student_id,
        s.prefix || '',
        s.first_name,
        s.last_name,
        s.level,
        s.year,
        s.major_code,
        s.room,
        ...dateCols,
        pres.toString(),
        late.toString(),
        leave.toString(),
        absent.toString(),
        `${rate}%`,
        pass
      ]);
    });

    const csvContent = '\uFEFF' + rows.map(r => r.map(c => `"${(c || '').toString().replace(/"/g, '""')}"`).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=assembly_report_${getBangkokDateOnly()}.csv`);
    res.send(csvContent);
  } catch (error) {
    console.error('Error exporting assembly CSV report:', error);
    res.status(500).json({ error: 'Failed to export CSV report' });
  }
});

// 13. GET /api/assembly/systemlogs (Assembly System Logs with Fraud & Multi-scan Flagging)
app.get('/api/assembly/systemlogs', (req, res) => {
  try {
    const activeSem = getActiveSettings();
    const queryAcademicYear = (req.query.academic_year as string) || activeSem.academic_year;
    const queryTerm = (req.query.term as string) || activeSem.term;
    const queryDate = req.query.date as string;

    let sql = `
      SELECT * FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
    `;
    const params: any[] = [queryAcademicYear, queryTerm];
    if (queryDate) {
      sql += ` AND date = ?`;
      params.push(queryDate);
    }
    sql += ` ORDER BY attended_at DESC`;

    const logs = db.prepare(sql).all(...params) as any[];

    // Calculate flagging logic
    // A record is flagged if:
    // 1. Same date, same non-empty device_uuid or hardware_fingerprint, but different student_id
    // 2. Same date, same non-empty ip_address, different student_id, and check-in times within 3 minutes (180,000 ms)
    const windowMs = 3 * 60 * 1000;

    const processedLogs = logs.map((log) => {
      const currentLogTime = new Date(log.attended_at).getTime();

      const matches = logs.filter((other) => {
        if (other.id === log.id) return false;
        if (other.date !== log.date) return false;
        if (other.student_id === log.student_id) return false;

        // Device UUID match
        if (log.device_uuid && other.device_uuid && log.device_uuid === other.device_uuid) {
          return true;
        }

        // Hardware Fingerprint match
        if (log.hardware_fingerprint && other.hardware_fingerprint && log.hardware_fingerprint === other.hardware_fingerprint) {
          return true;
        }

        // IP address match within time window
        if (log.ip_address && other.ip_address && log.ip_address === other.ip_address) {
          const otherLogTime = new Date(other.attended_at).getTime();
          if (Math.abs(currentLogTime - otherLogTime) <= windowMs) {
            return true;
          }
        }

        return false;
      });

      return {
        ...log,
        is_flagged: matches.length > 0,
        flagged_count: matches.length,
        flagged_details: matches.map(m => {
          let reason = 'พบการใช้งานซ้ำซ้อน';
          if (log.device_uuid && log.device_uuid === m.device_uuid) {
            reason = 'ใช้อุปกรณ์เครื่องเดียวกัน (Device UUID)';
          } else if (log.hardware_fingerprint && log.hardware_fingerprint === m.hardware_fingerprint) {
            reason = 'ลายนิ้วมือเครื่องเดียวกัน (Fingerprint)';
          } else if (log.ip_address && log.ip_address === m.ip_address) {
            reason = 'IP เดียวกันในเวลาใกล้เคียงกัน';
          }
          return {
            student_id: m.student_id,
            name: `${m.prefix || ''}${m.first_name} ${m.last_name}`,
            attended_at: m.attended_at,
            reason
          };
        })
      };
    });

    res.json(processedLogs);
  } catch (error) {
    console.error('Error fetching assembly system logs:', error);
    res.status(500).json({ error: 'Failed to fetch assembly system logs' });
  }
});

// 14. GET /api/assembly/rejections (Assembly Rejection Logs)
app.get('/api/assembly/rejections', (req, res) => {
  try {
    const activeSem = getActiveSettings();
    const queryAcademicYear = (req.query.academic_year as string) || activeSem.academic_year;
    const queryTerm = (req.query.term as string) || activeSem.term;
    const queryDate = req.query.date as string;

    let sql = `
      SELECT * FROM assembly_rejections
      WHERE academic_year = ? AND term = ?
    `;
    const params: any[] = [queryAcademicYear, queryTerm];
    if (queryDate) {
      sql += ` AND date = ?`;
      params.push(queryDate);
    }
    sql += ` ORDER BY rejected_at DESC`;

    const records = db.prepare(sql).all(...params);
    res.json(records);
  } catch (error) {
    console.error('Error fetching assembly rejections:', error);
    res.status(500).json({ error: 'Failed to fetch assembly rejections' });
  }
});

// ============================================================================
// INDIVIDUAL STUDENT PROFILE & EDA ANALYTICS (รายบุคคล)
// ============================================================================

function getBangkokMinutesAndStr(isoStr?: string | null): { minutes: number | null; timeStr: string } {
  if (!isoStr) return { minutes: null, timeStr: '-' };
  try {
    const dt = new Date(isoStr);
    if (isNaN(dt.getTime())) return { minutes: null, timeStr: '-' };
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bangkok',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(dt);
    const h = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
    const m = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
    return {
      minutes: h * 60 + m,
      timeStr: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    };
  } catch {
    return { minutes: null, timeStr: '-' };
  }
}

function getStudentActiveDays(level: string | undefined, settings: any): number[] {
  const activeDays = (settings?.active_days || '1,2,3,4,5').split(',').map((d: string) => parseInt(d.trim(), 10));
  const activeDaysVoc = (settings?.active_days_voc || '1,3,5').split(',').map((d: string) => parseInt(d.trim(), 10));
  const activeDaysDvoc = (settings?.active_days_dvoc || '2,4').split(',').map((d: string) => parseInt(d.trim(), 10));
  const sLevel = (level || '').trim();
  if (sLevel.startsWith('ปวช')) return activeDaysVoc;
  if (sLevel.startsWith('ปวส')) return activeDaysDvoc;
  return activeDays;
}

// GET /api/admin/individual-students
app.get('/api/admin/individual-students', (req, res) => {
  try {
    const activeSem = getActiveSettings();
    const academicYear = (req.query.academic_year as string) || activeSem.academic_year;
    const term = (req.query.term as string) || activeSem.term;

    const students = db.prepare(`
      SELECT * FROM students
      WHERE academic_year = ? AND term = ?
      ORDER BY student_id ASC
    `).all(academicYear, term) as any[];

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;

    const distinctDates = (db.prepare(`
      SELECT DISTINCT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
      ORDER BY date ASC
    `).all(academicYear, term) as { date: string }[]).map(d => d.date);

    const allAssemblyRows = db.prepare(`
      SELECT student_id, date, status, attended_at, photo_path
      FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
      ORDER BY date DESC, attended_at DESC
    `).all(academicYear, term) as any[];

    // Fallback latest photos across any semester if none in current semester
    const allLatestPhotos = db.prepare(`
      SELECT student_id, photo_path, date
      FROM assembly_attendances
      WHERE photo_path IS NOT NULL AND photo_path != ''
      ORDER BY date DESC, attended_at DESC
    `).all() as any[];

    const photoMap = new Map<string, { photo_path: string; date: string }>();
    for (const p of allLatestPhotos) {
      if (!photoMap.has(p.student_id)) {
        photoMap.set(p.student_id, { photo_path: p.photo_path, date: p.date });
      }
    }

    const assemblyByStudent = new Map<string, Map<string, any>>();
    for (const row of allAssemblyRows) {
      if (!assemblyByStudent.has(row.student_id)) {
        assemblyByStudent.set(row.student_id, new Map());
      }
      const m = assemblyByStudent.get(row.student_id)!;
      if (!m.has(row.date)) m.set(row.date, row);
    }

    // Activity sessions & attendances
    const sessions = db.prepare(`
      SELECT id, week_number, title, date, is_active
      FROM sessions
      WHERE academic_year = ? AND term = ?
      ORDER BY week_number ASC
    `).all(academicYear, term) as any[];

    const sessionIds = sessions.map(s => s.id);
    const activityAttByStudent = new Map<string, Set<number>>();
    if (sessionIds.length > 0) {
      const placeholders = sessionIds.map(() => '?').join(',');
      const actRows = db.prepare(`
        SELECT student_id, session_id FROM attendances
        WHERE session_id IN (${placeholders})
      `).all(...sessionIds) as any[];
      for (const r of actRows) {
        if (!activityAttByStudent.has(r.student_id)) {
          activityAttByStudent.set(r.student_id, new Set());
        }
        activityAttByStudent.get(r.student_id)!.add(r.session_id);
      }
    }

    const totalSessions = sessions.length;

    const enriched = students.map(s => {
      const studentActiveDays = getStudentActiveDays(s.level, settings);
      const records = assemblyByStudent.get(s.student_id) || new Map();

      let present = 0;
      let late = 0;
      let leave = 0;
      let exempted = 0;
      let scheduledDays = 0;

      for (const d of distinctDates) {
        const [dY, dM, dD] = d.split('-').map(Number);
        const dayNum = new Date(dY, dM - 1, dD).getDay();
        const isScheduled = studentActiveDays.includes(dayNum);
        const rec = records.get(d);

        if (rec) {
          if (rec.status === 'exempted') {
            exempted++;
          } else {
            scheduledDays++;
            if (rec.status === 'present') present++;
            else if (rec.status === 'late') late++;
            else if (rec.status === 'leave') leave++;
          }
        } else if (!isScheduled) {
          exempted++;
        } else {
          scheduledDays++;
        }
      }

      const attendedAssembly = present + late;
      const absent = Math.max(0, scheduledDays - attendedAssembly - leave);
      const assemblyRate = scheduledDays > 0 ? Math.round((attendedAssembly / scheduledDays) * 100) : 0;

      const actSet = activityAttByStudent.get(s.student_id) || new Set();
      const actPresent = actSet.size;
      const actAbsent = Math.max(0, totalSessions - actPresent);
      const actRate = totalSessions > 0 ? Math.round((actPresent / totalSessions) * 100) : 0;

      const totalEvents = scheduledDays + totalSessions;
      const attendedEvents = attendedAssembly + actPresent;
      const overallRate = totalEvents > 0 ? Math.round((attendedEvents / totalEvents) * 100) : 0;
      const hasAnyCheckin = (present + late + leave + actPresent) > 0;

      const latestPhotoObj = photoMap.get(s.student_id);

      return {
        id: s.id,
        student_id: s.student_id,
        prefix: s.prefix || '',
        first_name: s.first_name || '',
        last_name: s.last_name || '',
        level: s.level || '',
        year: s.year || '',
        major_name: s.major_name || '',
        major_code: s.major_code || '',
        room: s.room || '',
        latest_photo: latestPhotoObj?.photo_path || null,
        latest_photo_date: latestPhotoObj?.date || null,
        assembly: {
          totalDays: scheduledDays,
          present,
          late,
          leave,
          absent,
          exempted,
          rate: assemblyRate,
          isPass: scheduledDays === 0 ? true : assemblyRate >= 80
        },
        activity: {
          totalSessions,
          present: actPresent,
          absent: actAbsent,
          rate: actRate,
          isPass: totalSessions === 0 ? true : actRate >= 80
        },
        overall: {
          totalEvents,
          attendedEvents,
          rate: overallRate,
          hasAnyCheckin
        }
      };
    });

    res.json({
      academic_year: academicYear,
      term,
      assemblyTotalDates: distinctDates.length,
      activityTotalSessions: totalSessions,
      students: enriched
    });
  } catch (error) {
    console.error('Error fetching individual students:', error);
    res.status(500).json({ error: 'Failed to fetch individual students summary' });
  }
});

// GET /api/admin/individual-students/:studentId
app.get('/api/admin/individual-students/:studentId', (req, res) => {
  try {
    const { studentId } = req.params;
    const activeSem = getActiveSettings();
    const academicYear = (req.query.academic_year as string) || activeSem.academic_year;
    const term = (req.query.term as string) || activeSem.term;

    const student = db.prepare(`
      SELECT * FROM students
      WHERE student_id = ? AND academic_year = ? AND term = ?
    `).get(studentId, academicYear, term) as any
      || db.prepare('SELECT * FROM students WHERE student_id = ? ORDER BY id DESC LIMIT 1').get(studentId) as any;

    if (!student) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลนักศึกษา' });
    }

    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    const studentActiveDays = getStudentActiveDays(student.level, settings);

    const distinctDates = (db.prepare(`
      SELECT DISTINCT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
      ORDER BY date ASC
    `).all(academicYear, term) as { date: string }[]).map(d => d.date);

    const assemblyRows = db.prepare(`
      SELECT * FROM assembly_attendances
      WHERE student_id = ? AND academic_year = ? AND term = ?
      ORDER BY date ASC, attended_at ASC
    `).all(studentId, academicYear, term) as any[];

    const rowByDate = new Map<string, any>();
    for (const r of assemblyRows) {
      rowByDate.set(r.date, r);
    }

    const dayNames = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
    const dowMap = new Map<number, { day: string; dayNum: number; present: number; late: number; leave: number; absent: number }>();
    for (const dNum of [1, 2, 3, 4, 5]) {
      dowMap.set(dNum, { day: dayNames[dNum], dayNum: dNum, present: 0, late: 0, leave: 0, absent: 0 });
    }

    let present = 0;
    let late = 0;
    let leave = 0;
    let exempted = 0;
    let scheduledDays = 0;
    const checkinMins: number[] = [];

    const assemblyTimeline = distinctDates.map(d => {
      const [dY, dM, dD] = d.split('-').map(Number);
      const dayNum = new Date(dY, dM - 1, dD).getDay();
      const isScheduled = studentActiveDays.includes(dayNum);
      const rec = rowByDate.get(d);
      const label = `${String(dD).padStart(2, '0')}/${String(dM).padStart(2, '0')}`;

      if (rec) {
        if (rec.status === 'exempted') {
          exempted++;
          return {
            date: d,
            label,
            dayName: dayNames[dayNum],
            status: 'exempted',
            attended_at: rec.attended_at || null,
            checkInMinutes: null,
            checkInTimeStr: '-',
            matched_location: rec.matched_location || '-',
            photo_path: rec.photo_path || null,
            remark: rec.remark || 'ยกเว้น'
          };
        }
        scheduledDays++;
        const { minutes, timeStr } = getBangkokMinutesAndStr(rec.attended_at);
        if (rec.status === 'present') {
          present++;
          if (minutes !== null) checkinMins.push(minutes);
          if (dowMap.has(dayNum)) dowMap.get(dayNum)!.present++;
        } else if (rec.status === 'late') {
          late++;
          if (minutes !== null) checkinMins.push(minutes);
          if (dowMap.has(dayNum)) dowMap.get(dayNum)!.late++;
        } else if (rec.status === 'leave') {
          leave++;
          if (dowMap.has(dayNum)) dowMap.get(dayNum)!.leave++;
        }
        return {
          date: d,
          label,
          dayName: dayNames[dayNum],
          status: rec.status,
          attended_at: rec.attended_at || null,
          checkInMinutes: (rec.status === 'present' || rec.status === 'late') ? minutes : null,
          checkInTimeStr: (rec.status === 'present' || rec.status === 'late') ? timeStr : '-',
          matched_location: rec.matched_location || '-',
          photo_path: rec.photo_path || null,
          remark: rec.remark || ''
        };
      } else if (!isScheduled) {
        exempted++;
        return {
          date: d,
          label,
          dayName: dayNames[dayNum],
          status: 'exempted',
          attended_at: null,
          checkInMinutes: null,
          checkInTimeStr: '-',
          matched_location: '-',
          photo_path: null,
          remark: 'ไม่มีแถว / สลับวัน'
        };
      } else {
        scheduledDays++;
        if (dowMap.has(dayNum)) dowMap.get(dayNum)!.absent++;
        return {
          date: d,
          label,
          dayName: dayNames[dayNum],
          status: 'absent',
          attended_at: null,
          checkInMinutes: null,
          checkInTimeStr: '-',
          matched_location: '-',
          photo_path: null,
          remark: ''
        };
      }
    });

    const attendedAssembly = present + late;
    const absent = Math.max(0, scheduledDays - attendedAssembly - leave);
    const assemblyRate = scheduledDays > 0 ? Math.round((attendedAssembly / scheduledDays) * 100) : 0;

    const avgMin = checkinMins.length > 0 ? Math.round(checkinMins.reduce((a, b) => a + b, 0) / checkinMins.length) : null;
    const minMin = checkinMins.length > 0 ? Math.min(...checkinMins) : null;
    const maxMin = checkinMins.length > 0 ? Math.max(...checkinMins) : null;
    const fmtMin = (m: number | null) => m === null ? '-' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

    const photos = db.prepare(`
      SELECT date, attended_at, photo_path, status, matched_location
      FROM assembly_attendances
      WHERE student_id = ? AND photo_path IS NOT NULL AND photo_path != ''
      ORDER BY date DESC, attended_at DESC
    `).all(studentId) as any[];

    // Activity history
    const sessions = db.prepare(`
      SELECT id, week_number, title, date, is_active
      FROM sessions
      WHERE academic_year = ? AND term = ?
      ORDER BY week_number ASC
    `).all(academicYear, term) as any[];

    const actCheckins = db.prepare(`
      SELECT session_id, attended_at FROM attendances WHERE student_id = ?
    `).all(studentId) as any[];
    const actMap = new Map(actCheckins.map(c => [c.session_id, c.attended_at]));

    const activityTimeline = sessions.map(s => {
      const attendedAt = actMap.get(s.id) || null;
      const { timeStr } = getBangkokMinutesAndStr(attendedAt);
      return {
        sessionId: s.id,
        weekNumber: s.week_number,
        title: s.title,
        date: s.date,
        status: attendedAt ? 'present' : 'absent',
        attended_at: attendedAt,
        checkInTimeStr: attendedAt ? timeStr : '-'
      };
    });

    const actTotal = sessions.length;
    const actPresent = activityTimeline.filter(a => a.status === 'present').length;
    const actAbsent = actTotal - actPresent;
    const actRate = actTotal > 0 ? Math.round((actPresent / actTotal) * 100) : 0;

    const totalEvents = scheduledDays + actTotal;
    const attendedEvents = attendedAssembly + actPresent;
    const overallRate = totalEvents > 0 ? Math.round((attendedEvents / totalEvents) * 100) : 0;

    res.json({
      student: {
        ...student,
        latest_photo: photos[0]?.photo_path || null
      },
      academic_year: academicYear,
      term,
      assembly: {
        summary: {
          totalDays: scheduledDays,
          present,
          late,
          leave,
          absent,
          exempted,
          rate: assemblyRate,
          isPass: scheduledDays === 0 ? true : assemblyRate >= 80,
          avgCheckinTime: fmtMin(avgMin),
          earliestTime: fmtMin(minMin),
          latestTime: fmtMin(maxMin)
        },
        byDayOfWeek: Array.from(dowMap.values()),
        timeline: assemblyTimeline,
        photos
      },
      activity: {
        summary: {
          totalSessions: actTotal,
          present: actPresent,
          absent: actAbsent,
          rate: actRate,
          isPass: actTotal === 0 ? true : actRate >= 80
        },
        timeline: activityTimeline
      },
      combined: {
        totalEvents,
        attendedEvents,
        overallRate
      }
    });
  } catch (error) {
    console.error('Error fetching individual student EDA:', error);
    res.status(500).json({ error: 'Failed to fetch individual student EDA' });
  }
});

// ============================================================================
// STUDENT PETITIONS / APPEALS SYSTEM (ระบบคำร้องนักศึกษา)
// ============================================================================

const petitionsUploadsDir = path.join(__dirname, '../uploads/petitions');
if (!fs.existsSync(petitionsUploadsDir)) {
  fs.mkdirSync(petitionsUploadsDir, { recursive: true });
}

const petitionUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, petitionsUploadsDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.bin';
      const safeExt = /^[.a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
      const unique = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${safeExt}`;
      cb(null, `petition_${unique}`);
    }
  }),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMime =
      file.mimetype.startsWith('image/') ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.mimetype === 'application/octet-stream';
    if (allowedMime) cb(null, true);
    else cb(new Error('รองรับเฉพาะไฟล์รูปภาพ (JPG, PNG, HEIC, WebP) หรือเอกสาร (PDF, Word) เท่านั้น'));
  }
});

// Public: Get student profile + full activity & assembly history + submitted petitions
app.get('/api/petitions/student/:studentId', (req, res) => {
  try {
    const cleanId = String(req.params.studentId || '').trim();
    if (!cleanId) {
      return res.status(400).json({ error: 'กรุณาระบุรหัสนักศึกษา' });
    }

    const activeSem = getActiveSettings();
    const student = db.prepare(`
      SELECT * FROM students WHERE student_id = ? AND academic_year = ? AND term = ?
    `).get(cleanId, activeSem.academic_year, activeSem.term) as any
      || db.prepare('SELECT * FROM students WHERE student_id = ? ORDER BY id DESC LIMIT 1').get(cleanId) as any;

    if (!student) {
      return res.status(404).json({ error: 'ไม่พบรหัสนักศึกษานี้ในระบบ กรุณาตรวจสอบอีกครั้ง' });
    }

    // Existing petitions for this student
    const petitions = db.prepare(`
      SELECT * FROM student_petitions
      WHERE student_id = ? AND academic_year = ? AND term = ?
      ORDER BY created_at DESC, id DESC
    `).all(cleanId, activeSem.academic_year, activeSem.term) as any[];

    const actPetitionBySession = new Map<number, any>();
    const asmPetitionByDate = new Map<string, any>();
    for (const p of petitions) {
      if (p.petition_type === 'activity' && p.session_id && !actPetitionBySession.has(p.session_id)) {
        actPetitionBySession.set(p.session_id, p);
      }
      if (p.petition_type === 'assembly' && p.target_date && !asmPetitionByDate.has(p.target_date)) {
        asmPetitionByDate.set(p.target_date, p);
      }
    }

    // Activity history
    const sessions = db.prepare(`
      SELECT id, week_number, title, date, is_active
      FROM sessions
      WHERE academic_year = ? AND term = ?
      ORDER BY week_number ASC
    `).all(activeSem.academic_year, activeSem.term) as any[];

    const actCheckins = db.prepare(`
      SELECT session_id, attended_at FROM attendances WHERE student_id = ?
    `).all(cleanId) as any[];
    const actCheckinMap = new Map(actCheckins.map(c => [c.session_id, c.attended_at]));

    const activityHistory = sessions.map(s => {
      const attendedAt = actCheckinMap.get(s.id) || null;
      const { timeStr } = getBangkokMinutesAndStr(attendedAt);
      return {
        session_id: s.id,
        week_number: s.week_number,
        title: s.title,
        date: s.date,
        status: attendedAt ? 'present' : 'absent',
        attended_at: attendedAt,
        checkInTimeStr: attendedAt ? timeStr : '-',
        petition: actPetitionBySession.get(s.id) || null
      };
    });

    // Assembly history
    const settings = db.prepare('SELECT * FROM assembly_settings WHERE id = 1').get() as any;
    const studentActiveDays = getStudentActiveDays(student.level, settings);
    const distinctDates = (db.prepare(`
      SELECT DISTINCT date FROM assembly_attendances
      WHERE academic_year = ? AND term = ?
      ORDER BY date DESC
    `).all(activeSem.academic_year, activeSem.term) as { date: string }[]).map(d => d.date);

    const asmRows = db.prepare(`
      SELECT * FROM assembly_attendances
      WHERE student_id = ? AND academic_year = ? AND term = ?
    `).all(cleanId, activeSem.academic_year, activeSem.term) as any[];
    const asmMap = new Map(asmRows.map(r => [r.date, r]));
    const dayNames = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

    const assemblyHistory = distinctDates.map(d => {
      const [dY, dM, dD] = d.split('-').map(Number);
      const dayNum = new Date(dY, dM - 1, dD).getDay();
      const isScheduled = studentActiveDays.includes(dayNum);
      const rec = asmMap.get(d);

      let status = 'absent';
      let checkInTimeStr = '-';
      let remark = '';
      if (rec) {
        status = rec.status;
        checkInTimeStr = (rec.status === 'present' || rec.status === 'late')
          ? getBangkokMinutesAndStr(rec.attended_at).timeStr
          : '-';
        remark = rec.remark || '';
      } else if (!isScheduled) {
        status = 'exempted';
        remark = 'ไม่มีแถว / สลับวัน';
      }

      return {
        date: d,
        dayName: dayNames[dayNum],
        status,
        attended_at: rec?.attended_at || null,
        checkInTimeStr,
        remark,
        petition: asmPetitionByDate.get(d) || null
      };
    });

    res.json({
      student,
      academic_year: activeSem.academic_year,
      term: activeSem.term,
      activityHistory,
      assemblyHistory,
      petitions
    });
  } catch (error) {
    console.error('Error fetching student petitions data:', error);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในการดึงข้อมูลนักศึกษา' });
  }
});

// Public: Submit a new petition with optional file/photo attachment
app.post('/api/petitions', (req, res) => {
  petitionUpload.single('attachment')(req, res, (uploadErr: any) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message || 'ไม่สามารถอัปโหลดไฟล์แนบได้' });
    }

    try {
      const {
        student_id,
        petition_type,
        session_id,
        target_date,
        target_title,
        original_status,
        requested_status,
        reason_category,
        reason_text
      } = req.body;

      const cleanId = String(student_id || '').trim();
      if (!cleanId || !petition_type || !reason_text || !String(reason_text).trim()) {
        return res.status(400).json({ error: 'กรุณากรอกข้อมูลและเหตุผลการยื่นคำร้องให้ครบถ้วน' });
      }
      if (!['activity', 'assembly'].includes(petition_type)) {
        return res.status(400).json({ error: 'ประเภทคำร้องไม่ถูกต้อง' });
      }

      const activeSem = getActiveSettings();
      const student = db.prepare(`
        SELECT * FROM students WHERE student_id = ? AND academic_year = ? AND term = ?
      `).get(cleanId, activeSem.academic_year, activeSem.term) as any
        || db.prepare('SELECT * FROM students WHERE student_id = ? ORDER BY id DESC LIMIT 1').get(cleanId) as any;

      if (!student) {
        return res.status(404).json({ error: 'ไม่พบรหัสนักศึกษาในระบบ' });
      }

      // Check duplicate pending petition
      if (petition_type === 'activity' && session_id) {
        const dup = db.prepare(`
          SELECT id FROM student_petitions
          WHERE student_id = ? AND petition_type = 'activity' AND session_id = ? AND status = 'pending'
        `).get(cleanId, Number(session_id));
        if (dup) {
          return res.status(400).json({ error: 'คุณได้ยื่นคำร้องสำหรับคาบกิจกรรมนี้ไปแล้ว (กำลังรอตรวจสอบ)' });
        }
      } else if (petition_type === 'assembly' && target_date) {
        const dup = db.prepare(`
          SELECT id FROM student_petitions
          WHERE student_id = ? AND petition_type = 'assembly' AND target_date = ? AND status = 'pending'
        `).get(cleanId, target_date);
        if (dup) {
          return res.status(400).json({ error: 'คุณได้ยื่นคำร้องสำหรับวันเข้าแถวนี้ไปแล้ว (กำลังรอตรวจสอบ)' });
        }
      }

      const attachmentPath = req.file ? `/uploads/petitions/${req.file.filename}` : null;
      const attachmentName = req.file ? req.file.originalname : null;
      const attachmentMime = req.file ? req.file.mimetype : null;

      const info = db.prepare(`
        INSERT INTO student_petitions (
          student_id, prefix, first_name, last_name, level, year, major_name, major_code, room,
          academic_year, term, petition_type, session_id, target_date, target_title,
          original_status, requested_status, reason_category, reason_text,
          attachment_path, attachment_name, attachment_mime, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).run(
        cleanId,
        student.prefix || '',
        student.first_name,
        student.last_name,
        student.level || '',
        student.year || '',
        student.major_name || '',
        student.major_code || '',
        student.room || '',
        activeSem.academic_year,
        activeSem.term,
        petition_type,
        session_id ? Number(session_id) : null,
        target_date || null,
        target_title || '',
        original_status || 'absent',
        requested_status || 'present',
        reason_category || 'other',
        String(reason_text).trim(),
        attachmentPath,
        attachmentName,
        attachmentMime
      );

      const created = db.prepare('SELECT * FROM student_petitions WHERE id = ?').get(info.lastInsertRowid);
      res.json({ success: true, petition: created });
    } catch (error) {
      console.error('Error submitting petition:', error);
      res.status(500).json({ error: 'เกิดข้อผิดพลาดในการบันทึกคำร้อง' });
    }
  });
});

// Admin: List all student petitions
app.get('/api/admin/petitions', (req, res) => {
  try {
    const activeSem = getActiveSettings();
    const academicYear = (req.query.academic_year as string) || activeSem.academic_year;
    const term = (req.query.term as string) || activeSem.term;
    const statusFilter = (req.query.status as string) || 'all';
    const typeFilter = (req.query.type as string) || 'all';

    let sql = `SELECT * FROM student_petitions WHERE academic_year = ? AND term = ?`;
    const params: any[] = [academicYear, term];

    if (statusFilter && statusFilter !== 'all') {
      sql += ` AND status = ?`;
      params.push(statusFilter);
    }
    if (typeFilter && typeFilter !== 'all') {
      sql += ` AND petition_type = ?`;
      params.push(typeFilter);
    }
    sql += ` ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC, id DESC`;

    const petitions = db.prepare(sql).all(...params);

    const allRows = db.prepare(`
      SELECT status FROM student_petitions WHERE academic_year = ? AND term = ?
    `).all(academicYear, term) as { status: string }[];

    const counts = {
      total: allRows.length,
      pending: allRows.filter(r => r.status === 'pending').length,
      approved: allRows.filter(r => r.status === 'approved').length,
      rejected: allRows.filter(r => r.status === 'rejected').length,
    };

    res.json({ academic_year: academicYear, term, counts, petitions });
  } catch (error) {
    console.error('Error fetching admin petitions:', error);
    res.status(500).json({ error: 'Failed to fetch petitions' });
  }
});

// Admin: Approve or Reject a petition (automatically updates attendance on approve)
app.post('/api/admin/petitions/:id/review', (req, res) => {
  try {
    const petitionId = Number(req.params.id);
    const { action, approved_status, admin_remark } = req.body;

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'การดำเนินการไม่ถูกต้อง' });
    }

    const petition = db.prepare('SELECT * FROM student_petitions WHERE id = ?').get(petitionId) as any;
    if (!petition) {
      return res.status(404).json({ error: 'ไม่พบคำร้องนี้' });
    }

    const newStatus = action === 'approve' ? 'approved' : 'rejected';
    const targetAttendanceStatus = approved_status || petition.requested_status || 'present';
    const remarkNote = admin_remark ? String(admin_remark).trim() : '';

    if (action === 'approve') {
      const student = db.prepare('SELECT * FROM students WHERE student_id = ? ORDER BY id DESC LIMIT 1').get(petition.student_id) as any;

      if (petition.petition_type === 'activity' && petition.session_id) {
        const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(petition.session_id) as any;
        const existingAtt = db.prepare(
          'SELECT id FROM attendances WHERE session_id = ? AND student_id = ?'
        ).get(petition.session_id, petition.student_id);

        if (!existingAtt && student && session) {
          const attendedAt = new Date().toISOString();
          db.prepare(`
            INSERT INTO attendances (
              session_id, prefix, first_name, last_name, student_id, major, class_year, major_code, room,
              attended_at, academic_year, term, level, year, major_name
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            petition.session_id,
            student.prefix || '',
            student.first_name,
            student.last_name,
            petition.student_id,
            `${student.year}${student.major_code}${student.room}`,
            student.year,
            student.major_code,
            student.room,
            attendedAt,
            session.academic_year,
            session.term,
            student.level,
            student.year,
            student.major_name
          );

          syncToGoogleSheets(session, {
            session_id: petition.session_id,
            prefix: student.prefix || '',
            first_name: student.first_name,
            last_name: student.last_name,
            student_id: petition.student_id,
            class_year: student.year,
            major_code: student.major_code,
            room: student.room,
            attended_at: attendedAt,
            academic_year: session.academic_year,
            term: session.term,
            level: student.level,
            year: student.year,
            major_name: student.major_name
          });
        }

        const remarkText = `อนุมัติคำร้อง${remarkNote ? ': ' + remarkNote : ''}`;
        db.prepare(`
          INSERT OR REPLACE INTO attendance_remarks (session_id, student_id, remark)
          VALUES (?, ?, ?)
        `).run(petition.session_id, petition.student_id, remarkText);
      } else if (petition.petition_type === 'assembly' && petition.target_date) {
        const todaySession = getOrCreateTodayAssemblySession();
        const existingAsm = db.prepare(
          'SELECT id FROM assembly_attendances WHERE date = ? AND student_id = ?'
        ).get(petition.target_date, petition.student_id) as any;

        const asmRemark = `อนุมัติคำร้อง (${targetAttendanceStatus === 'leave' ? 'ลา' : 'ทันเวลา'})${remarkNote ? ': ' + remarkNote : ''}`;
        if (existingAsm) {
          db.prepare(`
            UPDATE assembly_attendances SET status = ?, remark = ? WHERE id = ?
          `).run(targetAttendanceStatus, asmRemark, existingAsm.id);
        } else if (student) {
          db.prepare(`
            INSERT INTO assembly_attendances (
              assembly_session_id, date, student_id, prefix, first_name, last_name,
              level, year, major_name, major_code, room, status, remark, attended_at,
              academic_year, term, matched_location
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            todaySession.id,
            petition.target_date,
            petition.student_id,
            student.prefix || '',
            student.first_name,
            student.last_name,
            student.level || 'ปวช',
            student.year || '1',
            student.major_name || '',
            student.major_code || '',
            student.room || '1',
            targetAttendanceStatus,
            asmRemark,
            new Date().toISOString(),
            petition.academic_year,
            petition.term,
            'อนุมัติคำร้องโดยแอดมิน'
          );
        }
      }
    }

    db.prepare(`
      UPDATE student_petitions
      SET status = ?, admin_remark = ?, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newStatus, remarkNote || null, petitionId);

    const updated = db.prepare('SELECT * FROM student_petitions WHERE id = ?').get(petitionId);
    res.json({ success: true, petition: updated });
  } catch (error) {
    console.error('Error reviewing petition:', error);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในการดำเนินการคำร้อง' });
  }
});

// ============================================================================
// AUDIT TRAIL & AUTO-SNAPSHOT / STORAGE STATS
// ============================================================================

// Public: Record page visit / navigation (non-blocking)
app.post('/api/audit/visit', (req, res) => {
  try {
    const ip = (req.headers['cf-connecting-ip'] as string)
      || (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim()
      || req.ip
      || '';
    const pagePath = String(req.body?.path || '/').slice(0, 200);
    const actorId = req.body?.actor_id ? String(req.body.actor_id).slice(0, 50) : null;
    const isAdminPage = pagePath.startsWith('/admin');
    writeAuditLog({
      category: isAdminPage ? 'admin_access' : 'page_visit',
      action: isAdminPage ? 'PAGE_VISIT_ADMIN' : 'PAGE_VISIT',
      actor_type: isAdminPage ? 'admin' : (actorId ? 'student' : 'guest'),
      actor_id: isAdminPage ? 'admin' : actorId,
      path: pagePath,
      method: 'GET',
      ip_address: ip,
      user_agent: String(req.headers['user-agent'] || ''),
      device_uuid: req.body?.device_uuid ? String(req.body.device_uuid).slice(0, 100) : null,
      status_code: 200,
      details: isAdminPage ? `เปิดหน้าผู้ดูแลระบบ: ${pagePath}` : `เข้าชมหน้าเว็บ: ${pagePath}`
    });
  } catch {
    // Ignore
  }
  res.json({ ok: true });
});

// Admin: Query Audit Trail Logs
app.get('/api/admin/audit-logs', (req, res) => {
  try {
    const category = String(req.query.category || 'all');
    const search = String(req.query.search || '').trim();
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(500, Math.max(10, parseInt(String(req.query.limit || '50'), 10) || 50));
    const offset = (page - 1) * limit;

    let where = 'WHERE 1=1';
    const params: any[] = [];

    if (category && category !== 'all') {
      where += ' AND category = ?';
      params.push(category);
    }
    if (search) {
      where += ` AND (
        LOWER(COALESCE(actor_id, '')) LIKE ? OR
        LOWER(COALESCE(ip_address, '')) LIKE ? OR
        LOWER(COALESCE(device_summary, '')) LIKE ? OR
        LOWER(COALESCE(path, '')) LIKE ? OR
        LOWER(COALESCE(action, '')) LIKE ? OR
        LOWER(COALESCE(details, '')) LIKE ?
      )`;
      const like = `%${search.toLowerCase()}%`;
      params.push(like, like, like, like, like, like);
    }

    const totalRow = db.prepare(`SELECT COUNT(*) as c FROM audit_logs ${where}`).get(...params) as { c: number };
    const logs = db.prepare(`
      SELECT * FROM audit_logs ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const catCountsRows = db.prepare(`
      SELECT category, COUNT(*) as c FROM audit_logs GROUP BY category
    `).all() as { category: string; c: number }[];
    const counts: Record<string, number> = {
      all: 0,
      page_visit: 0,
      student_lookup: 0,
      checkin: 0,
      petition: 0,
      admin_access: 0,
      admin_action: 0
    };
    for (const r of catCountsRows) {
      counts[r.category] = r.c;
      counts.all += r.c;
    }

    res.json({
      total: totalRow.c,
      page,
      limit,
      counts,
      logs
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

// Helper: Get recursive directory size safely
function getDirSizeBytes(dirPath: string): number {
  let total = 0;
  try {
    if (!fs.existsSync(dirPath)) return 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) total += getDirSizeBytes(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
      } catch {}
    }
  } catch {}
  return total;
}

// Helper: Run Auto Snapshot safely using online SQLite backup
async function runScheduledSnapshot(frequency: string) {
  try {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const snapshotId = `snap_${ts}`;
    const filename = `${snapshotId}.sqlite`;
    const destPath = path.join(snapshotsDir, filename);
    await (db as any).backup(destPath);
    const stats = fs.statSync(destPath);
    const counts = getTableRecordCounts();
    const freqLabel = frequency === 'daily' ? 'รายวัน' : frequency === 'monthly' ? 'รายเดือน' : 'ทุก 7 วัน';
    const metadata = {
      snapshotId,
      filename,
      label: `auto-${frequency}`,
      description: `Auto Snapshot (${freqLabel})`,
      size_bytes: stats.size,
      record_counts: counts,
      created_at: new Date().toISOString()
    };
    logBackupAction('snapshot', 'CREATE_SNAPSHOT', `สร้าง Auto Snapshot (${freqLabel})`, metadata);
    db.prepare(`UPDATE backup_schedule SET last_auto_snapshot_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).run(
      new Date().toISOString()
    );
    console.log(`[Auto Snapshot] Created ${filename} (${stats.size} bytes)`);
  } catch (err) {
    console.error('[Auto Snapshot] Failed:', err);
    logBackupAction('snapshot', 'CREATE_SNAPSHOT', 'Auto Snapshot ล้มเหลว', { error: String(err) }, 'error');
  }
}

function getFrequencyMs(freq: string): number {
  if (freq === 'daily') return 24 * 60 * 60 * 1000;
  if (freq === 'weekly') return 7 * 24 * 60 * 60 * 1000;
  if (freq === 'monthly') return 30 * 24 * 60 * 60 * 1000;
  return 0;
}

// Admin: Get Auto Snapshot Schedule
app.get('/api/backup/schedule', (_req, res) => {
  try {
    const row = db.prepare('SELECT * FROM backup_schedule WHERE id = 1').get() as any;
    const freq = row?.frequency || 'weekly';
    const lastAt = row?.last_auto_snapshot_at || null;
    const intervalMs = getFrequencyMs(freq);
    const nextAt =
      freq !== 'off' && intervalMs > 0
        ? new Date((lastAt ? new Date(lastAt).getTime() : Date.now()) + intervalMs).toISOString()
        : null;
    res.json({ frequency: freq, last_auto_snapshot_at: lastAt, next_auto_snapshot_at: nextAt });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load backup schedule' });
  }
});

// Admin: Update Auto Snapshot Schedule
app.post('/api/backup/schedule', express.json(), (req, res) => {
  try {
    const freq = String(req.body?.frequency || 'weekly');
    if (!['off', 'daily', 'weekly', 'monthly'].includes(freq)) {
      return res.status(400).json({ error: 'รูปแบบความถี่ไม่ถูกต้อง' });
    }
    db.prepare(`UPDATE backup_schedule SET frequency = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1`).run(freq);
    logBackupAction('snapshot', 'AUTO_SNAPSHOT_CONFIG', `ตั้งค่า Auto Snapshot: ${freq}`, { frequency: freq });
    const row = db.prepare('SELECT * FROM backup_schedule WHERE id = 1').get() as any;
    const intervalMs = getFrequencyMs(freq);
    const nextAt =
      freq !== 'off' && intervalMs > 0
        ? new Date((row?.last_auto_snapshot_at ? new Date(row.last_auto_snapshot_at).getTime() : Date.now()) + intervalMs).toISOString()
        : null;
    res.json({ success: true, frequency: freq, last_auto_snapshot_at: row?.last_auto_snapshot_at || null, next_auto_snapshot_at: nextAt });
  } catch (error) {
    res.status(500).json({ error: 'Failed to save backup schedule' });
  }
});

// Admin: Storage & Disk Capacity Stats
app.get('/api/backup/storage-stats', (_req, res) => {
  try {
    const dbPath = path.join(dataDir, 'database.sqlite');
    let databaseBytes = 0;
    for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        if (fs.existsSync(p)) databaseBytes += fs.statSync(p).size;
      } catch {}
    }

    const snapshotsBytes = getDirSizeBytes(snapshotsDir);
    const autoBackupsBytes = getDirSizeBytes(backupDir);
    const uploadsBytes = getDirSizeBytes(path.join(__dirname, '../uploads'));

    let diskTotalBytes = 0;
    let diskFreeBytes = 0;
    try {
      const sfs = fs.statfsSync(dataDir);
      diskTotalBytes = Number(sfs.blocks) * Number(sfs.bsize);
      diskFreeBytes = Number(sfs.bavail) * Number(sfs.bsize);
    } catch {}
    const diskUsedBytes = Math.max(0, diskTotalBytes - diskFreeBytes);
    const diskUsedPercent = diskTotalBytes > 0 ? Math.round((diskUsedBytes / diskTotalBytes) * 1000) / 10 : 0;

    const auditLogCount = (db.prepare('SELECT COUNT(*) as c FROM audit_logs').get() as { c: number }).c;
    const snapshotCount = fs.existsSync(snapshotsDir)
      ? fs.readdirSync(snapshotsDir).filter(f => f.endsWith('.sqlite')).length
      : 0;

    res.json({
      diskTotalBytes,
      diskUsedBytes,
      diskFreeBytes,
      diskUsedPercent,
      databaseBytes,
      snapshotsBytes,
      autoBackupsBytes,
      uploadsBytes,
      snapshotCount,
      auditLogCount
    });
  } catch (error) {
    console.error('Error getting storage stats:', error);
    res.status(500).json({ error: 'Failed to get storage stats' });
  }
});

// Background Auto-Snapshot Checker (every 30 mins)
async function checkAutoSnapshotDue() {
  try {
    const row = db.prepare('SELECT * FROM backup_schedule WHERE id = 1').get() as any;
    const freq = row?.frequency || 'weekly';
    if (freq === 'off') return;
    const intervalMs = getFrequencyMs(freq);
    if (!intervalMs) return;

    const lastAt = row?.last_auto_snapshot_at ? new Date(row.last_auto_snapshot_at).getTime() : 0;
    const now = Date.now();
    if (!lastAt || now - lastAt >= intervalMs) {
      await runScheduledSnapshot(freq);
    }
  } catch (err) {
    console.warn('[Auto Snapshot] Check warning:', err);
  }
}

setTimeout(() => {
  checkAutoSnapshotDue();
  setInterval(checkAutoSnapshotDue, 30 * 60 * 1000);
}, 60 * 1000);

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
