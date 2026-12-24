import type { Request } from 'express';
import { takeFlash } from '../auth.ts';
import { html, raw, type SafeHtml } from '../html.ts';
import { bi, type Key } from '../i18n.ts';
import { get } from '../db.ts';
import { assetVersion } from '../assets.ts';
import { fmtDate } from '../dates.ts';
import { GUIDE_SHORTCUTS, GUIDE_STEPS, guideClaimStatus } from '../services/guide.ts';
import { PRACTICE_ROLES, roleAllows } from '../services/workspaces.ts';

/** Member | Operator switch, "View as" and the practice-workspace notice. Shown to signed-in members and guests. */
/** The "Guide me" card: current step, a hint that follows the claim's real status, and Back / Next / Skip / Restart. */
function guidePanel(req: Request): SafeHtml {
  const { t, csrf, ws, data, path } = req.ctx;
  const g = data.guide;
  if (!g || !ws) return html``;
  const s = GUIDE_STEPS[g.step];
  const status = guideClaimStatus(g.ref);
  const done = (k: string) => ({ member: status !== 'draft', officer: status === 'approved' || status === 'paid', finance: status === 'paid' } as Record<string, boolean>)[k];
  const waiting = s.key === 'officer' && status === 'draft' ? 'gd.officer.wait'
    : s.key === 'finance' && status !== 'approved' && status !== 'paid' ? 'gd.finance.wait'
    : s.key === 'paid' && status !== 'paid' ? 'gd.paid.wait' : null;
  const btn = (action: string, label: string, extra: SafeHtml | string = '', cls = 'btn-secondary') => html`<form method="post" action="/practice/guide/${action}" class="inline-form">
    <input type="hidden" name="_csrf" value="${csrf}">${extra}<button class="btn btn-small ${cls}">${label}</button></form>`;
  const to = (n: number) => html`<input type="hidden" name="to" value="${n}">`;
  const last = g.step === GUIDE_STEPS.length - 1;
  return html`<aside class="guide no-print" role="region" aria-label="${t('gd.label')}"><div class="wrap">
    <p class="guide-step">${t('gd.label')} · ${t('gd.step', { n: g.step + 1, total: GUIDE_STEPS.length })}</p>
    <h2>${t(`gd.${s.key}.t` as Key)}</h2>
    <p>${t(`gd.${s.key}.b` as Key, { ref: g.ref })}</p>
    ${waiting ? html`<p class="guide-wait" role="status">${t(waiting as Key)}</p>` : s.key === 'member' && done('member') ? html`<p class="guide-ok" role="status">✓ ${t('gd.member.done')}</p>` : ''}
    ${last ? html`<ul class="guide-shortcuts">${GUIDE_SHORTCUTS.map((sc) => html`<li>${btn('shortcut', t(`gd.sc.${sc.key}` as Key), html`<input type="hidden" name="key" value="${sc.key}">`)}</li>`)}</ul>` : ''}
    <div class="guide-actions">
      ${g.step > 0 ? btn('step', t('gd.back'), to(g.step - 1)) : ''}
      ${path !== s.url(g.ref).split('?')[0] && !(s.key === 'member' && done('member')) ? btn('step', t('gd.open'), to(g.step)) : ''}
      ${last ? btn('start', t('gd.restart')) : btn('step', t('gd.next'), to(g.step + 1), 'btn-primary')}
      ${btn('stop', t('gd.skip'), html`<input type="hidden" name="back" value="${path}">`, 'btn-quiet')}
    </div></div></aside>`;
}

