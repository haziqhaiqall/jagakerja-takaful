import { Router, type Request } from 'express';
import { flash, requireMemberUser } from '../auth.ts';
import { fmtDateTimeMY } from '../dates.ts';
import { html, raw } from '../html.ts';
import { FAQ, type Key } from '../i18n.ts';
import { APPOINTMENT_TOPICS, appointmentsForUser, bookSlot, cancelAppointment, openSlots } from '../services/appointments.ts';
import { TICKET_CATEGORIES, createTicket, memberReply, messagesFor, ticketForUser, ticketsForUser, type TicketCategory } from '../services/support.ts';
import { page } from '../views/layout.ts';
import { csrfField, errorSummary, input, radios, select, textarea, type Errors } from '../views/ui.ts';
import { validPhone } from './enrol.ts';

export const helpRouter = Router();

const MEMBER_CATEGORIES: TicketCategory[] = ['general', 'contribution', 'claim', 'account'];

function faqList(req: Request, q: string) {
  const { t, lang } = req.ctx;
  const i = lang === 'ms' ? 1 : 0;
  const needle = q.trim().toLowerCase();
  const items = FAQ.filter((f) => !needle || `${f.q[0]} ${f.q[1]} ${f.a[0]} ${f.a[1]} ${f.tags}`.toLowerCase().includes(needle));
  return html`<div data-faq-list>${items.map((f) => html`<details class="faq-item" data-faq-text="${`${f.q[0]} ${f.q[1]} ${f.a[0]} ${f.a[1]} ${f.tags}`.toLowerCase()}"><summary>${f.q[i]}</summary><div class="answer">${f.a[i]}</div></details>`)}</div>
    <p class="muted" data-faq-empty ${items.length ? raw('hidden') : ''}>${t('help.no_results', { q })}</p>`;
}

