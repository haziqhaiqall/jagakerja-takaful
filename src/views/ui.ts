import type { Request } from 'express';
import { html, raw, type SafeHtml } from '../html.ts';
import type { Key, Translator } from '../i18n.ts';
import { fmtDate, fmtDateTimeMY } from '../dates.ts';
import { PLAN, rm, type ReadinessItem } from '../plan.ts';

export type Errors = Record<string, string>;

export const csrfField = (req: Request) => html`<input type="hidden" name="_csrf" value="${req.ctx.csrf}">`;

export function errorSummary(t: Translator, errors: Errors, labels: Record<string, string> = {}): SafeHtml | '' {
  const keys = Object.keys(errors);
  if (!keys.length) return '';
  return html`<div class="error-summary" role="alert" tabindex="-1" data-error-summary>
    <h2>${t('common.error_title')}</h2>
    <ul>${keys.map((k) => html`<li><a href="#f-${k}">${labels[k] ? (/[?:.]$/.test(labels[k]) ? `${labels[k]} ` : `${labels[k]}: `) : ''}${errors[k]}</a></li>`)}</ul>
  </div>`;
}

type FieldBase = { name: string; label: string; hint?: string; error?: string; required?: boolean; optionalLabel?: string };

export function input(o: FieldBase & { value?: string | null; type?: string; autocomplete?: string; inputmode?: string; max?: string; min?: string; maxlength?: number; extra?: SafeHtml }): SafeHtml {
  const id = `f-${o.name}`;
  const describedBy = [o.hint ? `${id}-hint` : '', o.error ? `${id}-err` : ''].filter(Boolean).join(' ');
  return html`<div class="field ${o.error ? 'has-error' : ''}" data-field="${o.name}">
    <label for="${id}">${o.label}${o.optionalLabel ? html` <span class="muted">(${o.optionalLabel})</span>` : ''}</label>
    ${o.hint ? html`<span class="hint" id="${id}-hint">${o.hint}</span>` : ''}
    ${o.error ? html`<span class="error-msg" id="${id}-err">${o.error}</span>` : ''}
    <input id="${id}" name="${o.name}" type="${o.type ?? 'text'}" value="${o.value ?? ''}"
      ${o.autocomplete ? raw(`autocomplete="${o.autocomplete}"`) : ''} ${o.inputmode ? raw(`inputmode="${o.inputmode}"`) : ''}
      ${o.max ? raw(`max="${o.max}"`) : ''} ${o.min ? raw(`min="${o.min}"`) : ''} ${o.maxlength ? raw(`maxlength="${o.maxlength}"`) : ''}
      ${o.required ? raw('aria-required="true"') : ''} ${o.error ? raw('aria-invalid="true"') : ''} ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ''}>
    ${o.extra ?? ''}
  </div>`;
}

export function textarea(o: FieldBase & { value?: string | null; maxlength?: number; rows?: number }): SafeHtml {
  const id = `f-${o.name}`;
  const describedBy = [o.hint ? `${id}-hint` : '', o.error ? `${id}-err` : ''].filter(Boolean).join(' ');
  return html`<div class="field ${o.error ? 'has-error' : ''}" data-field="${o.name}">
    <label for="${id}">${o.label}${o.optionalLabel ? html` <span class="muted">(${o.optionalLabel})</span>` : ''}</label>
    ${o.hint ? html`<span class="hint" id="${id}-hint">${o.hint}</span>` : ''}
    ${o.error ? html`<span class="error-msg" id="${id}-err">${o.error}</span>` : ''}
    <textarea id="${id}" name="${o.name}" rows="${o.rows ?? 4}" ${o.maxlength ? raw(`maxlength="${o.maxlength}"`) : ''}
      ${o.error ? raw('aria-invalid="true"') : ''} ${describedBy ? raw(`aria-describedby="${describedBy}"`) : ''}>${o.value ?? ''}</textarea>
  </div>`;
}

