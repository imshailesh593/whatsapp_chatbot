import { useCallback, useEffect, useState } from 'react';
import { Loader2, Send, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { ZernioStatus } from '../types';

const LABEL: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok', twitter: 'X (Twitter)', threads: 'Threads', pinterest: 'Pinterest' };
const field = 'border border-line-strong rounded-lg px-3 py-2 text-sm w-full focus:outline-none focus:border-brand/40';
type Post = Awaited<ReturnType<typeof api.zernioPosts>>['posts'][number];

/** Write one post and send it to the connected accounts now or at a chosen time. */
export default function ZernioPosts({ accounts }: { accounts: ZernioStatus['accounts'] }) {
  const [content, setContent] = useState('');
  const [media, setMedia] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [when, setWhen] = useState('');
  const [posts, setPosts] = useState<Post[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const load = useCallback(() => { api.zernioPosts().then((r) => setPosts(r.posts)).catch(() => undefined); }, []);
  useEffect(load, [load]);

  async function submit() {
    setBusy('send'); setError(''); setNote('');
    try {
      const r = await api.zernioPost({
        content,
        mediaUrls: media.split(/\s+/).filter(Boolean),
        accountIds: picked,
        scheduledFor: when || undefined,
        requestId
      });
      setNote((when ? 'Scheduled.' : 'Sent. It can take a minute to appear.') + (r.warnings.length ? ` Note: ${r.warnings.join(' ')}` : ''));
      setContent(''); setMedia(''); setWhen(''); setRequestId(crypto.randomUUID());
      load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  async function remove(id: string) {
    if (!window.confirm('Delete this post?')) return;
    setBusy(`d-${id}`); setError('');
    try { await api.zernioDeletePost(id); load(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <div className="mt-5 border-t border-line pt-4">
      <h4 className="font-semibold text-fg text-sm flex items-center gap-2"><Send className="w-4 h-4 text-brand-text" />Post to your accounts</h4>
      <textarea className={field + ' mt-2 h-24'} placeholder="What do you want to say?" maxLength={3000} value={content} onChange={(e) => setContent(e.target.value)} />
      <input className={field + ' mt-2'} placeholder="Picture or video links (https://…), separated by spaces. Instagram, TikTok and YouTube need one." value={media} onChange={(e) => setMedia(e.target.value)} />
      <div className="mt-2 flex flex-wrap gap-2">
        {accounts.filter((a) => a.active && !a.needsReconnect).map((a) => (
          <label key={a.id} className={'px-2.5 py-1 rounded-lg border text-xs cursor-pointer ' + (picked.includes(a.id) ? 'border-brand bg-brand/10 text-fg' : 'border-line-strong text-fg2')}>
            <input type="checkbox" className="mr-1.5" checked={picked.includes(a.id)} onChange={() => toggle(a.id)} />{LABEL[a.platform] ?? a.platform} · {a.name}
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-fg2">
        <label>Send at (leave empty to send now)<br /><input type="datetime-local" className="border border-line-strong rounded-lg px-2 py-1.5 text-sm" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
        <button onClick={submit} disabled={!!busy || !picked.length || (!content.trim() && !media.trim())} className="px-4 py-2 bg-brand hover:bg-brand-strong text-on-brand text-sm font-semibold rounded-lg disabled:opacity-40 flex items-center gap-1.5">
          {busy === 'send' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}<span>{when ? 'Schedule' : 'Post now'}</span>
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-danger" role="alert">{error}</p>}
      {note && <p className="mt-2 text-xs text-brand-text">{note}</p>}
      {posts.length > 0 && (
        <ul className="mt-4 divide-y divide-line border border-line rounded-xl text-xs">
          {posts.map((p) => (
            <li key={p.id} className="p-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-fg truncate">{p.content || '(picture only)'}</div>
                <div className="text-muted mt-0.5">
                  {p.status}{p.scheduledFor ? ` · ${new Date(p.scheduledFor).toLocaleString()}` : ''}
                  {p.destinations.map((d, i) => <span key={i}> · {LABEL[d.platform] ?? d.platform}{d.status ? ` ${d.status}` : ''}{d.url && <> (<a className="text-brand-text underline" href={d.url} target="_blank" rel="noreferrer">view</a>)</>}{d.error && <span className="text-danger"> {d.error}</span>}</span>)}
                </div>
              </div>
              {p.status !== 'published' && <button onClick={() => remove(p.id)} disabled={!!busy} className="text-muted hover:text-danger shrink-0" aria-label="Delete post"><Trash2 className="w-3.5 h-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