function helpPage(req: Request, o: { values?: Record<string, string>; errors?: Errors } = {}): string {
  const { t, user, lang } = req.ctx;
  const q = String(req.query.q ?? '');
  const v = o.values ?? {};
  const errors = o.errors ?? {};
  const tickets = user?.role === 'member' ? ticketsForUser(user.id) : [];
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${t('help.title')}</h1><p class="lead">${t('help.intro')}</p></div>
    <div class="two-col">
      <section aria-labelledby="faq-h">
        <h2 id="faq-h">${t('help.faq')}</h2>
        <form method="get" action="/help" role="search" class="filters">
          <div class="field"><label for="faq-search">${t('help.search')}</label><input id="faq-search" type="search" name="q" value="${q}" data-faq-search autocomplete="off"></div>
          <button class="btn btn-secondary">${t('help.search_btn')}</button>
        </form>
        ${faqList(req, q)}
      </section>
      <section>
        <h2>${t('help.assist_title')}</h2>
        <p>${t('help.assist_intro')}</p>
        <a class="btn btn-secondary" href="/help/assistance">${t('help.assist_title')}</a>
        <hr>
        <h2 id="contact">${t('help.contact_title')}</h2>
        ${user?.role === 'member' ? html`
          <p>${t('help.contact_intro')}</p>
          ${errorSummary(t, errors, { category: t('help.category') })}
          <form method="post" action="/help/messages" novalidate>${csrfField(req)}
            ${select({ name: 'category', label: t('help.category'), value: v.category ?? 'general', options: MEMBER_CATEGORIES.map((c) => ({ value: c, label: t(`help.cat.${c}` as Key) })), error: errors.category })}
            ${input({ name: 'subject', label: t('help.subject'), value: v.subject, maxlength: 140, error: errors.subject })}
            ${textarea({ name: 'body', label: t('help.message'), value: v.body, maxlength: 4000, error: errors.body })}
            <div class="actions"><button class="btn btn-primary">${t('help.send')}</button></div>
          </form>
          <h2 style="margin-top:32px">${t('help.my_tickets')}</h2>
          ${tickets.length ? html`<ul class="stack-table">${tickets.map((tk) => html`<li><a href="/help/messages/${tk.ref}"><strong>${tk.subject}</strong></a>
              <span class="status ${tk.status === 'answered' ? 'st-ok' : tk.status === 'closed' ? 'st-wait' : 'st-submitted'}">${t(`help.t.${tk.status}` as Key)}</span>
              <span class="meta">${tk.ref} · ${fmtDateTimeMY(tk.updated_at, lang)}</span></li>`)}</ul>` : html`<p class="muted">${t('help.no_tickets')}</p>`}`
        : html`<p>${t('help.contact_signin')}</p><div class="actions"><a class="btn btn-primary" href="/sign-in">${t('nav.signin')}</a><a class="btn btn-secondary" href="/join">${t('home.cta')}</a></div>`}
      </section>
    </div>
  </div>`;
  return page(req, { title: t('help.title'), body, area: user?.role === 'member' && req.ctx.member ? 'member' : 'public' });
}

helpRouter.get('/help', (req, res) => { res.send(helpPage(req)); });

helpRouter.post('/help/messages', requireMemberUser, (req, res) => {
  const { t } = req.ctx;
  const b = req.body as Record<string, string>;
  const v = { category: String(b.category ?? ''), subject: String(b.subject ?? '').trim(), body: String(b.body ?? '').trim() };
  const errors: Errors = {};
  if (!MEMBER_CATEGORIES.includes(v.category as TicketCategory)) errors.category = t('v.choose');
  if (!v.subject) errors.subject = t('v.required', { field: t('help.subject').toLowerCase() });
  else if (v.subject.length > 140) errors.subject = t('v.too_long', { n: 140 });
  if (!v.body) errors.body = t('v.message');
  else if (v.body.length > 4000) errors.body = t('v.too_long', { n: 4000 });
  if (Object.keys(errors).length) { res.status(400).send(helpPage(req, { values: v, errors })); return; }
  const tk = createTicket(req.ctx.user!, { category: v.category as TicketCategory, subject: v.subject, body: v.body, preferredLang: req.ctx.lang });
  flash(req, 'success', t('help.sent', { ref: tk.ref }));
  res.redirect(`/help/messages/${tk.ref}`);
});

helpRouter.get('/help/messages/:ref', requireMemberUser, (req, res) => {
  const { t, user, lang } = req.ctx;
  const tk = ticketForUser(user!.id, String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  const msgs = messagesFor(tk.id);
  const body = html`<div class="wrap narrow form-page">
    <p class="muted" style="margin:0">${t('help.ticket', { ref: tk.ref })} · ${t(`help.cat.${tk.category}` as Key)}</p>
    <h1>${tk.subject}</h1>
    <p><span class="status ${tk.status === 'answered' ? 'st-ok' : tk.status === 'closed' ? 'st-wait' : 'st-submitted'}">${t(`help.t.${tk.status}` as Key)}</span></p>
    ${tk.contact_preference === 'call' ? html`<p class="muted">${t('help.assist_contact.call')}: ${tk.contact_phone}</p>` : ''}
    <ul class="thread">${msgs.map((m) => html`<li class="${m.author_type === 'staff' ? 'staff-msg' : ''}"><span class="who">${m.author_type === 'staff' ? `${t('help.staff_label')} (${m.author_name})` : t('help.you')}</span>
      <span class="muted small">${fmtDateTimeMY(m.created_at, lang, true)}</span><div class="body">${m.body}</div></li>`)}</ul>
    <form method="post" action="/help/messages/${tk.ref}/reply">${csrfField(req)}
      ${textarea({ name: 'body', label: t('help.reply'), rows: 3, maxlength: 4000 })}
      <div class="actions"><button class="btn btn-primary">${t('help.reply_btn')}</button><a class="btn btn-secondary" href="/help#contact">${t('common.back')}</a></div>
    </form>
  </div>`;
  res.send(page(req, { title: t('help.ticket', { ref: tk.ref }), body, area: req.ctx.member ? 'member' : 'public' }));
});

helpRouter.post('/help/messages/:ref/reply', requireMemberUser, (req, res) => {
  const tk = ticketForUser(req.ctx.user!.id, String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  const body = String((req.body as Record<string, string>).body ?? '').trim();
  if (body) memberReply(tk, req.ctx.user!, body);
  else flash(req, 'error', req.ctx.t('v.message'));
  res.redirect(`/help/messages/${tk.ref}`);
});

// ---------- Community assistance and helper appointments ----------

function assistancePage(req: Request, o: { values?: Record<string, string>; errors?: Errors; apptErrors?: Errors; apptValues?: Record<string, string> } = {}): string {
  const { t, user, lang } = req.ctx;
  const v: Record<string, string> = { topic: req.query.topic === 'claim' ? 'assist_claim' : 'assist_enrolment', contact: 'inapp', lang: lang, ...(o.values ?? {}) };
  const errors = o.errors ?? {};
  const signed = user?.role === 'member';
  const slots = signed ? openSlots() : [];
  const mine = signed ? appointmentsForUser(user!.id) : [];
  const now = new Date().toISOString();
  const upcoming = mine.filter((a) => a.status === 'booked' && a.starts_at > now);
  const av = o.apptValues ?? {};
  const ae = o.apptErrors ?? {};
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${t('help.assist_title')}</h1><p class="lead">${t('help.assist_intro')}</p></div>
    ${!signed ? html`<p>${t('help.contact_signin')}</p><div class="actions"><a class="btn btn-primary" href="/sign-in">${t('nav.signin')}</a><a class="btn btn-secondary" href="/join/account">${t('auth.create')}</a></div>` : html`
    <div class="two-col">
      <section>
        <h2>${t('help.assist_btn')}</h2>
        ${errorSummary(t, errors, { topic: t('help.assist_topic'), contact: t('help.assist_contact') })}
        <form method="post" action="/help/assistance" novalidate>${csrfField(req)}
          ${radios({ name: 'topic', label: t('help.assist_topic'), value: v.topic, error: errors.topic, options: [{ value: 'assist_enrolment', label: t('help.cat.assist_enrolment') }, { value: 'assist_claim', label: t('help.cat.assist_claim') }] })}
          ${textarea({ name: 'body', label: t('help.message'), value: v.body, rows: 3, maxlength: 2000, error: errors.body })}
          ${radios({ name: 'contact', label: t('help.assist_contact'), value: v.contact, error: errors.contact, options: [{ value: 'inapp', label: t('help.assist_contact.inapp') }, { value: 'call', label: t('help.assist_contact.call') }] })}
          ${input({ name: 'phone', label: t('help.assist_phone'), type: 'tel', inputmode: 'tel', value: v.phone ?? req.ctx.member?.phone ?? '', optionalLabel: t('common.optional'), error: errors.phone })}
          ${radios({ name: 'lang', label: t('help.assist_lang'), value: v.lang, options: [{ value: 'ms', label: 'Bahasa Melayu' }, { value: 'en', label: 'English' }] })}
          <div class="actions"><button class="btn btn-primary">${t('help.assist_btn')}</button></div>
        </form>
      </section>
      <section id="appointments">
        <h2>${t('help.appt_title')}</h2>
        <p>${t('help.appt_intro')}</p>
        <p class="notice">${t('help.appt_control')}</p>
        ${upcoming.length || mine.length ? html`<h3>${t('help.appt_mine')}</h3><ul class="slot-list">${mine.slice(0, 5).map((a) => html`<li>
            <strong>${fmtDateTimeMY(a.starts_at, lang, true)}</strong> <span class="status ${a.status === 'booked' ? 'st-ok' : 'st-wait'}">${t(`help.st.${a.status}` as Key)}</span><br>
            <span class="muted">${t('help.appt_with', { helper: a.helper_name, mins: a.duration_min, langs: a.languages })} · ${t(`help.appt_topic.${a.topic}` as Key)}</span>
            ${a.status === 'booked' && a.starts_at > now ? html`<form method="post" action="/help/appointments/${a.id}/cancel" style="margin-top:6px">${csrfField(req)}<button class="btn btn-small btn-danger">${t('help.appt_cancel')}</button></form>` : ''}
          </li>`)}</ul>` : ''}
        ${errorSummary(t, ae)}
        ${upcoming.length ? html`<p class="muted">${t('help.appt_one')}</p>` : slots.length ? html`<ul class="slot-list">${slots.map((s) => html`<li>
            <strong>${fmtDateTimeMY(s.starts_at, lang, true)}</strong><br><span class="muted">${t('help.appt_with', { helper: s.helper_name, mins: s.duration_min, langs: s.languages })}</span>
            <details class="disclosure" ${String(av.slot_id) === String(s.id) ? raw('open') : ''}><summary>${t('help.appt_book')}</summary>
              <form method="post" action="/help/appointments" novalidate>${csrfField(req)}<input type="hidden" name="slot_id" value="${s.id}">
                ${select({ name: 'topic', label: t('help.appt_topic'), value: av.topic ?? 'claim', options: APPOINTMENT_TOPICS.map((tp) => ({ value: tp, label: t(`help.appt_topic.${tp}` as Key) })) })}
                ${input({ name: `phone`, label: t('help.appt_phone'), type: 'tel', inputmode: 'tel', value: av.phone ?? req.ctx.member?.phone ?? '', error: String(av.slot_id) === String(s.id) ? ae.phone : undefined })}
                ${textarea({ name: 'note', label: t('help.appt_note'), optionalLabel: t('common.optional'), rows: 2, maxlength: 500 })}
                <button class="btn btn-primary">${t('help.appt_book')}</button>
              </form></details></li>`)}</ul>` : html`<p class="muted">${t('help.appt_none')}</p>`}
      </section>
    </div>`}
  </div>`;
  return page(req, { title: t('help.assist_title'), body, area: req.ctx.member ? 'member' : 'public', assist: true });
}

