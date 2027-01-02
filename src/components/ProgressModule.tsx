import React, { useCallback, useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { FitnessProgressRecord, MemberRecord, UserRole } from '../types/gym';
import { LineTrendChart } from './Charts';

export function ProgressModule({ role }: { role: UserRole }) {
  const [records, setRecords] = useState<FitnessProgressRecord[]>([]);
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showModal, setShowModal] = useState(false);

  const [form, setForm] = useState({
    member_id: '',
    recorded_date: new Date().toISOString().slice(0, 10),
    weight_kg: '70',
    height_cm: '172',
    body_fat_pct: '',
    chest_cm: '',
    waist_cm: '',
    arm_cm: '',
    notes: '',
  });

  const isTrainerOrAdmin = role === 'trainer' || role === 'admin';

  const loadProgress = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = selectedMemberId ? `?memberId=${selectedMemberId}` : '';
      const data = await apiFetch<{ items: FitnessProgressRecord[] }>(`/api/progress${qs}`);
      setRecords(data.items);
    } catch (err: any) {
      setError(err.message || 'Unable to load fitness progress.');
    } finally {
      setLoading(false);
    }
  }, [selectedMemberId]);

  useEffect(() => {
    loadProgress();
  }, [loadProgress]);

  useEffect(() => {
    if (isTrainerOrAdmin) {
      apiFetch<{ items: MemberRecord[] }>('/api/members?pageSize=50')
        .then((d) => {
          setMembers(d.items);
          if (d.items[0]) {
            setSelectedMemberId(String(d.items[0].id));
            setForm((f) => ({ ...f, member_id: String(d.items[0].id) }));
          }
        })
        .catch(() => {});
    }
  }, [isTrainerOrAdmin]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ bmi: number }>('/api/progress', {
        method: 'POST',
        body: JSON.stringify({
          member_id: isTrainerOrAdmin ? Number(form.member_id) : undefined,
          recorded_date: form.recorded_date,
          weight_kg: Number(form.weight_kg),
          height_cm: Number(form.height_cm),
          body_fat_pct: form.body_fat_pct,
          chest_cm: form.chest_cm,
          waist_cm: form.waist_cm,
          arm_cm: form.arm_cm,
          notes: form.notes,
        }),
      });
      setNotice(`Measurement saved. Calculated BMI: ${res.bmi}.`);
      setShowModal(false);
      loadProgress();
    } catch (err: any) {
      setError(err.message || 'Unable to record fitness measurement.');
    }
  };

  const latest = records.length > 0 ? records[records.length - 1] : null;
  const previous = records.length > 1 ? records[records.length - 2] : null;
  const weightDelta = latest && previous ? Number((latest.weight_kg - previous.weight_kg).toFixed(1)) : null;
  const bmiDelta = latest && previous ? Number((latest.bmi - previous.bmi).toFixed(1)) : null;

  const liveBmiPreview =
    Number(form.weight_kg) > 0 && Number(form.height_cm) > 0
      ? (Number(form.weight_kg) / Math.pow(Number(form.height_cm) / 100, 2)).toFixed(1)
      : '—';

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Fitness Progress & BMI</h2>
          <p className="text-sm text-slate-500">
            Track longitudinal body weight, calculated BMI, and circumference measurements
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isTrainerOrAdmin && (
            <select
              value={selectedMemberId}
              onChange={(e) => {
                setSelectedMemberId(e.target.value);
                setForm((f) => ({ ...f, member_id: e.target.value }));
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="">All Members</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.member_code})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowModal(true)}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Log Measurement
          </button>
        </div>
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

      {/* Current vs Previous Comparison Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Current Weight</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {latest ? `${latest.weight_kg} kg` : '—'}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-slate-500">
            {previous ? `Prev: ${previous.weight_kg} kg (${weightDelta! >= 0 ? '+' : ''}${weightDelta} kg)` : 'Baseline entry'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Current BMI</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {latest ? latest.bmi : '—'}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-slate-500">
            {previous ? `Prev: ${previous.bmi} (${bmiDelta! >= 0 ? '+' : ''}${bmiDelta})` : 'Auto-calculated'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Body Fat %</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {latest?.body_fat_pct ? `${latest.body_fat_pct}%` : '—'}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-slate-500">
            {previous?.body_fat_pct ? `Prev: ${previous.body_fat_pct}%` : 'Optional metric'}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Waist Measurement</div>
          <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
            {latest?.waist_cm ? `${latest.waist_cm} cm` : '—'}
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-slate-500">
            {previous?.waist_cm ? `Prev: ${previous.waist_cm} cm` : 'Latest record'}
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <LineTrendChart
            label="Weight Progression (kg)"
            unit=" kg"
            color="#0F172A"
            points={records.map((r) => ({ date: r.recorded_date, value: r.weight_kg }))}
          />
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <LineTrendChart
            label="BMI Trajectory"
            color="#2563EB"
            points={records.map((r) => ({ date: r.recorded_date, value: r.bmi }))}
          />
        </div>
      </div>

      {/* Historical Records Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Date</th>
              {isTrainerOrAdmin && <th className="px-4 py-3">Member</th>}
              <th className="px-4 py-3 text-right">Weight (kg)</th>
              <th className="px-4 py-3 text-right">Height (cm)</th>
              <th className="px-4 py-3 text-right">BMI</th>
              <th className="px-4 py-3 text-right">Body Fat</th>
              <th className="px-4 py-3 text-right">Waist / Chest / Arm</th>
              <th className="px-4 py-3">Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                  Loading progress history...
                </td>
              </tr>
            ) : records.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                  No measurements logged yet. Click &ldquo;Log Measurement&rdquo; to record your baseline.
                </td>
              </tr>
            ) : (
              [...records].reverse().map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/75">
                  <td className="px-4 py-3 font-mono-tabular text-slate-900">{r.recorded_date}</td>
                  {isTrainerOrAdmin && (
                    <td className="px-4 py-3">
                      <span className="font-medium text-slate-900">{r.member_name}</span>
                    </td>
                  )}
                  <td className="px-4 py-3 text-right font-mono-tabular font-medium text-slate-900">
                    {r.weight_kg}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                    {r.height_cm}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular font-semibold text-blue-700">
                    {r.bmi}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                    {r.body_fat_pct !== null ? `${r.body_fat_pct}%` : '—'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-xs text-slate-600">
                    {r.waist_cm ?? '—'} / {r.chest_cm ?? '—'} / {r.arm_cm ?? '—'} cm
                  </td>
                  <td className="px-4 py-3 text-slate-600">{r.notes || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Record Fitness Measurement</h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-4 p-4 sm:p-6">
              {isTrainerOrAdmin && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Member</label>
                  <select
                    required
                    value={form.member_id}
                    onChange={(e) => setForm({ ...form, member_id: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.full_name} ({m.member_code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={form.recorded_date}
                    onChange={(e) => setForm({ ...form, recorded_date: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={25}
                    max={300}
                    required
                    value={form.weight_kg}
                    onChange={(e) => setForm({ ...form, weight_kg: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Height (cm)</label>
                  <input
                    type="number"
                    step="0.5"
                    min={90}
                    max={250}
                    required
                    value={form.height_cm}
                    onChange={(e) => setForm({ ...form, height_cm: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700 flex items-center justify-between">
                <span>Calculated BMI Preview</span>
                <span className="font-mono-tabular font-bold text-slate-900">{liveBmiPreview}</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Body Fat %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={form.body_fat_pct}
                    onChange={(e) => setForm({ ...form, body_fat_pct: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Waist (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={form.waist_cm}
                    onChange={(e) => setForm({ ...form, waist_cm: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Chest (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={form.chest_cm}
                    onChange={(e) => setForm({ ...form, chest_cm: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Arm (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    value={form.arm_cm}
                    onChange={(e) => setForm({ ...form, arm_cm: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Optional assessment notes"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Save Measurement
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
