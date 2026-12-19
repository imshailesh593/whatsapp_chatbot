import { useCallback, useEffect, useState } from 'react';
import { Link2, Loader2, Share2, Unplug } from 'lucide-react';
import { api } from '../api';
import type { ZernioStatus } from '../types';
import ZernioPosts from './ZernioPosts';

const LABEL: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok', twitter: 'X (Twitter)', threads: 'Threads', pinterest: 'Pinterest' };

/** Connect other social accounts (Instagram, LinkedIn, YouTube, TikTok and more) to this business. */
export default function ZernioLink() {
  const [status, setStatus] = useState<ZernioStatus | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [qty, setQty] = useState('1');

  const load = useCallback(async (fresh = false) => {
    try { setStatus(await api.zernioStatus(fresh)); } catch (err) { setError((err as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // The connection page sends the owner back to /admin/?zernio=connected
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.get('zernio')) return;
    setNote('Account connected.');
    window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    load(true);
  }, [load]);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setError(''); setNote('');
    try { await fn(); } catch (err) { setError((err as Error).message); } finally { setBusy(''); }
  }
  const connect = (p: string) => run(`c-${p}`, async () => { const r = await api.zernioConnect(p); if (r.url) window.location.href = r.url; else { setNote('Account connected.'); await load(); } });
  const disconnect = (id: string, name: string) => {
    if (!window.confirm(`Disconnect ${name}?`)) return;
    run(`d-${id}`, async () => { await api.zernioDisconnect(id); setNote('Disconnected.'); await load(); });
  };

  const buy = () => run('buy', async () => { window.location.href = (await api.zernioBuy(Number(qty))).url; });
  const cancelAddon = (id: string) => {
    if (!window.confirm('Stop renewing these accounts? They keep working until the month you have paid for ends.')) return;
    run(`a-${id}`, async () => { await api.zernioCancelAddon(id); setNote('Cancelled. The accounts stay until the paid month ends.'); await load(true); });
  };

  if (!status) return <div className="bg-card border border-line rounded-2xl p-5 text-xs text-muted">{error || 'Loading…'}</div>;
  if (!status.configured) return null;

  return (
    <div className="bg-card border border-line rounded-2xl p-5 shadow-lg">
      <h3 className="font-bold text-fg text-base flex items-center gap-2"><Share2 className="w-4 h-4 text-brand-text" /><span>More social accounts</span></h3>
      <p className="mt-1 text-xs text-muted max-w-xl">Connect your other accounts to this business. You will sign in on the platform's own page and choose what to share.{status.allowed != null && <> You are using <strong>{status.accounts.length}</strong> of <strong>{status.allowed}</strong> accounts in your plan{status.priceInr ? <>; each extra account is ₹{status.priceInr} a month (${status.priceUsd} outside India)</> : null}.</>}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {status.platforms.map((p) => (
          <button key={p} onClick={() => connect(p)} disabled={!!busy} className="px-3 py-1.5 bg-subtle hover:bg-subtle border border-line-strong text-fg text-xs font-semibold rounded-lg disabled:opacity-40 flex items-center gap-1.5">
            {busy === `c-${p}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}<span>{LABEL[p] ?? p}</span>
          </button>
        ))}
      </div>
      {error && <p className="mt-3 text-xs text-danger">{error}</p>}
      {note && <p className="mt-3 text-xs text-brand-text">{note}</p>}
      {status.canBuy && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-fg2">
          <span>Need more accounts?</span>
          <input type="number" min={1} max={50} value={qty} onChange={(e) => setQty(e.target.value)} className="w-16 border border-line-strong rounded-lg px-2 py-1 text-sm" />
          <button onClick={buy} disabled={!!busy} className="px-3 py-1.5 bg-brand hover:bg-brand-strong text-on-brand text-xs font-semibold rounded-lg disabled:opacity-40 flex items-center gap-1.5">
            {busy === 'buy' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}<span>Add for ₹{(Number(qty) || 0) * (status.priceInr ?? 0)} a month</span>
          </button>
        </div>
      )}
      {status.addons && status.addons.length > 0 && (
        <ul className="mt-3 text-xs text-fg2 space-y-1">
          {status.addons.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2">
              <span>{a.quantity} extra account{a.quantity === 1 ? '' : 's'} · ₹{a.quantity * a.priceInr} a month{a.status === 'past_due' ? ' · payment failed' : ''}{a.renews ? ` · ${a.cancelAtPeriodEnd ? 'ends' : 'renews'} ${new Date(a.renews).toLocaleDateString()}` : ''}</span>
              {!a.cancelAtPeriodEnd && <button onClick={() => cancelAddon(a.id)} disabled={!!busy} className="text-muted hover:text-danger">Stop renewing</button>}
            </li>
          ))}
        </ul>
      )}
      {status.accounts.length > 0 ? (
        <ul className="mt-4 divide-y divide-line border border-line rounded-xl">
          {status.accounts.map((a) => (
            <li key={a.id} className="p-3 flex items-center justify-between gap-2">
              <div className="min-w-0 text-sm text-fg"><span className="font-semibold">{LABEL[a.platform] ?? a.platform}</span><span className="text-muted"> · {a.name}</span>{(!a.active || a.needsReconnect) && <span className="ml-2 text-[12px] text-warn">needs reconnecting</span>}</div>
              <button onClick={() => disconnect(a.id, a.name)} disabled={!!busy} className="text-xs text-muted hover:text-danger flex items-center gap-1 disabled:opacity-40"><Unplug className="w-3.5 h-3.5" />Disconnect</button>
            </li>
          ))}
        </ul>
      ) : <p className="mt-4 text-[12.5px] text-muted">Nothing connected yet.</p>}
      {status.accounts.some((a) => a.platform === 'instagram' || a.platform === 'facebook') && (
        <label className="mt-4 flex items-start gap-2 text-xs text-fg2 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={!!status.dmEnabled} disabled={!!busy} onChange={(e) => run('dm', async () => { await api.zernioDm(e.target.checked); await load(true); })} />
          <span><strong className="text-fg">Let the bot answer Instagram and Facebook messages</strong><br />Customers who message these accounts get the same replies, lead questions and hand-over to your team as on WhatsApp.</span>
        </label>
      )}
      {status.accounts.length > 0 && <ZernioPosts accounts={status.accounts} />}
    </div>
  );
}