helpRouter.get('/help/assistance', (req, res) => { res.send(assistancePage(req)); });

helpRouter.post('/help/assistance', requireMemberUser, (req, res) => {
  const { t } = req.ctx;
  const b = req.body as Record<string, string>;
  const v = { topic: String(b.topic ?? ''), body: String(b.body ?? '').trim(), contact: String(b.contact ?? ''), phone: String(b.phone ?? '').trim(), lang: b.lang === 'en' ? 'en' : 'ms' };
  const errors: Errors = {};
  if (v.topic !== 'assist_enrolment' && v.topic !== 'assist_claim') errors.topic = t('v.choose');
  if (!v.body) errors.body = t('v.message');
  if (v.contact !== 'inapp' && v.contact !== 'call') errors.contact = t('v.choose');
  if (v.contact === 'call' && !validPhone(v.phone)) errors.phone = t('v.phone');
  if (Object.keys(errors).length) { res.status(400).send(assistancePage(req, { values: v, errors })); return; }
  const tk = createTicket(req.ctx.user!, {
    category: v.topic as TicketCategory, subject: t(`help.cat.${v.topic}` as Key), body: v.body,
    contactPreference: v.contact, contactPhone: v.contact === 'call' ? v.phone : undefined, preferredLang: v.lang,
  });
  flash(req, 'success', t('help.assist_sent', { ref: tk.ref }));
  res.redirect(`/help/messages/${tk.ref}`);
});