export function select(o: FieldBase & { value?: string | null; options: { value: string; label: string }[]; placeholder?: string }): SafeHtml {
  const id = `f-${o.name}`;
  return html`<div class="field ${o.error ? 'has-error' : ''}" data-field="${o.name}">
    <label for="${id}">${o.label}</label>
    ${o.hint ? html`<span class="hint" id="${id}-hint">${o.hint}</span>` : ''}
    ${o.error ? html`<span class="error-msg" id="${id}-err">${o.error}</span>` : ''}
    <select id="${id}" name="${o.name}" ${o.error ? raw('aria-invalid="true"') : ''}>
      ${o.placeholder !== undefined ? html`<option value="">${o.placeholder}</option>` : ''}
      ${o.options.map((op) => html`<option value="${op.value}" ${op.value === o.value ? raw('selected') : ''}>${op.label}</option>`)}
    </select>
  </div>`;
}

export function radios(o: FieldBase & { value?: string | null; options: { value: string; label: string }[] }): SafeHtml {
  const id = `f-${o.name}`;
  return html`<fieldset class="${o.error ? 'has-error' : ''}" id="${id}" tabindex="-1" data-field="${o.name}" ${o.hint || o.error ? raw(`aria-describedby="${[o.hint ? `${id}-hint` : '', o.error ? `${id}-err` : ''].filter(Boolean).join(' ')}"`) : ''}>
    <legend>${o.label}</legend>
    ${o.hint ? html`<span class="hint" id="${id}-hint">${o.hint}</span>` : ''}
    ${o.error ? html`<span class="error-msg" id="${id}-err">${o.error}</span>` : ''}
    ${o.options.map((op, i) => html`<label class="choice"><input type="radio" name="${o.name}" value="${op.value}" ${i === 0 ? raw(`id="${id}-0"`) : ''} ${op.value === o.value ? raw('checked') : ''}><span>${op.label}</span></label>`)}
  </fieldset>`;
}

export function checkbox(o: { name: string; label: string | SafeHtml; checked?: boolean; error?: string; value?: string }): SafeHtml {
  const id = `f-${o.name}`;
  return html`<div class="field ${o.error ? 'has-error' : ''}" data-field="${o.name}">
    ${o.error ? html`<span class="error-msg" id="${id}-err">${o.error}</span>` : ''}
    <label class="check"><input type="checkbox" id="${id}" name="${o.name}" value="${o.value ?? 'on'}" ${o.checked ? raw('checked') : ''} ${o.error ? raw(`aria-invalid="true" aria-describedby="${id}-err"`) : ''}><span>${o.label}</span></label>
  </div>`;
}

export function stepper(t: Translator, n: number, total: number): SafeHtml {
  return html`<p class="stepper">${t('common.step', { n, total })}</p><div class="progress" aria-hidden="true"><span style="width:${Math.round((n / total) * 100)}%"></span></div>`;
}

export function statusPill(t: Translator, status: string): SafeHtml {
  const key = `st.${status}`;
  return html`<span class="status st-${status}">${t.has(key) ? t(key as Key) : status}</span>`;
}

