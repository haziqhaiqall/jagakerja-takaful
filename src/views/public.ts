import type { Request } from 'express';
import { assetVersion } from '../assets.ts';
import { html, raw } from '../html.ts';
import { PLAN, YEARLY_TOTAL_SEN, rm } from '../plan.ts';
import { isDemo } from '../config.ts';
import type { Key } from '../i18n.ts';
import { DEMO_MEMBER_PASSWORD, DEMO_STAFF_PASSWORD } from '../seed.ts';
import { page } from './layout.ts';
import { csrfField, errorSummary, input, splitStrip, type Errors } from './ui.ts';

const SHIELD_PATH = 'M250 18 L472 78 V300 C472 452 382 542 250 602 C118 542 28 452 28 300 V78 L150 46';

export function homePage(req: Request): string {
  const { t, lowData, user } = req.ctx;
  const amount = rm(PLAN.contributionSen), benefit = rm(PLAN.benefitSen);
  const body = html`
  <section class="hero" aria-labelledby="hero-h">
    <div class="wrap grid">
      <div>
        <h1 id="hero-h">${t('home.title')}</h1>
        <p class="lead">${t('home.sub')}</p>
        <div class="actions">
          <a class="btn btn-primary" href="/join">${t('home.cta')}</a>
          <a class="btn btn-secondary" href="/plan">${t('home.cta2')}</a>
        </div>
        ${isDemo() && !user ? html`<div class="demo-entry">
          <a class="btn btn-yellow btn-big" href="/try-demo?guide=1">${t('gd.start')}</a>
          <a class="btn btn-secondary btn-big" href="/try-demo">${t('px.try_lecturer')}</a>
          <p>${t('gd.start.d')}</p>
          <p>${t('px.try_lecturer.d')} <a href="/join/account?start=operator">${t('su.operator.d')} →</a></p>
        </div>` : ''}
        <p class="demo-line"><strong>${t('home.demo_line')}</strong></p>
        <p class="signin-line">${user?.role === 'member' ? html`<a href="/account"><strong>${t('nav.myaccount')} →</strong></a>` : html`${t('home.member')} <a href="/sign-in"><strong>${t('nav.signin')}</strong></a>`}</p>
      </div>
      ${lowData ? '' : html`<div class="hero-art decor">
        <svg class="shield-line" viewBox="0 0 500 620" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="${SHIELD_PATH}"/></svg>
        <img class="photo" src="/img/family-portrait.svg?v=${assetVersion('img/family-portrait.svg')}" width="600" height="700" alt="${t('home.hero_alt')}" fetchpriority="high">
      </div>`}
    </div>
    <div class="wrap">
      <div class="facts" role="list">
        <div role="listitem"><span class="big">${t('home.fact1.big', { amount })}</span><span class="small">${t('home.fact1.small', { yearly: rm(YEARLY_TOTAL_SEN) })}</span></div>
        <div role="listitem"><span class="big">${t('home.fact2.big', { amount: benefit })}</span><span class="small">${t('home.fact2.small')}</span></div>
        <div role="listitem"><span class="big">${t('home.fact3.big', { n: PLAN.minNights })}</span><span class="small">${t('home.fact3.small')}</span></div>
      </div>
    </div>
  </section>

  <section class="section section-sand">
    <div class="wrap split-media">
      ${lowData ? '' : html`<div class="media decor"><img src="/img/stall-closing.svg?v=${assetVersion('img/stall-closing.svg')}" width="800" height="560" loading="lazy" alt="${t('home.story.alt')}"></div>`}
      <div>
        <span class="kicker">${t('home.story.kicker')}</span>
        <h2>${t('home.story.title')}</h2>
        <p class="lead">${t('home.story.body', { benefit })}</p>
      </div>
    </div>
  </section>

  <section class="section">
    <div class="wrap">
      <h2>${t('home.how.title')}</h2>
      <ol class="steps">
        <li><h3>${t('home.how.1.t')}</h3><p>${t('home.how.1.b', { age: PLAN.maxChildAgeYears })}</p></li>
        <li><h3>${t('home.how.2.t', { amount })}</h3><p>${t('home.how.2.b')}</p></li>
        <li><h3>${t('home.how.3.t')}</h3><p>${t('home.how.3.b', { benefit })}</p></li>
      </ol>
      <div class="two-col" style="margin-top:40px">
        <div>${splitStrip(t)}</div>
        <div>
          <h2>${t('plan.when.title')}</h2>
          <ul class="ticks">
            <li>${t('plan.when.1')}</li><li>${t('plan.when.2')}</li><li>${t('plan.when.3', { n: PLAN.minNights })}</li>
          </ul>
          <a href="/plan">${t('home.cta2')} →</a>
        </div>
      </div>
    </div>
  </section>

  <section class="section section-sand">
    <div class="wrap split-media reverse">
      ${lowData ? '' : html`<div class="media decor"><img src="/img/hospital-bedside.svg?v=${assetVersion('img/hospital-bedside.svg')}" width="800" height="560" loading="lazy" alt="${t('home.bedside.alt')}"></div>`}
      <div>
        <h2>${t('home.bedside.title')}</h2>
        <p class="lead">${t('home.bedside.body')}</p>
        <div class="actions"><a class="btn btn-secondary" href="/how-to-claim">${t('home.bedside.cta')}</a><a class="btn btn-primary" href="/join">${t('home.cta')}</a></div>
      </div>
    </div>
  </section>`;
  return page(req, { title: t('home.title'), body });
}

