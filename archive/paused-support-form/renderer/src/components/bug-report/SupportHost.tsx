import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArcAnimatedModalHost } from '../../motion';
import FloatingModalPanel from '../layout/FloatingModalPanel';
import SettingsCheckboxRow from '../settings/SettingsCheckboxRow';
import ArcCheckbox from '../ui/ArcCheckbox';
import { Tooltip } from '../tooltip/Tooltip';
import { hydrateArcNavbarIcons } from '../layout/navbarIconHydrate';
import { formatBytes } from '../../utils/formatBytes';

const CONSENT = 'https://arcapp.ru/personal-data-consent/';
const PRIVACY = 'https://arcapp.ru/privacy/';
const CABINET = 'https://arcapp.ru/admin/support/';
const SUPPORT_IDENTITY_KEY = 'arc.support.identity.v1';
const SUPPORT_POLICY_VERSION = '2026-12-02';
function savedIdentity(): { email: string; policy: string } | null {
  try {
    const value = JSON.parse(localStorage.getItem(SUPPORT_IDENTITY_KEY) || 'null');
    return typeof value?.email === 'string' && value.policy === SUPPORT_POLICY_VERSION && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email) ? value : null;
  } catch { return null; }
}

export default function SupportHost() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [stored, setStored] = useState(savedIdentity);
  const [email, setEmail] = useState(() => savedIdentity()?.email || '');
  const [editingEmail, setEditingEmail] = useState(() => !savedIdentity());
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(() => Boolean(savedIdentity()));
  const [diagnostics, setDiagnostics] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const emailInvalid = emailTouched && !!email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const canSubmit = Boolean(email.trim() && subject.trim() && body.trim() && consent);

  useLayoutEffect(() => {
    if (open && modalRef.current) void hydrateArcNavbarIcons(modalRef.current);
  }, [open, files]);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('arc:open-support', show);
    const dispose = window.arc?.onSupportOpen?.(show);
    return () => { window.removeEventListener('arc:open-support', show); dispose?.(); };
  }, []);

  async function openSupportEmail() {
    try {
      const result = await window.arc?.openExternalUrl('mailto:support@arcapp.ru');
      if (result?.ok) return;
    } catch {
      // Show a usable fallback when no mail application is registered.
    }
    setError('Не удалось открыть почтовое приложение. Напишите на support@arcapp.ru вручную.');
  }

  async function submit() {
    if (!window.arc) { setError('Отправка недоступна в этой сборке.'); return; }
    if (!consent || !email.trim() || !subject.trim() || !body.trim()) return;
    setEmailTouched(true);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return;
    if (files.length > 5 || files.some((file) => file.size < 1 || file.size > 5 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 15 * 1024 * 1024) {
      setFileError('Можно приложить до пяти изображений: не более 5 МБ каждое и 15 МБ всего.'); return;
    }
    setBusy(true); setError('');
    try {
      const images = await Promise.all(files.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })));
      const result = await window.arc.submitSupportRequest({ email, impact: 'minor', subject, body, images, privacyConsent: consent, includeDiagnostics: diagnostics });
      if (result.ok) {
        const identity = { email: email.trim(), policy: SUPPORT_POLICY_VERSION };
        try { localStorage.setItem(SUPPORT_IDENTITY_KEY, JSON.stringify(identity)); } catch { /* Continue without persistent preferences. */ }
        setStored(identity); setEditingEmail(false); setSent(true);
      }
      else if (result.error === 'unavailable') setError('Отправка временно недоступна. Напишите на support@arcapp.ru.');
      else if (result.error === 'invalid_image') setFileError('Используйте изображения JPEG, PNG или WebP.');
      else if (result.error === 'rate_limited') setError('Слишком много попыток. Попробуйте позже.');
      else setError('Не удалось отправить обращение. Проверьте поля и подключение к интернету и попробуйте снова.');
    } catch { setError('Не удалось отправить обращение. Проверьте подключение к интернету и попробуйте снова.'); }
    finally { setBusy(false); }
  }

  if (!open) return null;
  return <ArcAnimatedModalHost onClose={() => {
    if (busy) return;
    setOpen(false);
    if (sent) {
      setSent(false); setSubject(''); setBody(''); setFiles([]);
      setDiagnostics(false); setError(''); setFileError(''); setEmailTouched(false);
    }
    if (stored) { setEmail(stored.email); setConsent(true); setEditingEmail(false); }
  }}>{({ requestClose }) =>
    <FloatingModalPanel ref={modalRef} panelId="support-modal" defaultWidth={500} className="arc-modal arc-support-modal arc-ui-kit-scope" data-elevation="raised" data-input-size="m" data-btn-size="s" role="dialog" aria-modal="true" aria-labelledby="support-title" onClick={(event) => event.stopPropagation()}>
      <header className="arc-modal__header arc-modal__header--title"><h3 className="arc-modal__title" id="support-title">Обращение в поддержку</h3><button type="button" className="arc-modal__close" aria-label="Закрыть" disabled={busy} onClick={requestClose}><span className="tab-icon arc-icon-close" aria-hidden="true" /></button></header>
      <div className="arc-modal__body arc-support-modal__body">
        {sent ? (
          <div className="arc-modal__slot arc-support-modal__section">
            <p className="arc-modal__slot-text">Обращение принято. Откройте ссылку в письме, чтобы перейти к обращению. Если письмо не пришло, проверьте папку «Спам».</p>
            <p className="arc-modal__slot-text">Вы сможете войти в <a href={CABINET} onClick={(event) => { event.preventDefault(); void window.arc?.openExternalUrl(CABINET); }}>кабинет обращений</a> и увидеть ответ. Связаться с нами также можно по адресу <a className="arc-support-modal__link" href="mailto:support@arcapp.ru" onClick={(event) => { event.preventDefault(); void openSupportEmail(); }}>support@arcapp.ru</a>.</p>
            {error && <p className="hint arc-support-modal__field-error" role="alert">{error}</p>}
          </div>
        ) : (
          <div className="arc-support-modal__content">
            <div className="arc-support-modal__section">
              <div className="arc-support-modal__fields">
                {editingEmail && <div>
                  <label className={`field input-live${email ? ' has-value' : ''}${emailInvalid ? ' field-error' : ''}`}><input className="input" type="email" placeholder="Почта для ответа" aria-label="Почта для ответа" aria-invalid={emailInvalid || undefined} aria-describedby={emailInvalid ? 'support-email-error' : undefined} maxLength={254} value={email} onBlur={() => setEmailTouched(true)} onChange={(e) => setEmail(e.target.value)} /></label>
                  {emailInvalid && <p className="hint arc-support-modal__field-error" id="support-email-error" role="alert">Укажите корректный адрес почты</p>}
                </div>}
                <label className={`field input-live${subject ? ' has-value' : ''}`}><input className="input" placeholder="Что случилось" aria-label="Тема" maxLength={255} value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
              </div>
              <label className="field"><textarea className="input textarea arc-support-modal__description" placeholder="Опишите проблему" aria-label="Описание обращения" maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)} /></label>
              <div className={`field uploader-live${files.length ? ' has-file' : ''}${fileError ? ' field-error' : ''}`}>
                <button className="input uploader input-slots" type="button" disabled={busy} aria-invalid={!!fileError || undefined} aria-describedby="support-file-hint" onClick={() => fileInputRef.current?.click()}>
                  <span className="uploader-prepend slot-prepend">Выбрать файлы</span>
                  <span className="uploader-value slot-value">{files.length ? `Выбрано файлов: ${files.length}` : 'Файлы не выбраны'}</span>
                </button>
                <input ref={fileInputRef} className="uploader-file-input" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  const next = [...files, ...selected];
                  if (next.length > 5 || next.some((file) => file.size < 1 || file.size > 5 * 1024 * 1024) || next.reduce((sum, file) => sum + file.size, 0) > 15 * 1024 * 1024) {
                    setFileError('Можно приложить до пяти изображений: не более 5 МБ каждое и 15 МБ всего.');
                    return;
                  }
                  setFileError('');
                  setFiles(next);
                }} />
              </div>
              <p id="support-file-hint" className={`hint${fileError ? ' arc-support-modal__field-error' : ''}`} role={fileError ? 'alert' : undefined}>{fileError || 'До 5 изображений · до 5 МБ каждое и 15 МБ всего'}</p>
              {files.length > 0 && <ul className="arc-support-modal__files" aria-label="Выбранные изображения">
                {files.map((file, index) => <li className="arc-support-modal__file" key={`${file.name}-${file.size}-${file.lastModified}-${index}`}>
                  <span className="text-s arc-support-modal__filename">{file.name}</span>
                  <span className="hint arc-support-modal__filesize">{formatBytes(file.size)}</span>
                  <Tooltip content="Удалить файл" delay={500}>
                    <button type="button" className="btn btn-ghost btn-ds btn-icon-only btn-s" aria-label={`Удалить файл ${file.name}`} disabled={busy} onClick={() => { setFiles((current) => current.filter((_, fileIndex) => fileIndex !== index)); setFileError(''); }}>
                      <span className="btn-icon-only__glyph arc-icon-trash" aria-hidden="true" />
                    </button>
                  </Tooltip>
                </li>)}
              </ul>}
            </div>
            <div className="arc-support-modal__section">
              {editingEmail && <label className="arc-settings-check-row arc-support-modal__consent">
                <input className="sr-only" type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                <span className="arc-settings-check-row__control"><ArcCheckbox checked={consent} /></span>
                <span className="arc-settings-check-row__label">Я даю <a href={CONSENT} onClick={(event) => { event.preventDefault(); event.stopPropagation(); void window.arc?.openExternalUrl(CONSENT); }}>согласие на обработку персональных данных</a> в соответствии с <a href={PRIVACY} onClick={(event) => { event.preventDefault(); event.stopPropagation(); void window.arc?.openExternalUrl(PRIVACY); }}>политикой обработки персональных данных</a></span>
              </label>}
              <SettingsCheckboxRow label="Отправить логи событий, уровень и время — без содержимого файлов, путей и текстов ошибок." checked={diagnostics} onCheckedChange={async (checked) => { if (!checked) { setDiagnostics(false); return; } try { await window.arc?.getSupportDiagnostics(); setDiagnostics(true); } catch { setError('Не удалось подготовить диагностику. Можно отправить обращение без неё.'); } }} />
            </div>
            {error && <p className="arc-modal__slot-text" role="alert">{error}</p>}
          </div>
        )}
      </div>
      {!sent && <div className="arc-support-modal__notice">{!editingEmail && <p className="arc-modal__slot-text"><button type="button" className="arc-support-modal__link" onClick={() => { setEditingEmail(true); setConsent(false); }}>Сменить почту</button></p>}<p className="arc-modal__slot-text">После отправки откройте ссылку в письме. Если письмо не пришло, проверьте папку «Спам». Вы также можете написать на <a className="arc-support-modal__link" href="mailto:support@arcapp.ru" onClick={(event) => { event.preventDefault(); void openSupportEmail(); }}>support@arcapp.ru</a></p></div>}
      <footer className="arc-modal__footer arc-modal__footer--actions-2"><div className="arc-modal__footer-right"><button type="button" className="btn btn-outline btn-ds btn-s" disabled={busy} onClick={requestClose}><span className="btn-ds__value">{sent ? 'Закрыть' : 'Отмена'}</span></button>{!sent && <button type="button" className="btn btn-brand btn-ds btn-s" disabled={busy || !canSubmit} onClick={() => void submit()}><span className="btn-ds__value">{busy ? 'Отправляем…' : 'Отправить'}</span></button>}</div></footer>
    </FloatingModalPanel>
  }</ArcAnimatedModalHost>;
}