function practiceBar(req: Request): SafeHtml {
  const { t, ws, csrf, user, lang } = req.ctx;
  const realMember = !ws && user?.role === 'member';
  if (!ws && !realMember) return html``;
  const view = ws ? ws.view : 'member';
  const memberSide = view !== 'operator';
  const seg = (v: 'member' | 'operator', label: string, current: boolean) => html`<form method="post" action="/practice/view" class="inline-form">
      <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="view" value="${v === 'member' && ws?.guest ? 'demo' : v}">
      <button class="seg ${current ? 'seg-on' : ''}" ${current ? raw('aria-current="true"') : ''}>${current ? raw('<span aria-hidden="true">✓ </span>') : ''}${label}${current ? html`<span class="sr-only"> (${t('px.current')})</span>` : ''}</button></form>`;
  const viewForm = (v: string, label: string) => html`<form method="post" action="/practice/view" class="inline-form">
      <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="view" value="${v}"><button class="btn btn-small btn-secondary">${label}</button></form>`;
  return html`<div class="practice-bar no-print"><div class="wrap practice-row">
    <div class="segmented" role="group" aria-label="${t('px.view')}">${seg('member', t('px.member'), memberSide)}${seg('operator', t('px.operator'), !memberSide)}</div>
    ${view === 'operator' && ws ? html`<form method="post" action="/practice/view" class="inline-form view-as">
        <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="view" value="operator">
        <label for="px-role">${t('px.view_as')}</label>
        <select id="px-role" name="role">${PRACTICE_ROLES.map((r) => html`<option value="${r}" ${r === ws.role ? raw('selected') : ''}>${t(`px.role.${r}` as Key)}</option>`)}</select>
        <button class="btn btn-small btn-secondary">${t('px.switch')}</button></form>
      <span class="px-note">${t(`px.role.${ws.role}.d` as Key)}</span>` : ''}
    ${view === 'demo' && ws ? html`<span class="px-label">${t('px.demo_family', { name: (user?.display_name ?? '').split(' ')[0] })}</span>` : ''}
    ${realMember ? viewForm('demo', t('px.try_family')) : ''}
    ${ws?.owner && view === 'demo' ? viewForm('member', t('px.return_profile')) : ''}
    ${ws?.owner && view === 'operator' ? viewForm('member', t('px.back_member')) : ''}
    ${!req.ctx.data.guide ? html`<form method="post" action="/practice/guide/start" class="inline-form"><input type="hidden" name="_csrf" value="${csrf}"><button class="btn btn-small btn-yellow">${t('gd.start')}</button></form>` : ''}
  </div>
  ${ws ? html`<div class="wrap practice-row px-small">
    <span>${t('px.workspace')}${view === 'operator' ? html` ${t('px.simulated_roles')}` : ''}</span>
    ${ws.guest && ws.expiresAt ? html`<span>${t('px.guest_expires', { date: fmtDate(ws.expiresAt.slice(0, 10), lang) })} <a href="/join/account?save=1">${t('px.save_progress')}</a></span>` : ''}
    <a href="/practice/reset">${t('px.reset')}</a>
  </div>` : ''}
  </div>`;
}

export const LOGO = raw(`<svg viewBox="0 0 40 44" aria-hidden="true" focusable="false"><path d="M20 3 L36 8 V21 C36 31 29 37.5 20 41 C11 37.5 4 31 4 21 V8 L14 5" fill="none" stroke="#FFD342" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="17" cy="17" r="4.2" fill="#BC1D2C"/><circle cx="25.5" cy="21.5" r="3" fill="#BC1D2C"/><path d="M11 32 C11 26 14 23.5 17 23.5 C19.5 23.5 21 25 21.8 26.6 C22.6 25.6 23.8 25 25.5 25 C28.3 25 30 27.4 30 31" fill="none" stroke="#BC1D2C" stroke-width="3.2" stroke-linecap="round"/></svg>`);

const BELL = raw(`<svg class="icon-bell" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M12 3a6 6 0 0 0-6 6v3.6L4.3 15.4A1 1 0 0 0 5.2 17h13.6a1 1 0 0 0 .9-1.6L18 12.6V9a6 6 0 0 0-6-6Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9.5 19.5a2.5 2.5 0 0 0 5 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`);

export type Area = 'public' | 'member' | 'staff' | 'flow' | 'bare';

export type PageOpts = {
  title: string;
  body: SafeHtml;
  area?: Area;
  /** Move focus to the h1 after load (used when a step form moves to the next step). */
  focusHeading?: boolean;
  /** Show Help me understand / Read aloud tools (enrolment and claims). */
  assist?: boolean;
  description?: string;
};

