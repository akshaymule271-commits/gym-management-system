import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import type { UserRole } from '../types/gym';

type SteamSettings = { operating_days: string; opens_at: string; closes_at: string; duration_minutes: number; buffer_minutes: number; capacity: number; cancellation_cutoff_hours: number; service_description: string };
type Appointment = { id: number; member_name: string; member_code: string; member_phone: string; requested_date: string; preferred_time: string; notes: string; status: string; confirmed_date: string | null; confirmed_time: string | null; admin_remarks: string; created_at: string };
type Slot = { time: string; available: number; capacity: number };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const initialSettings: SteamSettings = { operating_days: '[1,2,3,4,5,6]', opens_at: '06:00', closes_at: '21:00', duration_minutes: 20, buffer_minutes: 10, capacity: 1, cancellation_cutoff_hours: 4, service_description: '' };

export function SteamBathModule({ role, mode = 'appointments' }: { role: UserRole; mode?: 'appointments' | 'slots' }) {
  const isAdmin = role === 'admin';
  const [settings, setSettings] = useState<SteamSettings>(initialSettings);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [blocks, setBlocks] = useState<Array<{ id: number; block_date: string; starts_at: string | null; ends_at: string | null; reason: string }>>([]);
  const [date, setDate] = useState(today());
  const [time, setTime] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [blockStart, setBlockStart] = useState('');
  const [blockEnd, setBlockEnd] = useState('');
  const [blockReason, setBlockReason] = useState('Maintenance');
  const [appointmentSearch, setAppointmentSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [actionTimes, setActionTimes] = useState<Record<number, { date: string; time: string; remarks: string }>>({});
  const [rowSlots, setRowSlots] = useState<Record<number, Slot[]>>({});

  const loadAppointments = useCallback(async () => {
    const result = await apiFetch<{ items: Appointment[] }>('/api/steam-bath/appointments');
    setAppointments(result.items);
  }, []);
  const loadSettings = useCallback(async () => {
    const result = await apiFetch<{ settings: SteamSettings }>('/api/steam-bath/settings');
    setSettings(result.settings);
  }, []);
  const loadSlots = useCallback(async () => {
    if (!date) return;
    try {
      const result = await apiFetch<{ slots: Slot[]; settings: SteamSettings }>(`/api/steam-bath/slots?date=${encodeURIComponent(date)}`);
      setSlots(result.slots);
      setSettings(result.settings);
      if (!result.slots.some((slot) => slot.time === time)) setTime('');
    } catch (err: any) { setSlots([]); setError(err.message || 'Unable to load time slots.'); }
  }, [date, time]);
  const loadRowSlots = async (id: number, rowDate: string) => {
    try { const result = await apiFetch<{ slots: Slot[] }>(`/api/steam-bath/slots?date=${encodeURIComponent(rowDate)}&excludeId=${id}`); setRowSlots((old) => ({ ...old, [id]: result.slots })); }
    catch { setRowSlots((old) => ({ ...old, [id]: [] })); }
  };
  const loadBlocks = useCallback(async () => {
    if (isAdmin) { const result = await apiFetch<{ items: typeof blocks }>('/api/steam-bath/blocks'); setBlocks(result.items); }
  }, [isAdmin]);

  useEffect(() => {
    setError('');
    void Promise.all([loadAppointments(), loadSettings(), loadBlocks()]).catch((err: any) => setError(err.message || 'Unable to load steam bath data.'));
  }, [loadAppointments, loadSettings, loadBlocks]);
  useEffect(() => { void loadSlots(); }, [loadSlots]);
  useEffect(() => {
    if (isAdmin) appointments.filter((item) => ['PENDING', 'CONFIRMED'].includes(item.status)).forEach((item) => { void loadRowSlots(item.id, item.requested_date); });
  }, [appointments, isAdmin]);

  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try {
      await apiFetch('/api/steam-bath/appointments', { method: 'POST', body: JSON.stringify({ requested_date: date, preferred_time: time, notes }) });
      setNotice('Appointment request sent. It will remain pending until an admin confirms it.'); setNotes(''); setTime('');
      await loadAppointments();
    } catch (err: any) { setError(err.message || 'Unable to send request.'); }
    finally { setBusy(false); }
  };
  const cancelAppointment = async (id: number) => {
    setError(''); setNotice('');
    try { await apiFetch(`/api/steam-bath/appointments/${id}/cancel`, { method: 'POST' }); setNotice('Appointment cancelled.'); await loadAppointments(); }
    catch (err: any) { setError(err.message || 'Unable to cancel appointment.'); }
  };
  const adminAction = async (item: Appointment, status: string) => {
    setError(''); setNotice(''); setBusy(true);
    try {
      const choice = actionTimes[item.id] || { date: item.requested_date, time: item.preferred_time, remarks: '' };
      await apiFetch(`/api/steam-bath/appointments/${item.id}`, { method: 'PATCH', body: JSON.stringify({ status, confirmed_date: choice.date, confirmed_time: choice.time, admin_remarks: choice.remarks }) });
      setNotice(`Appointment #${item.id} updated.`); await Promise.all([loadAppointments(), loadSlots()]);
    } catch (err: any) { setError(err.message || 'Unable to update appointment.'); }
    finally { setBusy(false); }
  };
  const saveSettings = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try {
      const updated = await apiFetch<{ settings: SteamSettings }>('/api/steam-bath/settings', { method: 'PATCH', body: JSON.stringify({ ...settings, operating_days: JSON.parse(settings.operating_days) }) });
      setSettings(updated.settings); setNotice('Steam bath availability settings saved.'); await loadSlots();
    } catch (err: any) { setError(err.message || 'Unable to save settings.'); }
    finally { setBusy(false); }
  };
  const addBlock = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setNotice('');
    try { await apiFetch('/api/steam-bath/blocks', { method: 'POST', body: JSON.stringify({ date, starts_at: blockStart || null, ends_at: blockEnd || null, reason: blockReason }) }); setNotice('Unavailable period added.'); setBlockStart(''); setBlockEnd(''); await Promise.all([loadBlocks(), loadSlots()]); }
    catch (err: any) { setError(err.message || 'Unable to block time.'); }
  };
  const deleteBlock = async (id: number) => { await apiFetch(`/api/steam-bath/blocks/${id}`, { method: 'DELETE' }); await Promise.all([loadBlocks(), loadSlots()]); };
  const setActionTime = (item: Appointment, patch: Partial<{ date: string; time: string; remarks: string }>) => setActionTimes((old) => {
    const current = old[item.id] || { date: item.requested_date, time: item.preferred_time, remarks: '' };
    return { ...old, [item.id]: { ...current, ...patch } };
  });

  const dayOptions = [[1,'Mon'],[2,'Tue'],[3,'Wed'],[4,'Thu'],[5,'Fri'],[6,'Sat'],[0,'Sun']] as const;
  const selectedDays = JSON.parse(settings.operating_days || '[]') as number[];
  const toggleDay = (day: number) => setSettings((old) => ({ ...old, operating_days: JSON.stringify(selectedDays.includes(day) ? selectedDays.filter((d) => d !== day) : [...selectedDays, day]) }));
  const visibleAppointments = appointments.filter((item) => {
    const term = appointmentSearch.trim().toLowerCase();
    return (!statusFilter || item.status === statusFilter) && (!term || `${item.member_name} ${item.member_code} ${item.requested_date}`.toLowerCase().includes(term));
  });

  return <div className="space-y-5">
    <header><h2 className="font-display text-xl font-bold text-slate-900">{isAdmin ? mode === 'slots' ? 'Steam Bath Slot Management' : 'Steam Bath Appointments' : 'Steam Bath Appointment'}</h2><p className="text-sm text-slate-500">{settings.service_description}</p></header>
    {error && <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
    {notice && <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}

    {!isAdmin && <form onSubmit={submitRequest} className="grid gap-4 rounded-lg border border-slate-200 bg-white p-5 md:grid-cols-2">
      <div className="md:col-span-2"><h3 className="font-semibold text-slate-900">Request a session</h3><p className="text-xs text-slate-500">Requests need staff approval. A time is not confirmed until you receive a confirmation.</p></div>
      <label className="text-sm text-slate-700">Preferred date<input type="date" min={today()} required value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2" /></label>
      <label className="text-sm text-slate-700">Available time<select required value={time} onChange={(e) => setTime(e.target.value)} className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2"><option value="">Select a slot</option>{slots.map((slot) => <option key={slot.time} value={slot.time}>{slot.time} ({slot.available} available)</option>)}</select></label>
      {slots.length === 0 && <p className="text-xs text-amber-800 md:col-span-2">No slots are available on this date. Choose another operating day.</p>}
      <label className="text-sm text-slate-700 md:col-span-2">Notes (optional)<textarea maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2" /></label>
      <div className="text-xs text-slate-500">Session {settings.duration_minutes} min · Arrive 5 minutes early · Cancel confirmed sessions at least {settings.cancellation_cutoff_hours} hours ahead.</div><div className="text-right"><button disabled={busy || !time} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{busy ? 'Sending…' : 'Request Appointment'}</button></div>
    </form>}

    {isAdmin && mode === 'slots' && <>
      <form onSubmit={saveSettings} className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <h3 className="font-semibold text-slate-900">Operating schedule and capacity</h3>
        <div className="flex flex-wrap gap-3">{dayOptions.map(([value,label]) => <label key={value} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={selectedDays.includes(value)} onChange={() => toggleDay(value)} />{label}</label>)}</div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs text-slate-600">Opens<input type="time" required value={settings.opens_at} onChange={(e) => setSettings({ ...settings, opens_at: e.target.value })} className="mt-1 block w-full rounded border px-2 py-2" /></label>
          <label className="text-xs text-slate-600">Closes<input type="time" required value={settings.closes_at} onChange={(e) => setSettings({ ...settings, closes_at: e.target.value })} className="mt-1 block w-full rounded border px-2 py-2" /></label>
          <label className="text-xs text-slate-600">Duration (minutes)<input type="number" min="5" max="180" required value={settings.duration_minutes} onChange={(e) => setSettings({ ...settings, duration_minutes: Number(e.target.value) })} className="mt-1 block w-full rounded border px-2 py-2" /></label>
          <label className="text-xs text-slate-600">Buffer (minutes)<input type="number" min="0" max="120" required value={settings.buffer_minutes} onChange={(e) => setSettings({ ...settings, buffer_minutes: Number(e.target.value) })} className="mt-1 block w-full rounded border px-2 py-2" /></label>
          <label className="text-xs text-slate-600">People per slot<input type="number" min="1" max="100" required value={settings.capacity} onChange={(e) => setSettings({ ...settings, capacity: Number(e.target.value) })} className="mt-1 block w-full rounded border px-2 py-2" /></label>
          <label className="text-xs text-slate-600">Cancellation cutoff (hours)<input type="number" min="0" max="168" required value={settings.cancellation_cutoff_hours} onChange={(e) => setSettings({ ...settings, cancellation_cutoff_hours: Number(e.target.value) })} className="mt-1 block w-full rounded border px-2 py-2" /></label>
        </div>
        <label className="block text-xs text-slate-600">Service information<textarea maxLength={1000} value={settings.service_description} onChange={(e) => setSettings({ ...settings, service_description: e.target.value })} className="mt-1 block w-full rounded border px-3 py-2" /></label>
        <button disabled={busy} className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white">Save schedule</button>
      </form>
      <form onSubmit={addBlock} className="grid gap-3 rounded-lg border border-slate-200 bg-white p-5 sm:grid-cols-2 lg:grid-cols-5">
        <h3 className="font-semibold text-slate-900 lg:col-span-5">Block maintenance or unavailable time</h3>
        <label className="text-xs text-slate-600">Date<input type="date" required min={today()} value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 block w-full rounded border px-2 py-2" /></label>
        <label className="text-xs text-slate-600">Start (blank for full day)<input type="time" value={blockStart} onChange={(e) => setBlockStart(e.target.value)} className="mt-1 block w-full rounded border px-2 py-2" /></label>
        <label className="text-xs text-slate-600">End<input type="time" value={blockEnd} onChange={(e) => setBlockEnd(e.target.value)} className="mt-1 block w-full rounded border px-2 py-2" /></label>
        <label className="text-xs text-slate-600">Reason<input required maxLength={300} value={blockReason} onChange={(e) => setBlockReason(e.target.value)} className="mt-1 block w-full rounded border px-2 py-2" /></label>
        <button className="self-end rounded-md border border-slate-300 px-3 py-2 text-sm">Add block</button>
        <div className="lg:col-span-5 divide-y">{blocks.map((block) => <div key={block.id} className="flex items-center justify-between py-2 text-sm"><span>{block.block_date} · {block.starts_at ? `${block.starts_at}–${block.ends_at}` : 'All day'} · {block.reason}</span><button type="button" onClick={() => void deleteBlock(block.id)} className="text-red-700">Remove</button></div>)}</div>
      </form>
    </>}

    {(isAdmin && mode === 'appointments' || !isAdmin) && <section className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between"><h3 className="font-semibold text-slate-900">{isAdmin ? 'Appointment requests' : 'My appointments'}</h3><div className="flex flex-wrap gap-2">{isAdmin && <input value={appointmentSearch} onChange={(e) => setAppointmentSearch(e.target.value)} placeholder="Search member or date" className="rounded border px-3 py-2 text-xs" />}<select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded border bg-white px-3 py-2 text-xs"><option value="">All statuses</option>{['PENDING','CONFIRMED','REJECTED','CANCELLED','COMPLETED'].map((status) => <option key={status}>{status}</option>)}</select></div></div>
      <table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-slate-50 text-xs text-slate-600"><tr>{isAdmin && <th className="p-3">Member</th>}<th className="p-3">Requested</th><th className="p-3">Confirmed time</th><th className="p-3">Status</th><th className="p-3">Notes / remarks</th><th className="p-3">Actions</th></tr></thead><tbody className="divide-y">
        {visibleAppointments.length === 0 ? <tr><td colSpan={isAdmin ? 6 : 5} className="p-8 text-center text-slate-500">No appointments yet.</td></tr> : visibleAppointments.map((item) => {
          const selection = actionTimes[item.id] || { date: item.requested_date, time: item.preferred_time, remarks: '' };
          return <tr key={item.id} className="align-top">{isAdmin && <td className="p-3"><div className="font-medium">{item.member_name}</div><div className="text-xs text-slate-500">{item.member_code} · {item.member_phone}</div></td>}<td className="p-3">{item.requested_date} · {item.preferred_time}<div className="text-xs text-slate-500">{new Date(item.created_at).toLocaleString()}</div></td><td className="p-3">{item.confirmed_date ? <>{item.confirmed_date} · {item.confirmed_time}<div className="text-xs text-slate-500">{settings.duration_minutes} minutes</div></> : '—'}</td><td className="p-3"><span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{item.status}</span></td><td className="max-w-xs whitespace-pre-wrap p-3 text-xs text-slate-600">{item.notes || item.admin_remarks || '—'}{item.notes && item.admin_remarks && <div className="mt-1">Admin: {item.admin_remarks}</div>}</td><td className="min-w-56 space-y-2 p-3">
            {isAdmin && ['PENDING','CONFIRMED'].includes(item.status) && <><input type="date" min={today()} value={selection.date} onChange={(e) => { setActionTime(item, { date: e.target.value }); void loadRowSlots(item.id, e.target.value); }} className="w-full rounded border px-2 py-1 text-xs" /><select value={selection.time} onChange={(e) => setActionTime(item, { time: e.target.value })} className="w-full rounded border bg-white px-2 py-1 text-xs"><option disabled={!(rowSlots[item.id] || []).some((slot) => slot.time === item.preferred_time)} value={item.preferred_time}>{item.preferred_time} requested{(rowSlots[item.id] || []).some((slot) => slot.time === item.preferred_time) ? '' : ' · unavailable'}</option>{(rowSlots[item.id] || []).map((slot) => <option key={slot.time} value={slot.time}>{slot.time} · {slot.available} available</option>)}</select><input placeholder="Admin remarks" value={selection.remarks} onChange={(e) => setActionTime(item, { remarks: e.target.value })} className="w-full rounded border px-2 py-1 text-xs" /><div className="flex flex-wrap gap-1"><button disabled={busy} onClick={() => void adminAction(item, 'CONFIRMED')} className="rounded bg-emerald-700 px-2 py-1 text-xs text-white">{item.status === 'CONFIRMED' ? 'Reschedule / confirm' : 'Approve'}</button>{item.status === 'PENDING' && <button disabled={busy} onClick={() => void adminAction(item, 'REJECTED')} className="rounded border px-2 py-1 text-xs">Reject</button>}<button disabled={busy} onClick={() => void adminAction(item, 'CANCELLED')} className="rounded border px-2 py-1 text-xs">Cancel</button></div></>}
            {!isAdmin && ['PENDING','CONFIRMED'].includes(item.status) && <button onClick={() => void cancelAppointment(item.id)} className="rounded border border-red-200 px-2 py-1 text-xs text-red-700">Cancel</button>}
            {isAdmin && item.status === 'CONFIRMED' && <button onClick={() => void adminAction(item, 'COMPLETED')} className="rounded border px-2 py-1 text-xs">Mark completed</button>}
          </td></tr>;
        })}
      </tbody></table>
    </section>}
  </div>;
}