/** Proportional RM6 strip with plain-language labels and an optional explanation of tabarruʿ and wakalah. */
export function splitStrip(t: Translator, opts: { heading?: 'h2' | 'h3'; mine?: { n: number; tabarru: number; wakalah: number } | null; id?: string } = {}): SafeHtml {
  const H = opts.heading ?? 'h2';
  const pct = Math.round((PLAN.tabarruSen / PLAN.contributionSen) * 1000) / 10;
  return html`<section class="split" data-split id="${opts.id ?? 'where-rm6-goes'}" aria-labelledby="${opts.id ?? 'where-rm6-goes'}-h">
    ${raw(`<${H} id="${opts.id ?? 'where-rm6-goes'}-h">`)}${t('split.title', { amount: rm(PLAN.contributionSen) })}${raw(`</${H}>`)}
    <div class="split-bar" role="img" aria-label="${rm(PLAN.contributionSen)}: ${rm(PLAN.tabarruSen)} ${t('split.fund_label')}, ${rm(PLAN.wakalahSen)} ${t('split.fee_label')}">
      <span class="seg seg-fund" style="flex-basis:${pct}%">${rm(PLAN.tabarruSen)}</span>
      <span class="seg seg-fee">${rm(PLAN.wakalahSen)}</span>
    </div>
    <div class="split-legend">
      <p><strong>${t('split.fund_label')} · ${rm(PLAN.tabarruSen)}</strong>${t('split.fund', { amount: rm(PLAN.tabarruSen) })}</p>
      <p class="fee"><strong>${t('split.fee_label')} · ${rm(PLAN.wakalahSen)}</strong><span>${t('split.fee', { amount: rm(PLAN.wakalahSen) })}</span></p>
    </div>
    <details class="disclosure split-explain">
      <summary>${t('split.explain_btn')}</summary>
      <dl><dt>Tabarruʿ</dt><dd>${t('split.tabarru')}</dd><dt>Wakalah</dt><dd>${t('split.wakalah')}</dd></dl>
    </details>
    ${opts.mine !== undefined ? html`<div class="mine">
      ${opts.mine && opts.mine.n > 0 ? html`<p><strong>${t('split.yours', { n: opts.mine.n })}</strong></p>
        <ul class="ticks"><li>${t('split.yours_fund', { amount: rm(opts.mine.tabarru) })}</li><li>${t('split.yours_fee', { amount: rm(opts.mine.wakalah) })}</li></ul>
        <p class="small muted">${t('split.only_success')}</p>` : html`<p class="muted">${t('split.yours_none')}</p>`}
    </div>` : ''}
  </section>`;
}

export function readinessPanel(t: Translator, items: ReadinessItem[], opts: { linkPrefix?: string; lang: 'en' | 'ms' }): SafeHtml {
  const todo = items.filter((i) => !i.ok);
  const label = (i: ReadinessItem) => t(`ready.i.${i.id}` as Key, { min: PLAN.minNights });
  return html`<section class="readiness" aria-labelledby="ready-h" data-readiness aria-live="polite">
    <h2 id="ready-h">${t('ready.title')}</h2>
    <p class="small muted">${t('ready.intro')}</p>
    <p class="summary">${todo.length ? t('ready.not_ok', { n: todo.length }) : t('ready.all_ok')}</p>
    <ul>${items.map((i) => {
      const params: Record<string, string | number> = { ...(i.params ?? {}) };
      if (typeof params.previous === 'string') params.previous = fmtDate(params.previous, opts.lang);
      if (typeof params.again === 'string') params.again = fmtDate(params.again, opts.lang);
      return html`<li class="${i.ok ? 'ok' : 'todo'}">
        <span class="sym" aria-hidden="true">${i.ok ? '✓' : '✕'}</span>
        <span><span class="state">${i.ok ? t('ready.ok') : t('ready.todo')}</span><br><strong>${label(i)}</strong>
        ${!i.ok && i.problem ? html`<span class="why">${t(i.problem as Key, params)} <a href="${opts.linkPrefix ?? ''}#f-${i.field}">${t('ready.fix')}</a></span>` : ''}</span>
      </li>`;
    })}</ul>
  </section>`;
}

export function nightsBox(t: Translator, nights: number | null): SafeHtml {
  if (nights === null) return html`<div class="nights" data-nights>${t('cf.nights_wait')}</div>`;
  const ok = nights >= PLAN.minNights;
  return html`<div class="nights ${ok ? 'ok' : 'bad'}" data-nights>${ok ? '✓' : '✕'} ${t('cf.nights_calc', { n: nights })}. ${ok ? t('cf.nights_ok', { min: PLAN.minNights }) : t('cf.nights_short', { min: PLAN.minNights })}</div>`;
}

export const when = (iso: string | null, lang: 'en' | 'ms') => fmtDateTimeMY(iso, lang, true);

export const HOSPITAL_ICON = raw(`<svg viewBox="0 0 52 52" aria-hidden="true" focusable="false"><rect x="4" y="22" width="44" height="14" rx="3" fill="none" stroke="#302233" stroke-width="3"/><path d="M4 36v8M48 36v8M4 30h44" stroke="#302233" stroke-width="3" fill="none"/><circle cx="14" cy="17" r="5" fill="#BC1D2C"/><path d="M34 6v12M28 12h12" stroke="#BC1D2C" stroke-width="4" stroke-linecap="round"/></svg>`);
