import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { ZernioAdminInfo } from '../types';

const card = 'bg-card border border-line rounded-xl shadow-sm';
const input = 'border border-line-strong rounded-lg px-2 py-1.5 text-sm w-24';
const btn = 'px-3 py-1.5 bg-brand hover:bg-brand-strong text-on-brand text-sm font-semibold rounded-lg disabled:opacity-50';
const btn2 = 'px-3 py-1.5 bg-card hover:bg-sunken text-fg2 text-sm font-semibold rounded-lg border border-line-strong disabled:opacity-50';
const STATE: Record<string, { label: string; cls: string }> = {
  ok: { label: 'Mapped', cls: 'text-brand-text' },
  unmapped: { label: 'Not mapped yet', cls: 'text-muted' },
  relink: { label: 'Needs re-linking', cls: 'text-warn' },
  conflict: { label: 'Wrong profile', cls: 'text-danger' }
};

/** Platform admin: Zernio key check, webhook, per-account pricing and the client to Zernio profile mapping. */
export default function ZernioAdmin() {
  const [d, setD] = useState<ZernioAdminInfo | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [pol, setPol] = useState({ included: '0', priceInr: '799', priceUsd: '7', usdInr: '88' });
  const [extras, setExtras] = useState<Record<string, string>>({});

  const apply = useCallback((x: ZernioAdminInfo) => {
    setD(x);
    if (x.policy) setPol({ included: String(x.policy.included), priceInr: String(x.policy.priceInr), priceUsd: String(x.policy.priceUsd), usdInr: String(x.policy.usdInr) });
  }, []);
  const load = useCallback(() => { api.zernioAdmin().then(apply).catch((e) => setError((e as Error).message)); }, [apply]);
  useEffect(load, [load]);

  async function act(name: string, fn: () => Promise<string | void>) {
    setBusy(name); setError(''); setMsg('');
    try { const m = await fn(); if (m) setMsg(m); if (name !== 'policy' && name !== 'extra' && name !== 'webhook') load(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  if (!d) return <div className={card + ' p-5 text-sm text-muted'}>{error || 'Loading…'}</div>;
  return (
    <div className={card + ' p-5 space-y-5'}>
      <div>
        <h3 className="font-bold text-fg">Social accounts (Zernio)</h3>
        <p className="text-sm text-muted mt-1">Each client connects their own accounts. Every client gets one Zernio profile of their own (tagged with their client id), and the events Zernio sends come back to the right client.</p>
      </div>

      <div className="text-sm text-fg2 space-y-2">
        <p>API key: {!d.configured ? <strong className="text-warn">not set, add it in the keys above</strong> : d.keyOk ? <strong className="text-brand-text">working</strong> : <strong className="text-danger">refused: {d.error}</strong>}</p>
        {d.configured && d.keyOk && (
          <p>
            Webhook: {d.webhookRegistered && d.webhookSecretSet ? <strong className="text-brand-text">registered</strong> : <strong className="text-warn">not registered</strong>}{' '}
            <span className="text-muted break-all">({d.webhookUrl})</span>{' '}
            <button className={btn2} disabled={!!busy} onClick={() => act('webhook', async () => { apply(await api.zernioRegisterWebhook()); return 'Webhook registered and its secret saved.'; })}>
              {busy === 'webhook' ? 'Registering…' : d.webhookRegistered ? 'Register again' : 'Register webhook'}
            </button>
          </p>
        )}
      </div>

      {d.configured && d.keyOk && (
        <>
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-muted">What clients pay per connected account</h4>
            <p className="text-xs text-muted mt-1">
              Zernio charges you per account, for all clients together: first 2 free, accounts 3 to 10 $6, 11 to 100 $3, then $1 a month. Right now {d.totalAccounts ?? 0} accounts are connected, which costs you about <strong>${d.zernioCostUsd ?? 0}</strong> a month.
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-3 text-xs text-fg2">
              <label>Accounts included for every client<br /><input className={input} type="number" min={0} value={pol.included} onChange={(e) => setPol({ ...pol, included: e.target.value })} /></label>
              <label>Price per extra account, ₹ / month (billed by Razorpay)<br /><input className={input} type="number" min={0} value={pol.priceInr} onChange={(e) => setPol({ ...pol, priceInr: e.target.value })} /></label>
              <label>Same in $ (clients outside India)<br /><input className={input} type="number" min={0} value={pol.priceUsd} onChange={(e) => setPol({ ...pol, priceUsd: e.target.value })} /></label>
              <label>₹ per $ (for the cost figures)<br /><input className={input} type="number" min={50} max={200} value={pol.usdInr} onChange={(e) => setPol({ ...pol, usdInr: e.target.value })} /></label>
              <button className={btn} disabled={!!busy} onClick={() => act('policy', async () => { apply(await api.zernioPolicy({ included: Number(pol.included), priceInr: Number(pol.priceInr), priceUsd: Number(pol.priceUsd), usdInr: Number(pol.usdInr) })); return 'Saved.'; })}>Save</button>
            </div>
          </div>

          {d.economics && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              {([['Extra-account income / month', d.economics.revenueInr], ['Razorpay fees', -d.economics.feeInr], ['Zernio bill', -d.economics.costInr], ['Profit / month', d.economics.profitInr]] as const).map(([k, v]) => (
                <div key={k} className="border border-line rounded-lg p-3"><div className="text-xs text-muted">{k}</div><div className={'font-bold ' + (k === 'Profit / month' ? (v < 0 ? 'text-danger' : 'text-brand-text') : 'text-fg')}>{v < 0 ? '-' : ''}₹{Math.abs(v).toLocaleString('en-IN')}</div></div>
              ))}
            </div>
          )}
          <div>
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted">Clients</h4>
              <button className={btn2} disabled={!!busy} onClick={() => act('all', async () => { const r = await api.zernioMap('all'); return `${r.mapped} client(s) mapped${r.failed.length ? `, ${r.failed.length} failed: ${r.failed[0]}` : ''}.`; })}>
                {busy === 'all' ? 'Mapping…' : 'Map every unmapped client'}
              </button>
            </div>
            <p className="text-xs text-muted mt-1">A client is mapped automatically the first time they press Connect. Use these buttons to do it ahead of time, or to repair a client whose profile went missing.</p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-3">Client</th><th className="pr-3">Mapping</th><th className="pr-3">Connected</th><th className="pr-3">Extra accounts granted free</th><th className="pr-3">Paid</th><th /></tr></thead>
                <tbody>
                  {d.clients.map((c) => (
                    <tr key={c.id} className="border-t border-line">
                      <td className="py-2 pr-3 font-semibold text-fg">{c.businessName}</td>
                      <td className={'pr-3 ' + STATE[c.state].cls}>{STATE[c.state].label}</td>
                      <td className="pr-3 text-fg2" title={c.accountNames.join(', ')}>{c.accounts} of {c.allowed}</td>
                      <td className="pr-3">
                        <input className={input + ' !w-16'} type="number" min={0} value={extras[c.id] ?? String(c.extra)} onChange={(e) => setExtras({ ...extras, [c.id]: e.target.value })} />{' '}
                        {extras[c.id] !== undefined && extras[c.id] !== String(c.extra) && (
                          <button className={btn2} disabled={!!busy} onClick={() => act('extra', async () => { apply(await api.zernioExtra(c.id, Number(extras[c.id]))); setExtras((x) => { const { [c.id]: _, ...rest } = x; return rest; }); return 'Saved.'; })}>Save</button>
                        )}
                      </td>
                      <td className="pr-3 text-fg2">{c.paid}{c.unpaid > 0 && <span className="text-warn" title="Connected accounts that are not paid for: they cost you money"> · {c.unpaid} unpaid</span>}</td>
                      <td className="text-right space-x-2 whitespace-nowrap">
                        {c.state !== 'ok' && <button className={btn2} disabled={!!busy} onClick={() => act('map', async () => { const r = await api.zernioMap(c.id); return r.failed.length ? r.failed[0] : 'Mapped.'; })}>{c.state === 'unmapped' ? 'Map' : 'Repair'}</button>}
                        {c.profileId && <button className="text-xs text-muted hover:text-danger" disabled={!!busy} onClick={() => window.confirm(`Forget ${c.businessName}'s profile link? The profile stays at Zernio and is found again by its client id.`) && act('unlink', async () => { await api.zernioUnlink(c.id); return 'Link removed.'; })}>Unlink</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {d.orphans.length > 0 && (
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted">Profiles at Zernio that match no client</h4>
              <ul className="mt-1 text-xs text-fg2 list-disc pl-5">{d.orphans.map((o) => <li key={o.id}>{o.name} · {o.accounts} account(s){o.externalId ? ` · client id ${o.externalId}` : ' · no client id'}</li>)}</ul>
              <p className="text-xs text-muted mt-1">Nothing is deleted automatically. Remove them in Zernio if they are not needed.</p>
            </div>
          )}
        </>
      )}
      {msg && <p className="text-sm text-brand-text">{msg}</p>}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