helpRouter.post('/help/appointments', requireMemberUser, (req, res) => {
  const { t, lang } = req.ctx;
  const b = req.body as Record<string, string>;
  const topic = (APPOINTMENT_TOPICS as readonly string[]).includes(b.topic) ? b.topic : 'other';
  const phone = String(b.phone ?? '').trim();
  if (!validPhone(phone)) { res.status(400).send(assistancePage(req, { apptErrors: { phone: t('v.phone') }, apptValues: { ...b } })); return; }
  const r = bookSlot(req.ctx.user!, Number(b.slot_id), topic, phone, String(b.note ?? '').trim().slice(0, 500) || null);
  if (!r.ok) flash(req, 'error', r.error === 'has_upcoming' ? t('help.appt_one') : t('help.appt_taken'));
  else flash(req, 'success', t('help.appt_booked', { when: fmtDateTimeMY(r.appointment.starts_at, lang, true), helper: r.appointment.helper_name }));
  res.redirect('/help/assistance#appointments');
});

helpRouter.post('/help/appointments/:id/cancel', requireMemberUser, (req, res) => {
  if (cancelAppointment(req.ctx.user!, Number(req.params.id))) flash(req, 'success', req.ctx.t('help.appt_cancelled'));
  res.redirect('/help/assistance#appointments');
});

export { TICKET_CATEGORIES };
