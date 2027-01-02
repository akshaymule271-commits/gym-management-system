import { formatCurrency } from '../lib/currency';
import React, { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { SimpleBarChart, LineTrendChart } from './Charts';
import { StatusText } from './StatusText';
import type {
  AttendanceRecord,
  DietPlan,
  FitnessProgressRecord,
  NotificationItem,
  PaymentRecord,
  WorkoutPlan,
} from '../types/gym';

export function AdminDashboard({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [period, setPeriod] = useState('this_month');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ period });
    if (period === 'custom') {
      if (!startDate || !endDate) {
        setLoading(false);
        setError('Choose both dates to load a custom report.');
        return () => { active = false; };
      }
      params.set('startDate', startDate);
      params.set('endDate', endDate);
    }
    const loadDashboard = () => {
      apiFetch(`/api/dashboard/admin?${params.toString()}`)
        .then((result) => { if (active) { setData(result); setError(''); } })
        .catch((err) => { if (active) setError(err.message || 'Failed to load dashboard.'); })
        .finally(() => { if (active) setLoading(false); });
    };
    loadDashboard();
    const refreshTimer = window.setInterval(loadDashboard, 60_000);
    return () => { active = false; window.clearInterval(refreshTimer); };
  }, [period, startDate, endDate]);

  if (loading && !data) return <div className="py-12 text-center text-sm text-slate-500">Loading Admin Console...</div>;
  if (error && !data) return <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>;
  if (!data) return null;

  const kpis = data.kpis;
  const charts = data.charts;
  const money = formatCurrency;
  const cards = [
    ['Total Members', kpis.totalMembers, 'All registered members'],
    ['Active Members', kpis.activeMembers, 'Current memberships'],
    ['Expired Members', kpis.expiredMembers, 'Memberships past expiry'],
    ['Upcoming Expiry', kpis.upcomingExpiryMembers, 'Expiring in 7 days'],
    ["Today's Attendance", kpis.todayAttendance, 'Check-ins today'],
    ['Regular Attendance', kpis.regularAttendanceMembers, '12+ visits in 30 days'],
    ['Inactive Members', kpis.inactiveMembers, 'No visit in 30 days'],
    ['Total Trainers', kpis.totalTrainers, 'Trainer roster'],
    ['New Registrations', kpis.newRegistrations, `${data.filters.start} to ${data.filters.end}`],
    ['Monthly Revenue', money(kpis.monthlyRevenue), 'Confirmed in selected period'],
    ['Pending Payments', `${kpis.pendingPaymentsCount} · ${money(kpis.pendingPaymentsAmount)}`, 'Awaiting confirmation'],
    ['Total Fine Amount', money(kpis.totalFineAmount), 'Fines issued'],
  ];
  const chartCards = [
    ['Monthly Revenue', charts.monthlyRevenue, ' \u20B9', '#2563EB'],
    ['New Registrations', charts.monthlyRegistrations, ' members', '#0F766E'],
    ['Daily Attendance', charts.dailyAttendance, ' visits', '#7C3AED'],
    ['Monthly Attendance Trends', charts.monthlyAttendance, ' visits', '#0891B2'],
    ['Active vs Expired Members', charts.memberStatusDistribution, ' members', '#16A34A'],
    ['Membership Plan Distribution', charts.planDistribution, ' members', '#D97706'],
    ['Trainer Performance (Completed Workouts)', charts.trainerPerformance, ' workouts', '#DB2777'],
    ['Payment Status', charts.paymentStatus, ' payments', '#475569'],
  ] as Array<[string, Array<{ label: string; value: number }>, string, string]>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Gym Analytics</h2>
          <p className="text-sm text-slate-500">Live membership, attendance, revenue, and trainer statistics from your gym records.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-3">
          <label className="text-xs font-medium text-slate-600">Date range
            <select value={period} onChange={(e) => setPeriod(e.target.value)} className="mt-1 block rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800">
              <option value="today">Today</option><option value="this_week">This Week</option><option value="this_month">This Month</option><option value="last_month">Last Month</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option><option value="custom">Custom Range</option>
            </select>
          </label>
          {period === 'custom' && <>
            <label className="text-xs font-medium text-slate-600">From<input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="mt-1 block rounded-md border border-slate-300 px-2 py-2 text-sm" /></label>
            <label className="text-xs font-medium text-slate-600">To<input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="mt-1 block rounded-md border border-slate-300 px-2 py-2 text-sm" /></label>
          </>}
        </div>
      </div>
      {error && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Gym key performance indicators">
        {cards.map(([label, value, caption]) => <div key={String(label)} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">{label}</div>
          <div className="mt-1 break-words font-mono-tabular text-xl font-bold text-slate-900">{value}</div>
          <div className="mt-1 text-xs text-slate-500">{caption}</div>
        </div>)}
      </section>
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-label="Gym analytics charts">
        {chartCards.map(([title, points, unit, color]) => <article key={title} className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">{title}</h3>
          <SimpleBarChart data={points || []} unit={unit} barColor={color} emptyText="No records for this date range." />
        </article>)}
      </section>
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-900">Upcoming Membership Expirations</h3><button type="button" onClick={() => onNavigate('members')} className="text-xs font-medium text-blue-700 hover:underline">Manage Members</button></div>
          <div className="divide-y divide-slate-100">{data.upcomingExpirations.length ? data.upcomingExpirations.map((member: any) => <div key={member.id} className="flex justify-between gap-3 py-2 text-sm"><span>{member.full_name} <span className="text-xs text-slate-500">{member.member_code}</span></span><span className="text-amber-700">{member.membership_end_date}</span></div>) : <div className="py-5 text-sm text-slate-500">No memberships expire in the next 7 days.</div>}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-900">Recent Payments</h3><button type="button" onClick={() => onNavigate('payments')} className="text-xs font-medium text-blue-700 hover:underline">Open Payments</button></div>
          <div className="divide-y divide-slate-100">{data.recentPayments.map((payment: any) => <div key={payment.id} className="flex justify-between gap-3 py-2 text-sm"><span>{payment.member_name}<span className="block text-xs text-slate-500">{payment.receipt_number} · {payment.payment_date}</span></span><span className="font-medium">{money(payment.amount)} <StatusText status={payment.status} /></span></div>)}</div>
        </div>
      </section>
    </div>
  );
}

