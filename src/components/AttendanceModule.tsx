import React, { useCallback, useEffect, useState } from 'react';
import { LogIn, LogOut } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AttendanceRecord, MemberRecord, UserRole } from '../types/gym';
import { SimpleBarChart } from './Charts';

export function AttendanceModule({ role }: { role: UserRole }) {
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<Array<{ date: string; check_ins: number }>>([]);
  const [todayCount, setTodayCount] = useState(0);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [dateFilter, setDateFilter] = useState('');
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [adminMemberId, setAdminMemberId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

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
      }>(`/api/attendance?${params.toString()}`);
      setRecords(data.items);
      setMonthlySummary(data.monthlySummary);
      setTodayCount(data.todayCount);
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
      </div>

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
                    {r.check_out_time || 'Active session'}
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
