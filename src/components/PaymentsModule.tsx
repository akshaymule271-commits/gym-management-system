import { formatCurrency } from '../lib/currency';
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, CheckCircle, FileText, Search, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MemberRecord, MembershipPlan, PaymentRecord, UserRole } from '../types/gym';
import { StatusText } from './StatusText';
import { ReceiptModal } from './ReceiptModal';

interface FineRecord {
  id: number;
  member_id: number;
  member_name: string;
  member_code: string;
  amount: number;
  reason: string;
  status: 'Pending' | 'Paid' | 'Waived';
  issued_at: string;
}

function FinesManager({ role, members }: { role: UserRole; members: MemberRecord[] }) {
  const [fines, setFines] = useState<FineRecord[]>([]);
  const [memberId, setMemberId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { const response = await apiFetch<{ items: FineRecord[] }>('/api/fines'); setFines(response.items); }
    catch (err: any) { setError(err.message || 'Unable to load fines.'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const createFine = async (event: React.FormEvent) => {
    event.preventDefault(); setError('');
    try {
      await apiFetch('/api/fines', { method: 'POST', body: JSON.stringify({ member_id: Number(memberId), amount: Number(amount), reason }) });
      setAmount(''); setReason(''); await load();
    } catch (err: any) { setError(err.message || 'Unable to record fine.'); }
  };
  const updateFine = async (fine: FineRecord, status: 'Paid' | 'Waived') => {
    try { await apiFetch(`/api/fines/${fine.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); await load(); }
    catch (err: any) { setError(err.message || 'Unable to update fine.'); }
  };

  return <section className="rounded-lg border border-slate-200 bg-white p-5">
    <div className="mb-4"><h3 className="text-base font-semibold text-slate-900">Member Fines</h3><p className="text-xs text-slate-500">Record, collect, or waive attendance and policy fines.</p></div>
    {error && <div className="mb-3 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">{error}</div>}
    {role === 'admin' && <form onSubmit={createFine} className="mb-4 grid grid-cols-1 gap-2 rounded-md bg-slate-50 p-3 md:grid-cols-[1.5fr_1fr_2fr_auto]">
      <select required value={memberId} onChange={(e) => setMemberId(e.target.value)} className="rounded border border-slate-300 bg-white px-3 py-2 text-sm"><option value="">Select member</option>{members.map((member) => <option key={member.id} value={member.id}>{member.full_name} · {member.member_code}</option>)}</select>
      <input required min="0.01" step="0.01" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" className="rounded border border-slate-300 px-3 py-2 text-sm" />
      <input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for fine" className="rounded border border-slate-300 px-3 py-2 text-sm" />
      <button className="rounded bg-slate-900 px-4 py-2 text-sm font-medium text-white">Add Fine</button>
    </form>}
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-slate-500"><tr><th className="py-2">Member</th><th>Reason</th><th>Amount</th><th>Status</th>{role === 'admin' && <th>Actions</th>}</tr></thead><tbody className="divide-y divide-slate-100">{fines.length ? fines.map((fine) => <tr key={fine.id}><td className="py-2">{fine.member_name}<span className="block text-xs text-slate-500">{fine.member_code}</span></td><td>{fine.reason}</td><td>{formatCurrency(fine.amount)}</td><td><StatusText status={fine.status} /></td>{role === 'admin' && <td className="space-x-2">{fine.status === 'Pending' && <><button type="button" onClick={() => updateFine(fine, 'Paid')} className="text-xs font-medium text-emerald-700 hover:underline">Mark Paid</button><button type="button" onClick={() => updateFine(fine, 'Waived')} className="text-xs font-medium text-slate-600 hover:underline">Waive</button></>}</td>}</tr>) : <tr><td colSpan={role === 'admin' ? 5 : 4} className="py-6 text-center text-slate-500">No fines recorded.</td></tr>}</tbody></table></div>
  </section>;
}

export function PaymentsModule({ role }: { role: UserRole }) {
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [summary, setSummary] = useState({ total_completed: 0, total_pending: 0 });
  const [members, setMembers] = useState<MemberRecord[]>([]);
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const [showAddModal, setShowAddModal] = useState(false);
  const [receiptPaymentId, setReceiptPaymentId] = useState<number | null>(null);

  const [form, setForm] = useState({
    member_id: '',
    plan_id: '',
    amount: '4900',
    payment_date: new Date().toISOString().slice(0, 10),
    payment_method: 'UPI' as 'Cash' | 'UPI' | 'Card',
    transaction_id: '',
    notes: '',
  });

  const loadPayments = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: '10' });
      if (q.trim()) params.set('q', q.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (methodFilter) params.set('method', methodFilter);

      const data = await apiFetch<{
        items: PaymentRecord[];
        totalPages: number;
        summary: { total_completed: number; total_pending: number };
      }>(`/api/payments?${params.toString()}`);
      setPayments(data.items);
      setTotalPages(data.totalPages);
      setSummary(data.summary);
    } catch (err: any) {
      setError(err.message || 'Unable to load payment records.');
    } finally {
      setLoading(false);
    }
  }, [page, q, statusFilter, methodFilter]);

  useEffect(() => {
    loadPayments();
  }, [loadPayments]);

  useEffect(() => {
    if (role === 'admin') {
      apiFetch<{ items: MemberRecord[] }>('/api/members?pageSize=50')
        .then((d) => {
          setMembers(d.items);
          if (d.items[0]) setForm((f) => ({ ...f, member_id: String(d.items[0].id) }));
        })
        .catch(() => {});
      apiFetch<{ items: MembershipPlan[] }>('/api/plans')
        .then((d) => {
          setPlans(d.items);
          if (d.items[0]) {
            setForm((f) => ({ ...f, plan_id: String(d.items[0].id), amount: String(d.items[0].price) }));
          }
        })
        .catch(() => {});
    }
  }, [role]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ receipt_number: string }>('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          member_id: Number(form.member_id),
          plan_id: form.plan_id ? Number(form.plan_id) : null,
          amount: Number(form.amount),
          payment_date: form.payment_date,
          payment_method: form.payment_method,
          transaction_id: form.transaction_id,
          notes: form.notes,
        }),
      });
      setNotice(
        `Payment recorded (${res.receipt_number}) with status Pending. Confirm it once verified to mark Completed.`
      );
      setShowAddModal(false);
      setForm((f) => ({ ...f, transaction_id: '', notes: '' }));
      loadPayments();
    } catch (err: any) {
      setError(err.message || 'Failed to record payment.');
    }
  };

  const handleConfirm = async (p: PaymentRecord) => {
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/payments/${p.id}/confirm`, { method: 'PATCH' });
      setNotice(`Payment ${p.receipt_number} confirmed and marked Completed.`);
      loadPayments();
    } catch (err: any) {
      setError(err.message || 'Confirmation failed.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">
            {role === 'admin' ? 'Payments & Receipts' : 'My Payment History'}
          </h2>
          <p className="text-sm text-slate-500">
            Payments stay Pending until explicitly confirmed · Printable official receipts
          </p>
        </div>
        {role === 'admin' && (
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            Record Payment
          </button>
        )}
      </div>

      {role === 'admin' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Confirmed Revenue</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-slate-900">
              {formatCurrency(summary.total_completed)}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Pending Confirmation</div>
            <div className="mt-1 font-mono-tabular text-2xl font-bold text-amber-700">
              {formatCurrency(summary.total_pending)}
            </div>
          </div>
        </div>
      )}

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

      {/* Filter Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Search member, receipt #, or transaction ID..."
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm focus:border-slate-900 focus:bg-white focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
            {['', 'Completed', 'Pending'].map((st) => (
              <button
                key={st || 'All'}
                type="button"
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st || 'All Status'}
              </button>
            ))}
          </div>

          <select
            value={methodFilter}
            onChange={(e) => {
              setMethodFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
          >
            <option value="">All Methods</option>
            <option value="Card">Card</option>
            <option value="UPI">UPI</option>
            <option value="Cash">Cash</option>
          </select>
        </div>
      </div>

      {/* Payments Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Receipt / Date</th>
              <th className="px-4 py-3">Member</th>
              <th className="px-4 py-3">Plan</th>
              <th className="px-4 py-3">Method & Txn ID</th>
              <th className="px-4 py-3 text-right">Amount</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  Loading payments...
                </td>
              </tr>
            ) : payments.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  No payment records found.
                </td>
              </tr>
            ) : (
              payments.map((py) => (
                <tr key={py.id} className="hover:bg-slate-50/75">
                  <td className="px-4 py-3">
                    <div className="font-mono-tabular font-medium text-slate-900">{py.receipt_number}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{py.payment_date}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{py.member_name}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{py.member_code}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{py.plan_name || 'Custom Fee'}</td>
                  <td className="px-4 py-3">
                    <div className="text-slate-800">{py.payment_method}</div>
                    <div className="font-mono-tabular text-xs text-slate-500">{py.transaction_id}</div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono-tabular font-semibold text-slate-900">
                    {formatCurrency(py.amount)}
                  </td>
                  <td className="px-4 py-3">
                    <StatusText status={py.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {role === 'admin' && py.status === 'Pending' && (
                        <button
                          type="button"
                          onClick={() => handleConfirm(py)}
                          className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                        >
                          <CheckCircle className="h-3.5 w-3.5" />
                          Confirm
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setReceiptPaymentId(py.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Receipt
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-600">
          <span className="tabular-nums">
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-3 sm:p-4">
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Record Membership Fee Payment</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="space-y-4 p-4 sm:p-6">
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Membership Plan</label>
                  <select
                    value={form.plan_id}
                    onChange={(e) => {
                      const pid = e.target.value;
                      const found = plans.find((p) => String(p.id) === pid);
                      setForm({
                        ...form,
                        plan_id: pid,
                        amount: found ? String(found.price) : form.amount,
                      });
                    }}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">Custom / Other</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({formatCurrency(p.price)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Amount (&#8377;)</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={form.amount}
                    onChange={(e) => setForm({ ...form, amount: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
                  <select
                    value={form.payment_method}
                    onChange={(e) => setForm({ ...form, payment_method: e.target.value as any })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    <option value="UPI">UPI</option>
                    <option value="Card">Card</option>
                    <option value="Cash">Cash</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment Date</label>
                  <input
                    type="date"
                    required
                    value={form.payment_date}
                    onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Transaction / Reference ID
                </label>
                <input
                  type="text"
                  required
                  value={form.transaction_id}
                  onChange={(e) => setForm({ ...form, transaction_id: e.target.value })}
                  placeholder="e.g. UPI-992014 or CASH-0042"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono-tabular focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Optional receipt notes"
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                />
              </div>

              <p className="text-xs text-slate-500">
                Recorded payments enter as Pending until confirmed via the Confirm action.
              </p>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Save as Pending
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {receiptPaymentId !== null && (
        <ReceiptModal paymentId={receiptPaymentId} onClose={() => setReceiptPaymentId(null)} />
      )}
      <FinesManager role={role} members={members} />
    </div>
  );
}