function AdminDashboardLegacy({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/api/dashboard/admin')
      .then(setData)
      .catch((err) => setError(err.message || 'Failed to load dashboard.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="py-12 text-center text-sm text-slate-500">Loading Admin Console...</div>;
  if (error) return <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>;
  if (!data) return null;

  const { kpis, upcomingExpirations, recentRegistrations, recentPayments, attendanceSeries, revenueByMethod } = data;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl font-bold text-slate-900">Operations Overview</h2>
        <p className="text-sm text-slate-500">
          Membership capacity, confirmed revenue, daily attendance, and upcoming renewals
        </p>
      </div>

      {/* KPI Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Members</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.totalMembers}</div>
          <div className="mt-1 font-mono-tabular text-xs text-slate-600">
            {kpis.activeMembers} Active · {kpis.expiredMembers} Expired
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Revenue</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {formatCurrency(kpis.totalRevenue)}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-amber-700">
            {formatCurrency(kpis.pendingPaymentsAmount)} Pending ({kpis.pendingPaymentsCount})
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Today&apos;s Attendance</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.todayAttendance}</div>
          <div className="mt-1 text-xs text-slate-600">Checked in today</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Coaching Staff</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.totalTrainers}</div>
          <div className="mt-1 text-xs text-slate-600">Active trainers</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Currently Inside</div><div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.currentlyInside}</div><div className="mt-1 text-xs text-slate-600">Open attendance sessions</div></div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Regular Attendance</div><div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.regularAttendanceMembers}</div><div className="mt-1 text-xs text-slate-600">12+ days in last 30</div></div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Absent 7+ Days</div><div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.absent7Days}</div><div className="mt-1 text-xs text-slate-600">Active memberships</div></div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Absent 15+ Days</div><div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.absent15Days}</div><div className="mt-1 text-xs text-slate-600">Active memberships</div></div>
        <div className="rounded-lg border border-slate-200 bg-white p-4"><div className="text-xs text-slate-500">Inactive 30+ Days</div><div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{kpis.absent30Days}</div><div className="mt-1 text-xs text-slate-600">No recorded visits</div></div>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">7-Day Attendance Volume</h3>
            <button
              type="button"
              onClick={() => onNavigate('attendance')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Full Report
            </button>
          </div>
          <SimpleBarChart
            data={attendanceSeries.map((d: any) => ({ label: d.label, value: d.count }))}
            unit=" visits"
          />
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Confirmed Revenue by Payment Method</h3>
            <button
              type="button"
              onClick={() => onNavigate('payments')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Manage Billing
            </button>
          </div>
          <SimpleBarChart
            data={revenueByMethod.map((r: any) => ({ label: r.method, value: r.total }))}
            unit=" \u20B9"
            barColor="#2563EB"
          />
        </div>
      </div>

      {/* Upcoming Expirations & Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Upcoming Expirations (14 Days)</h3>
            <button
              type="button"
              onClick={() => onNavigate('members')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              View All Members
            </button>
          </div>
          {upcomingExpirations.length === 0 ? (
            <div className="py-6 text-xs text-slate-500">No memberships expiring in the next 14 days.</div>
          ) : (
            <div className="divide-y divide-slate-100 text-sm">
              {upcomingExpirations.map((m: any) => (
                <div key={m.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-900">{m.full_name}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">
                      {m.member_code} · {m.plan_name}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono-tabular text-xs font-medium text-amber-700">
                      Expires {m.membership_end_date}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Recent Payments</h3>
            <button
              type="button"
              onClick={() => onNavigate('payments')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              View Ledger
            </button>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            {recentPayments.map((py: any) => (
              <div key={py.id} className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-900">{py.member_name}</div>
                  <div className="font-mono-tabular text-xs text-slate-500">
                    {py.receipt_number} · {py.payment_method} · {py.payment_date}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono-tabular font-semibold text-slate-900">
                    {formatCurrency(py.amount)}
                  </div>
                  <StatusText status={py.status} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Recent Registrations */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
          <h3 className="text-sm font-semibold text-slate-900">Recent Member Registrations</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="pb-2">Member</th>
                <th className="pb-2">Code</th>
                <th className="pb-2">Plan</th>
                <th className="pb-2">Joining Date</th>
                <th className="pb-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentRegistrations.map((r: any) => (
                <tr key={r.id}>
                  <td className="py-2.5 font-medium text-slate-900">{r.full_name}</td>
                  <td className="py-2.5 font-mono-tabular text-xs text-slate-600">{r.member_code}</td>
                  <td className="py-2.5 text-slate-700">{r.plan_name || 'Unassigned'}</td>
                  <td className="py-2.5 font-mono-tabular text-xs text-slate-600">{r.joining_date}</td>
                  <td className="py-2.5">
                    <StatusText status={r.membership_status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function TrainerDashboard({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch('/api/dashboard/trainer')
      .then(setData)
      .catch((err) => setError(err.message || 'Failed to load trainer dashboard.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="py-12 text-center text-sm text-slate-500">Loading Coach Workspace...</div>;
  if (error) return <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>;
  if (!data) return null;

  const { trainer, kpis, assignedMembers, todayAttendance, upcomingExpirations } = data;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl font-bold text-slate-900">
          Coach Dashboard — {trainer.full_name}
        </h2>
        <p className="text-sm text-slate-500">
          {trainer.specialization} · {trainer.experience_years} years experience
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Assigned Members</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {kpis.assignedMembers}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Today&apos;s Check-Ins</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {kpis.todayAttendance}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Assigned Workouts</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {kpis.assignedWorkouts}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Assigned Diet Meals</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {kpis.assignedDiets}
          </div>
        </div>
      </div>

      {/* Assigned Members Progress Table */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
          <h3 className="text-sm font-semibold text-slate-900">Assigned Members & Latest Fitness Metrics</h3>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => onNavigate('workouts')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Manage Workouts
            </button>
            <button
              type="button"
              onClick={() => onNavigate('diets')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Manage Diets
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500 border-b border-slate-100">
              <tr>
                <th className="pb-2">Member</th>
                <th className="pb-2">Plan & Expiry</th>
                <th className="pb-2 text-right">Latest Weight</th>
                <th className="pb-2 text-right">Latest BMI</th>
                <th className="pb-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {assignedMembers.map((m: any) => (
                <tr key={m.id}>
                  <td className="py-2.5">
                    <div className="font-medium text-slate-900">{m.full_name}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{m.member_code}</div>
                  </td>
                  <td className="py-2.5">
                    <div className="text-slate-800">{m.plan_name || 'No Plan'}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">
                      {m.membership_end_date || '—'}
                    </div>
                  </td>
                  <td className="py-2.5 text-right font-mono-tabular text-slate-900">
                    {m.latest_weight ? `${m.latest_weight} kg` : '—'}
                  </td>
                  <td className="py-2.5 text-right font-mono-tabular font-semibold text-blue-700">
                    {m.latest_bmi || '—'}
                  </td>
                  <td className="py-2.5">
                    <StatusText status={m.membership_status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-3 mb-3">
            Today&apos;s Assigned Member Attendance
          </h3>
          {todayAttendance.length === 0 ? (
            <div className="py-6 text-xs text-slate-500">None of your assigned members have checked in today yet.</div>
          ) : (
            <div className="divide-y divide-slate-100 text-sm">
              {todayAttendance.map((a: any) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-slate-900">{a.full_name}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{a.member_code}</div>
                  </div>
                  <div className="font-mono-tabular text-xs text-slate-700">
                    In {a.check_in_time} · {a.check_out_time ? `Out ${a.check_out_time}` : 'On floor'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-3 mb-3">
            Expiring / Expired Assigned Members
          </h3>
          {upcomingExpirations.length === 0 ? (
            <div className="py-6 text-xs text-slate-500">All assigned members have valid memberships.</div>
          ) : (
            <div className="divide-y divide-slate-100 text-sm">
              {upcomingExpirations.map((m: any) => (
                <div key={m.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-slate-900">{m.full_name}</div>
                    <div className="text-xs text-slate-500">{m.plan_name}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono-tabular text-xs text-slate-700">{m.membership_end_date}</div>
                    <StatusText status={m.membership_status} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function MemberDashboard({ onNavigate }: { onNavigate: (tab: string) => void }) {
  const [data, setData] = useState<{
    member: any;
    payments: PaymentRecord[];
    workouts: WorkoutPlan[];
    diets: DietPlan[];
    attendance: AttendanceRecord[];
    attendanceStats: { total_days: number; month_days: number; present_today: number };
    progress: FitnessProgressRecord[];
    notifications: NotificationItem[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<any>('/api/dashboard/member')
      .then(setData)
      .catch((err) => setError(err.message || 'Failed to load member dashboard.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="py-12 text-center text-sm text-slate-500">Loading Member Portal...</div>;
  if (error) return <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>;
  if (!data) return null;

  const { member, payments, workouts, diets, attendance, progress, notifications } = data;
  const latestProgress = progress.length ? progress[progress.length - 1] : null;
  const completedWorkouts = workouts.filter((w) => w.is_completed === 1).length;
  const dailyCalories = diets.reduce((s, d) => s + Number(d.calories || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">
            Welcome back, {member.full_name}
          </h2>
          <p className="text-sm text-slate-500">
            {member.member_code} · Joined {member.joining_date} · Coach: {member.trainer_name || 'Unassigned'}
          </p>
        </div>
        <StatusText status={member.membership_status} />
      </div>

      {/* Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Current Plan</div>
          <div className="mt-1 font-display text-lg font-bold text-slate-900">
            {member.plan_name || 'No Active Plan'}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-slate-500">
            {member.membership_end_date ? `Expires ${member.membership_end_date}` : 'Pending activation'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Assigned Trainer</div>
          <div className="mt-1 font-display text-lg font-bold text-slate-900">
            {member.trainer_name || 'Unassigned'}
          </div>
          <div className="mt-1 text-xs text-slate-500 truncate">
            {member.trainer_specialization || 'Contact front desk'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Workout Completion</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {completedWorkouts}/{workouts.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">Exercises completed</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Latest Weight & BMI</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {latestProgress ? `${latestProgress.weight_kg} kg` : '—'}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-blue-700">
            {latestProgress ? `BMI ${latestProgress.bmi}` : 'No measurement yet'}
          </div>
        </div>
        <button type="button" onClick={() => onNavigate('attendance')} className="rounded-lg border border-slate-200 bg-white p-4 text-left hover:border-blue-300">
          <div className="text-xs text-slate-500">Attendance</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">{data.attendanceStats?.total_days || 0}</div>
          <div className="mt-1 text-xs text-slate-500">Total days · {data.attendanceStats?.month_days || 0} this month · {data.attendanceStats?.present_today ? 'Present today' : 'Not checked in today'}</div>
        </button>
      </div>

      {/* Progress Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold text-slate-900">Weight History</h3>
            <button
              type="button"
              onClick={() => onNavigate('progress')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Log Measurement
            </button>
          </div>
          <LineTrendChart
            label="Body Weight (kg)"
            unit=" kg"
            color="#0F172A"
            points={progress.map((p) => ({ date: p.recorded_date, value: p.weight_kg }))}
          />
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold text-slate-900">BMI Trend</h3>
            <button
              type="button"
              onClick={() => onNavigate('attendance')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Attendance ({attendance.length})
            </button>
          </div>
          <LineTrendChart
            label="Body Mass Index"
            color="#2563EB"
            points={progress.map((p) => ({ date: p.recorded_date, value: p.bmi }))}
          />
        </div>
      </div>

      {/* Workout & Diet Snapshot + Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Workout Schedule</h3>
            <button
              type="button"
              onClick={() => onNavigate('workouts')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Open
            </button>
          </div>
          {workouts.length === 0 ? (
            <div className="text-xs text-slate-500 py-4">No workouts assigned yet.</div>
          ) : (
            <div className="space-y-2.5 text-sm">
              {workouts.slice(0, 4).map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-2">
                  <div>
                    <div className={`font-medium ${w.is_completed ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                      {w.exercise_name}
                    </div>
                    <div className="font-mono-tabular text-xs text-slate-500">
                      {w.schedule_day} · {w.sets} × {w.repetitions}
                    </div>
                  </div>
                  <span className="text-xs text-slate-500">{w.is_completed ? 'Done' : 'Pending'}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Daily Diet Plan ({dailyCalories} kcal)</h3>
            <button
              type="button"
              onClick={() => onNavigate('diets')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Open
            </button>
          </div>
          {diets.length === 0 ? (
            <div className="text-xs text-slate-500 py-4">No diet meals assigned yet.</div>
          ) : (
            <div className="space-y-2.5 text-sm">
              {diets.slice(0, 4).map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-900">{d.meal_name}</div>
                    <div className="text-xs text-slate-500">
                      {d.meal_category} · {d.quantity}
                    </div>
                  </div>
                  <div className="font-mono-tabular text-xs font-medium text-slate-700">
                    {d.calories} kcal
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Recent Notifications & Payments</h3>
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              View All
            </button>
          </div>
          <div className="space-y-3 text-xs">
            {notifications.slice(0, 3).map((n) => (
              <div key={n.id} className="border-b border-slate-100 pb-2 last:border-b-0">
                <div className="font-semibold text-slate-900">{n.title}</div>
                <div className="text-slate-600 mt-0.5">{n.message}</div>
              </div>
            ))}
            {payments[0] && (
              <div className="pt-1 flex items-center justify-between text-slate-700">
                <span>Latest Payment ({payments[0].receipt_number})</span>
                <span className="font-mono-tabular font-semibold">{formatCurrency(payments[0].amount)}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