function navLink(req: Request, href: string, key: Key, match?: RegExp): SafeHtml {
  const current = match ? match.test(req.ctx.path) : req.ctx.path === href;
  return html`<li><a href="${href}" ${current ? raw('aria-current="page"') : ''}>${req.ctx.t(key)}</a></li>`;
}

function langSwitch(req: Request): SafeHtml {
  const t = req.ctx.t;
  const other = req.ctx.lang === 'en' ? 'ms' : 'en';
  return html`<a class="lang-link" href="/lang/${other}?next=${encodeURIComponent(req.originalUrl)}" lang="${other}" hreflang="${other}">
    <span class="full">${t('lang.other')}</span><span class="short" aria-hidden="true">${t('lang.other_short')}</span></a>`;
}

function header(req: Request, area: Area): SafeHtml {
  const { t, user, member } = req.ctx;
  if (area === 'staff') {
    const ws = req.ctx.ws;
    const can = (p: string) => !ws || roleAllows(ws.role, 'GET', p);
    const L = bi(req.ctx.lang);
    const needsReply = can('/staff/support') ? get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets WHERE status = 'open' AND is_assistance = 0")?.n ?? 0 : 0;
    return html`<header class="site-header" data-header><div class="wrap bar">
      <a class="logo" href="/staff">${LOGO}<span>JagaKerja <span class="logo-sub">${ws ? L("Practice workspace", "Ruang latihan") : L("Staff workspace", "Ruang kerja kakitangan")}</span></span></a>
      <details class="menu-toggle"><summary class="btn btn-small btn-yellow" data-menu-button>${t('nav.menu')}</summary></details>
      <nav class="main-nav" aria-label="${L("Staff", "Kakitangan")}"><ul>
        ${can('/staff') ? navLink(req, '/staff', 'nav.m.claims', /^\/staff(\/claims.*)?$/) : ''}
        ${can('/staff/finance') ? html`<li><a href="/staff/finance" ${req.ctx.path === '/staff/finance' ? raw('aria-current="page"') : ''}>${L("Finance", "Kewangan")}</a></li>` : ''}
        ${can('/staff/fund') ? html`<li><a href="/staff/fund" ${/^\/staff\/(fund|simulator)/.test(req.ctx.path) ? raw('aria-current="page"') : ''}>${L("Fund health", "Kesihatan dana")}</a></li>` : ''}
        ${can('/staff/manager') ? html`<li><a href="/staff/manager" ${req.ctx.path === '/staff/manager' ? raw('aria-current="page"') : ''}>${L("Manager", "Pengurus")}</a></li>` : ''}
        ${can('/staff/reports') ? html`<li><a href="/staff/reports" ${/^\/staff\/reports/.test(req.ctx.path) ? raw('aria-current="page"') : ''}>${L("Reports", "Laporan")}</a></li>` : ''}
        ${can('/staff/support') ? html`<li><a href="/staff/support" ${/^\/staff\/support/.test(req.ctx.path) ? raw('aria-current="page"') : ''}>${L("Support inbox", "Peti sokongan")}${needsReply ? html`<span class="badge-count" aria-hidden="true">${needsReply}</span><span class="visually-hidden">, ${needsReply} ${L('need a reply', 'perlu dibalas')}</span>` : ''}</a></li>` : ''}
        ${can('/staff/assistance') ? html`<li><a href="/staff/assistance" ${/^\/staff\/(assistance|slots)/.test(req.ctx.path) ? raw('aria-current="page"') : ''}>${L("Community assistance", "Bantuan komuniti")}</a></li>` : ''}
      </ul></nav>
      <div class="header-tools">
        ${langSwitch(req)}
        ${user ? html`<span class="staff-who">${user.display_name}${ws ? html` · ${t(`px.role.${ws.role}` as Key)}` : user.staff_title ? html` · ${user.staff_title}` : ''}</span>
          <form method="post" action="/sign-out" class="inline-form"><input type="hidden" name="_csrf" value="${req.ctx.csrf}"><button class="btn btn-small btn-yellow">${t('nav.signout')}</button></form>` : ''}
      </div>
    </div></header>`;
  }
  const memberNav = user?.role === 'member' && member && area !== 'flow';
  return html`<header class="site-header ${user ? 'signed-in' : ''}" data-header><div class="wrap bar">
    <a class="logo" href="${memberNav ? '/account' : '/'}">${LOGO}<span>JagaKerja<span class="logo-word"> Takaful</span><span class="logo-sub">${t('brand.tagline')}</span></span></a>
    ${area !== 'bare' ? html`<details class="menu-toggle"><summary class="btn btn-small btn-secondary" data-menu-button>${t('nav.menu')}</summary></details>` : ''}
    ${area === 'bare' ? '' : memberNav ? html`<nav class="main-nav" aria-label="${t('nav.myaccount')}"><ul>
        ${navLink(req, '/account', 'nav.m.overview')}
        ${navLink(req, '/account/claims', 'nav.m.claims', /^\/account\/(claims|hospital)/)}
        ${navLink(req, '/account/payments', 'nav.m.payments', /^\/account\/(payments|pay|receipts)/)}
        ${navLink(req, '/account/calendar', 'nav.m.coverage')}
        ${navLink(req, '/help', 'nav.m.help', /^\/help/)}
        ${navLink(req, '/account/profile', 'nav.m.profile')}
        <li class="only-sm"><form method="post" action="/sign-out"><input type="hidden" name="_csrf" value="${req.ctx.csrf}"><button class="nav-button">${t('nav.signout')}</button></form></li>
      </ul></nav>` : html`<nav class="main-nav" aria-label="Main"><ul>
        ${navLink(req, '/', 'nav.home')}
        ${navLink(req, '/plan', 'nav.plan')}
        ${navLink(req, '/how-to-claim', 'nav.claim')}
        ${navLink(req, '/help', 'nav.help', /^\/help/)}
        ${user?.role === 'member' ? html`<li class="only-sm"><a href="/account">${t('nav.myaccount')}</a></li><li class="only-sm"><form method="post" action="/sign-out"><input type="hidden" name="_csrf" value="${req.ctx.csrf}"><button class="nav-button">${t('nav.signout')}</button></form></li>` : user ? '' : html`<li class="only-sm"><a href="/join/account">${t('nav.signup')}</a></li><li class="only-sm"><a href="/sign-in">${t('nav.signin')}</a></li>`}
      </ul></nav>`}
    <div class="header-tools">
      ${langSwitch(req)}
      ${user?.role === 'member'
        ? html`${member ? html`<a class="lang-link" href="/account/notifications" aria-label="${t('nav.m.notifications')}${req.ctx.unread ? `, ${t('nav.m.notifications_count', { n: req.ctx.unread })}` : ''}">${BELL}${req.ctx.unread ? html`<span class="badge-count">${req.ctx.unread}</span>` : ''}</a>` : ''}
           ${memberNav ? '' : html`<a class="btn btn-small btn-secondary hide-sm" href="/account">${t('nav.myaccount')}</a>`}
           <form method="post" action="/sign-out" class="inline-form hide-sm"><input type="hidden" name="_csrf" value="${req.ctx.csrf}"><button class="btn btn-small btn-secondary">${t('nav.signout')}</button></form>`
        : user?.role === 'staff' ? html`<a class="btn btn-small btn-secondary" href="/staff">Staff</a>`
        : html`<a class="btn btn-small btn-secondary hide-sm" href="/sign-in">${t('nav.signin')}</a><a class="btn btn-small btn-primary hide-sm" href="/join/account">${t('nav.signup')}</a>`}
    </div>
  </div></header>`;
}

