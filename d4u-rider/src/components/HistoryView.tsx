import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, RefreshCw } from 'lucide-react';
import { RiderActivityRecord } from '../types';
import { formatCurrency } from '../utils';

const BACKEND_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:3001'
  : 'https://pos-api.deziner4you.com';

type HistoryFilter = 'All' | 'Complete' | 'Cancelled';

interface HistoryViewProps {
  riderStoreId: number | null;
  riderToken: string | null;
  onBack: () => void;
}

const COMPLETED_STATUSES = new Set([
  'DELIVERED',
  'WAITING_CASH_SETTLEMENT',
  'SETTLED',
  'COMPLETED',
]);

const CANCELLED_STATUSES = new Set(['CANCELLED', 'VOIDED']);

const statusOf = (record: RiderActivityRecord) => String(
  record.activityStatus || record.status || '',
).toUpperCase();

const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString();
};

export default function HistoryView({ riderStoreId, riderToken, onBack }: HistoryViewProps) {
  const [filter, setFilter] = useState<HistoryFilter>('All');
  const [records, setRecords] = useState<RiderActivityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!riderStoreId || !riderToken) {
      setRecords([]);
      setLoading(false);
      setError('Your rider session is invalid. Please log in again.');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError('');

    const params = new URLSearchParams({
      store_id: String(riderStoreId),
      from: new Date(0).toISOString(),
      to: new Date().toISOString(),
    });

    fetch(`${BACKEND_URL}/rider-orders/activity?${params.toString()}`, {
      headers: { Authorization: `Bearer ${riderToken}` },
    })
      .then(async response => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body?.message || 'Unable to load order history.');
        return body;
      })
      .then(body => {
        if (!cancelled) {
          const activity = Array.isArray(body?.records) ? body.records : [];
          setRecords(activity.filter((record: RiderActivityRecord) => {
            const status = statusOf(record);
            return COMPLETED_STATUSES.has(status) || CANCELLED_STATUSES.has(status);
          }));
        }
      })
      .catch(loadError => {
        if (!cancelled) {
          setRecords([]);
          setError(loadError instanceof Error ? loadError.message : 'Unable to load order history.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [riderStoreId, riderToken]);

  const filteredRecords = useMemo(() => records.filter(record => {
    const status = statusOf(record);
    if (filter === 'Cancelled') return CANCELLED_STATUSES.has(status);
    if (filter === 'Complete') return COMPLETED_STATUSES.has(status);
    return true;
  }), [filter, records]);

  return (
    <div className="flex flex-col h-full bg-slate-900 relative">
      <div className="bg-primary text-slate-900 p-4 pt-6 pb-6 flex items-center shadow-md z-10 rounded-b-3xl">
        <button onClick={onBack} className="mr-4 active:scale-95 transition-transform">
          <ArrowLeft size={24} />
        </button>
        <div>
          <h1 className="font-display font-bold text-xl">Order History</h1>
          <p className="text-xs text-slate-900/70">Completed deliveries from the server record</p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 bg-slate-950">
        <div className="flex gap-2 mb-6 bg-slate-900 p-1.5 rounded-xl shadow-sm border border-slate-800">
          {(['All', 'Complete', 'Cancelled'] as HistoryFilter[]).map(value => (
            <button
              key={value}
              onClick={() => setFilter(value)}
              className={`flex-1 py-2 text-sm font-semibold rounded-lg transition-all ${
                filter === value ? 'bg-primary text-slate-900 shadow-md' : 'text-slate-400 hover:bg-slate-950'
              }`}
            >
              {value}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="text-center py-12 text-slate-400">
            <RefreshCw size={22} className="animate-spin mx-auto mb-2" />
            Loading order history...
          </div>
        ) : error ? (
          <div className="text-center py-10 text-red-300 bg-red-500/10 rounded-2xl border border-red-500/30">
            {error}
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="text-center py-12 text-slate-400">
            <p>No completed orders found.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-4 pb-20">
            {filteredRecords.map(record => {
              const status = statusOf(record);
              const completed = COMPLETED_STATUSES.has(status);
              const identity = record.logicalDeliveryKey || `${record.entityType}:${record.entityId}`;
              return (
                <div key={identity} className="bg-primary-light/30 border border-primary-light p-4 rounded-2xl shadow-sm">
                  <div className="flex justify-between items-center border-b border-primary-light/50 pb-3 mb-3">
                    <span className="font-mono text-sm font-bold text-slate-100">
                      {record.entityType} #{record.entityId}
                    </span>
                    <span className={`text-[10px] uppercase tracking-wider font-bold px-2 py-1 rounded-md ${
                      completed ? 'bg-primary text-slate-900' : 'bg-red-400/20 text-red-300'
                    }`}>
                      {status.replace(/_/g, ' ')}
                    </span>
                  </div>

                  <div className="flex justify-between items-center mb-3">
                    <div className="flex-1">
                      <p className="text-primary font-semibold text-xs mb-1">Pickup</p>
                      <p className="text-sm font-bold text-slate-100 truncate pr-2">Restaurant</p>
                      <p className="text-[10px] text-slate-400 mt-0.5">{formatDate(record.activityAt)}</p>
                    </div>
                    <div className="px-2"><ArrowRight className="text-primary w-5 h-5" /></div>
                    <div className="flex-1 text-right">
                      <p className="text-primary font-semibold text-xs mb-1">Drop off</p>
                      <p className="text-sm font-bold text-slate-100 truncate pl-2">{record.customer || 'Customer'}</p>
                      <p className="text-[10px] text-slate-400 mt-0.5">{record.customerAddress || 'Delivery address'}</p>
                    </div>
                  </div>

                  <div className="flex justify-between items-center pt-2 border-t border-primary-light/40">
                    <p className="text-primary font-bold text-sm">Order value</p>
                    <p className="text-slate-100 font-bold text-sm">{formatCurrency(Number(record.totalAmount || 0))}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
