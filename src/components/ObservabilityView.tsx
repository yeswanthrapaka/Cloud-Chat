import React, { useCallback, useEffect, useState } from 'react';
import { Menu, RefreshCw } from 'lucide-react';
import type { ObservabilitySnapshot } from '../shared/types';
import { api } from '../services/api';
import { Button } from './ui/Primitives';

export function ObservabilityView({
  onOpenMobileMenu,
}: {
  onOpenMobileMenu: () => void;
}) {
  const [snapshot, setSnapshot] = useState<ObservabilitySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    setError(null);
    try {
      const data = await api.getObservabilityMetrics();
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load observability metrics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMetrics();
    const timer = setInterval(() => void loadMetrics(), 5000);
    return () => clearInterval(timer);
  }, [loadMetrics]);

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-white dark:bg-slate-950">
      <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="md:hidden p-2 -ml-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div>
            <h1 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              System Observability
            </h1>
          </div>
        </div>

        <Button variant="secondary" size="sm" onClick={loadMetrics}>
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </Button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        {loading && !snapshot ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 animate-pulse"
              />
            ))}
          </div>
        ) : (
          snapshot && (
            <>
              {/* Metric Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Active Socket Connections
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {snapshot.sockets.activeConnections}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                    {snapshot.sockets.onlineUsers} online users · {snapshot.sockets.totalEventsProcessed} events
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Message Delivery Latency (p95)
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {snapshot.latencyMs.p95.toFixed(1)} ms
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                    p50 {snapshot.latencyMs.p50.toFixed(1)}ms · p99 {snapshot.latencyMs.p99.toFixed(1)}ms
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Database Health ({snapshot.database.driver})
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-emerald-700 dark:text-emerald-400">
                    {snapshot.database.healthy ? 'Nominal' : 'Degraded'}
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                    Ping {snapshot.database.pingMs.toFixed(2)} ms · Uptime {snapshot.uptimeSeconds}s
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 bg-white dark:bg-slate-900">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Cache & Pub/Sub ({snapshot.redis.mode})
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {snapshot.redis.hitRatePercent}%
                  </div>
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                    {snapshot.redis.cacheHits} hits · {snapshot.sockets.rateLimitRejections} rate-limited
                  </div>
                </div>
              </div>

              {/* Structured Event Logs */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between">
                  <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Structured Backend Logs
                  </h2>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    Instance {snapshot.instanceId} · API Errors: {snapshot.errors.totalApiErrors}
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-4">Timestamp</th>
                        <th className="py-2.5 px-4">Level</th>
                        <th className="py-2.5 px-4">Event</th>
                        <th className="py-2.5 px-4">Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      {snapshot.recentLogs.map((entry) => (
                        <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/40">
                          <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                            {new Date(entry.timestamp).toLocaleTimeString()}
                          </td>
                          <td className="py-2.5 px-4 font-mono uppercase">
                            <span
                              className={
                                entry.level === 'error'
                                  ? 'text-red-600 dark:text-red-400 font-semibold'
                                  : entry.level === 'warn'
                                    ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                    : 'text-slate-600 dark:text-slate-300'
                              }
                            >
                              {entry.level}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                            {entry.event}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                            {entry.message}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}