export function planPage(req: Request): string {
  const { t } = req.ctx;
  const amount = rm(PLAN.contributionSen), benefit = rm(PLAN.benefitSen);
  const body = html`
  <div class="wrap page-head"><h1>${t('plan.title')}</h1><p class="lead">${t('plan.intro', { amount })}</p></div>
  <div class="wrap">
    <div class="facts" role="list" style="margin-bottom:40px">
      <div role="listitem"><span class="big">${t('home.fact1.big', { amount })}</span><span class="small">${t('home.fact1.small', { yearly: rm(YEARLY_TOTAL_SEN) })}</span></div>
      <div role="listitem"><span class="big">${t('home.fact2.big', { amount: benefit })}</span><span class="small">${t('home.fact2.small')}</span></div>
      <div role="listitem"><span class="big">${t('home.fact3.big', { n: PLAN.minNights })}</span><span class="small">${t('home.fact3.small')}</span></div>
    </div>
    <div class="two-col">
      <section><h2>${t('plan.who.title')}</h2>
        <ul class="ticks"><li>${t('plan.who.1')}</li><li>${t('plan.who.2')}</li><li>${t('plan.who.3')}</li><li>${t('plan.who.4', { age: PLAN.maxChildAgeYears })}</li><li>${t('plan.who.5')}</li></ul>
        <p class="muted">${t('plan.b40_note')}</p>
      </section>
      <section><h2>${t('plan.when.title')}</h2>
        <ul class="ticks"><li>${t('plan.when.1')}</li><li>${t('plan.when.2')}</li><li>${t('plan.when.3', { n: PLAN.minNights })}</li><li>${t('plan.when.4')}</li><li>${t('plan.when.5')}</li></ul>
      </section>
    </div>
    <hr>
    <div class="two-col">
      <section><h2>${t('plan.limit.title')}</h2><p>${t('plan.limit.body', { benefit })}</p><p><strong>${t('plan.limit.rule')}</strong></p></section>
      <section><h2>${t('plan.notcovered.title')}</h2>
        <ul class="ticks crosses"><li>${t('plan.notcovered.1')}</li><li>${t('plan.notcovered.2')}</li><li>${t('plan.notcovered.3', { n: PLAN.minNights })}</li><li>${t('plan.notcovered.4')}</li></ul>
      </section>
    </div>
    <hr>
    <div class="two-col">
      <div>${splitStrip(t)}</div>
      <section><h2>${t('plan.cover.title')}</h2><p>${t('plan.cover.body', { amount })}</p><p>${t('plan.cover.lapse')}</p><p class="muted">${t('plan.cover.monthend')}</p></section>
    </div>
    <hr>
    <section class="narrow"><h2>${t('plan.apply.title')}</h2><p>${t('plan.apply.body', { amount })}</p>
      <div class="actions"><a class="btn btn-primary" href="/join">${t('home.cta')}</a><a class="btn btn-secondary" href="/how-to-claim">${t('nav.claim')}</a></div>
    </section>
  </div>`;
  return page(req, { title: t('plan.title'), body });
}

