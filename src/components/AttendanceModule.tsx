import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LogIn, LogOut, QrCode, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AttendanceRecord, MemberRecord, UserRole } from '../types/gym';
import { SimpleBarChart } from './Charts';
import type { Html5Qrcode } from 'html5-qrcode';

export function AttendanceModule({ role }: { role: UserRole }) {
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<Array<{ date: string; check_ins: number }>>([]);
  const [todayCount, setTodayCount] = useState(0);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [dateFilter, setDateFilter] = useState('');
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [absentMembers, setAbsentMembers] = useState<Array<{ id: number; member_code: string; full_name: string }>>([]);
  const [adminMemberId, setAdminMemberId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanMode, setScanMode] = useState<'check-in' | 'check-out'>('check-in');
  const [allowException, setAllowException] = useState(false);
  const [exceptionNote, setExceptionNote] = useState('');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const scanBusyRef = useRef(false);
  const scanModeRef = useRef(scanMode);
  const exceptionOptionsRef = useRef({ allowException, exceptionNote });

  useEffect(() => { scanModeRef.current = scanMode; }, [scanMode]);
  useEffect(() => { exceptionOptionsRef.current = { allowException, exceptionNote }; }, [allowException, exceptionNote]);

  useEffect(() => () => {
    const scanner = scannerRef.current;
    if (scanner?.isScanning) void scanner.stop().catch(() => {});
  }, []);

  const loadAttendance = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (dateFilter) {
        params.set('date', dateFilter);
      } else {
        params.set('month', month);
      }
      const data = await apiFetch<{
        items: AttendanceRecord[];
        monthlySummary: Array<{ date: string; check_ins: number }>;
        todayCount: number;
        absentMembers: Array<{ id: number; member_code: string; full_name: string }>;
      }>(`/api/attendance?${params.toString()}`);
      setRecords(data.items);
      setMonthlySummary(data.monthlySummary);
      setTodayCount(data.todayCount);
      setAbsentMembers(data.absentMembers || []);
    } catch (err: any) {
      setError(err.message || 'Unable to load attendance.');
    } finally {
      setLoading(false);
    }
  }, [month, dateFilter]);

  useEffect(() => {
    loadAttendance();
  }, [loadAttendance]);

  useEffect(() => {
    if (role === 'admin') {
      apiFetch<{ items: MemberRecord[] }>('/api/members?pageSize=50')
        .then((d) => {
          setMembers(d.items);
          if (d.items[0]) setAdminMemberId(String(d.items[0].id));
        })
        .catch(() => {});
    }
  }, [role]);

  const handleCheckIn = async () => {
    setError('');
    setNotice('');
    try {
      const body = role === 'admin' && adminMemberId ? { member_id: Number(adminMemberId) } : {};
      const res = await apiFetch<{ date: string; check_in_time: string }>('/api/attendance/check-in', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setNotice(`Checked in on ${res.date} at ${res.check_in_time}.`);
      loadAttendance();
    } catch (err: any) {
      setError(err.message || 'Check-in failed.');
    }
  };

  const handleCheckOut = async () => {
    setError('');
    setNotice('');
    try {
      const body = role === 'admin' && adminMemberId ? { member_id: Number(adminMemberId) } : {};
      const res = await apiFetch<{ date: string; check_out_time: string }>('/api/attendance/check-out', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setNotice(`Checked out on ${res.date} at ${res.check_out_time}.`);
      loadAttendance();
    } catch (err: any) {
      setError(err.message || 'Check-out failed.');
    }
  };

  const stopScanner = async () => {
    const scanner = scannerRef.current;
    if (scanner?.isScanning) await scanner.stop().catch(() => {});
    scannerRef.current = null;
    setScannerOpen(false);
  };

  const handleQrScan = async (qrToken: string) => {
    if (scanBusyRef.current) return;
    scanBusyRef.current = true;
    setError('');
    setNotice('');
    try {
      const currentMode = scanModeRef.current;
      const endpoint = currentMode === 'check-in' ? '/api/attendance/qr-check-in' : '/api/attendance/qr-check-out';
      const exceptionOptions = exceptionOptionsRef.current;
      const result = await apiFetch<{ message: string; duration_minutes?: number }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ qr_token: qrToken, allow_expired: exceptionOptions.allowException, exception_note: exceptionOptions.exceptionNote }),
      });
      await stopScanner();
      setNotice(result.message);
      setExceptionNote('');
      setAllowException(false);
      await loadAttendance();
    } catch (err: any) {
      setError(err.message || 'QR attendance action failed.');
      await stopScanner();
    } finally {
      scanBusyRef.current = false;
    }
  };

  const startScanner = async () => {
    setError('');
    setNotice('');
    setScannerOpen(true);
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const { Html5Qrcode: Scanner } = await import('html5-qrcode');
      const scanner = new Scanner('attendance-qr-reader');
      scannerRef.current = scanner;
      await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 240, height: 240 } }, (decodedText) => {
        void handleQrScan(decodedText);
      }, () => {});
    } catch (err: any) {
      setScannerOpen(false);
      setError(err.message || 'Unable to start the camera. Check browser camera permissions.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Attendance & Reports</h2>
          <p className="text-sm text-slate-500 tabular-nums">
            Today&apos;s Check-Ins: {todayCount} · One entry per member per day enforced
          </p>
        </div>

        {(role === 'member' || role === 'admin') && (
          <div className="flex flex-wrap items-center gap-2">
            {role === 'admin' && (
              <select
                value={adminMemberId}
                onChange={(e) => setAdminMemberId(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.full_name} ({m.member_code})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={handleCheckIn}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <LogIn className="h-4 w-4" />
              Check In
            </button>
            <button
              type="button"
              onClick={handleCheckOut}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
            >
              <LogOut className="h-4 w-4" />
              Check Out
            </button>
          </div>
        )}
        {(role === 'admin' || role === 'trainer') && <button type="button" onClick={startScanner} className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-800"><QrCode className="h-4 w-4" /> Scan Member QR</button>}
      </div>

      {scannerOpen && <div className="rounded-lg border border-blue-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="font-semibold text-slate-900">QR Attendance Scanner</h3><p className="text-xs text-slate-500">Use a secure camera connection and point it at the member pass.</p></div>
          <div className="flex items-center gap-2"><label className="text-xs text-slate-600">Action<select value={scanMode} onChange={(e) => setScanMode(e.target.value as 'check-in' | 'check-out')} className="ml-2 rounded border border-slate-300 px-2 py-1.5"><option value="check-in">Check In</option><option value="check-out">Check Out</option></select></label><button type="button" onClick={() => void stopScanner()} aria-label="Close QR scanner" className="rounded p-2 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button></div>
        </div>
        {role === 'admin' && <div className="mb-4 space-y-2 rounded-md bg-amber-50 p-3 text-xs text-amber-900"><label className="flex items-center gap-2"><input type="checkbox" checked={allowException} onChange={(e) => setAllowException(e.target.checked)} />Allow a documented access exception for an expired or inactive member</label>{allowException && <input value={exceptionNote} onChange={(e) => setExceptionNote(e.target.value)} minLength={4} placeholder="Reason for exception (required)" className="w-full rounded border border-amber-300 px-3 py-2" />}</div>}
        <div id="attendance-qr-reader" className="mx-auto max-w-md overflow-hidden rounded-md" />
      </div>}

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {(role === 'admin' || role === 'trainer') && <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Present Today</div><div className="mt-1 text-2xl font-bold text-slate-900">{todayCount}</div></div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Absent Active Members</div><div className="mt-1 text-2xl font-bold text-slate-900">{absentMembers.length}</div></div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Total Entries in View</div><div className="mt-1 text-2xl font-bold text-slate-900">{records.length}</div></div>
      </div>}

      {(role === 'admin' || role === 'trainer') && absentMembers.length > 0 && <div className="rounded-lg border border-slate-200 bg-white p-5"><h3 className="mb-3 text-sm font-semibold text-slate-900">Absent Members Today</h3><div className="flex flex-wrap gap-2">{absentMembers.slice(0, 12).map((m) => <span key={m.id} className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-700">{m.full_name} · {m.member_code}</span>)}</div></div>}

      {/* Filter Bar & Monthly Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Daily Attendance Trend</h3>
            <span className="font-mono-tabular text-xs text-slate-500">{dateFilter || month}</span>
          </div>
          <SimpleBarChart
            data={monthlySummary.map((d) => ({ label: d.date.slice(5), value: d.check_ins }))}
            unit=" check-ins"
            emptyText="No attendance entries recorded for this period."
          />
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">Report Filters</h3>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Monthly Report</label>
            <input
              type="month"
              value={month}
              onChange={(e) => {
                setDateFilter('');
                setMonth(e.target.value);
              }}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Specific Day Filter</label>
            <div className="flex gap-2">
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
              />
              {dateFilter && (
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className="rounded-md border border-slate-300 px-2.5 text-xs text-slate-600 hover:bg-slate-50"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <div className="border-t border-slate-100 pt-3 flex items-center justify-between text-xs">
            <span className="text-slate-500">Total Entries in View</span>
            <span className="font-mono-tabular font-semibold text-slate-900">{records.length}</span>
          </div>
        </div>
      </div>

      {/* Attendance Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Member</th>
              <th className="px-4 py-3">Check-In</th>
              <th className="px-4 py-3">Check-Out</th>
              <th className="px-4 py-3">Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                  Loading attendance log...
                </td>
              </tr>
            ) : records.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                  No attendance entries found for the selected filter.
                </td>
              </tr>
            ) : (
              records.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/75">
                  <td className="px-4 py-3 font-mono-tabular text-slate-900">{r.date}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{r.member_name}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{r.member_code}</div>
                  </td>
                  <td className="px-4 py-3 font-mono-tabular text-emerald-700 font-medium">
                    {r.check_in_time}
                  </td>
                  <td className="px-4 py-3 font-mono-tabular text-slate-700">
                    {r.check_out_time ? `${r.check_out_time}${r.duration_minutes != null ? ` · ${r.duration_minutes} min` : ''}` : 'Active session'}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{r.notes || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