export function assistBar(req: Request): SafeHtml {
  const { t, easy, csrf } = req.ctx;
  return html`<div class="assist-bar no-print" data-assist>
    <form method="post" action="/prefs/easy"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="next" value="${req.originalUrl}">
      <input type="hidden" name="value" value="${easy ? '0' : '1'}">
      <button class="btn btn-small ${easy ? 'btn-yellow' : 'btn-secondary'}" aria-pressed="${easy ? 'true' : 'false'}">${t('a11y.easy_on')}</button></form>
    <button type="button" class="btn btn-small btn-secondary" data-tts-play hidden>▶ ${t('a11y.listen')}</button>
    <button type="button" class="btn btn-small btn-secondary" data-tts-stop hidden>■ ${t('a11y.stop')}</button>
    <span class="tts-fallback" data-tts-fallback hidden>${t('a11y.tts_unavailable')}</span>
    ${easy ? html`<span class="easy-note">${t('a11y.easy_active')}</span>` : ''}
  </div>`;
}

function footer(req: Request, area: Area): SafeHtml {
  const { t, lowData, csrf } = req.ctx;
  if (area === 'staff') return html`<footer class="site-footer"><div class="wrap"><p class="demo-note">${t('footer.demo')}</p></div></footer>`;
  return html`<footer class="site-footer"><div class="wrap cols">
    <div class="demo-note"><p><strong>JagaKerja Takaful</strong><br>${t('footer.about')}</p><p>${t('footer.demo')}</p></div>
    <div>
      <ul>
        <li><a href="/plan">${t('nav.plan')}</a></li>
        <li><a href="/how-to-claim">${t('nav.claim')}</a></li>
        <li><a href="/help">${t('nav.help')}</a></li>
        <li><a href="/staff/sign-in">${t('footer.staff')}</a></li>
      </ul>
      <form method="post" action="/prefs/low-data" style="margin-top:12px"><input type="hidden" name="_csrf" value="${csrf}">
        <input type="hidden" name="next" value="${req.originalUrl}"><input type="hidden" name="value" value="${lowData ? '0' : '1'}">
        <button class="link-button">${lowData ? t('footer.lowdata_off') : t('footer.lowdata_on')}</button></form>
    </div>
  </div></footer>`;
}