export function howToClaimPage(req: Request): string {
  const { t, user, lowData } = req.ctx;
  const signedMember = user?.role === 'member';
  const body = html`
  <div class="wrap page-head"><h1>${t('howto.title')}</h1><p class="lead">${t('howto.intro')}</p></div>
  <div class="wrap two-col">
    <section>
      <h2>${t('howto.docs.title')}</h2>
      <ul class="ticks"><li>${t('howto.docs.1')}</li><li>${t('howto.docs.2')}</li><li>${t('howto.docs.3')}</li></ul>
      <p class="muted">${t('howto.docs.files', { mb: PLAN.maxUploadBytes / 1024 / 1024 })}</p>
      <p>${t('howto.docs.not')}</p>
      <div class="notice"><strong>${t('plan.when.title')}</strong>${t('howto.nights_example')}</div>
    </section>
    <section>
      <h2>${t('howto.steps.title')}</h2>
      <ol class="numbered"><li>${t('howto.step1')}</li><li>${t('howto.step2')}</li><li>${t('howto.step3')}</li><li>${t('howto.step4')}</li><li>${t('howto.step5')}</li></ol>
      <p class="notice">${t('howto.review_note')}</p>
      <div class="actions">
        <a class="btn btn-primary" href="${signedMember ? '/account/hospital' : '/sign-in'}">${signedMember ? t('dash.hospital_btn') : t('howto.cta_member')}</a>
        <a class="btn btn-secondary" href="/account/claims">${t('howto.cta_track')}</a>
      </div>
    </section>
  </div>
  ${lowData ? '' : html`<div class="wrap decor" style="margin-top:32px"><img class="side-illustration" style="max-width:520px" src="/img/hospital-bedside.svg?v=${assetVersion('img/hospital-bedside.svg')}" width="800" height="560" loading="lazy" alt="${t('home.bedside.alt')}"></div>`}`;
  return page(req, { title: t('howto.title'), body });
}

export function signInPage(req: Request, o: { email?: string; errors?: Errors; staff?: boolean } = {}): string {
  const { t } = req.ctx;
  const errors = o.errors ?? {};
  const staff = !!o.staff;
  const body = html`<div class="wrap narrow form-page">
    <h1>${staff ? t('auth.staff_title') : t('auth.signin.title')}</h1>
    <p class="lead">${staff ? t('auth.staff_intro') : t('auth.signin.intro')}</p>
    ${errors._form ? html`<div class="error-summary" role="alert"><p><strong>${errors._form}</strong></p></div>` : errorSummary(t, errors)}
    <form method="post" action="${staff ? '/staff/sign-in' : '/sign-in'}" novalidate>
      ${csrfField(req)}
      ${input({ name: 'email', label: t('auth.email'), type: 'email', value: o.email, autocomplete: 'username', error: errors.email, required: true })}
      ${input({ name: 'password', label: t('auth.password'), type: 'password', autocomplete: 'current-password', error: errors.password, required: true })}
      <div class="actions"><button class="btn btn-primary">${t('auth.signin.btn')}</button></div>
    </form>
    ${staff ? '' : html`<p><a href="/forgot-password">${t('pw.forgot.link')}</a></p>`}
    ${staff ? '' : html`<div class="panel signup-callout"><p><strong>${t('auth.new_here')}</strong></p>
      <a class="btn btn-secondary" href="/join/account">${t('auth.signup_link')}</a></div>
    <section class="howto" aria-labelledby="howto-in"><h2 id="howto-in">${t('auth.howto_in')}</h2>
      <ol class="numbered">${[1, 2, 3, 4].map((n) => html`<li>${t(`auth.howto_in.${n}` as Key)}</li>`)}</ol></section>
    ${isDemo() ? html`<section class="panel demo-box" aria-labelledby="demo-try"><h2 id="demo-try">${t('auth.demo_title')}</h2>
      <p>${t('auth.demo_body', { email: 'siti@jagakerja.demo', password: DEMO_MEMBER_PASSWORD })}</p>
      <form method="post" action="/sign-in">${csrfField(req)}<input type="hidden" name="demo" value="1"><input type="hidden" name="email" value="siti@jagakerja.demo"><input type="hidden" name="password" value="${DEMO_MEMBER_PASSWORD}">
      <button class="btn btn-secondary">${t('auth.demo_btn')}</button></form>
      <p class="hint">${t('auth.demo_more', { email: 'officer@jagakerja.demo', password: DEMO_STAFF_PASSWORD })} <a href="/staff/sign-in">${t('auth.staff_title')}</a></p></section>` : ''}`}
  </div>`;
  return page(req, { title: staff ? t('auth.staff_title') : t('auth.signin.title'), body, area: staff ? 'staff' : 'public' });
}

