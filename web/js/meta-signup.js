// The small window in which Meta signs a business up for WhatsApp. It runs on the main address, tells only the page that opened it what came out, and closes.
(() => {
  const d = document.body.dataset, go = document.getElementById('go'), msg = document.getElementById('msg'), say = t => { msg.textContent = t };
  let info = {}, code = '', over = false;
  const tell = o => { if (over) return; over = true; if (!window.opener) return say('The page that opened this window is gone. Close this window and start again.'); window.opener.postMessage({ nexus: 'wa-signup', state: d.state, ...o }, d.to); say('Done. This window closes by itself.'); setTimeout(() => window.close(), 400) };
  const send = () => tell({ code, waba: info.waba || '', phone: info.phone || '', biz: !!info.biz });
  // Meta names the account and the number in a message of its own, before or after the code.
  addEventListener('message', e => {
    let host = ''; try { const u = new URL(e.origin); if (u.protocol === 'https:') host = u.hostname } catch {} if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return;
    let m = e.data; try { if (typeof m === 'string') m = JSON.parse(m) } catch { return } if (m?.type !== 'WA_EMBEDDED_SIGNUP') return; const x = m.data || {};
    if (/^FINISH/.test(m.event)) { info = { waba: String(x.waba_id || x.messaging_account_ids?.[0] || ''), phone: String(x.phone_number_id || ''), biz: m.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' || x.is_on_biz_app === true || x.is_on_biz_app === 'true' }; if ((x.messaging_account_ids?.length || 0) > 1 && !x.waba_id) info.waba = ''; if (code) send() }
    else if (m.event === 'ERROR' || x.error_message) { say('Meta says: ' + String(x.error_message || 'Something went wrong').slice(0, 300)); go.disabled = false }
  });
  const late = setTimeout(() => say('The window of Meta could not be loaded. Turn off blockers for this page and try again.'), 15000);
  window.fbAsyncInit = () => { clearTimeout(late); FB.init({ appId: d.app, autoLogAppEvents: true, xfbml: true, version: 'v27.0' }); go.disabled = false; say('Press the button to begin.') };
  const s = document.createElement('script'); s.src = 'https://connect.facebook.net/en_US/sdk.js'; s.async = true; s.crossOrigin = 'anonymous'; s.onerror = () => { clearTimeout(late); say('The window of Meta could not be loaded. Turn off blockers for this page and try again.') }; document.head.append(s);
  go.addEventListener('click', () => {
    go.disabled = true; say('Finish the steps in the window of Meta.');
    FB.login(r => { if (r?.authResponse?.code) { code = r.authResponse.code; say('One moment.'); if (info.waba) send(); else setTimeout(send, 2500) } else { go.disabled = false; say('The sign-up was not finished. Press the button to try again.') } }, { config_id: d.config, response_type: 'code', override_default_response_type: true, extras: { version: 'v5' } });
  });
})();