const JS_STRINGS: Key[] = [
  'cf.saved', 'cf.saving', 'cf.waiting', 'cf.save_failed', 'cf.unsaved_fields', 'cf.saved_at', 'common.try_again', 'common.offline',
  'up.uploading', 'up.saved', 'up.failed', 'up.too_big', 'up.bad_type', 'up.none', 'up.compressed', 'up.open', 'up.remove', 'up.preview',
  'cf.hospital_name', 'cf.hospital_type', 'cf.admission', 'cf.discharge', 'cf.kind', 'cf.circumstances', 'cf.work_impact', 'cf.sec.decl', 'cf.child_label',
];

export function page(req: Request, o: PageOpts): string {
  const { t, lang, lowData, easy } = req.ctx;
  const area = o.area ?? 'public';
  const flashes = takeFlash(req);
  const strings: Record<string, string> = {};
  for (const k of JS_STRINGS) strings[k] = t(k);
  const bodyClass = [area === 'staff' ? 'staff' : '', lowData ? 'low-data' : '', easy ? 'easy-read' : ''].filter(Boolean).join(' ');
  return '<!DOCTYPE html>' + html`<html lang="${lang === 'ms' ? 'ms' : 'en-MY'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${o.title} · JagaKerja Takaful</title>
<meta name="description" content="${o.description ?? t('home.sub')}">
<meta name="theme-color" content="#BC1D2C">
<link rel="icon" href="/img/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/plus-jakarta-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/plus-jakarta-sans-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/site.css?v=${assetVersion('css/site.css')}">
<noscript><style>.main-nav{display:block!important}.menu-toggle{display:none!important}</style></noscript>
</head>
<body class="${bodyClass}" data-lang="${lang}" data-csrf="${req.ctx.csrf}" ${o.focusHeading ? raw('data-focus-heading') : ''}>
<a class="skip" href="#main">${t('skip')}</a>
${header(req, area)}
${practiceBar(req)}${guidePanel(req)}
<main id="main" tabindex="-1" data-readable>
  ${flashes.length ? html`<div class="wrap" role="status">${flashes.map((f) => html`<div class="flash flash-${f.kind}">${f.text}</div>`)}</div>` : ''}
  ${o.assist ? html`<div class="wrap">${assistBar(req)}</div>` : ''}
  ${o.body}
</main>
${footer(req, area)}
<script type="application/json" id="jk-strings">${raw(JSON.stringify(strings).replace(/</g, '\\u003c'))}</script>
<script src="/js/app.js?v=${assetVersion('js/app.js')}" defer></script>
</body></html>`.value;
}
