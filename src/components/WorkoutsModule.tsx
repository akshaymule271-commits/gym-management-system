import React, { useCallback, useEffect, useState } from 'react';
import { Plus, CheckCircle2, Circle, Pencil, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MemberRecord, UserRole, WorkoutPlan } from '../types/gym';

export function WorkoutsModule({ role }: { role: UserRole }) {
  const [workouts, setWorkouts] = useState<WorkoutPlan[]>([]);
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<WorkoutPlan | null>(null);
  const [form, setForm] = useState({
    member_id: '',
    title: '',
    goal: '',
    exercise_name: '',
    sets: '4',
    repetitions: '8-10',
    duration_minutes: '25',
    rest_seconds: '90',
    schedule_day: 'Monday',
  });

  const canEdit = role === 'trainer' || role === 'admin';

  const loadWorkouts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = selectedMemberId ? `?memberId=${selectedMemberId}` : '';
      const data = await apiFetch<{ items: WorkoutPlan[] }>(`/api/workouts${qs}`);
      setWorkouts(data.items);
    } catch (err: any) {
      setError(err.message || 'Unable to load workout plans.');
    } finally {
      setLoading(false);
    }
  }, [selectedMemberId]);

  useEffect(() => {
    loadWorkouts();
  }, [loadWorkouts]);

  useEffect(() => {
    if (canEdit) {
      apiFetch<{ items: MemberRecord[] }>('/api/members?pageSize=50')
        .then((d) => {
          setMembers(d.items);
          if (d.items[0]) setForm((f) => ({ ...f, member_id: String(d.items[0].id) }));
        })
        .catch(() => {});
    }
  }, [canEdit]);

  const openAdd = () => {
    setEditing(null);
    setForm((f) => ({
      ...f,
      title: '',
      goal: '',
      exercise_name: '',
      sets: '4',
      repetitions: '8-10',
      duration_minutes: '25',
      rest_seconds: '90',
      schedule_day: 'Monday',
    }));
    setShowModal(true);
  };

  const openEdit = (w: WorkoutPlan) => {
    setEditing(w);
    setForm({
      member_id: String(w.member_id),
      title: w.title,
      goal: w.goal,
      exercise_name: w.exercise_name,
      sets: String(w.sets),
      repetitions: w.repetitions,
      duration_minutes: String(w.duration_minutes),
      rest_seconds: String(w.rest_seconds),
      schedule_day: w.schedule_day,
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      if (editing) {
        await apiFetch(`/api/workouts/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: form.title,
            goal: form.goal,
            exercise_name: form.exercise_name,
            sets: Number(form.sets),
            repetitions: form.repetitions,
            duration_minutes: Number(form.duration_minutes),
            rest_seconds: Number(form.rest_seconds),
            schedule_day: form.schedule_day,
          }),
        });
        setNotice(`Updated exercise "${form.exercise_name}".`);
      } else {
        await apiFetch('/api/workouts', {
          method: 'POST',
          body: JSON.stringify({
            member_id: Number(form.member_id),
            title: form.title,
            goal: form.goal,
            exercise_name: form.exercise_name,
            sets: Number(form.sets),
            repetitions: form.repetitions,
            duration_minutes: Number(form.duration_minutes),
            rest_seconds: Number(form.rest_seconds),
            schedule_day: form.schedule_day,
          }),
        });
        setNotice(`Assigned "${form.exercise_name}" and notified the member.`);
      }
      setShowModal(false);
      loadWorkouts();
    } catch (err: any) {
      setError(err.message || 'Failed to save workout.');
    }
  };

  const toggleComplete = async (w: WorkoutPlan) => {
    try {
      await apiFetch(`/api/workouts/${w.id}/toggle-complete`, { method: 'PATCH' });
      loadWorkouts();
    } catch (err: any) {
      setError(err.message || 'Unable to update completion.');
    }
  };

  const handleDelete = async (w: WorkoutPlan) => {
    try {
      await apiFetch(`/api/workouts/${w.id}`, { method: 'DELETE' });
      setNotice(`Removed "${w.exercise_name}".`);
      loadWorkouts();
    } catch (err: any) {
      setError(err.message || 'Failed to remove exercise.');
    }
  };

  const completedCount = workouts.filter((w) => w.is_completed === 1).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Workout Plans</h2>
          <p className="text-sm text-slate-500 tabular-nums">
            {completedCount} of {workouts.length} scheduled exercises completed
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <select
              value={selectedMemberId}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
            >
              <option value="">All Members</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.member_code})
                </option>
              ))}
            </select>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={openAdd}
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              Assign Workout
            </button>
          )}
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

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Done</th>
              <th className="px-4 py-3">Exercise & Plan</th>
              {canEdit && <th className="px-4 py-3">Member</th>}
              <th className="px-4 py-3">Day</th>
              <th className="px-4 py-3 text-right">Sets × Reps</th>
              <th className="px-4 py-3 text-right">Duration</th>
              <th className="px-4 py-3 text-right">Rest</th>
              {canEdit && <th className="px-4 py-3 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                  Loading workout schedule...
                </td>
              </tr>
            ) : workouts.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                  No workout exercises assigned yet.
                </td>
              </tr>
            ) : (
              workouts.map((w) => (
                <tr key={w.id} className="hover:bg-slate-50/75">
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => toggleComplete(w)}
                      aria-label={`Mark ${w.exercise_name} as ${w.is_completed ? 'incomplete' : 'completed'}`}
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        w.is_completed ? 'text-emerald-700' : 'text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      {w.is_completed ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Circle className="h-4 w-4 text-slate-400" />
                      )}
                      <span>{w.is_completed ? 'Completed' : 'Pending'}</span>
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    <div
                      className={`font-medium ${
                        w.is_completed ? 'line-through text-slate-400' : 'text-slate-900'
                      }`}
                    >
                      {w.exercise_name}
                    </div>
                    <div className="text-xs text-slate-500">
                      {w.title} {w.goal ? `· ${w.goal}` : ''}
                    </div>
                  </td>
                  {canEdit && (
                    <td className="px-4 py-3">
                      <div className="text-slate-900">{w.member_name}</div>
                      <div className="font-mono-tabular text-xs text-slate-500">{w.member_code}</div>
                    </td>
                  )}
                  <td className="px-4 py-3 text-slate-700">{w.schedule_day}</td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-900">
                    {w.sets} × {w.repetitions}
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                    {w.duration_minutes} min
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular text-slate-700">
                    {w.rest_seconds}s
                  </td>
                  {canEdit && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEdit(w)}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100"
                          title="Edit"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(w)}
                          className="rounded p-1.5 text-red-600 hover:bg-red-50"
                          title="Delete"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editing ? 'Update Workout Exercise' : 'Create Workout Exercise'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-6 space-y-4">
              {!editing && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assign to Member</label>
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Plan Title</label>
                  <input
                    type="text"
                    required
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="e.g. Upper Body Push"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Schedule Day</label>
                  <select
                    value={form.schedule_day}
                    onChange={(e) => setForm({ ...form, schedule_day: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(
                      (d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      )
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Exercise Name</label>
                <input
                  type="text"
                  required
                  value={form.exercise_name}
                  onChange={(e) => setForm({ ...form, exercise_name: e.target.value })}
                  placeholder="e.g. Barbell Back Squat"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Sets</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.sets}
                    onChange={(e) => setForm({ ...form, sets: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Reps</label>
                  <input
                    type="text"
                    required
                    value={form.repetitions}
                    onChange={(e) => setForm({ ...form, repetitions: e.target.value })}
                    placeholder="8-10"
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Duration (m)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.duration_minutes}
                    onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Rest (sec)</label>
                  <input
                    type="number"
                    min={10}
                    required
                    value={form.rest_seconds}
                    onChange={(e) => setForm({ ...form, rest_seconds: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Training Goal</label>
                <input
                  type="text"
                  value={form.goal}
                  onChange={(e) => setForm({ ...form, goal: e.target.value })}
                  placeholder="e.g. Hypertrophy & progressive overload"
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
                  {editing ? 'Save Changes' : 'Assign Exercise'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
