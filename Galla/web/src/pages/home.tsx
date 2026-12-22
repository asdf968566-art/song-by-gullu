// Home: today at a glance (sales, cash in drawer, udhaar), quick buttons, low stock, latest bills.
import { useMemo } from 'preact/hooks';
import { byDay, dayBook, lowStock, summary, totalDue } from '../../../src/shared/books';
import { addDays, istToday } from '../../../src/shared/calc';
import { money, shortDate } from '../lib/format';
import { go } from '../lib/router';
import { isOwner, session, useBooks, useSync } from '../lib/store';
import { Icon } from '../lib/ui';
import { BillRow } from './bills';

export function Home() {
  const b = useBooks();
  const sync = useSync();
  const s = session();
  const t = istToday();
  const owner = isOwner();
  const today = useMemo(() => summary(b, t, t), [b]);
  // The last 7 days, oldest first, days with no sale included.
  const days = useMemo(() => {
    const got = new Map(byDay(b, addDays(t, -6), t).map((d) => [d.date, d.sales]));
    return Array.from({ length: 7 }, (_, k) => addDays(t, k - 6)).map((date) => ({ date, sales: got.get(date) ?? 0 }));
  }, [b]);
  const low = useMemo(() => lowStock(b), [b]);
  const due = totalDue(b.custBal);
  const max = Math.max(1, ...days.map((d) => d.sales));
  const drawer = useMemo(() => {
    const m: Record<string, number> = {};
    for (const e of dayBook(b, t)) if (e.mode !== 'credit') m[e.mode] = (m[e.mode] ?? 0) + e.inAmt - e.outAmt;
    return m;
  }, [b]);
  const recent = b.bills.slice(0, 5);
  const needsSetup = owner && (!b.settings.address && !b.settings.upi && b.items.length === 0);
  return (
    <>
      <header class="topbar">
        <div class="grow">
          <h1>{b.settings.name || s?.shop.name || 'Galla'}</h1>
          <div class="sub">{s?.user.name}{owner ? '' : ' · staff'} · {sync.online ? (sync.pending ? `${sync.pending} to sync` : 'All saved online') : 'Offline · saved on phone'}</div>
        </div>
        <button aria-label="Bills" onClick={() => go('/bills')}><Icon name="receipt" /></button>
      </header>
      <div class="page">
        {needsSetup ? (
          <a class="note row" href="#/settings?first=1"><Icon name="settings" /><span class="grow">Finish your shop details: address, GST, UPI for QR payments.</span><Icon name="next" size={18} /></a>
        ) : null}
        <button class="btn block big" onClick={() => go('/sell')}><Icon name="plus" /> New bill</button>
        <div class="hero">
          <div class="row between">
            <div>
              <div class="muted small">Today's sales</div>
              <div class="big">{money(today.sales - today.returns)}</div>
              <div class="muted small">{today.bills} bills{today.returns ? ` · returns ${money(today.returns)}` : ''}</div>
            </div>
            {owner ? (
              <div class="right">
                <div class="muted small">Profit</div>
                <div class="mid">{money(today.profit)}</div>
              </div>
            ) : null}
          </div>
          <div class="bars light" aria-label="Sales in the last 7 days">
            {days.map((d) => (
              <div class="bar" key={d.date} title={`${shortDate(d.date)}: ${money(d.sales)}`}>
                <div class={'fill' + (d.sales ? '' : ' zero')} style={`height:${Math.max(3, (d.sales / max) * 100)}%`} />
                <span class="lbl">{new Date(d.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'narrow' })}</span>
              </div>
            ))}
          </div>
        </div>
        <div class="stats">
          <div class="stat tap" onClick={() => go('/reports?tab=day')}><div class="label">Cash in − out today</div><div class="value">{money(drawer.cash ?? 0)}</div></div>
          <div class="stat tap" onClick={() => go('/reports?tab=day')}><div class="label">UPI / card today</div><div class="value">{money((drawer.upi ?? 0) + (drawer.card ?? 0) + (drawer.bank ?? 0))}</div></div>
          <div class="stat tap" onClick={() => go('/khata')}><div class="label">Udhaar to collect</div><div class="value danger-text">{money(due)}</div></div>
          <div class="stat tap" onClick={() => go('/khata')}><div class="label">Udhaar given today</div><div class="value">{money(today.byMode.credit ?? 0)}</div></div>
        </div>
        <div class="quick">
          <button onClick={() => go('/items/new')}><Icon name="box" /><span>Add item</span></button>
          <button onClick={() => go('/purchases/new')}><Icon name="truck" /><span>Stock in</span></button>
          <button onClick={() => go('/expenses')}><Icon name="wallet" /><span>Expense</span></button>
          <button onClick={() => go('/reports')}><Icon name="chart" /><span>Reports</span></button>
        </div>
        {low.length ? (
          <div class="card tap" onClick={() => go('/items?filter=low')}>
            <div class="row between">
              <div class="bold warn-text"><Icon name="alert" size={18} /> {low.length === 1 ? '1 item' : `${low.length} items`} running low</div>
              <Icon name="next" size={18} />
            </div>
            <div class="small muted ellipsis">{low.slice(0, 6).map((i) => `${i.name} (${b.stock.get(i.id) ?? 0})`).join(', ')}</div>
          </div>
        ) : null}
        {recent.length ? (
          <>
            <div class="row between"><div class="section-title">Latest bills</div><a class="small" href="#/bills">See all</a></div>
            <div class="list">{recent.map((x) => <BillRow key={x.id} x={x} />)}</div>
          </>
        ) : null}
      </div>
    </>
  );
}