export function signUpPage(req: Request, o: { values?: Record<string, string>; errors?: Errors } = {}): string {
  const { t } = req.ctx;
  const errors = o.errors ?? {}, v = o.values ?? {};
  const body = html`<div class="wrap narrow form-page">
    <h1 class="reveal" tabindex="-1">${t('auth.signup.title')}</h1>
    <p class="lead">${t('auth.signup.intro')}</p>
    ${errorSummary(t, errors)}
    <form method="post" action="/join/account" novalidate>
      ${csrfField(req)}
      <fieldset class="start-cards"><legend>${t('su.start')}</legend>
        ${(['member', 'operator'] as const).map((sv) => html`<label class="start-card">
          <input type="radio" name="start_view" value="${sv}" ${(v.start_view ?? (req.query.start === 'operator' ? 'operator' : 'member')) === sv ? raw('checked') : ''}>
          <span><strong>${t(`px.${sv}`)}</strong><span>${t(`su.${sv}.d`)}</span></span></label>`)}
        <p class="hint">${t('su.switch_later')}</p>
      </fieldset>
      ${input({ name: 'name', label: t('auth.name'), value: v.name, autocomplete: 'name', error: errors.name })}
      ${input({ name: 'email', label: t('auth.email'), type: 'email', value: v.email, autocomplete: 'email', error: errors.email })}
      <p class="notice">${t('su.password_note')}</p>
      ${input({ name: 'password', label: t('auth.password'), hint: t('auth.password_hint'), type: 'password', autocomplete: 'new-password', error: errors.password })}
      ${input({ name: 'password2', label: t('auth.password_confirm'), type: 'password', autocomplete: 'new-password', error: errors.password2 })}
      ${req.ctx.data.guest ? html`<div class="field"><label class="check"><input type="checkbox" name="save_demo" value="1" ${v.save_demo === '1' || (!o.values && req.query.save === '1') ? raw('checked') : ''}> ${t('px.save.confirm')}</label></div>` : ''}
      <div class="actions"><a class="btn btn-secondary" href="${req.ctx.data.eligibility ? '/join/result' : '/'}">${t('common.back')}</a><button class="btn btn-primary">${t('auth.signup.btn')}</button></div>
    </form>
    ${isDemo() ? html`<p class="notice">${t('auth.demo_signup_note')}</p>` : ''}
    <section class="howto" aria-labelledby="howto-up"><h2 id="howto-up">${t('auth.howto_up')}</h2>
      <ol class="numbered">${[1, 2, 3, 4, 5].map((n) => html`<li>${t(`auth.howto_up.${n}` as Key)}</li>`)}</ol></section>
    <hr><p>${t('auth.have_account')} <a href="/sign-in?next=/join/parent">${t('nav.signin')}</a></p>
  </div>`;
  return page(req, { title: t('auth.signup.title'), body, area: 'flow', focusHeading: true, assist: true });
}

export function errorPage(req: Request, status: number, message?: string): string {
  const { t } = req.ctx;
  const title = status === 404 ? t('err.404') : status === 403 ? t('err.403') : t('err.500');
  const text = message ?? (status === 404 ? t('err.404_body') : status === 403 ? t('auth.forbidden') : t('err.500_body'));
  return page(req, {
    title, area: req.ctx.user?.role === 'staff' ? 'staff' : 'public',
    body: html`<div class="wrap narrow form-page"><h1>${title}</h1><p class="lead">${text}</p><div class="actions"><a class="btn btn-primary" href="${req.ctx.user?.role === 'staff' ? '/staff' : '/'}">${t('err.home')}</a></div></div>`,
  });
}

export { raw };
